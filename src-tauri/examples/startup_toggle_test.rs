use std::sync::Arc;

use diskavo_lib::database::DatabaseManager;
use diskavo_lib::startup_manager::StartupManager;
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
use winreg::RegKey;

const TEST_NAME: &str = "DevinCleanStartupTest";
const TEST_CMD: &str = "C:\\tools\\devincleantest.exe /silent";

fn run_key(access: u32) -> RegKey {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(
            r"Software\Microsoft\Windows\CurrentVersion\Run",
            access,
        )
        .unwrap()
}

fn approval_byte() -> Option<u8> {
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
            KEY_READ,
        )
        .ok()?;
    let v = key.get_raw_value(TEST_NAME).ok()?;
    v.bytes.first().copied()
}

fn main() {
    // 1. Test değerini HKCU\...\Run altına yaz
    run_key(KEY_SET_VALUE)
        .set_value(TEST_NAME, &TEST_CMD.to_string())
        .expect("test değeri yazılamadı");
    println!("1. Test registry değeri yazıldı: {}", TEST_NAME);

    let db = Arc::new(DatabaseManager::new(DatabaseManager::default_path()).unwrap());
    let mgr = StartupManager::new(db);

    // 2. Overview ile görünür mü? (StartupApproved değeri yok -> etkin)
    let ov = mgr.overview().unwrap();
    let item = ov
        .items
        .iter()
        .find(|i| i.id == format!("HKCU|Run|{}", TEST_NAME))
        .expect("test öğesi listede yok");
    println!("2. Listede: {} (enabled={})", item.name, item.is_enabled);
    assert!(item.is_enabled);

    // 3. Devre dışı bırak -> Run değeri SİLİNMEMELİ, StartupApproved=0x03 olmalı
    mgr.set_enabled(&item.id, false).expect("disable başarısız");
    let still_there = run_key(KEY_READ).get_value::<String, _>(TEST_NAME).is_ok();
    assert!(still_there, "Run değeri silinmemeli!");
    assert_eq!(approval_byte(), Some(0x03), "StartupApproved 0x03 olmalı");
    println!("3. Devre dışı: Run değeri duruyor, StartupApproved=0x03 ✓");

    // 4. Overview'da disabled görünmeli
    let ov2 = mgr.overview().unwrap();
    let item2 = ov2
        .items
        .iter()
        .find(|i| i.id == item.id)
        .expect("disabled öğe listede yok");
    assert!(!item2.is_enabled);
    println!("4. Devre dışı öğe listede ✓");

    // 5. Geri etkinleştir -> StartupApproved=0x02
    mgr.set_enabled(&item.id, true).expect("enable başarısız");
    assert_eq!(approval_byte(), Some(0x02), "StartupApproved 0x02 olmalı");
    let restored = run_key(KEY_READ)
        .get_value::<String, _>(TEST_NAME)
        .expect("değer okunamadı");
    assert_eq!(restored, TEST_CMD);
    println!("5. Etkinleştirildi, komut korundu, StartupApproved=0x02 ✓");

    // 6. Temizlik: test değerini ve onay kaydını sil
    run_key(KEY_SET_VALUE)
        .delete_value(TEST_NAME)
        .expect("test değeri silinemedi");
    if let Ok(ak) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
        KEY_SET_VALUE,
    ) {
        let _ = ak.delete_value(TEST_NAME);
    }
    let ov3 = mgr.overview().unwrap();
    assert!(ov3.items.iter().all(|i| i.id != item.id));
    println!("6. Temizlik tamam ✓");
    println!("TÜM KONTROLLER BAŞARILI");
}
