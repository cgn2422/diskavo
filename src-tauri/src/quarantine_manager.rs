use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use crate::database::DatabaseManager;
use crate::filesystem_safety::FilesystemSafety;
use crate::models::{OperationResult, QuarantineRecord, QuarantineRequest, QuarantineStatus};

/// Upper bound for error lines returned to the UI in one operation. Cache
/// cleanups can touch thousands of files; an unbounded list would flood the UI.
const MAX_REPORTED_ERRORS: usize = 50;

/// Keeps generated quarantine file names well below the 255-char NTFS limit.
const MAX_STORED_NAME_CHARS: usize = 150;

/// Process-wide sequence that makes quarantine names unique even when two
/// files with the same name are moved within the same millisecond.
static NAME_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub struct QuarantineManager {
    db: Arc<DatabaseManager>,
    quarantine_dir: PathBuf,
    /// Diskavo's own data folder (database, backups). Never a quarantine source.
    app_data_dir: Option<PathBuf>,
}

impl QuarantineManager {
    pub fn new(db: Arc<DatabaseManager>, custom_dir: Option<PathBuf>) -> Self {
        let quarantine_dir = custom_dir.unwrap_or_else(|| {
            if let Some(dir) = crate::appdirs::local_dir() {
                dir.join("Quarantine")
            } else {
                PathBuf::from("./quarantine")
            }
        });

        let _ = fs::create_dir_all(&quarantine_dir);

        let app_data_dir = DatabaseManager::default_path()
            .parent()
            .map(Path::to_path_buf);

        Self {
            db,
            quarantine_dir,
            app_data_dir,
        }
    }

    pub fn get_quarantine_dir(&self) -> &Path {
        &self.quarantine_dir
    }

    /// Backwards-compatible entry point without scan-time metadata.
    pub fn quarantine_files(&self, file_paths: &[String]) -> OperationResult {
        let requests: Vec<QuarantineRequest> = file_paths
            .iter()
            .map(|p| QuarantineRequest::unchecked(p.clone()))
            .collect();
        self.quarantine_items(&requests)
    }

    /// Moves files into quarantine. Each file is verified against its scan-time
    /// size / modification time (when provided), hashed, moved to a uniquely
    /// reserved name and recorded in the database. If recording fails the move
    /// is rolled back so no file is ever orphaned inside the quarantine folder.
    pub fn quarantine_items(&self, requests: &[QuarantineRequest]) -> OperationResult {
        let mut affected_count = 0;
        let mut moved_bytes = 0u64;
        let mut errors = Vec::new();
        let mut suppressed_errors = 0usize;

        for req in requests {
            match self.quarantine_one(req) {
                Ok(size) => {
                    affected_count += 1;
                    moved_bytes += size;
                }
                Err(e) => {
                    if errors.len() < MAX_REPORTED_ERRORS {
                        errors.push(format!("{}: {}", req.path, e));
                    } else {
                        suppressed_errors += 1;
                    }
                }
            }
        }

        if suppressed_errors > 0 {
            errors.push(crate::i18n::t(&format!("... ve {} hata daha.", suppressed_errors), &format!("... and {} more error(s).", suppressed_errors)));
        }

        OperationResult {
            success: errors.is_empty(),
            message: crate::i18n::t(
                &format!(
                    "{} dosya ({}) karantinaya taşındı. Disk alanı, dosyalar karantinadan kalıcı olarak silindiğinde açılır.",
                    affected_count,
                    format_bytes(moved_bytes)
                ),
                &format!(
                    "{} file(s) ({}) moved to quarantine. The disk space is freed only when the files are permanently deleted from quarantine.",
                    affected_count,
                    format_bytes(moved_bytes)
                ),
            ),
            affected_count,
            // Quarantine only MOVES data; nothing is freed until permanent deletion.
            freed_bytes: 0,
            errors,
        }
    }

    fn quarantine_one(&self, req: &QuarantineRequest) -> Result<u64, String> {
        let path = Path::new(&req.path);

        // Step 1: Never quarantine our own data (database, backups, quarantine vault)
        if self.is_own_data_path(path) {
            return Err(crate::i18n::t(
                "GÜVENLİK ENGELİ: Diskavo'nun kendi veri veya karantina klasöründeki dosyalar işlenemez.",
                "SECURITY BLOCK: Files inside Diskavo's own data or quarantine folder cannot be processed.",
            ).to_string());
        }

        // Step 2: Safety + race-condition verification against scan-time metadata
        FilesystemSafety::verify_file_for_action(path, req.expected_size, req.expected_modified)?;

        let size = fs::metadata(path)
            .map_err(|e| crate::i18n::t(&format!("Bilgiler alınamadı: {}", e), &format!("Could not read info: {}", e)))?
            .len();
        let sha256 = compute_hash(path).map_err(|e| crate::i18n::t(&format!("Hash hesaplanamadı: {}", e), &format!("Could not compute hash: {}", e)))?;

        // Step 3: Reserve a unique target name (create_new => never overwrites)
        let file_name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "unnamed_file".to_string());
        let target_path = reserve_unique_path(&self.quarantine_dir, &file_name)
            .map_err(|e| crate::i18n::t(&format!("Karantina hedefi oluşturulamadı: {}", e), &format!("Could not create the quarantine target: {}", e)))?;

        // Step 4: Move (replacing only our own empty placeholder)
        if let Err(e) = move_verified(path, &target_path, &sha256) {
            let _ = fs::remove_file(&target_path);
            return Err(e);
        }

        // Step 5: Record; on failure roll the move back so the file is never lost
        if let Err(db_err) = self.db.insert_quarantine_record(
            &req.path,
            &target_path.to_string_lossy(),
            size,
            &sha256,
        ) {
            return match move_back(&target_path, path, &sha256) {
                Ok(()) => Err(crate::i18n::t(&format!(
                    "Veritabanına kaydedilemedi, dosya orijinal konumuna geri taşındı: {}",
                    db_err
                ), &format!(
                    "Could not save to the database; the file was moved back to its original location: {}",
                    db_err
                ))),
                Err(rollback_err) => Err(crate::i18n::t(&format!(
                    "Veritabanına kaydedilemedi ({}) ve geri taşıma başarısız oldu ({}). Dosya şu konumda duruyor: {}",
                    db_err,
                    rollback_err,
                    target_path.display()
                ), &format!(
                    "Could not save to the database ({}) and the rollback failed ({}). The file is at: {}",
                    db_err,
                    rollback_err,
                    target_path.display()
                ))),
            };
        }

        Ok(size)
    }

    fn is_own_data_path(&self, path: &Path) -> bool {
        if FilesystemSafety::is_safe_within_root(path, &self.quarantine_dir) {
            return true;
        }
        match &self.app_data_dir {
            Some(dir) => FilesystemSafety::is_safe_within_root(path, dir),
            None => false,
        }
    }

    /// Restores a quarantined file back to its original path. The quarantined
    /// copy is integrity-checked first and the original location is reserved
    /// atomically, so an existing file there is never overwritten.
    pub fn restore_file(&self, record_id: i64) -> Result<(), String> {
        let record = self
            .db
            .get_quarantine_record_by_id(record_id)
            .map_err(|e| crate::i18n::t(&format!("Veritabanı hatası: {}", e), &format!("Database error: {}", e)))?
            .ok_or_else(|| crate::i18n::t("Karantina kaydı bulunamadı.", "Quarantine record not found.").to_string())?;

        if record.status != QuarantineStatus::Quarantined {
            return Err(crate::i18n::t("Bu dosya zaten geri yüklenmiş veya kalıcı olarak silinmiş.", "This file has already been restored or permanently deleted.").to_string());
        }

        let q_path = Path::new(&record.quarantine_path);
        let orig_path = Path::new(&record.original_path);

        if !FilesystemSafety::is_safe_within_root(q_path, &self.quarantine_dir) {
            return Err(crate::i18n::t("Güvenlik ihlali: Kayıtlı dosya karantina klasörünün dışındadır!", "Security violation: the registered file is outside the quarantine folder!").to_string());
        }
        if !q_path.exists() {
            return Err(crate::i18n::t("Karantinadaki dosya fiziksel olarak bulunamadı.", "The quarantined file was physically not found.").to_string());
        }
        if FilesystemSafety::is_critical_system_path(orig_path) {
            return Err(crate::i18n::t("GÜVENLİK ENGELİ: Hedef konum kritik bir sistem konumudur.", "SECURITY BLOCK: the target location is a critical system location.").to_string());
        }

        // Integrity: the quarantined copy must still match the recorded hash
        let current_hash =
            compute_hash(q_path).map_err(|e| crate::i18n::t(&format!("Karantina dosyası okunamadı: {}", e), &format!("Could not read the quarantined file: {}", e)))?;
        if !current_hash.eq_ignore_ascii_case(&record.sha256) {
            return Err(crate::i18n::t(
                "BÜTÜNLÜK HATASI: Karantinadaki dosya kaydedilen SHA-256 özetiyle eşleşmiyor. Geri yükleme durduruldu.",
                "INTEGRITY ERROR: the quarantined file does not match the recorded SHA-256 hash. Restore stopped.",
            ).to_string());
        }

        if let Some(parent) = orig_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Hedef klasör oluşturulamadı: {}", e))?;
        }

        // Atomically reserve the destination: fails if anything already exists there
        if let Err(e) = OpenOptions::new().write(true).create_new(true).open(orig_path) {
            return Err(if e.kind() == io::ErrorKind::AlreadyExists {
                crate::i18n::t(&format!(
                    "HEDEF ÇAKIŞMASI: Orijinal konumda ('{}') zaten bir dosya mevcut! Üzerine yazma engellendi.",
                    record.original_path
                ), &format!(
                    "TARGET CONFLICT: a file already exists at the original location ('{}')! Overwriting was blocked.",
                    record.original_path
                ))
            } else {
                crate::i18n::t(&format!("Hedef konuma yazılamadı: {}", e), &format!("Could not write to the target location: {}", e))
            });
        }

        if let Err(e) = move_verified(q_path, orig_path, &record.sha256) {
            let _ = fs::remove_file(orig_path);
            return Err(crate::i18n::t(&format!("Geri yükleme başarısız: {}", e), &format!("Restore failed: {}", e)));
        }

        if let Err(db_err) = self
            .db
            .update_quarantine_status(record_id, QuarantineStatus::Restored)
        {
            // Keep DB and disk consistent: put the file back into quarantine
            return match move_back(orig_path, q_path, &record.sha256) {
                Ok(()) => Err(crate::i18n::t(&format!(
                    "Kayıt güncellenemedi, dosya karantinada bırakıldı: {}",
                    db_err
                ), &format!(
                    "Could not update the record; the file stays in quarantine: {}",
                    db_err
                ))),
                Err(rollback_err) => Err(crate::i18n::t(&format!(
                    "Dosya geri yüklendi ancak kayıt güncellenemedi ({}); karantinaya geri alma da başarısız ({}).",
                    db_err, rollback_err
                ), &format!(
                    "The file was restored but the record could not be updated ({}); moving it back to quarantine also failed ({}).",
                    db_err, rollback_err
                ))),
            };
        }

        Ok(())
    }

    /// Permanently deletes a quarantined file. Returns the number of bytes freed.
    pub fn delete_permanently(&self, record_id: i64) -> Result<u64, String> {
        let record = self
            .db
            .get_quarantine_record_by_id(record_id)
            .map_err(|e| crate::i18n::t(&format!("Veritabanı hatası: {}", e), &format!("Database error: {}", e)))?
            .ok_or_else(|| crate::i18n::t("Karantina kaydı bulunamadı.", "Quarantine record not found.").to_string())?;

        if record.status != QuarantineStatus::Quarantined {
            return Err(crate::i18n::t(
                "Bu kayıt karantinada değil (geri yüklenmiş veya zaten silinmiş); kalıcı silme uygulanamaz.",
                "This record is not in quarantine (already restored or deleted); permanent deletion is not applicable.",
            ).to_string());
        }

        let q_path = Path::new(&record.quarantine_path);

        // Security check: ensure quarantine path is strictly inside the quarantine directory!
        if !FilesystemSafety::is_safe_within_root(q_path, &self.quarantine_dir) {
            return Err(crate::i18n::t("Güvenlik ihlali: Belirtilen dosya karantina klasörünün dışındadır!", "Security violation: the given file is outside the quarantine folder!").to_string());
        }

        let mut freed = 0u64;
        if q_path.exists() {
            freed = fs::metadata(q_path).map(|m| m.len()).unwrap_or(0);
            fs::remove_file(q_path)
                .map_err(|e| crate::i18n::t(&format!("Dosya karantinadan silinemedi: {}", e), &format!("Could not delete the file from quarantine: {}", e)))?;
        }

        self.db
            .update_quarantine_status(record_id, QuarantineStatus::PermanentlyDeleted)
            .map_err(|e| crate::i18n::t(&format!("Kayıt güncellenemedi: {}", e), &format!("Could not update the record: {}", e)))?;

        Ok(freed)
    }

    pub fn get_records(&self) -> Result<Vec<QuarantineRecord>, String> {
        self.db
            .get_quarantine_records()
            .map_err(|e| crate::i18n::t(&format!("Karantina listesi alınamadı: {}", e), &format!("Could not get the quarantine list: {}", e)))
    }
}

/// Creates an empty placeholder with a unique name inside `dir` and returns its
/// path. `create_new` guarantees an existing file is never reused or replaced.
fn reserve_unique_path(dir: &Path, file_name: &str) -> io::Result<PathBuf> {
    fs::create_dir_all(dir)?;
    let stored_name = shorten_file_name(file_name, MAX_STORED_NAME_CHARS);
    let timestamp = chrono::Local::now().format("%Y%m%d_%H%M%S_%3f");

    for _ in 0..1000 {
        let seq = NAME_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let candidate = dir.join(format!("{}_{:06}_{}", timestamp, seq, stored_name));
        match OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(_) => return Ok(candidate),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        crate::i18n::t("Benzersiz karantina adı üretilemedi", "Could not generate a unique quarantine name"),
    ))
}

/// Truncates long names while keeping the extension (char-boundary safe).
fn shorten_file_name(name: &str, max_chars: usize) -> String {
    if name.chars().count() <= max_chars {
        return name.to_string();
    }
    let path = Path::new(name);
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_string())
        .filter(|e| e.chars().count() < 20);
    let keep = max_chars - ext.as_ref().map(|e| e.chars().count() + 1).unwrap_or(0);
    let stem: String = name.chars().take(keep).collect();
    match ext {
        Some(e) => format!("{}.{}", stem, e),
        None => stem,
    }
}

/// Moves `src` onto `dst`, where `dst` is a placeholder WE reserved. Falls back
/// to copy + hash verification + delete when rename fails (e.g. cross-volume).
/// On any failure the source is left untouched.
fn move_verified(src: &Path, dst: &Path, expected_hash: &str) -> Result<(), String> {
    let rename_err = match fs::rename(src, dst) {
        Ok(()) => return Ok(()),
        Err(e) => e,
    };

    fs::copy(src, dst).map_err(|copy_err| {
        crate::i18n::t(&format!(
            "Taşıma ve kopyalama başarısız oldu: {} (Yeniden adlandırma: {})",
            copy_err, rename_err
        ), &format!(
            "Move and copy both failed: {} (Rename error: {})",
            copy_err, rename_err
        ))
    })?;

    match compute_hash(dst) {
        Ok(h) if h.eq_ignore_ascii_case(expected_hash) => {}
        _ => {
            let _ = fs::write(dst, b"");
            return Err(crate::i18n::t("Kopyalanan dosya bütünlüğü doğrulanamadı. Orijinal dosya korundu.", "The copied file's integrity could not be verified. The original file is safe.").to_string());
        }
    }

    if let Err(remove_err) = fs::remove_file(src) {
        // Source still exists: undo the copy so we never end up with two live copies
        let _ = fs::write(dst, b"");
        return Err(format!("Kaynak dosya silinemedi: {}", remove_err));
    }
    Ok(())
}

/// Rollback helper: moves `from` back to `to` (which must not exist).
fn move_back(from: &Path, to: &Path, expected_hash: &str) -> Result<(), String> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)
        .map_err(|e| crate::i18n::t(&format!("Geri taşıma hedefi kullanılamıyor: {}", e), &format!("The restore target is not available: {}", e)))?;
    move_verified(from, to, expected_hash).map_err(|e| {
        let _ = fs::remove_file(to);
        e
    })
}

fn compute_hash(path: &Path) -> io::Result<String> {
    let file = File::open(path)?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut buffer = vec![0u8; 64 * 1024];
    let mut hasher = Sha256::new();

    loop {
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }

    Ok(hex::encode(hasher.finalize()))
}

fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{} {}", bytes, UNITS[0])
    } else {
        // Türkçe ondalık ayırıcı: 5,08 MB
        format!("{:.2} {}", value, UNITS[unit]).replacen('.', ",", 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reserve_unique_path_never_reuses_a_name() {
        let tmp = tempfile::tempdir().unwrap();
        let a = reserve_unique_path(tmp.path(), "foto.jpg").unwrap();
        let b = reserve_unique_path(tmp.path(), "foto.jpg").unwrap();
        assert_ne!(a, b);
        assert!(a.exists() && b.exists());
    }

    #[test]
    fn format_bytes_uses_turkish_decimal_comma() {
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(5_327_000), "5,08 MB");
    }

    #[test]
    fn shorten_file_name_keeps_extension() {
        let long = format!("{}.mp4", "ç".repeat(300));
        let short = shorten_file_name(&long, 150);
        assert!(short.chars().count() <= 150);
        assert!(short.ends_with(".mp4"));
    }
}
