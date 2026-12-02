use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use sha2::{Digest, Sha256};
use serde::{Deserialize, Serialize};

use crate::filesystem_safety::FilesystemSafety;


#[derive(Debug, Clone, Serialize, Deserialize)]
struct FileManifestEntry {
    source: String,
    dest: Option<String>,
    size: u64,
    sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UndoInfo {
    pub entries: Vec<UndoEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UndoEntry {
    pub from: String,
    pub to: String,
    pub sha256: String,
    pub size: u64,
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| crate::i18n::t(&format!("Açılamadı: {} ({})", path.display(), e), &format!("Could not open: {} ({})", path.display(), e)))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| crate::i18n::t(&format!("Okunamadı: {} ({})", path.display(), e), &format!("Could not read: {} ({})", path.display(), e)))?;
        if n == 0 { break; }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn collect_files(paths: &[String]) -> Result<Vec<PathBuf>, String> {
    let mut out = Vec::new();
    for p in paths {
        let path = Path::new(p);
        if !path.exists() { return Err(crate::i18n::t(&format!("Bulunamadı: {}", p), &format!("Not found: {}", p))); }
        if FilesystemSafety::is_critical_system_path(path) { return Err(crate::i18n::t(&format!("Kritik sistem yolu engellendi: {}", p), &format!("The critical system path is blocked: {}", p))); }
        if path.is_file() {
            out.push(path.to_path_buf());
        } else if path.is_dir() {
            for e in walkdir::WalkDir::new(path).follow_links(false).into_iter().filter_map(|e| e.ok()) {
                if e.file_type().is_file() && !FilesystemSafety::is_symlink_or_reparse_point(e.path()) {
                    if FilesystemSafety::is_critical_system_path(e.path()) { continue; }
                    out.push(e.path().to_path_buf());
                }
            }
        }
    }
    out.sort();
    out.dedup();
    Ok(out)
}

fn copy_verify(src: &Path, dst: &Path) -> Result<(u64, String), String> {
    if let Some(parent) = dst.parent() { fs::create_dir_all(parent).map_err(|e| crate::i18n::t(&format!("Klasör oluşturulamadı: {} ({})", parent.display(), e), &format!("Could not create the folder: {} ({})", parent.display(), e)))?; }
    if dst.exists() { return Err(crate::i18n::t(&format!("Hedef zaten var, üzerine yazılmadı: {}", dst.display()), &format!("Target already exists; it was not overwritten: {}", dst.display()))); }
    let size = fs::copy(src, dst).map_err(|e| crate::i18n::t(&format!("Kopyalama başarısız: {} -> {} ({})", src.display(), dst.display(), e), &format!("Copy failed: {} -> {} ({})", src.display(), dst.display(), e)))?;
    let hsrc = sha256_file(src)?;
    let hdst = sha256_file(dst)?;
    if hsrc != hdst {
        let _ = fs::remove_file(dst);
        return Err(crate::i18n::t(&format!("Bütünlük doğrulaması başarısız: {}", src.display()), &format!("Integrity check failed: {}", src.display())));
    }
    Ok((size, hsrc))
}

pub fn archive_files(sources: &[String], dest_zip: &str) -> Result<(usize, u64, String, String), String> {
    let files = collect_files(sources)?;
    if files.is_empty() { return Err(crate::i18n::t("Arşivlenecek dosya bulunamadı.", "No files found to archive.")); }
    let dest = Path::new(dest_zip);
    if dest.exists() { return Err(crate::i18n::t("Hedef arşiv zaten var.", "The target archive already exists.")); }
    if let Some(parent) = dest.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    let f = File::create(dest).map_err(|e| crate::i18n::t(&format!("Arşiv oluşturulamadı: {}", e), &format!("Could not create the archive: {}", e)))?;
    let mut zip = zip::ZipWriter::new(f);
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut manifest: Vec<FileManifestEntry> = Vec::new();
    let mut total = 0u64;
    for path in &files {
        let meta = fs::metadata(path).map_err(|e| e.to_string())?;
        let hash = sha256_file(path)?;
        let name = path.to_string_lossy().replace(':', "").replace('\\', "/");
        zip.start_file(name.clone(), options).map_err(|e| e.to_string())?;
        let mut srcf = File::open(path).map_err(|e| e.to_string())?;
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = srcf.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 { break; }
            zip.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        }
        manifest.push(FileManifestEntry { source: path.to_string_lossy().to_string(), dest: Some(name), size: meta.len(), sha256: hash });
        total += meta.len();
    }
    zip.finish().map_err(|e| e.to_string())?;
    let mjson = serde_json::to_string(&manifest).map_err(|e| e.to_string())?;
    let undo = serde_json::to_string(&UndoInfo { entries: vec![] }).map_err(|e| e.to_string())?; // archive keeps sources; undo = delete archive
    Ok((manifest.len(), total, mjson, undo))
}

pub fn move_verified(sources: &[String], dest_dir: &str) -> Result<(usize, u64, String, String, String), String> {
    let files = collect_files(sources)?;
    if files.is_empty() { return Err(crate::i18n::t("Taşınacak dosya bulunamadı.", "No files found to move.")); }
    let base = Path::new(dest_dir);
    fs::create_dir_all(base).map_err(|e| crate::i18n::t(&format!("Hedef klasör oluşturulamadı: {}", e), &format!("Could not create the destination folder: {}", e)))?;
    let mut manifest: Vec<FileManifestEntry> = Vec::new();
    let mut undo_entries: Vec<UndoEntry> = Vec::new();
    let mut total = 0u64;
    for src in &files {
        let file_name = src.file_name().ok_or_else(|| crate::i18n::t("Dosya adı alınamadı", "Could not get the file name"))?;
        let mut dst = base.join(file_name);
        // avoid collisions
        if dst.exists() {
            let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "file".into());
            let ext = src.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
            for i in 1..10000u32 {
                let cand = base.join(format!("{}_{}{}", stem, i, ext));
                if !cand.exists() { dst = cand; break; }
            }
        }
        if dst.exists() { return Err(crate::i18n::t(&format!("Hedef çakışması çözülemedi: {}", dst.display()), &format!("Could not resolve target conflict: {}", dst.display()))); }
        let (size, hash) = copy_verify(src, &dst)?;
        fs::remove_file(src).map_err(|e| {
            // best effort: keep copied file, report
            crate::i18n::t(&format!("Kaynak silinemedi (kopya doğrulandı, hedefte kaldı): {} ({})", src.display(), e), &format!("Could not delete the source (verified copy kept at destination): {} ({})", src.display(), e))
        })?;
        manifest.push(FileManifestEntry { source: src.to_string_lossy().to_string(), dest: Some(dst.to_string_lossy().to_string()), size, sha256: hash.clone() });
        undo_entries.push(UndoEntry { from: dst.to_string_lossy().to_string(), to: src.to_string_lossy().to_string(), sha256: hash, size });
        total += size;
    }
    let mjson = serde_json::to_string(&manifest).map_err(|e| e.to_string())?;
    let ujson = serde_json::to_string(&UndoInfo { entries: undo_entries }).map_err(|e| e.to_string())?;
    Ok((manifest.len(), total, mjson, ujson, base.to_string_lossy().to_string()))
}

pub fn undo_operation(op_type: &str, dest_path: &str, undo_json: &str) -> Result<String, String> {
    match op_type {
        "archive" => {
            let p = Path::new(dest_path);
            if p.exists() { fs::remove_file(p).map_err(|e| crate::i18n::t(&format!("Arşiv silinemedi: {}", e), &format!("Could not delete the archive: {}", e)))?; Ok(crate::i18n::t("Arşiv kaldırıldı (kaynak dosyalar zaten korunuyordu).", "Archive removed (source files were already preserved).")) }
            else { Ok(crate::i18n::t("Arşiv dosyası zaten yok; işlem geri alınmış sayıldı.", "Archive does not exist; the operation counts as undone.")) }
        }
        "move" | "freeze" => {
            let info: UndoInfo = serde_json::from_str(undo_json).map_err(|e| crate::i18n::t(&format!("Geri alma bilgisi okunamadı: {}", e), &format!("Could not read undo info: {}", e)))?;
            if info.entries.is_empty() { return Err(crate::i18n::t("Geri alınacak kayıt yok.", "No records to undo.")); }
            let mut restored = 0usize;
            for e in &info.entries {
                let from = Path::new(&e.from);
                let to = Path::new(&e.to);
                if !from.exists() { return Err(crate::i18n::t(&format!("Geri alınacak dosya bulunamadı: {}", e.from), &format!("Could not find the file to restore: {}", e.from))); }
                if let Some(parent) = to.parent() { fs::create_dir_all(parent).map_err(|err| err.to_string())?; }
                if to.exists() { return Err(crate::i18n::t(&format!("Orijinal konumda dosya var, üzerine yazılmadı: {}", e.to), &format!("A file exists at the original location; it was not overwritten: {}", e.to))); }
                let h = sha256_file(from)?;
                if h != e.sha256 { return Err(crate::i18n::t(&format!("Bütünlük doğrulaması başarısız (geri alma durduruldu): {}", e.from), &format!("Integrity check failed (undo stopped): {}", e.from))); }
                fs::rename(from, to).or_else(|_| {
                    // cross-volume fallback
                    let (sz, hh) = copy_verify(from, to).map_err(|err| err)?;
                    if sz != e.size || hh != e.sha256 { return Err(crate::i18n::t("Kopya doğrulaması başarısız", "Copy verification failed")); }
                    fs::remove_file(from).map_err(|err| err.to_string())?;
                    Ok::<(), String>(())
                }).map_err(|err| crate::i18n::t(&format!("Geri taşıma başarısız: {} ({})", e.from, err), &format!("Undo move failed: {} ({})", e.from, err)))?;
                restored += 1;
            }
            Ok(crate::i18n::t(&format!("{} öğe orijinal konumuna geri alındı.", restored), &format!("{} item(s) restored to their original location.", restored)))
        }
        _ => Err(crate::i18n::t("Bilinmeyen işlem türü.", "Unknown operation type."))
    }
}
