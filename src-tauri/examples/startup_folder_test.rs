use std::path::PathBuf;
use std::sync::Arc;

use diskavo_lib::database::DatabaseManager;
use diskavo_lib::startup_manager::StartupManager;
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
use winreg::RegKey;

fn main() {
    let startup_dir = PathBuf::from(std::env::var_os("APPDATA").unwrap())
        .join(r"Microsoft\Windows\Start Menu\Programs\Startup");
    let test_file = startup_dir.join("DevinCleanTest.bat");
    std::fs::write(&test_file, b"@echo off\r\n").expect("test dosyası yazılamadı");
    println!("1. Test dosyası oluşturuldu: {}", test_file.display());

    let db = Arc::new(DatabaseManager::new(DatabaseManager::default_path()).unwrap());
    let mgr = StartupManager::new(db);

    let ov = mgr.overview().unwrap();
    let item = ov
        .items
        .iter()
        .find(|i| i.id.contains("DevinCleanTest.bat"))
        .expect("klasör öğesi listede yok");
    println!("2. Listede: {} | {} (enabled={})", item.name, item.source_label, item.is_enabled);
    assert!(item.is_enabled);

    // Devre dışı bırak -> dosya YERİNDE kalmalı, StartupApproved\StartupFolder=0x03
    mgr.set_enabled(&item.id, false).expect("disable başarısız");
    assert!(test_file.exists(), "dosya yerinde kalmalı!");
    let ak = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder",
            KEY_READ,
        )
        .expect("onay anahtarı yok");
    let v = ak.get_raw_value("DevinCleanTest.bat").expect("onay değeri yok");
    assert_eq!(v.bytes.first().copied(), Some(0x03));
    println!("3. Devre dışı: dosya yerinde, StartupApproved=0x03 ✓");

    let ov2 = mgr.overview().unwrap();
    let item2 = ov2.items.iter().find(|i| i.id == item.id).expect("disabled öğe yok");
    assert!(!item2.is_enabled);
    println!("4. Devre dışı öğe listede ✓");

    // Geri etkinleştir
    mgr.set_enabled(&item.id, true).expect("enable başarısız");
    assert!(test_file.exists());
    let v2 = ak.get_raw_value("DevinCleanTest.bat").expect("onay değeri yok");
    assert_eq!(v2.bytes.first().copied(), Some(0x02));
    println!("5. Etkinleştirildi, StartupApproved=0x02 ✓");

    // Temizlik
    std::fs::remove_file(&test_file).expect("temizlik başarısız");
    if let Ok(ak2) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder",
        KEY_SET_VALUE,
    ) {
        let _ = ak2.delete_value("DevinCleanTest.bat");
    }
    let ov3 = mgr.overview().unwrap();
    assert!(ov3.items.iter().all(|i| i.id != item.id));
    println!("6. Temizlik tamam ✓");
    println!("TÜM KONTROLLER BAŞARILI");
}
