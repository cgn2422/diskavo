use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tempfile::tempdir;

use diskavo_lib::cleanup_policy::CleanupPolicy;
use diskavo_lib::database::DatabaseManager;
use diskavo_lib::duplicate_detector::DuplicateDetector;
use diskavo_lib::filesystem_safety::FilesystemSafety;
use diskavo_lib::models::{FileCategory, FileInfo, FolderInfo, QuarantineStatus};
use diskavo_lib::quarantine_manager::QuarantineManager;
use diskavo_lib::report_engine::ReportEngine;
use diskavo_lib::scanner::Scanner;

#[test]
fn test_critical_system_paths_are_blocked() {
    // Windows directory
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\Windows")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\Windows\\System32")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("c:/windows/system32/kernel32.dll")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\Windows\\SysWOW64")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\Windows\\WinSxS")));

    // Program Files
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\Program Files")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\Program Files (x86)")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("D:\\Program Files\\app")));

    // Root drive deletion attempts
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("d:/")));

    // Critical system files
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\pagefile.sys")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\swapfile.sys")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\hiberfil.sys")));
    assert!(FilesystemSafety::is_critical_system_path(Path::new("C:\\bootmgr")));

    // Safe user folder should NOT be blocked
    assert!(!FilesystemSafety::is_critical_system_path(Path::new("C:\\Users\\User\\Documents")));
    assert!(!FilesystemSafety::is_critical_system_path(Path::new("D:\\Projeler\\Test")));
}

#[test]
fn test_scanner_with_unicode_and_turkish_names() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();

    // Create directories with Turkish and Unicode characters
    let tr_dir = root.join("İndirilenler_Şafak_Örnek");
    fs::create_dir_all(&tr_dir).unwrap();

    let file_tr = tr_dir.join("çalışma_özeti_ığüşöç.txt");
    {
        let mut f = File::create(&file_tr).unwrap();
        f.write_all("Türkçe karakterli test içeriği: ığüşöç İĞÜŞÖÇ".as_bytes()).unwrap();
    }

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let scanner = Scanner::new(cancel_flag);

    let result = scanner.scan_path(root, |_| {});

    assert_eq!(result.total_files, 1);
    assert!(result.total_bytes > 0);
    assert_eq!(result.top_files.len(), 1);
    assert_eq!(result.top_files[0].name, "çalışma_özeti_ığüşöç.txt");
    assert_eq!(result.top_files[0].extension, "txt");
    assert_eq!(result.errors.len(), 0);
}

#[test]
fn test_scanner_empty_folder_and_non_existent_path() {
    let tmp = tempdir().unwrap();
    let empty_dir = tmp.path().join("bos_klasor");
    fs::create_dir_all(&empty_dir).unwrap();

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let scanner = Scanner::new(cancel_flag);

    // Empty folder
    let empty_result = scanner.scan_path(&empty_dir, |_| {});
    assert_eq!(empty_result.total_files, 0);
    assert_eq!(empty_result.total_bytes, 0);

    // Non-existent path
    let non_existent = tmp.path().join("olmayan_dizin_xyz_123");
    let missing_result = scanner.scan_path(&non_existent, |_| {});
    assert_eq!(missing_result.total_files, 0);
    assert_eq!(missing_result.errors.len(), 1);
    assert!(
        missing_result.errors[0].contains("does not exist")
            || missing_result.errors[0].contains("mevcut değil"),
        "unexpected error: {}",
        missing_result.errors[0]
    );
}

#[test]
fn test_scanner_aggregates_folders_and_ranks_largest_files() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let dir_a = root.join("a");
    let dir_b = dir_a.join("b");
    let dir_c = root.join("c");
    fs::create_dir_all(&dir_b).unwrap();
    fs::create_dir_all(&dir_c).unwrap();

    fs::write(dir_a.join("doc.txt"), vec![b'x'; 1000]).unwrap();
    fs::write(dir_b.join("video.mp4"), vec![b'x'; 3000]).unwrap();
    fs::write(dir_c.join("archive.zip"), vec![b'x'; 2000]).unwrap();

    let scanner = Scanner::new(Arc::new(AtomicBool::new(false)));
    let result = scanner.scan_path(root, |_| {});

    assert_eq!(result.total_files, 3);
    assert_eq!(result.total_bytes, 6000);

    let sizes: Vec<u64> = result.top_files.iter().map(|f| f.size).collect();
    assert_eq!(sizes, vec![3000, 2000, 1000]);
    assert_eq!(result.top_files[0].category, FileCategory::Video);
    assert_eq!(result.top_files[0].extension, "mp4");

    let folder = |p: &Path| {
        result
            .top_folders
            .iter()
            .find(|f| Path::new(&f.path) == p)
            .cloned()
    };

    let root_folder = folder(root).unwrap();
    assert_eq!(root_folder.size, 6000);
    assert_eq!(root_folder.file_count, 3);
    assert_eq!(root_folder.dir_count, 2);

    let a_folder = folder(&dir_a).unwrap();
    assert_eq!(a_folder.size, 4000);
    assert_eq!(a_folder.file_count, 2);
    assert_eq!(a_folder.dir_count, 1);

    let b_folder = folder(&dir_b).unwrap();
    assert_eq!(b_folder.size, 3000);
    assert_eq!(b_folder.file_count, 1);

    let category = |c: FileCategory| {
        result
            .category_stats
            .iter()
            .find(|s| s.category == c)
            .map(|s| (s.count, s.total_size))
    };
    assert_eq!(category(FileCategory::Video), Some((1, 3000)));
    assert_eq!(category(FileCategory::Archive), Some((1, 2000)));
    assert_eq!(category(FileCategory::Document), Some((1, 1000)));

    let extension = |e: &str| {
        result
            .extension_stats
            .iter()
            .find(|s| s.extension == e)
            .map(|s| (s.count, s.total_size))
    };
    assert_eq!(extension(".mp4"), Some((1, 3000)));
    assert_eq!(extension(".zip"), Some((1, 2000)));
    assert_eq!(extension(".txt"), Some((1, 1000)));
}

#[test]
fn test_duplicate_detection_same_content_different_name_and_vice_versa() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();

    let content_alpha = b"AYNI_ICERIK_1234567890_DEEP_CLEAN_TEST_DATA";
    let content_beta = b"FARKLI_ICERIK_9876543210_DEEP_CLEAN_TEST_DATA";

    // 1. Same content, DIFFERENT names (Should be detected as DUPLICATE)
    let file1 = root.join("kopya_1.dat");
    let file2 = root.join("kopya_farkli_isim.dat");
    fs::write(&file1, content_alpha).unwrap();
    fs::write(&file2, content_alpha).unwrap();

    // 2. Different content, SAME name in different directories (Should NOT be duplicate)
    let sub = root.join("alt_dizin");
    fs::create_dir_all(&sub).unwrap();
    let file3 = sub.join("kopya_1.dat");
    fs::write(&file3, content_beta).unwrap();

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let detector = DuplicateDetector::new(cancel_flag);

    let result = detector.find_duplicates(root, 1, |_| {});

    assert_eq!(result.total_duplicate_groups, 1);
    assert_eq!(result.total_duplicate_files, 2);
    let group = &result.groups[0];
    assert_eq!(group.size, content_alpha.len() as u64);
    assert_eq!(group.wasted_bytes, content_alpha.len() as u64);
    assert_eq!(group.files.len(), 2);

    let paths: Vec<String> = group.files.iter().map(|f| f.name.clone()).collect();
    assert!(paths.contains(&"kopya_1.dat".to_string()));
    assert!(paths.contains(&"kopya_farkli_isim.dat".to_string()));
}

#[test]
fn test_scan_cancellation() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();

    // Create 50 files
    for i in 0..50 {
        let f = root.join(format!("test_file_{}.txt", i));
        fs::write(&f, format!("Data {}", i)).unwrap();
    }

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let cancel_flag_clone = cancel_flag.clone();
    let scanner = Scanner::new(cancel_flag);

    // Cancel after 10 files
    let result = scanner.scan_path(root, move |prog| {
        if prog.scanned_files >= 10 {
            cancel_flag_clone.store(true, Ordering::SeqCst);
        }
    });

    assert!(result.total_files < 50);
}

#[test]
fn test_quarantine_restore_and_conflict_handling() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("test.db");
    let q_dir = tmp.path().join("quarantine_vault");

    let db = Arc::new(DatabaseManager::new(db_path).unwrap());
    let manager = QuarantineManager::new(db.clone(), Some(q_dir));

    // Create test file to quarantine
    let orig_file = tmp.path().join("belge.docx");
    fs::write(&orig_file, b"Gizli belge verisi").unwrap();

    let paths = vec![orig_file.to_string_lossy().to_string()];

    // 1. Quarantine the file
    let op_res = manager.quarantine_files(&paths);
    assert!(op_res.success);
    assert_eq!(op_res.affected_count, 1);
    assert!(!orig_file.exists()); // Original moved!

    let records = manager.get_records().unwrap();
    assert_eq!(records.len(), 1);
    let rec = &records[0];
    assert_eq!(rec.status, QuarantineStatus::Quarantined);
    assert_eq!(rec.original_path, orig_file.to_string_lossy().to_string());
    assert!(Path::new(&rec.quarantine_path).exists());

    // 2. Conflict test: User created another file at the original location
    fs::write(&orig_file, b"Yeni baska bir dosya olusturuldu").unwrap();
    let conflict_res = manager.restore_file(rec.id);
    assert!(conflict_res.is_err());
    let conflict_err = conflict_res.unwrap_err();
    assert!(
        conflict_err.contains("TARGET CONFLICT") || conflict_err.contains("HEDEF ÇAKIŞMASI"),
        "unexpected conflict error: {}",
        conflict_err
    );

    // 3. Remove conflict file and restore cleanly
    fs::remove_file(&orig_file).unwrap();
    let restore_res = manager.restore_file(rec.id);
    assert!(restore_res.is_ok());
    assert!(orig_file.exists());
    assert_eq!(fs::read(&orig_file).unwrap(), b"Gizli belge verisi");

    let updated_rec = db.get_quarantine_record_by_id(rec.id).unwrap().unwrap();
    assert_eq!(updated_rec.status, QuarantineStatus::Restored);
}

#[test]
fn test_file_modified_since_scan_protection() {
    let tmp = tempdir().unwrap();
    let file_path = tmp.path().join("degisen_dosya.bin");
    fs::write(&file_path, b"Ilk veri").unwrap();

    let initial_size = 8;
    // Expected size matches
    assert!(FilesystemSafety::verify_file_for_action(&file_path, Some(initial_size), None).is_ok());

    // File content changed -> size mismatch
    fs::write(&file_path, b"Degistirilen cok daha uzun veri").unwrap();
    let res = FilesystemSafety::verify_file_for_action(&file_path, Some(initial_size), None);
    assert!(res.is_err());
    let size_err = res.unwrap_err();
    assert!(
        size_err.contains("size changed")
            || size_err.contains("changed since")
            || size_err.contains("boyutu taramadan sonra değişmiş"),
        "unexpected size mismatch error: {}",
        size_err
    );
}

#[test]
fn test_reports_generation_csv_and_json() {
    let tmp = tempdir().unwrap();
    let csv_file = tmp.path().join("rapor.csv");
    let json_file = tmp.path().join("rapor.json");

    let files = vec![FileInfo {
        path: "C:\\test\\video.mp4".to_string(),
        name: "video.mp4".to_string(),
        extension: "mp4".to_string(),
        size: 1024 * 1024 * 50,
        modified_timestamp: 1700000000,
        category: diskavo_lib::models::FileCategory::Video,
        is_readonly: false,
    }];

    let folders = vec![FolderInfo {
        path: "C:\\test".to_string(),
        name: "test".to_string(),
        size: 1024 * 1024 * 50,
        file_count: 1,
        dir_count: 0,
        modified_timestamp: 1700000000,
    }];

    // CSV Export
    ReportEngine::export_files_csv(&csv_file, "C:\\test", &files, &folders).unwrap();
    assert!(csv_file.exists());
    let csv_content = fs::read_to_string(&csv_file).unwrap();
    assert!(
        csv_content.contains("DISKAVO REPORT") || csv_content.contains("DISKAVO RAPORU"),
        "unexpected CSV header"
    );
    assert!(csv_content.contains("video.mp4"));
    assert!(csv_content.contains("Video"));

    // JSON Export
    ReportEngine::export_json(&json_file, "Test Raporu", &files).unwrap();
    assert!(json_file.exists());
    let json_content = fs::read_to_string(&json_file).unwrap();
    assert!(
        json_content.contains("DISKAVO REPORT") || json_content.contains("DISKAVO RAPORU"),
        "unexpected JSON header"
    );
    assert!(json_content.contains("video.mp4"));
}


#[test]
fn test_cleanup_policy_safe_discovery() {
    let summary = CleanupPolicy::evaluate_system();
    
    // Assert all candidates comply with safety rules
    for candidate in &summary.candidates {
        let p = Path::new(&candidate.path);
        // Candidate must NEVER be a critical system path
        assert!(
            !FilesystemSafety::is_critical_system_path(p),
            "CRITICAL VIOLATION: Cleanup recommended a critical path: {}",
            candidate.path
        );
        // High risk items must NOT be selected by default
        if candidate.risk_level == diskavo_lib::models::RiskLevel::High {
            assert!(
                !candidate.is_selected_by_default,
                "High risk item {} must not be selected by default",
                candidate.name
            );
        }
    }
}

#[test]
fn test_duplicate_detector_large_file_streaming() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();

    // Create two 2MB identical files
    let chunk = vec![0xABu8; 1024 * 1024]; // 1MB
    let f1 = root.join("stream1.bin");
    let f2 = root.join("stream2.bin");

    {
        let mut file1 = File::create(&f1).unwrap();
        file1.write_all(&chunk).unwrap();
        file1.write_all(&chunk).unwrap(); // 2MB total
    }
    {
        let mut file2 = File::create(&f2).unwrap();
        file2.write_all(&chunk).unwrap();
        file2.write_all(&chunk).unwrap(); // 2MB total
    }

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let detector = DuplicateDetector::new(cancel_flag);

    let res = detector.find_duplicates(root, 1024 * 1024, |_| {});

    assert_eq!(res.total_duplicate_groups, 1);
    assert_eq!(res.groups[0].size, 2 * 1024 * 1024);
    assert_eq!(res.groups[0].files.len(), 2);
}

#[cfg(windows)]
#[test]
fn test_backup_enumeration_matches_std_and_preserves_unicode() {
    use diskavo_lib::win_backup;

    let tmp = tempdir().unwrap();
    let root = tmp.path();
    fs::write(root.join("sade.txt"), b"hello").unwrap();
    fs::write(root.join("Türkçe_Şafak.txt"), vec![0u8; 1234]).unwrap();
    let sub = root.join("alt");
    fs::create_dir_all(&sub).unwrap();
    fs::write(sub.join("buyuk.bin"), vec![0u8; 4096]).unwrap();

    let mut backup: Vec<_> = win_backup::read_dir_backup(root)
        .unwrap()
        .into_iter()
        .map(|e| {
            (
                e.name.to_string_lossy().to_string(),
                e.is_dir,
                e.size,
                e.is_reparse,
            )
        })
        .collect();
    backup.sort();

    let mut std_entries: Vec<_> = fs::read_dir(root)
        .unwrap()
        .map(|e| {
            let e = e.unwrap();
            let m = e.metadata().unwrap();
            (
                e.file_name().to_string_lossy().to_string(),
                m.is_dir(),
                if m.is_file() { m.len() } else { 0 },
                false,
            )
        })
        .collect();
    std_entries.sort();

    assert_eq!(backup, std_entries);
    assert!(backup
        .iter()
        .any(|(n, _, size, _)| n == "Türkçe_Şafak.txt" && *size == 1234));
}

#[cfg(windows)]
#[test]
fn test_backup_enumeration_supports_long_paths_and_marks_reparse_points() {
    use diskavo_lib::win_backup;

    let tmp = tempdir().unwrap();
    let mut deep = tmp.path().to_path_buf();
    for i in 0..4 {
        deep.push(format!("{}_{}", "l".repeat(80), i));
    }
    fs::create_dir_all(&deep).unwrap();
    fs::write(deep.join("derin.txt"), b"x").unwrap();
    assert!(deep.to_string_lossy().len() > 260);

    let entries = win_backup::read_dir_backup(&deep).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].name.to_string_lossy(), "derin.txt");

    let target = tmp.path().join("hedef");
    fs::create_dir_all(&target).unwrap();
    let link = tmp.path().join("bag");
    let status = std::process::Command::new("cmd")
        .args([
            "/C",
            "mklink",
            "/J",
            &link.to_string_lossy().to_string(),
            &target.to_string_lossy().to_string(),
        ])
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if status {
        let entries = win_backup::read_dir_backup(tmp.path()).unwrap();
        let junction = entries
            .iter()
            .find(|e| e.name.to_string_lossy() == "bag")
            .unwrap();
        assert!(junction.is_dir);
        assert!(junction.is_reparse);
    } else {
        eprintln!("mklink /J kullanılamadı; junction kontrolü atlandı");
    }
}

#[test]
fn test_permanent_deletion_flow() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("perm_test.db");
    let q_dir = tmp.path().join("quarantine");

    let db = Arc::new(DatabaseManager::new(db_path).unwrap());
    let manager = QuarantineManager::new(db.clone(), Some(q_dir));

    let f = tmp.path().join("silinecek_dosya.tmp");
    fs::write(&f, b"Gecici gereksiz cop veri").unwrap();

    let paths = vec![f.to_string_lossy().to_string()];
    let op_res = manager.quarantine_files(&paths);
    assert!(op_res.success);

    let records = manager.get_records().unwrap();
    assert_eq!(records.len(), 1);
    let rec_id = records[0].id;
    let q_path = Path::new(&records[0].quarantine_path);
    assert!(q_path.exists());

    // Permanently delete
    let del_res = manager.delete_permanently(rec_id);
    assert!(del_res.is_ok());
    assert!(!q_path.exists());

    let updated_rec = db.get_quarantine_record_by_id(rec_id).unwrap().unwrap();
    assert_eq!(updated_rec.status, QuarantineStatus::PermanentlyDeleted);
}

#[test]
fn test_parse_admin_scan_arg() {
    let exe = "deep-clean.exe".to_string();
    let path = r"C:\Program Files\Test".to_string();
    assert_eq!(
        diskavo_lib::parse_admin_scan_arg(&[exe.clone(), "--admin-scan".into(), path.clone()]),
        Some(path)
    );
    assert_eq!(diskavo_lib::parse_admin_scan_arg(&[exe.clone()]), None);
    assert_eq!(
        diskavo_lib::parse_admin_scan_arg(&[exe, "--admin-scan".into()]),
        None
    );
    assert_eq!(
        diskavo_lib::parse_admin_scan_arg(&["x".into(), "--other".into(), "y".into()]),
        None
    );
}

#[test]
fn test_scanner_backup_mode_normal_folder_same_result() {
    use diskavo_lib::scanner::ScanOptions;

    let tmp = tempdir().unwrap();
    fs::create_dir_all(tmp.path().join("alt")).unwrap();
    fs::write(tmp.path().join("a.txt"), vec![1u8; 100]).unwrap();
    fs::write(tmp.path().join("alt/b.bin"), vec![2u8; 300]).unwrap();

    let scanner = Scanner::new(Arc::new(AtomicBool::new(false)));
    let normal = scanner.scan_path(tmp.path(), |_| {});
    let backup =
        scanner.scan_path_with_options(tmp.path(), ScanOptions { backup_mode: true, exclusions: vec![] }, |_| {});

    assert_eq!(normal.total_files, backup.total_files);
    assert_eq!(normal.total_bytes, backup.total_bytes);
    assert_eq!(normal.errors, backup.errors);
    assert_eq!(normal.top_files.len(), backup.top_files.len());
}

#[cfg(windows)]
#[test]
fn test_scanner_backup_mode_skips_junctions() {
    use diskavo_lib::scanner::ScanOptions;

    let tmp = tempdir().unwrap();
    let target = tmp.path().join("hedef");
    fs::create_dir_all(&target).unwrap();
    fs::write(target.join("bir.txt"), vec![1u8; 10]).unwrap();
    let link = tmp.path().join("bag");
    let ok = std::process::Command::new("cmd")
        .args([
            "/C",
            "mklink",
            "/J",
            &link.to_string_lossy().to_string(),
            &target.to_string_lossy().to_string(),
        ])
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !ok {
        eprintln!("mklink /J kullanılamadı; junction testi atlandı");
        return;
    }

    let scanner = Scanner::new(Arc::new(AtomicBool::new(false)));
    let result =
        scanner.scan_path_with_options(tmp.path(), ScanOptions { backup_mode: true, exclusions: vec![] }, |_| {});
    assert_eq!(result.total_files, 1);
    assert_eq!(result.errors.len(), 0);
}

#[cfg(windows)]
#[test]
fn test_scanner_backup_mode_protected_root_reports_access_error_not_missing() {
    use diskavo_lib::scanner::ScanOptions;

    let root = Path::new(r"C:\System Volume Information");
    let scanner = Scanner::new(Arc::new(AtomicBool::new(false)));
    let result = scanner.scan_path_with_options(root, ScanOptions { backup_mode: true, exclusions: vec![] }, |_| {});
    assert!(!result
        .errors
        .iter()
        .any(|e| e.contains("Klasör mevcut değil")));
}

#[test]
fn test_startup_items_db_roundtrip() {
    use diskavo_lib::models::{StartupImpact, StoredStartupItem};

    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("test_startup.db");
    let db = DatabaseManager::new(db_path).unwrap();

    let item = StoredStartupItem {
        item_key: "HKCU|Run|TestApp".to_string(),
        name: "TestApp".to_string(),
        command: "C:\tools\testapp.exe /silent".to_string(),
        location: "Run".to_string(),
        root_tag: "HKCU".to_string(),
        entry_name: "TestApp".to_string(),
        original_path: String::new(),
        backup_path: String::new(),
        is_enabled: true,
        is_protected: false,
        impact: StartupImpact::Low,
        impact_description: "test".to_string(),
    };

    db.upsert_startup_item(&item).unwrap();

    // Yeniden ekleme (upsert) tek kayıt tutmalı
    db.upsert_startup_item(&item).unwrap();
    let all = db.get_startup_items().unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].item_key, "HKCU|Run|TestApp");
    assert!(all[0].is_enabled);

    // Devre dışı işaretleme
    db.mark_startup_disabled("HKCU|Run|TestApp", "").unwrap();
    let disabled = db.get_startup_item("HKCU|Run|TestApp").unwrap().unwrap();
    assert!(!disabled.is_enabled);

    // Geri etkinleştirme
    db.mark_startup_enabled("HKCU|Run|TestApp").unwrap();
    let enabled = db.get_startup_item("HKCU|Run|TestApp").unwrap().unwrap();
    assert!(enabled.is_enabled);
    assert_eq!(enabled.backup_path, "");

    // Denetim kaydı
    db.insert_startup_audit("HKCU|Run|TestApp", "TestApp", "disabled").unwrap();
    db.insert_startup_audit("HKCU|Run|TestApp", "TestApp", "enabled").unwrap();
    let audit = db.get_startup_audit(10).unwrap();
    assert_eq!(audit.len(), 2);
    assert_eq!(audit[0].action, "enabled"); // DESC sıralama
    assert_eq!(audit[1].action, "disabled");
}
