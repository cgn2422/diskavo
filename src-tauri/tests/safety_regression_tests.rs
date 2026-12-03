//! Regresyon testleri: karantina güvenliği, kritik yol koruması ve temizlik adayları.

use std::fs;
use std::path::Path;
use std::sync::Arc;
use tempfile::tempdir;

use diskavo_lib::cleanup_policy::CleanupPolicy;
use diskavo_lib::database::DatabaseManager;
use diskavo_lib::filesystem_safety::FilesystemSafety;
use diskavo_lib::models::{CleanupCandidate, QuarantineRequest, RiskLevel};
use diskavo_lib::quarantine_manager::QuarantineManager;
use diskavo_lib::report_engine::ReportEngine;

#[test]
fn cleanup_and_quarantine_csv_export_with_rows() {
    // Regresyon: başlık satırı ile veri satırlarının sütun sayısı farklı olduğu için
    // csv yazıcısı "found record with N fields" hatası veriyordu.
    let tmp = tempdir().unwrap();
    let candidate = CleanupCandidate {
        id: "user_temp".into(),
        name: "Geçici Dosyalar".into(),
        path: r"C:\Temp".into(),
        size: 1024,
        risk_level: RiskLevel::Low,
        category: "Geçici".into(),
        description: "açıklama".into(),
        potential_impact: "etki".into(),
        is_selected_by_default: true,
    };
    let csv_path = tmp.path().join("cleanup.csv");
    ReportEngine::export_cleanup_csv(&csv_path, &[candidate]).unwrap();
    assert!(fs::read_to_string(&csv_path).unwrap().contains("Geçici Dosyalar"));

    let (_db, manager) = new_manager(tmp.path());
    let f = tmp.path().join("kayit.bin");
    fs::write(&f, b"veri").unwrap();
    assert!(manager.quarantine_files(&[f.to_string_lossy().to_string()]).success);
    let q_csv = tmp.path().join("quarantine.csv");
    ReportEngine::export_quarantine_csv(&q_csv, &manager.get_records().unwrap()).unwrap();
    assert!(fs::read_to_string(&q_csv).unwrap().contains("Karantinada"));
}

fn new_manager(tmp: &Path) -> (Arc<DatabaseManager>, QuarantineManager) {
    let db = Arc::new(DatabaseManager::new(tmp.join("reg.db")).unwrap());
    let manager = QuarantineManager::new(db.clone(), Some(tmp.join("vault")));
    (db, manager)
}

#[test]
fn same_name_files_do_not_overwrite_each_other_in_quarantine() {
    let tmp = tempdir().unwrap();
    let (_db, manager) = new_manager(tmp.path());

    let mut paths = Vec::new();
    for i in 0..20 {
        let dir = tmp.path().join(format!("klasor_{}", i));
        fs::create_dir_all(&dir).unwrap();
        let f = dir.join("foto.jpg");
        fs::write(&f, format!("icerik-{}", i)).unwrap();
        paths.push(f.to_string_lossy().to_string());
    }

    let res = manager.quarantine_files(&paths);
    assert!(res.success, "{:?}", res.errors);
    assert_eq!(res.affected_count, 20);
    assert_eq!(res.freed_bytes, 0, "karantina alan açmaz, yalnızca taşır");

    let records = manager.get_records().unwrap();
    let mut q_paths: Vec<_> = records.iter().map(|r| r.quarantine_path.clone()).collect();
    q_paths.sort();
    q_paths.dedup();
    assert_eq!(q_paths.len(), 20, "her dosya benzersiz bir karantina adı almalı");

    for rec in &records {
        manager.restore_file(rec.id).unwrap();
    }
    for i in 0..20 {
        let f = tmp.path().join(format!("klasor_{}", i)).join("foto.jpg");
        assert_eq!(fs::read_to_string(f).unwrap(), format!("icerik-{}", i));
    }
}

#[test]
fn quarantine_rejects_file_changed_since_scan() {
    let tmp = tempdir().unwrap();
    let (_db, manager) = new_manager(tmp.path());

    let f = tmp.path().join("rapor.txt");
    fs::write(&f, b"ilk").unwrap();
    let req = QuarantineRequest {
        path: f.to_string_lossy().to_string(),
        expected_size: Some(3),
        expected_modified: Some(1), // taramadaki mtime farklı
    };
    let res = manager.quarantine_items(&[req]);
    assert!(!res.success);
    assert_eq!(res.affected_count, 0);
    assert!(f.exists(), "değişmiş dosya yerinde kalmalı");
}

#[test]
fn quarantine_refuses_own_vault_and_directories() {
    let tmp = tempdir().unwrap();
    let (_db, manager) = new_manager(tmp.path());

    let inside_vault = manager.get_quarantine_dir().join("sakli.bin");
    fs::write(&inside_vault, b"x").unwrap();
    let dir = tmp.path().join("bir_klasor");
    fs::create_dir_all(&dir).unwrap();

    let res = manager.quarantine_files(&[
        inside_vault.to_string_lossy().to_string(),
        dir.to_string_lossy().to_string(),
    ]);
    assert_eq!(res.affected_count, 0);
    assert_eq!(res.errors.len(), 2);
    assert!(inside_vault.exists() && dir.exists());
}

#[test]
fn restore_detects_tampered_quarantine_file() {
    let tmp = tempdir().unwrap();
    let (_db, manager) = new_manager(tmp.path());

    let f = tmp.path().join("belge.pdf");
    fs::write(&f, b"orijinal").unwrap();
    assert!(manager.quarantine_files(&[f.to_string_lossy().to_string()]).success);

    let rec = manager.get_records().unwrap().remove(0);
    fs::write(&rec.quarantine_path, b"bozulmus").unwrap();

    let err = manager.restore_file(rec.id).unwrap_err();
    assert!(err.contains("INTEGRITY") || err.contains("BÜTÜNLÜK"), "{}", err);
    assert!(!f.exists(), "bozuk dosya geri yüklenmemeli");
}

#[test]
fn permanent_delete_requires_quarantined_status() {
    let tmp = tempdir().unwrap();
    let (_db, manager) = new_manager(tmp.path());

    let f = tmp.path().join("gecici.tmp");
    fs::write(&f, b"veri").unwrap();
    assert!(manager.quarantine_files(&[f.to_string_lossy().to_string()]).success);
    let rec = manager.get_records().unwrap().remove(0);

    manager.restore_file(rec.id).unwrap();
    assert!(manager.delete_permanently(rec.id).is_err());
    assert!(f.exists(), "geri yüklenen dosya etkilenmemeli");
}

#[test]
fn permanent_delete_reports_freed_bytes() {
    let tmp = tempdir().unwrap();
    let (_db, manager) = new_manager(tmp.path());

    let f = tmp.path().join("buyuk.bin");
    fs::write(&f, vec![7u8; 4096]).unwrap();
    assert!(manager.quarantine_files(&[f.to_string_lossy().to_string()]).success);
    let rec = manager.get_records().unwrap().remove(0);
    assert_eq!(manager.delete_permanently(rec.id).unwrap(), 4096);
}

#[test]
fn critical_paths_are_root_anchored_and_cover_new_locations() {
    let crit = |p: &str| FilesystemSafety::is_critical_system_path(Path::new(p));

    // Yeni korunan konumlar
    assert!(crit(r"C:\ProgramData\App\x.dat"));
    assert!(crit(r"C:\$Recycle.Bin\S-1\a.txt"));
    assert!(crit(r"\\?\C:\Windows\notepad.exe"));
    assert!(crit(r"D:\Eski\Windows\System32\x.dll"));
    assert!(crit(r"C:\Users\pc\NTUSER.DAT"));
    assert!(crit(r"C:\Users\pc\ntuser.dat.LOG1"));
    assert!(crit(r"C:\Users\pc\AppData\Roaming\Microsoft\Protect\S-1\key"));

    // Aşırı geniş eşleşmeler artık kullanıcı klasörlerini engellemiyor
    assert!(!crit(r"D:\Projeler\boot\main.rs"));
    assert!(!crit(r"E:\Yedek\Recovery\foto.jpg"));
    assert!(!crit(r"D:\Kurulum\efi"));
    assert!(!crit(r"D:\windowsbackup\a.zip"));
}

#[cfg(windows)]
#[test]
fn short_8_3_name_cannot_bypass_program_files_guard() {
    // 8.3 adları açıksa C:\PROGRA~1 -> C:\Program Files olarak çözülür.
    let short = Path::new(r"C:\PROGRA~1");
    if short.exists() {
        assert!(FilesystemSafety::is_critical_system_path(short));
    }
}

#[test]
fn foreign_user_profile_detection() {
    let own = Path::new(r"C:\Users\pc");
    let foreign = |p: &str| FilesystemSafety::is_foreign_user_profile_path_for(Path::new(p), own);

    assert!(foreign(r"C:\Users\Baska\Belgeler\a.txt"));
    assert!(!foreign(r"C:\Users\pc\Downloads\a.zip"));
    assert!(!foreign(r"C:\Users\Public\a.txt"));
    assert!(!foreign(r"D:\Users\Baska\a.txt"));
    // "pc2" profili, "pc" ile önek benzerliği yüzünden izinli sayılmamalı
    assert!(foreign(r"C:\Users\pc2\a.txt"));
}

#[test]
fn cleanup_candidates_collect_files_not_folders() {
    let summary = CleanupPolicy::evaluate_system();
    for c in &summary.candidates {
        let files = CleanupPolicy::collect_candidate_files(&c.id).unwrap();
        for req in files.iter().take(200) {
            let p = Path::new(&req.path);
            assert!(!p.is_dir(), "aday klasör değil dosya döndürmeli: {}", req.path);
            assert!(req.expected_size.is_some() && req.expected_modified.is_some());
            assert!(p.starts_with(&c.path), "{} adayın klasörü dışında", req.path);
        }
    }
}
