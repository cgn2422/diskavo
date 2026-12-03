//! Windows Explorer sağ tık menüsü entegrasyonu ve komut satırı ile açılan
//! "bu klasörü analiz et" isteği.
//!
//! Kayıt defteri değişiklikleri yalnızca **HKEY_CURRENT_USER** altında yapılır
//! (yönetici gerekmez, sistem genelini etkilemez) ve tek düğmeyle geri alınır.

use std::sync::Mutex;

/// `--scan <yol>` ile başlatıldıysa arayüz bu yolu bir kez okur.
static PENDING_SCAN: Mutex<Option<String>> = Mutex::new(None);

/// `--quarantine <yol>` ile gelen karantina isteği.
static PENDING_QUARANTINE: Mutex<Option<String>> = Mutex::new(None);

/// `--convert <yol>` ile gelen dönüştürme isteği.
static PENDING_CONVERT: Mutex<Option<String>> = Mutex::new(None);

pub fn set_pending_scan(path: String) {
    if let Ok(mut guard) = PENDING_SCAN.lock() {
        *guard = Some(path);
    }
}

pub fn set_pending_quarantine(path: String) {
    if let Ok(mut guard) = PENDING_QUARANTINE.lock() {
        *guard = Some(path);
    }
}

pub fn set_pending_convert(path: String) {
    if let Ok(mut guard) = PENDING_CONVERT.lock() {
        *guard = Some(path);
    }
}

/// Komut satırından gelen tarama isteğini döndürür ve temizler.
#[tauri::command]
pub fn take_pending_scan() -> Option<String> {
    PENDING_SCAN.lock().ok().and_then(|mut g| g.take())
}

/// Sağ tık menüsünden gelen karantina isteğini döndürür ve temizler.
#[tauri::command]
pub fn take_pending_quarantine() -> Option<String> {
    PENDING_QUARANTINE.lock().ok().and_then(|mut g| g.take())
}

/// Sağ tık menüsünden gelen dönüştürme isteğini döndürür ve temizler.
#[tauri::command]
pub fn take_pending_convert() -> Option<String> {
    PENDING_CONVERT.lock().ok().and_then(|mut g| g.take())
}

const MENU_KEY: &str = r"Software\Classes\Directory\shell\DeepCleanScan";
const AUTOSTART_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const AUTOSTART_VALUE: &str = "Diskavo";
/// Eski sürümlerin kullandığı Run değeri adı (Görev Yöneticisi > Başlangıç'ta görünür).
const LEGACY_AUTOSTART_VALUE: &str = "DEEP CLEAN";
const MENU_KEY_BG: &str = r"Software\Classes\Directory\Background\shell\DeepCleanScan";
/// Tüm dosyalarda görünür (`*` yalnızca dosyalar için geçerlidir, klasörler için değil).
const QUARANTINE_KEY: &str = r"Software\Classes\*\shell\DeepCleanQuarantine";
/// Dönüştürücünün desteklediği uzantılar; her biri için ayrı kayıt yapılır.
pub const CONVERT_EXTS: [&str; 16] = [
    "pdf", "docx", "txt", "md", "markdown", "html", "htm", "csv", "json", "xlsx", "png", "jpg",
    "jpeg", "webp", "bmp", "gif",
];

/// Dönüştürücü sağ tık menüsünün kayıtlı olduğu anahtar.
///
/// Not: `.png\shell` gibi uzantı anahtarlarının altındaki statik menüler Windows
/// tarafından (varsayılan uygulama seçiliyken) çoğunlukla yok sayılır; güvenilir
/// ve dokümante edilen konum `SystemFileAssociations\<.uzantı>\shell` yoludur.
pub fn convert_menu_key(ext: &str) -> String {
    format!(r"Software\Classes\SystemFileAssociations\.{}\shell\DeepCleanConvert", ext)
}

/// 2 saniyelik basılı tutmanın alternatifi: sağ tık menüsünden açılan radyal picker girdisi.
pub fn quick_convert_menu_key(ext: &str) -> String {
    format!(r"Software\Classes\SystemFileAssociations\.{}\shell\DeepCleanQuickConvert", ext)
}

fn quick_convert_menu_keys() -> Vec<String> {
    let mut keys: Vec<String> = CONVERT_EXTS.iter().map(|e| quick_convert_menu_key(e)).collect();
    keys.sort();
    keys.dedup();
    keys
}

/// Eski sürümde uzantı anahtarına yazılan menü kalıntıları (temizlik için).
fn legacy_convert_menu_keys() -> Vec<String> {
    let mut keys: Vec<String> = CONVERT_EXTS
        .iter()
        .map(|e| format!(r"Software\Classes\.{}\shell\DeepCleanConvert", e))
        .collect();
    keys.sort();
    keys.dedup();
    keys
}

fn convert_menu_keys() -> Vec<String> {
    let mut keys: Vec<String> = CONVERT_EXTS.iter().map(|e| convert_menu_key(e)).collect();
    keys.sort();
    keys.dedup();
    keys
}

#[cfg(windows)]
fn write_verb(root: &str, label: &str, arg_template: &str, exe: &str) -> Result<(), String> {
    use winreg::enums::*;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = hkcu
        .create_subkey(root)
        .map_err(|e| format!("Kayıt defteri anahtarı oluşturulamadı: {}", e))?;
    key.set_value("", &label)
        .map_err(|e| format!("Menü adı yazılamadı: {}", e))?;
    key.set_value("Icon", &exe)
        .map_err(|e| format!("Menü simgesi yazılamadı: {}", e))?;

    let (cmd, _) = hkcu
        .create_subkey(format!(r"{}\command", root))
        .map_err(|e| format!("Komut anahtarı oluşturulamadı: {}", e))?;
    cmd.set_value("", &format!("\"{}\" {}", exe, arg_template))
        .map_err(|e| format!("Komut yazılamadı: {}", e))?;
    Ok(())
}

#[cfg(windows)]
fn write_menu(root: &str, target_arg: &str, exe: &str) -> Result<(), String> {
    let label = crate::i18n::l("Diskavo ile analiz et", "Analyze with Diskavo");
    write_verb(root, label, &format!("--scan \"{}\"", target_arg), exe)
}

/// `Software\DEEP CLEAN` işaret kaydı: sağ tık entegrasyonunun otomatik açılıp
/// açılmayacağını belirler. 1 = açık/kullanıcı açtı, 2 = kullanıcı açıkça kapattı.
const APP_KEY: &str = r"Software\DEEP CLEAN";
const AUTO_MARK: &str = "ShellIntegrationAutoEnabled";

#[cfg(windows)]
fn write_auto_mark(value: u32) {
    use winreg::enums::*;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok((key, _)) = hkcu.create_subkey(APP_KEY) {
        let _ = key.set_value(AUTO_MARK, &value);
    }
}


/// Eski adla ("DEEP CLEAN") kayıtlı açılışta başlatma değerini yeni adla ("Diskavo") taşır.
/// Komut satırı korunur; yalnızca gösterilen exe artık yoksa şu anki exe yazılır. Eski değer, yenisi yazıldıktan sonra silinir.
#[cfg(windows)]
pub fn migrate_legacy_autostart() {
    use winreg::enums::*;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok(key) = hkcu.open_subkey_with_flags(AUTOSTART_KEY, KEY_READ | KEY_WRITE) else { return };
    let Ok(old_cmd) = key.get_value::<String, _>(LEGACY_AUTOSTART_VALUE) else { return };
    if old_cmd.trim().is_empty() {
        let _ = key.delete_value(LEGACY_AUTOSTART_VALUE);
        return;
    }
    if key.get_value::<String, _>(AUTOSTART_VALUE).is_err() {
        let old_exe = old_cmd.trim().trim_start_matches('"').split('"').next().unwrap_or("").to_string();
        let new_cmd = if std::path::Path::new(&old_exe).is_file() {
            old_cmd.clone()
        } else {
            match std::env::current_exe() {
                Ok(exe) => format!("\"{}\" --background", exe.display()),
                Err(_) => return, // yeni değer yazılamıyorsa eskisine dokunma
            }
        };
        if key.set_value(AUTOSTART_VALUE, &new_cmd).is_err() {
            return;
        }
    }
    let _ = key.delete_value(LEGACY_AUTOSTART_VALUE);
}

#[cfg(not(windows))]
pub fn migrate_legacy_autostart() {}

/// Sağ tık menüsünü açar/kapatır.
#[tauri::command]
pub fn set_explorer_integration(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| format!("Uygulama yolu bulunamadı: {}", e))?
                .to_string_lossy()
                .to_string();
            write_menu(MENU_KEY, "%1", &exe)?;
            write_menu(MENU_KEY_BG, "%V", &exe)?;
            write_verb(
                QUARANTINE_KEY,
                crate::i18n::l("Diskavo ile karantinaya al", "Quarantine with Diskavo"),
                "--quarantine \"%1\"",
                &exe,
            )?;
            let convert_label = crate::i18n::l("Diskavo ile dönüştür", "Convert with Diskavo");
            for key in convert_menu_keys() {
                write_verb(&key, convert_label, "--convert \"%1\"", &exe)?;
            }
            let quick_label = crate::i18n::l("Diskavo · Hızlı Dönüştür", "Diskavo · Quick Convert");
            for key in quick_convert_menu_keys() {
                write_verb(&key, quick_label, "--radial \"%1\"", &exe)?;
            }
            write_auto_mark(1);
            Ok(true)
        } else {
            let _ = hkcu.delete_subkey_all(MENU_KEY);
            let _ = hkcu.delete_subkey_all(MENU_KEY_BG);
            let _ = hkcu.delete_subkey_all(QUARANTINE_KEY);
            for key in convert_menu_keys() {
                let _ = hkcu.delete_subkey_all(&key);
            }
            for key in quick_convert_menu_keys() {
                let _ = hkcu.delete_subkey_all(&key);
            }
            // Eski konumdan kalan kalıntıları da temizle.
            for key in legacy_convert_menu_keys() {
                let _ = hkcu.delete_subkey_all(&key);
            }
            // Kullanıcı açıkça kapattı: bir daha otomatik açılmasın.
            write_auto_mark(2);
            Ok(false)
        }
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("Yalnızca Windows'ta desteklenir.".to_string())
    }
}

/// If Explorer integration is currently enabled, re-writes all context menu labels
/// using the currently active language (called immediately when the user switches
/// language in Settings).
pub fn refresh_if_enabled() {
    #[cfg(windows)]
    {
        if explorer_integration_status() {
            let _ = set_explorer_integration(true);
        }
    }
}

/// Sağ tık menüsü kayıtlı mı?
#[tauri::command]
pub fn explorer_integration_status() -> bool {
    #[cfg(windows)]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        hkcu.open_subkey(format!(r"{}\command", MENU_KEY)).is_ok()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Her açılışta çağrılır: entegrasyon daha önce açıldıysa tüm sağ tık girdilerini
/// güncel uygulama yolu ve menü listesiyle yeniden yazar (idempotent). Böylece
/// yeni sürümle gelen menüler de kayıt altına alınır.
/// Windows açılışında arka planda (tepside gizli) başlasın mı?
/// Yalnızca HKCU\...\Run altında değer okunur/yazılır; yönetici gerekmez.
#[cfg(windows)]
#[tauri::command]
pub fn get_autostart() -> bool {
    use winreg::enums::*;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    hkcu.open_subkey(AUTOSTART_KEY)
        .and_then(|k| k.get_value::<String, _>(AUTOSTART_VALUE))
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false)
}

#[cfg(not(windows))]
#[tauri::command]
pub fn get_autostart() -> bool {
    false
}

#[cfg(windows)]
#[tauri::command]
pub fn set_autostart(enabled: bool) -> Result<bool, String> {
    use winreg::enums::*;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = hkcu
        .create_subkey(AUTOSTART_KEY)
        .map_err(|e| format!("Kayıt defteri açılamadı: {}", e))?;
    if enabled {
        let exe = std::env::current_exe()
            .map_err(|e| format!("Uygulama yolu bulunamadı: {}", e))?
            .to_string_lossy()
            .to_string();
        key.set_value(AUTOSTART_VALUE, &format!("\"{}\" --background", exe))
            .map_err(|e| format!("Açılış başlatma kaydı yazılamadı: {}", e))?;
        Ok(true)
    } else {
        key.delete_value(AUTOSTART_VALUE)
            .map_err(|e| format!("Açılış başlatma kaydı silinemedi: {}", e))?;
        Ok(false)
    }
}

#[cfg(not(windows))]
#[tauri::command]
pub fn set_autostart(enabled: bool) -> Result<bool, String> {
    let _ = enabled;
    Err("Yalnızca Windows'ta desteklenir.".to_string())
}

#[cfg(windows)]
pub fn sync_registry_menus() {
    use winreg::enums::*;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if hkcu.open_subkey(format!(r"{}\command", MENU_KEY)).is_err() {
        return; // Entegrasyon kapalı; hiçbir şey yazma.
    }
    write_all_menus();
}

#[cfg(not(windows))]
pub fn sync_registry_menus() {}

#[cfg(windows)]
fn write_all_menus() {
    let exe = match std::env::current_exe() {
        Ok(p) => p.to_string_lossy().to_string(),
        Err(_) => return,
    };
    let _ = write_menu(MENU_KEY, "%1", &exe);
    let _ = write_menu(MENU_KEY_BG, "%V", &exe);
    let _ = write_verb(
        QUARANTINE_KEY,
        "Diskavo ile karantinaya al",
        "--quarantine \"%1\"",
        &exe,
    );
    for key in convert_menu_keys() {
        let _ = write_verb(&key, "Diskavo ile dönüştür", "--convert \"%1\"", &exe);
    }
    for key in quick_convert_menu_keys() {
        let _ = write_verb(&key, "Diskavo · Hızlı Dönüştür", "--radial \"%1\"", &exe);
    }
}

/// İlk açılışta sağ tık entegrasyonunu otomatik açar.
/// İşaret kaydı: 0/yok = ilk çalıştırma (otomatik aç), 1 = açık (güncelle),
/// 2 = kullanıcı açıkça kapattı (dokunma; tercihi koru).
#[cfg(windows)]
pub fn auto_enable_explorer_integration() {
    use winreg::enums::*;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = match hkcu.create_subkey(APP_KEY) {
        Ok(k) => k,
        Err(_) => return,
    };
    let marked: u32 = key.get_value(AUTO_MARK).unwrap_or(0);
    match marked {
        0 => {
            // İlk çalıştırma: otomatik aç.
            let _ = key.set_value(AUTO_MARK, &1u32);
            write_all_menus();
        }
        1 => sync_registry_menus(),
        _ => {} // 2: kullanıcı kapatmış — hiçbir şey yapma.
    }
}

#[cfg(not(windows))]
pub fn auto_enable_explorer_integration() {}
