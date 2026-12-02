//! Uygulama veri klasörleri ve eski adlardan (DeepClean / DEEP CLEAN) güvenli geçiş.
//!
//! Veri klasörleri:
//!  - `%LOCALAPPDATA%\DiskavoData`: veritabanı, karantina, soğuk depolama, düzenleyici geçmişi, oyun modu kaydı.
//!    (`%LOCALAPPDATA%\Diskavo` kurulum klasörüdür; veri onunla karışmasın diye ayrı adlandırıldı.)
//!  - `%APPDATA%\Diskavo`: panel/HUD ayarları, pano geçmişi, kasa dosyası, günlükler.
//!
//! Eski sürümden geçiş (ilk açılışta, kullanım öncesi, bir kez):
//!  1. Küçük kritik dosyaların yedeği eski klasörün içine alınır (taşınınca yeni klasörde `migration-backup-*` olur).
//!  2. Klasör `rename` ile taşınır (aynı sürücü: anında, kopyalama yok, ek disk alanı gerekmez).
//!  3. Veritabanı dosyası yeniden adlandırılır ve içindeki mutlak yollar (karantina, başlangıç yedeği, soğuk depolama)
//!     yeni klasöre göre güncellenir; tek işlemde, doğrulanır.
//!  4. Herhangi bir adım başarısız olursa her şey geri alınır ve uygulama eski klasörle çalışmaya devam eder.
//! Eski klasör sonradan elle silinmez; taşıma onu zaten yok eder, geri dönüş için yedekler yeni klasörde kalır.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const LOCAL_NAME: &str = "DiskavoData";
pub const LEGACY_LOCAL_NAME: &str = "DeepClean";
pub const ROAMING_NAME: &str = "Diskavo";
pub const LEGACY_ROAMING_NAME: &str = "DEEP CLEAN";
pub const DB_FILE: &str = "diskavo.db";
const LEGACY_DB_FILE: &str = "deepclean.db";
const DB_SUFFIXES: [&str; 3] = ["", "-wal", "-shm"];

static LOCAL: OnceLock<Option<PathBuf>> = OnceLock::new();
static ROAMING: OnceLock<PathBuf> = OnceLock::new();

/// `%LOCALAPPDATA%` altındaki veri klasörü (ilk çağrıda gerekirse eski klasörden taşınır).
pub fn local_dir() -> Option<PathBuf> {
    LOCAL
        .get_or_init(|| std::env::var_os("LOCALAPPDATA").map(|b| resolve_local(Path::new(&b))))
        .clone()
}

/// `%APPDATA%` altındaki veri klasörü (ilk çağrıda gerekirse eski klasörden taşınır).
pub fn roaming_dir() -> PathBuf {
    ROAMING
        .get_or_init(|| match std::env::var_os("APPDATA") {
            Some(b) => resolve_roaming(Path::new(&b)),
            None => std::env::temp_dir().join(ROAMING_NAME),
        })
        .clone()
}

fn log(dir: &Path, msg: &str) {
    use std::io::Write;
    let _ = std::fs::create_dir_all(dir);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("migration.log")) {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = writeln!(f, "[{secs}] {msg}");
    }
}

fn resolve_local(base: &Path) -> PathBuf {
    let new = base.join(LOCAL_NAME);
    let legacy = base.join(LEGACY_LOCAL_NAME);
    if new.exists() || !legacy.is_dir() {
        return new;
    }
    match migrate_local(base) {
        Ok(_) => new,
        Err(e) => {
            // Taşıma olmadı (ör. dosyalar açık): bu oturum eski klasörle çalışır, veri kaybolmaz.
            eprintln!("[Diskavo] veri klasörü taşınamadı, eski klasör kullanılıyor: {e}");
            legacy
        }
    }
}

fn resolve_roaming(base: &Path) -> PathBuf {
    let new = base.join(ROAMING_NAME);
    let legacy = base.join(LEGACY_ROAMING_NAME);
    if new.exists() || !legacy.is_dir() {
        return new;
    }
    match migrate_roaming(base) {
        Ok(()) => new,
        Err(e) => {
            eprintln!("[Diskavo] ayar klasörü taşınamadı, eski klasör kullanılıyor: {e}");
            legacy
        }
    }
}

/// Taşımanın sonucu (günlük ve test için).
#[derive(Debug, Default, PartialEq, Eq)]
pub struct MigrationReport {
    pub rewritten_paths: usize,
}

/// `%APPDATA%\DEEP CLEAN` → `%APPDATA%\Diskavo` (yalnızca dosyalar; veritabanı yok).
pub fn migrate_roaming(base: &Path) -> Result<(), String> {
    let legacy = base.join(LEGACY_ROAMING_NAME);
    let new = base.join(ROAMING_NAME);
    if new.exists() || !legacy.is_dir() {
        return Ok(());
    }
    std::fs::rename(&legacy, &new).map_err(|e| format!("rename {} -> {}: {e}", legacy.display(), new.display()))?;
    log(&new, "ayar klasörü taşındı");
    Ok(())
}

/// `%LOCALAPPDATA%\DeepClean` → `%LOCALAPPDATA%\DiskavoData` (veritabanı yolları güncellenir). Başarısızlıkta geri alır.
pub fn migrate_local(base: &Path) -> Result<MigrationReport, String> {
    let legacy = base.join(LEGACY_LOCAL_NAME);
    let new = base.join(LOCAL_NAME);
    if new.exists() || !legacy.is_dir() {
        return Ok(MigrationReport::default());
    }

    // 1) Yedek (küçük dosyalar): taşımadan sonra yeni klasörde `migration-backup-*` olarak kalır.
    backup_small_files(&legacy);

    // 2) Klasörü taşı
    std::fs::rename(&legacy, &new).map_err(|e| format!("rename {} -> {}: {e}", legacy.display(), new.display()))?;

    // 3) Veritabanı: dosya adını değiştir ve içindeki yolları güncelle; hata olursa geri al
    let result = migrate_database(&legacy, &new);
    match result {
        Ok(report) => {
            log(&new, &format!("veri klasörü taşındı; güncellenen yol sayısı: {}", report.rewritten_paths));
            Ok(report)
        }
        Err(e) => {
            // Geri al: veritabanı adlarını ve klasörü eski haline getir
            for s in DB_SUFFIXES {
                let renamed = new.join(format!("{DB_FILE}{s}"));
                let original = new.join(format!("{LEGACY_DB_FILE}{s}"));
                if renamed.exists() && !original.exists() {
                    let _ = std::fs::rename(&renamed, &original);
                }
            }
            // Yedekteki özgün veritabanı en güvenli referanstır: taşıma sırasında bozulduysa onu geri koy
            restore_db_from_backup(&new);
            match std::fs::rename(&new, &legacy) {
                Ok(()) => Err(format!("veritabanı geçişi başarısız, geri alındı: {e}")),
                Err(e2) => Err(format!("veritabanı geçişi başarısız ({e}); klasör geri alınamadı ({e2}); veriler {} altında", new.display())),
            }
        }
    }
}

fn backup_small_files(dir: &Path) {
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let dest = dir.join(format!("migration-backup-{ts}"));
    if std::fs::create_dir_all(&dest).is_err() {
        return;
    }
    for name in [
        "deepclean.db", "deepclean.db-wal", "deepclean.db-shm", "gamemode_ledger.json", "organizer_history.json",
    ] {
        let src = dir.join(name);
        if src.is_file() {
            let _ = std::fs::copy(&src, dest.join(name));
        }
    }
}

fn restore_db_from_backup(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut backups: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir() && p.file_name().map(|n| n.to_string_lossy().starts_with("migration-backup-")).unwrap_or(false))
        .collect();
    backups.sort();
    let Some(latest) = backups.last() else { return };
    for s in DB_SUFFIXES {
        let name = format!("{LEGACY_DB_FILE}{s}");
        let src = latest.join(&name);
        if src.is_file() {
            let _ = std::fs::copy(&src, dir.join(&name));
        }
    }
}

fn migrate_database(legacy_dir: &Path, new_dir: &Path) -> Result<MigrationReport, String> {
    let old_db = new_dir.join(LEGACY_DB_FILE);
    if !old_db.is_file() {
        return Ok(MigrationReport::default()); // henüz hiç veritabanı oluşmamış
    }
    for s in DB_SUFFIXES {
        let from = new_dir.join(format!("{LEGACY_DB_FILE}{s}"));
        let to = new_dir.join(format!("{DB_FILE}{s}"));
        if from.is_file() {
            std::fs::rename(&from, &to).map_err(|e| format!("{} yeniden adlandırılamadı: {e}", from.display()))?;
        }
    }
    let rewritten = rewrite_db_paths(&new_dir.join(DB_FILE), legacy_dir, new_dir)?;
    Ok(MigrationReport { rewritten_paths: rewritten })
}

/// (tablo, sütun): veri klasörünü gösterebilecek mutlak yol sütunları.
const PATH_COLUMNS: [(&str, &str); 3] = [
    ("quarantine", "quarantine_path"),
    ("startup_items", "backup_path"),
    ("lifecycle_operations", "dest_path"),
];

fn norm(p: &str) -> String {
    p.replace('/', "\\").to_lowercase()
}

/// `old_prefix` ile başlayan yolları `new_prefix` ile değiştirir (büyük/küçük harf duyarsız, `\` sınırında).
pub fn replace_prefix(value: &str, old_prefix: &str, new_prefix: &str) -> Option<String> {
    let v = norm(value);
    let o = norm(old_prefix);
    let o = o.trim_end_matches('\\');
    if v == o || v.starts_with(&format!("{o}\\")) {
        // Orijinal değerin uzunluğu küçük harfe çevirmede değişebilir (ör. İ); bu yüzden sınırı karakter sayısıyla al
        let cut = old_prefix.trim_end_matches(['\\', '/']).chars().count();
        let rest: String = value.chars().skip(cut).collect();
        Some(format!("{}{}", new_prefix.trim_end_matches(['\\', '/']), rest))
    } else {
        None
    }
}

fn rewrite_db_paths(db: &Path, old_dir: &Path, new_dir: &Path) -> Result<usize, String> {
    let mut conn = rusqlite::Connection::open(db).map_err(|e| format!("veritabanı açılamadı: {e}"))?;
    conn.busy_timeout(std::time::Duration::from_secs(5)).ok();
    let old_prefix = old_dir.to_string_lossy().to_string();
    let new_prefix = new_dir.to_string_lossy().to_string();
    let tx = conn.transaction().map_err(|e| format!("işlem başlatılamadı: {e}"))?;
    let mut total = 0usize;
    for (table, col) in PATH_COLUMNS {
        // Tablo/sütun yoksa (eski sürüm şeması) atla
        let exists: i64 = tx
            .query_row(
                &format!("SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name = '{col}'"),
                [],
                |r| r.get(0),
            )
            .map_err(|e| format!("şema okunamadı: {e}"))?;
        if exists == 0 {
            continue;
        }
        let rows: Vec<(i64, String)> = {
            let mut stmt = tx.prepare(&format!("SELECT rowid, {col} FROM {table}")).map_err(|e| e.to_string())?;
            let it = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))).map_err(|e| e.to_string())?;
            it.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        for (rowid, value) in rows {
            if let Some(updated) = replace_prefix(&value, &old_prefix, &new_prefix) {
                tx.execute(&format!("UPDATE {table} SET {col} = ?1 WHERE rowid = ?2"), rusqlite::params![updated, rowid])
                    .map_err(|e| format!("{table}.{col} güncellenemedi: {e}"))?;
                total += 1;
            }
        }
        // Doğrulama: eski önek kalmamış olmalı
        let left = {
            let mut stmt = tx.prepare(&format!("SELECT {col} FROM {table}")).map_err(|e| e.to_string())?;
            let it = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
            let mut n = 0usize;
            for v in it.flatten() {
                if replace_prefix(&v, &old_prefix, &new_prefix).is_some() {
                    n += 1;
                }
            }
            n
        };
        if left != 0 {
            return Err(format!("{table}.{col}: {left} satırda eski yol kaldı"));
        }
    }
    tx.commit().map_err(|e| format!("işlem onaylanamadı: {e}"))?;
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn make_legacy(base: &Path) -> PathBuf {
        let legacy = base.join(LEGACY_LOCAL_NAME);
        std::fs::create_dir_all(legacy.join("Quarantine")).unwrap();
        std::fs::write(legacy.join("Quarantine").join("a.bin"), b"AAAA").unwrap();
        std::fs::write(legacy.join("gamemode_ledger.json"), b"{}").unwrap();
        let conn = Connection::open(legacy.join(LEGACY_DB_FILE)).unwrap();
        conn.execute_batch(
            "CREATE TABLE quarantine (id INTEGER PRIMARY KEY, original_path TEXT NOT NULL, quarantine_path TEXT NOT NULL);
             CREATE TABLE startup_items (item_key TEXT PRIMARY KEY, backup_path TEXT NOT NULL DEFAULT '');
             CREATE TABLE lifecycle_operations (id INTEGER PRIMARY KEY, dest_path TEXT NOT NULL);",
        )
        .unwrap();
        let q = legacy.join("Quarantine").join("a.bin").to_string_lossy().to_string();
        conn.execute("INSERT INTO quarantine (original_path, quarantine_path) VALUES ('C:\\Users\\x\\a.txt', ?1)", [&q]).unwrap();
        // başka bir klasöre işaret eden yol dokunulmadan kalmalı; büyük/küçük harf farkı olan yol da taşınmalı
        conn.execute("INSERT INTO quarantine (original_path, quarantine_path) VALUES ('C:\\x.txt', 'D:\\baska\\DeepClean\\q.bin')", []).unwrap();
        let upper = q.to_uppercase();
        conn.execute("INSERT INTO quarantine (original_path, quarantine_path) VALUES ('C:\\y.txt', ?1)", [&upper]).unwrap();
        conn.execute("INSERT INTO startup_items VALUES ('k', ?1)", [legacy.join("StartupBackup").join("k.reg").to_string_lossy().to_string()]).unwrap();
        conn.execute("INSERT INTO startup_items VALUES ('k2', '')", []).unwrap();
        conn.execute("INSERT INTO lifecycle_operations (dest_path) VALUES (?1)", [legacy.join("ColdStorage").join("20260101").to_string_lossy().to_string()]).unwrap();
        legacy
    }

    #[test]
    fn replace_prefix_is_boundary_and_case_aware() {
        assert_eq!(replace_prefix(r"C:\A\DeepClean\Q\x", r"C:\A\DeepClean", r"C:\A\DiskavoData").as_deref(), Some(r"C:\A\DiskavoData\Q\x"));
        assert_eq!(replace_prefix(r"c:\a\deepclean\q", r"C:\A\DeepClean", r"C:\A\DiskavoData").as_deref(), Some(r"C:\A\DiskavoData\q"));
        assert_eq!(replace_prefix(r"C:\A\DeepClean2\q", r"C:\A\DeepClean", r"C:\A\DiskavoData"), None);
        assert_eq!(replace_prefix(r"C:\A\DeepClean", r"C:\A\DeepClean", r"C:\A\DiskavoData").as_deref(), Some(r"C:\A\DiskavoData"));
        assert_eq!(replace_prefix("", r"C:\A", r"C:\B"), None);
    }

    #[test]
    fn migrates_directory_database_and_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let legacy = make_legacy(tmp.path());
        let report = migrate_local(tmp.path()).unwrap();
        let new = tmp.path().join(LOCAL_NAME);
        assert!(!legacy.exists(), "eski klasör kalmamalı");
        assert!(new.join("Quarantine").join("a.bin").is_file(), "karantina dosyası taşınmış olmalı");
        assert!(new.join("gamemode_ledger.json").is_file());
        assert!(new.join(DB_FILE).is_file() && !new.join(LEGACY_DB_FILE).exists());
        assert_eq!(report.rewritten_paths, 4, "karantina x2 + başlangıç yedeği + soğuk depolama");
        let conn = Connection::open(new.join(DB_FILE)).unwrap();
        let paths: Vec<String> = conn.prepare("SELECT quarantine_path FROM quarantine ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().flatten().collect();
        assert!(paths[0].to_lowercase().starts_with(&new.to_string_lossy().to_lowercase()));
        assert!(Path::new(&paths[0]).is_file(), "güncellenen yol gerçek dosyayı göstermeli: {}", paths[0]);
        assert_eq!(paths[1], "D:\\baska\\DeepClean\\q.bin", "başka klasördeki yola dokunulmamalı");
        assert!(paths[2].starts_with(&*new.to_string_lossy()), "büyük harfli yol da taşınmalı: {}", paths[2]);
        let empty: String = conn.query_row("SELECT backup_path FROM startup_items WHERE item_key = 'k2'", [], |r| r.get(0)).unwrap();
        assert_eq!(empty, "");
        // yedek duruyor ve özgün veritabanını içeriyor
        let backup = std::fs::read_dir(&new).unwrap().flatten().map(|e| e.path()).find(|p| p.file_name().unwrap().to_string_lossy().starts_with("migration-backup-")).expect("yedek klasörü");
        assert!(backup.join(LEGACY_DB_FILE).is_file());
        // ikinci çağrı hiçbir şey yapmaz
        assert_eq!(migrate_local(tmp.path()).unwrap(), MigrationReport::default());
    }

    #[test]
    fn rolls_back_when_database_is_unusable() {
        let tmp = tempfile::tempdir().unwrap();
        let legacy = tmp.path().join(LEGACY_LOCAL_NAME);
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("Marker.txt"), b"ok").unwrap();
        // bozuk veritabanı: SQLite dosyası değil
        std::fs::write(legacy.join(LEGACY_DB_FILE), b"bu bir sqlite dosyasi degil, bozuk veri bozuk veri bozuk veri").unwrap();
        let err = migrate_local(tmp.path()).unwrap_err();
        assert!(err.contains("geri alındı"), "{err}");
        assert!(legacy.join("Marker.txt").is_file(), "eski klasör geri gelmeli");
        assert!(legacy.join(LEGACY_DB_FILE).is_file() && !legacy.join(DB_FILE).exists());
        assert!(!tmp.path().join(LOCAL_NAME).exists(), "yeni klasör kalmamalı");
        // geri almadan sonra uygulama eski klasörü kullanır
        assert_eq!(resolve_local(tmp.path()), legacy);
    }

    #[test]
    fn works_without_database_and_without_legacy() {
        let tmp = tempfile::tempdir().unwrap();
        // eski klasör yok: hiçbir şey olmaz, yeni yol döner
        assert_eq!(resolve_local(tmp.path()), tmp.path().join(LOCAL_NAME));
        assert!(!tmp.path().join(LOCAL_NAME).exists());
        // eski klasör var ama veritabanı yok
        let legacy = tmp.path().join(LEGACY_LOCAL_NAME);
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("organizer_history.json"), b"[]").unwrap();
        assert_eq!(migrate_local(tmp.path()).unwrap(), MigrationReport::default());
        assert!(tmp.path().join(LOCAL_NAME).join("organizer_history.json").is_file());
    }

    #[test]
    fn roaming_folder_moves_and_never_overwrites() {
        let tmp = tempfile::tempdir().unwrap();
        let legacy = tmp.path().join(LEGACY_ROAMING_NAME);
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("vault.dat"), b"VAULT").unwrap();
        migrate_roaming(tmp.path()).unwrap();
        assert_eq!(std::fs::read(tmp.path().join(ROAMING_NAME).join("vault.dat")).unwrap(), b"VAULT");
        assert!(!legacy.exists());
        // hedef zaten varsa üzerine yazılmaz, eski klasör korunur
        let legacy2 = tmp.path().join(LEGACY_ROAMING_NAME);
        std::fs::create_dir_all(&legacy2).unwrap();
        std::fs::write(legacy2.join("x.txt"), b"x").unwrap();
        migrate_roaming(tmp.path()).unwrap();
        assert!(legacy2.join("x.txt").is_file());
        assert!(tmp.path().join(ROAMING_NAME).join("vault.dat").is_file());
    }
}
