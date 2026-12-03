//! Windows başlangıç programları yöneticisi.
//!
//! Windows'un kendi mekanizması kullanılır: `StartupApproved` kayıt defteri
//! değerleri (Görev Yöneticisi'nin "Başlangıç" sekmesiyle aynı altyapı).
//! Run/RunOnce değerleri veya başlangıç klasörü dosyaları ASLA silinmez;
//! yalnızca 12 baytlık onay bayrağı yazılır:
//!   - byte[0] = 0x02 -> etkin
//!   - byte[0] = 0x03 -> devre dışı
//!   - byte[4..12] = FILETIME zaman damgası
//!
//! Böylece durum her zaman Windows'un gerçek haliyle senkron kalır ve
//! değişiklikler Görev Yöneticisi'nde de görünür.
//!
//! Ayrıca eski sürümde silinmiş olan öğeler için DB yedeğinden geri
//! yükleme (legacy restore) desteği korunur.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// PowerShell vb. süreçleri konsol penceresi açmadan çalıştırmak için bayrak.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_SET_VALUE, RegType};
use winreg::{RegKey, RegValue};

use windows_sys::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};

use crate::database::DatabaseManager;
use crate::models::{StartupImpact, StartupItem, StartupOverview, StoredStartupItem};
use crate::win_backup;

const REG_BASE: &str = r"Software\Microsoft\Windows\CurrentVersion";
const REG_BASE_32: &str = r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion";
const APPROVAL_BASE: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved";
const APPROVAL_BASE_32: &str =
    r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved";
const STARTUP_FOLDER_REL: &str = r"Microsoft\Windows\Start Menu\Programs\Startup";
const STARTUP_FILE_EXTS: &[&str] = &["lnk", "url", "exe", "bat", "cmd", "ps1", "vbs", "hta", "scr"];

const WINDOWS_TO_UNIX_EPOCH_SECONDS: u64 = 11_644_473_600;
const HUNDRED_NS_PER_SEC: u64 = 10_000_000;

struct RegSource {
    root_tag: &'static str,
    location: &'static str,
    base_path: &'static str,
}

fn reg_sources() -> Vec<RegSource> {
    vec![
        RegSource { root_tag: "HKCU", location: "Run", base_path: REG_BASE },
        RegSource { root_tag: "HKCU", location: "RunOnce", base_path: REG_BASE },
        RegSource { root_tag: "HKCU32", location: "Run", base_path: REG_BASE_32 },
        RegSource { root_tag: "HKCU32", location: "RunOnce", base_path: REG_BASE_32 },
        RegSource { root_tag: "HKLM", location: "Run", base_path: REG_BASE },
        RegSource { root_tag: "HKLM", location: "RunOnce", base_path: REG_BASE },
        RegSource { root_tag: "HKLM32", location: "Run", base_path: REG_BASE_32 },
        RegSource { root_tag: "HKLM32", location: "RunOnce", base_path: REG_BASE_32 },
    ]
}

pub struct StartupManager {
    db: Arc<DatabaseManager>,
}

impl StartupManager {
    pub fn new(db: Arc<DatabaseManager>) -> Self {
        Self { db }
    }

    /// Canlı kaynakları tarar ve StartupApproved durumlarıyla birleştirir.
    pub fn overview(&self) -> Result<StartupOverview, String> {
        let mut items = Vec::new();
        for it in self.scan_all() {
            items.push(Self::to_view_item(&it));
        }

        // Eski sürümde silinmiş öğeler: DB yedeğinden "devre dışı" olarak göster.
        if let Ok(stored_all) = self.db.get_startup_items() {
            let live_keys: std::collections::HashSet<String> =
                items.iter().map(|i| i.id.clone()).collect();
            for s in stored_all {
                if s.is_enabled || live_keys.contains(&s.item_key) {
                    continue;
                }
                // Klasör öğesi için yedek dosya gerçekten duruyor mu kontrol et.
                if s.location == "StartupFolder"
                    && !s.backup_path.is_empty()
                    && !Path::new(&s.backup_path).exists()
                {
                    continue;
                }
                items.push(StartupItem {
                    id: s.item_key.clone(),
                    name: s.name.clone(),
                    command: s.command.clone(),
                    publisher: publisher_for_item(&s.location, &s.command),
                    source_label: source_label(&s.root_tag, &s.location),
                    location: s.location.clone(),
                    is_enabled: false,
                    is_protected: s.is_protected,
                    impact: s.impact,
                    impact_description: s.impact_description.clone(),
                    icon: None,
                });
            }
        }

        items.sort_by(|a, b| {
            b.is_enabled
                .cmp(&a.is_enabled)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        let enabled_count = items.iter().filter(|i| i.is_enabled).count();
        let disabled_count = items.len() - enabled_count;
        let protected_count = items.iter().filter(|i| i.is_protected).count();
        let recent_changes = self.db.get_startup_audit(8).unwrap_or_default();

        Ok(StartupOverview {
            items,
            recent_changes,
            enabled_count,
            disabled_count,
            protected_count,
        })
    }

    /// Başlangıç öğesini etkinleştirir veya devre dışı bırakır.
    /// `item_key` biçimi: `{root_tag}|{location}|{entry_name}`
    pub fn set_enabled(&self, item_key: &str, enabled: bool) -> Result<(), String> {
        let parts: Vec<&str> = item_key.split('|').collect();
        if parts.len() != 3 {
            return Err(crate::i18n::t("Geçersiz başlangıç öğesi kimliği.", "Invalid startup item id.").to_string());
        }

        // 1) Canlı öğe: StartupApproved bayrağını yaz (Windows'un kendi mekanizması)
        if let Some(item) = self
            .scan_all()
            .into_iter()
            .find(|i| i.item_key == item_key)
        {
            if item.is_protected {
                return Err(
                    crate::i18n::t("Bu giriş Windows güvenliği veya sistem bileşeni olduğu için korunuyor; değiştirilemez.", "This item is protected because it is a Windows security or system component; it cannot be changed.")
                        .to_string(),
                );
            }
            if requires_elevation(&item.root_tag) && !win_backup::is_elevated() {
                return Err(elevation_error(&item.root_tag));
            }
            if item.root_tag == "TASK" {
                self.set_task_enabled(&item.entry_name, enabled)?;
            } else {
                self.write_approval(&item.root_tag, &item.location, &item.entry_name, enabled)?;
            }
            self.audit(&item.item_key, &item.name, enabled)?;
            return Ok(());
        }

        // 2) Legacy: eski sürümde silinmiş öğe — yalnızca etkinleştirme anlamlı
        if enabled {
            if let Some(stored) = self
                .db
                .get_startup_item(item_key)
                .map_err(|e| crate::i18n::t(&format!("Veritabanı okuma hatası: {}", e), &format!("Database read error: {}", e)))?
            {
                if stored.is_protected {
                    return Err(
                        crate::i18n::t("Bu giriş koruma listesinde; değiştirilemez.", "This item is on the protection list; it cannot be changed.").to_string(),
                    );
                }
                self.legacy_restore(&stored)?;
                self.audit(&stored.item_key, &stored.name, true)?;
                return Ok(());
            }
        }

        Err(crate::i18n::t("Başlangıç öğesi bulunamadı. Listeyi yenileyip tekrar deneyin.", "Startup item not found. Refresh the list and try again.").to_string())
    }

    // ---------- Tarama ----------

    fn scan_all(&self) -> Vec<StoredStartupItem> {
        let mut out = self.scan_registry();
        out.extend(self.scan_startup_folders());
        out.extend(self.scan_scheduled_tasks());
        for it in &mut out {
            // Zamanlanmış görevlerin durumu görev nesnesinden gelir;
            // StartupApproved yalnızca Run/klasör kaynakları içindir.
            if it.root_tag != "TASK" {
                it.is_enabled = approval_enabled(&it.root_tag, &it.location, &it.entry_name);
            }
        }
        out
    }

    fn scan_registry(&self) -> Vec<StoredStartupItem> {
        let mut out = Vec::new();
        for src in reg_sources() {
            let path = format!("{}\\{}", src.base_path, src.location);
            let key = match open_key_hive(src.root_tag, &path, KEY_READ) {
                Some(k) => k,
                None => continue,
            };
            for v in key.enum_values().flatten() {
                let (name, value) = v;
                if name.trim().is_empty() {
                    continue;
                }
                let command = reg_value_to_string(&value);
                if command.trim().is_empty() {
                    continue;
                }
                out.push(self.build_item(
                    src.root_tag,
                    src.location,
                    &name,
                    &command,
                    "",
                ));
            }
        }
        out
    }

    fn scan_startup_folders(&self) -> Vec<StoredStartupItem> {
        let mut out = Vec::new();
        for (tag, dir) in startup_folders() {
            if !dir.is_dir() {
                continue;
            }
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for e in entries.flatten() {
                    let p = e.path();
                    if !p.is_file() {
                        continue;
                    }
                    let ext = p
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    if !STARTUP_FILE_EXTS.contains(&ext.as_str()) {
                        continue;
                    }
                    let file_name = p
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default();
                    if file_name.is_empty() {
                        continue;
                    }
                    let full = p.to_string_lossy().to_string();
                    out.push(self.build_item(tag, "StartupFolder", &file_name, &full, &full));
                }
            }
        }
        out
    }

    /// Oturum açılışı/önyükleme tetikleyicisi olan zamanlanmış görevleri listeler.
    /// CCleaner ve Görev Yöneticisi'nin kapsamadığı ek başlangıç noktalarını yakalar
    /// (ör. Adobe/Google updater görevleri yalnızca burada yaşar).
    fn scan_scheduled_tasks(&self) -> Vec<StoredStartupItem> {
        const PS_CMD: &str = "Get-ScheduledTask | Where-Object { $_.Triggers.CimClass.CimClassName -match 'LogonTrigger|BootTrigger' } | ForEach-Object { $a = $_.Actions | Where-Object { $_.Execute } | Select-Object -First 1; [pscustomobject]@{ Path = ($_.TaskPath + $_.TaskName); State = [string]$_.State; Command = ([string]$a.Execute + ' ' + [string]$a.Arguments).Trim() } } | ConvertTo-Json -Compress";

        let output = match std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", PS_CMD])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            Ok(o) if o.status.success() => o,
            _ => return Vec::new(),
        };
        // PowerShell çıktısı sistem kod sayfasında gelebilir; Türkçe görev
        // adlarının bozulmaması için kod sayfasına duyarlı çözülür.
        let text = crate::windows_components::decode_console_output(&output.stdout).trim().to_string();
        if text.is_empty() {
            return Vec::new();
        }

        let json: serde_json::Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => return Vec::new(),
        };
        // Tek öğe dönerse nesne, çoksa dizi olur.
        let entries: Vec<&serde_json::Value> = match &json {
            serde_json::Value::Array(a) => a.iter().collect(),
            serde_json::Value::Object(_) => vec![&json],
            _ => Vec::new(),
        };

        let mut out = Vec::new();
        for e in entries {
            let path = e.get("Path").and_then(|v| v.as_str()).unwrap_or("").trim();
            if path.is_empty() || !path.starts_with('\\') {
                continue;
            }
            let state = e.get("State").and_then(|v| v.as_str()).unwrap_or("");
            let command = e
                .get("Command")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            // Yalnızca Exec eylemi olan görevler anlamlı; COM handler
            // görevleri komut gösterilemediği için listeye alınmaz.
            if command.is_empty() {
                continue;
            }
            let short_name = path.rsplit('\\').next().unwrap_or(path).trim();
            if short_name.is_empty() {
                continue;
            }
            let mut item = self.build_item("TASK", "ScheduledTask", path, &command, "");
            // Görev yolunun son parçası en anlaşılır addır
            // (örn. "\Microsoft\Office\Office Automatic Updates 2.0").
            item.name = short_name.to_string();
            item.is_enabled = state != "Disabled";
            item.is_protected = task_is_protected(path);
            out.push(item);
        }
        out
    }

    /// Zamanlanmış görevi etkinleştirir/devre dışı bırakır (schtasks üzerinden).
    fn set_task_enabled(&self, task_path: &str, enabled: bool) -> Result<(), String> {
        // "\Klasör\GörevAdı" -> TaskName + TaskPath ayrıştır
        let trimmed = task_path.trim().trim_start_matches('\\');
        let (folder, name) = match trimmed.rfind('\\') {
            Some(i) => (&trimmed[..i], &trimmed[i + 1..]),
            None => ("", trimmed),
        };
        if name.is_empty() {
            return Err(crate::i18n::t("Geçersiz zamanlanmış görev yolu.", "Invalid scheduled task path.").to_string());
        }
        let task_path_arg = if folder.is_empty() {
            "\\".to_string()
        } else {
            format!("\\{}\\", folder)
        };
        let verb = if enabled { "Enable" } else { "Disable" };
        let ps = format!(
            "{}-ScheduledTask -TaskName '{}' -TaskPath '{}' | Out-Null",
            verb,
            name.replace('\'', "''"),
            task_path_arg.replace('\'', "''")
        );
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| crate::i18n::t(&format!("Zamanlanmış görev komutu çalıştırılamadı: {}", e), &format!("The scheduled task command could not be run: {}", e)))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            let detail = err.lines().next().unwrap_or("bilinmeyen hata").trim();
            return Err(crate::i18n::t(&format!(
                "Zamanlanmış görev değiştirilemedi: {}. Bu görev için yönetici izni gerekebilir.",
                detail
            ), &format!(
                "The scheduled task could not be changed: {}. Administrator rights may be required for this task.",
                detail
            )));
        }
        Ok(())
    }

    // ---------- StartupApproved yazma ----------

    fn write_approval(
        &self,
        root_tag: &str,
        location: &str,
        entry_name: &str,
        enabled: bool,
    ) -> Result<(), String> {
        let (hive, base) = approval_hive_and_base(root_tag)
            .ok_or_else(|| crate::i18n::t("Bu kaynak türü için onay anahtarı desteklenmiyor.", "No approval key is supported for this source type.").to_string())?;
        let subkey = format!("{}\\{}", base, location);
        let root = RegKey::predef(hive);
        let key = root
            .create_subkey(&subkey)
            .map_err(|e| crate::i18n::t(&format!("Onay anahtarı açılamadı: {}", e), &format!("Could not open the approval key: {}", e)))?
            .0;

        let mut data = vec![0u8; 12];
        data[0] = if enabled { 0x02 } else { 0x03 };
        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let filetime = (now_secs + WINDOWS_TO_UNIX_EPOCH_SECONDS) * HUNDRED_NS_PER_SEC;
        data[4..12].copy_from_slice(&filetime.to_le_bytes());

        let reg_value = RegValue {
            bytes: data.into(),
            vtype: RegType::REG_BINARY,
        };
        key.set_raw_value(entry_name, &reg_value)
            .map_err(|e| crate::i18n::t(&format!("Başlangıç onay değeri yazılamadı: {}", e), &format!("Could not write the startup approval value: {}", e)))?;
        Ok(())
    }

    fn audit(&self, item_key: &str, name: &str, enabled: bool) -> Result<(), String> {
        self.db
            .insert_startup_audit(item_key, name, if enabled { "enabled" } else { "disabled" })
            .map_err(|e| crate::i18n::t(&format!("Denetim kaydı hatası: {}", e), &format!("Audit log error: {}", e)))
    }

    // ---------- Legacy geri yükleme (eski silme yönteminden kalanlar) ----------

    fn legacy_restore(&self, s: &StoredStartupItem) -> Result<(), String> {
        if requires_elevation(&s.root_tag) && !win_backup::is_elevated() {
            return Err(elevation_error(&s.root_tag));
        }
        if s.location == "StartupFolder" {
            self.legacy_restore_folder(s)
        } else {
            self.legacy_restore_registry(s)
        }
    }

    fn legacy_restore_registry(&self, s: &StoredStartupItem) -> Result<(), String> {
        let path = format!("{}\\{}", base_path_for(&s.root_tag), s.location);
        let key = open_key_hive(&s.root_tag, &path, KEY_SET_VALUE)
            .ok_or_else(|| crate::i18n::t("Hedef kayıt anahtarı açılamadı.", "Could not open the target registry key.").to_string())?;
        let reg_value = command_to_reg_value(&s.command);
        key.set_raw_value(&s.entry_name, &reg_value)
            .map_err(|e| crate::i18n::t(&format!("Başlangıç değeri geri yazılamadı: {}", e), &format!("Could not write the startup value back: {}", e)))?;
        self.db
            .mark_startup_enabled(&s.item_key)
            .map_err(|e| crate::i18n::t(&format!("Veritabanı hatası: {}", e), &format!("Database error: {}", e)))?;
        Ok(())
    }

    fn legacy_restore_folder(&self, s: &StoredStartupItem) -> Result<(), String> {
        if s.backup_path.is_empty() {
            return Err(crate::i18n::t("Yedek dosya yolu kayıtlı değil.", "The backup file path is not registered.").to_string());
        }
        let backup = PathBuf::from(&s.backup_path);
        if !backup.exists() {
            return Err(crate::i18n::t("Yedek dosya bulunamadı; öğe geri yüklenemez.", "The backup file was not found; the item cannot be restored.").to_string());
        }
        let original = if s.original_path.is_empty() {
            folder_path_for(&s.root_tag)
                .map(|d| d.join(&s.entry_name))
                .ok_or_else(|| crate::i18n::t("Başlangıç klasörü yolu belirlenemedi.", "Could not determine the startup folder path.").to_string())?
        } else {
            PathBuf::from(&s.original_path)
        };
        if original.exists() {
            return Err(
                crate::i18n::t("Hedef konumda zaten aynı isimde bir dosya var; üzerine yazılmadı.", "A file with the same name already exists at the target; it was not overwritten.").to_string(),
            );
        }
        if let Some(parent) = original.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| crate::i18n::t(&format!("Hedef klasör oluşturulamadı: {}", e), &format!("Could not create the target folder: {}", e)))?;
        }
        std::fs::rename(&backup, &original)
            .map_err(|e| crate::i18n::t(&format!("Dosya geri taşınamadı: {}", e), &format!("Could not move the file back: {}", e)))?;
        self.db
            .mark_startup_enabled(&s.item_key)
            .map_err(|e| crate::i18n::t(&format!("Veritabanı hatası: {}", e), &format!("Database error: {}", e)))?;
        Ok(())
    }

    // ---------- Yardımcılar ----------

    fn build_item(
        &self,
        root_tag: &str,
        location: &str,
        entry_name: &str,
        command: &str,
        original_path: &str,
    ) -> StoredStartupItem {
        let item_key = format!("{}|{}|{}", root_tag, location, entry_name);
        let name = display_name(entry_name, command);
        let (impact, impact_description) = classify_impact(&name, command);
        StoredStartupItem {
            item_key,
            name: name.clone(),
            command: command.to_string(),
            location: location.to_string(),
            root_tag: root_tag.to_string(),
            entry_name: entry_name.to_string(),
            original_path: original_path.to_string(),
            backup_path: String::new(),
            is_enabled: true,
            is_protected: is_protected_entry(&name, command),
            impact,
            impact_description,
        }
    }

    fn to_view_item(s: &StoredStartupItem) -> StartupItem {
        StartupItem {
            id: s.item_key.clone(),
            name: s.name.clone(),
            command: s.command.clone(),
            publisher: publisher_for_item(&s.location, &s.command),
            source_label: source_label(&s.root_tag, &s.location),
            location: s.location.clone(),
            is_enabled: s.is_enabled,
            is_protected: s.is_protected,
            impact: s.impact,
            impact_description: s.impact_description.clone(),
            icon: None,
        }
    }
}

// ---------- Serbest fonksiyonlar ----------

fn open_key_hive(root_tag: &str, path: &str, access: u32) -> Option<RegKey> {
    let hive = match root_tag {
        "HKCU" | "FUSER" => HKEY_CURRENT_USER,
        "HKCU32" => HKEY_CURRENT_USER,
        "HKLM" | "HKLM32" | "FMACHINE" => HKEY_LOCAL_MACHINE,
        _ => return None,
    };
    RegKey::predef(hive)
        .open_subkey_with_flags(path, access)
        .ok()
}

fn base_path_for(root_tag: &str) -> &'static str {
    match root_tag {
        "HKLM32" | "HKCU32" => REG_BASE_32,
        _ => REG_BASE,
    }
}

fn requires_elevation(root_tag: &str) -> bool {
    matches!(root_tag, "HKLM" | "HKLM32" | "FMACHINE")
}

fn elevation_error(root_tag: &str) -> String {
    if root_tag == "FMACHINE" {
        crate::i18n::t("Bu başlangıç öğesi tüm kullanıcılar klasöründe. Değiştirmek için uygulamayı yönetici olarak çalıştırmanız gerekir.", "This startup item is in the All Users folder. You must run the app as administrator to change it.").to_string()
    } else {
        crate::i18n::t("Bu başlangıç girişi tüm kullanıcılar için tanımlı (HKLM). Değiştirmek için uygulamayı yönetici olarak çalıştırmanız gerekir.", "This startup entry is defined for all users (HKLM). You must run the app as administrator to change it.").to_string()
    }
}

/// StartupApproved anahtarının hive ve yolunu döndürür.
fn approval_hive_and_base(root_tag: &str) -> Option<(winreg::HKEY, &'static str)> {
    match root_tag {
        "HKCU" | "FUSER" => Some((HKEY_CURRENT_USER, APPROVAL_BASE)),
        "HKCU32" => Some((HKEY_CURRENT_USER, APPROVAL_BASE_32)),
        "HKLM" | "FMACHINE" => Some((HKEY_LOCAL_MACHINE, APPROVAL_BASE)),
        "HKLM32" => Some((HKEY_LOCAL_MACHINE, APPROVAL_BASE_32)),
        _ => None,
    }
}

/// Windows'un StartupApproved kaydından öğenin gerçek durumunu okur.
/// Değer yoksa Windows varsayılan olarak etkin sayar.
fn approval_enabled(root_tag: &str, location: &str, entry_name: &str) -> bool {
    let Some((hive, base)) = approval_hive_and_base(root_tag) else {
        return true;
    };
    let subkey = format!("{}\\{}", base, location);
    let Ok(key) = RegKey::predef(hive).open_subkey_with_flags(&subkey, KEY_READ) else {
        return true;
    };
    match key.get_raw_value(entry_name) {
        Ok(v) => v.bytes.first().map(|b| *b == 0x02).unwrap_or(true),
        Err(_) => true,
    }
}

fn startup_folders() -> Vec<(&'static str, PathBuf)> {
    let mut out = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        out.push((
            "FUSER",
            PathBuf::from(appdata).join(STARTUP_FOLDER_REL),
        ));
    }
    let machine_root = std::env::var_os("ALLUSERSPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
    out.push(("FMACHINE", machine_root.join(STARTUP_FOLDER_REL)));
    out
}

fn folder_path_for(root_tag: &str) -> Option<PathBuf> {
    startup_folders()
        .into_iter()
        .find(|(tag, _)| *tag == root_tag)
        .map(|(_, p)| p)
}

fn utf16_bytes_to_string(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16_lossy(&units)
        .trim_end_matches('\0')
        .to_string()
}

fn reg_value_to_string(v: &RegValue) -> String {
    // REG_SZ / REG_EXPAND_SZ / REG_MULTI_SZ değerleri UTF-16LE kodludur.
    match v.vtype {
        RegType::REG_SZ | RegType::REG_EXPAND_SZ | RegType::REG_MULTI_SZ => {
            utf16_bytes_to_string(&v.bytes)
        }
        _ => String::new(),
    }
}

/// Komut satırını uygun registry değer tipine çevirir.
/// Ortam değişkeni içeren komutlar REG_EXPAND_SZ olmalıdır.
fn command_to_reg_value(command: &str) -> RegValue<'_> {
    let vtype = if command.contains('%') {
        RegType::REG_EXPAND_SZ
    } else {
        RegType::REG_SZ
    };
    let mut units: Vec<u16> = command.encode_utf16().collect();
    units.push(0);
    let bytes: Vec<u8> = units.iter().flat_map(|u| u.to_le_bytes()).collect();
    RegValue { bytes: bytes.into(), vtype }
}

fn source_label(root_tag: &str, location: &str) -> String {
    let scope = match root_tag {
        "HKCU" => crate::i18n::l("Kullanıcı Kaydı", "User registry"),
        "HKCU32" => crate::i18n::l("Kullanıcı Kaydı (32-bit)", "User registry (32-bit)"),
        "HKLM" => crate::i18n::l("Sistem Kaydı", "System registry"),
        "HKLM32" => crate::i18n::l("Sistem Kaydı (32-bit)", "System registry (32-bit)"),
        "FUSER" => crate::i18n::l("Kullanıcı Başlangıç Klasörü", "User Startup folder"),
        "FMACHINE" => crate::i18n::l("Tüm Kullanıcılar Klasörü", "All Users folder"),
        _ => root_tag,
    };
    let loc = match location {
        "RunOnce" => "RunOnce",
        "StartupFolder" => crate::i18n::l("Başlangıç Klasörü", "Startup folder"),
        "ScheduledTask" => crate::i18n::l("Zamanlanmış Görev", "Scheduled task"),
        _ => "Run",
    };
    format!("{} • {}", scope, loc)
}

fn display_name(entry_name: &str, command: &str) -> String {
    let name = entry_name.trim();
    let looks_bad = name.is_empty()
        || name.starts_with('{')
        || name.contains('\\')
        || name.contains('/')
        || name.len() > 80
        || name.eq_ignore_ascii_case("default");
    if looks_bad {
        exe_display_name(command).unwrap_or_else(|| name.to_string())
    } else {
        name.to_string()
    }
}

fn exe_display_name(command: &str) -> Option<String> {
    let cmd = command.trim();
    let token = if let Some(rest) = cmd.strip_prefix('"') {
        rest.split('"').next()?
    } else {
        cmd.split_whitespace().next()?
    };
    let token = token.trim().trim_matches('"');
    let stem = Path::new(token).file_stem()?.to_string_lossy().to_string();
    if stem.is_empty() {
        None
    } else {
        Some(stem)
    }
}

// ---------- Yayıncı (Publisher) çözümleme ----------

/// Komut satırından çalıştırılabilir dosya yolunu çıkarır.
/// Tırnaksız ve boşluk içeren yolları da doğru çözer:
/// `.exe` sonuna kadar olan öneki mevcut bir dosyayla eşleştirir.
pub(crate) fn resolve_exe_path(command: &str) -> Option<PathBuf> {
    let cmd = command.trim();

    // 1) Tırnaklı ilk argüman
    if let Some(rest) = cmd.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            let candidate = PathBuf::from(expand_env_vars(rest[..end].trim()));
            if is_exe_file(&candidate) {
                return Some(candidate);
            }
        }
    }

    // 2) ".exe" geçen önekleri dene (tırnaksız boşluklu yollar için)
    let lower = cmd.to_lowercase();
    for (idx, _) in lower.match_indices(".exe") {
        let end = idx + 4;
        let candidate_str = cmd[..end].trim().trim_matches('"');
        let candidate = PathBuf::from(expand_env_vars(candidate_str));
        if is_exe_file(&candidate) {
            return Some(candidate);
        }
    }

    // 3) İlk token yedek (basit durumlar)
    let token = cmd.split_whitespace().next()?;
    let candidate = PathBuf::from(expand_env_vars(token.trim_matches('"')));
    if is_exe_file(&candidate) {
        return Some(candidate);
    }
    None
}

fn is_exe_file(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .eq_ignore_ascii_case("exe");
    ext && path.is_file()
}

/// %VAR% biçimindeki ortam değişkenlerini genişletir.
fn expand_env_vars(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) if end > 0 => {
                let name = &after[..end];
                match std::env::var(name) {
                    Ok(v) => out.push_str(&v),
                    Err(_) => {
                        out.push('%');
                        out.push_str(name);
                        out.push('%');
                    }
                }
                rest = &after[end + 1..];
            }
            _ => {
                out.push('%');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Çalıştırılabilir/dll/ico dosyasından uygulama simgesini (PNG data URI) çıkarmaya çalışır.
#[cfg(windows)]
pub(crate) fn extract_icon_data_uri(exe_path: &Path) -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    if !exe_path.exists() { return None; }
    let p = exe_path.to_string_lossy().to_string();
    // PowerShell + System.Drawing: .ico dosyaları, exe/dll kaynak ikonları ve resim dosyaları için dene.
    let script = r#"try {
  $p=$env:DEEP_CLEAN_ICON_PATH
  if([string]::IsNullOrWhiteSpace($p) -or !(Test-Path -LiteralPath $p)){ exit 0 }
  Add-Type -AssemblyName System.Drawing -ErrorAction Stop
  $ext=[IO.Path]::GetExtension($p).ToLowerInvariant()
  $bmp=$null; $icon=$null; $img=$null
  try {
    if($ext -eq '.ico'){
      try { $icon=New-Object System.Drawing.Icon($p, 256, 256) } catch { $icon=New-Object System.Drawing.Icon($p) }
      if($icon -ne $null){ $bmp=$icon.ToBitmap() }
    } elseif($ext -eq '.png' -or $ext -eq '.jpg' -or $ext -eq '.jpeg' -or $ext -eq '.bmp'){
      $img=[System.Drawing.Image]::FromFile($p)
      $bmp=New-Object System.Drawing.Bitmap $img
    } else {
      $icon=[System.Drawing.Icon]::ExtractAssociatedIcon($p)
      if($icon -ne $null){ $bmp=$icon.ToBitmap() }
    }
  } catch {}
  if($bmp -eq $null){
    try { $icon=[System.Drawing.Icon]::ExtractAssociatedIcon($p); if($icon -ne $null){ $bmp=$icon.ToBitmap() } } catch {}
  }
  if($bmp -eq $null){ exit 0 }
  $ms=New-Object System.IO.MemoryStream
  $bmp.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png)
  [Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))
  try{ $ms.Dispose() }catch{}; try{ if($bmp){$bmp.Dispose()} }catch{}; try{ if($icon){$icon.Dispose()} }catch{}; try{ if($img){$img.Dispose()} }catch{}
} catch {}"#;
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", script])
        .env("DEEP_CLEAN_ICON_PATH", &p)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() { return None; }
    let b64 = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if b64.is_empty() { None } else { Some(format!("data:image/png;base64,{}", b64)) }
}

#[cfg(not(windows))]
pub(crate) fn extract_icon_data_uri(_exe_path: &Path) -> Option<String> { None }

fn icon_cache_key(exe_path: &Path) -> Option<String> {
    let meta = std::fs::metadata(exe_path).ok()?;
    let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    let size = meta.len();
    let p = exe_path.to_string_lossy().to_lowercase();
    Some(format!("{}|{}|{}", p, mtime, size))
}

pub(crate) fn extract_icon_cached(exe_path: &Path, db: &crate::database::DatabaseManager) -> Option<String> {
    if let Some(key) = icon_cache_key(exe_path) {
        if let Ok(Some(icon)) = db.get_cached_icon(&key) {
            return Some(icon);
        }
        let icon = extract_icon_data_uri(exe_path)?;
        let _ = db.set_cached_icon(&key, &icon);
        return Some(icon);
    }
    extract_icon_data_uri(exe_path)
}

/// Başlangıç öğesinin yayıncısını döndürür (CCleaner'daki Publisher sütunu).
fn publisher_for_item(location: &str, command: &str) -> String {
    let _ = location;
    let Some(exe) = resolve_exe_path(command) else {
        return "-".to_string();
    };
    version_company(&exe).unwrap_or_else(|| "-".to_string())
}

/// exe'nin Windows sürüm bilgisinden şirket/ürün adını okur.
fn version_company(path: &Path) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let size = GetFileVersionInfoSizeW(wide.as_ptr(), ptr::null_mut());
        if size == 0 {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        if GetFileVersionInfoW(wide.as_ptr(), 0, size, buf.as_mut_ptr() as *mut _) == 0 {
            return None;
        }

        // \VarFileInfo\Translation -> (lang, codepage) çiftleri
        let trans = to_wide(r"\VarFileInfo\Translation");
        let mut tbuf: *mut std::ffi::c_void = ptr::null_mut();
        let mut tlen: u32 = 0;
        if VerQueryValueW(
            buf.as_ptr() as *const _,
            trans.as_ptr(),
            &mut tbuf,
            &mut tlen,
        ) == 0
            || tbuf.is_null()
        {
            return None;
        }
        let pair_count = (tlen as usize) / 4;
        let pairs = std::slice::from_raw_parts(tbuf as *const u32, pair_count);

        for &pair in pairs {
            // DWORD: low word = codepage, high word = lang (bazı kaynaklarda ters)
            // Her iki yorumu da dene.
            let combos = [(pair >> 16, pair & 0xFFFF), (pair & 0xFFFF, pair >> 16)];
            'outer: for &(lang, cp) in &combos {
                for key in ["CompanyName", "ProductName", "FileDescription"] {
                    let sub = to_wide(&format!(
                        "\\StringFileInfo\\{:04x}{:04x}\\{}",
                        lang, cp, key
                    ));
                    let mut vbuf: *mut std::ffi::c_void = ptr::null_mut();
                    let mut vlen: u32 = 0;
                    if VerQueryValueW(
                        buf.as_ptr() as *const _,
                        sub.as_ptr(),
                        &mut vbuf,
                        &mut vlen,
                    ) == 0
                        || vbuf.is_null()
                    {
                        continue;
                    }
                    // Değer UTF-16 null-terminated string'dir; ilk NUL'a kadar oku.
                    let max_units = (vlen as usize).clamp(2, 1024);
                    let raw = std::slice::from_raw_parts(vbuf as *const u16, max_units);
                    let end = raw.iter().position(|&u| u == 0).unwrap_or(raw.len());
                    let s = String::from_utf16_lossy(&raw[..end])
                        .trim()
                        .to_string();
                    if !s.is_empty() {
                        return Some(s);
                    }
                }
                // Bu kombinasyon için en az bir anahtar bulunamadı; diğerini dene.
                continue 'outer;
            }
        }
    }
    None
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn classify_impact(name: &str, command: &str) -> (StartupImpact, String) {
    let hay = format!("{} {}", name, command).to_lowercase();

    const HIGH: &[&str] = &[
        "onedrive", "dropbox", "googledrive", "google drive", "megasync", "pcloud",
        "resilio", "syncthing", "spotify", "discord", "msteams", "teams.exe",
        "epicgames", "epic games", "steam.exe", "steamapps", "ubisoft", "battle.net",
        "riotclient", "riot client", "valorant", "nvidia", "amdsoftware",
        "amd external", "razer", "icue", "corsair", "armourycrate", "wallpaperengine",
        "wallpaper engine", "creative cloud", "adobe creative", "ccxprocess",
        "xbox", "gamebar", "utorrent", "bittorrent", "qbittorrent", "deluge",
    ];
    const MEDIUM: &[&str] = &[
        "chrome", "msedge", "microsoftedge", "firefox", "brave", "opera", "vivaldi",
        "chromium", "adobe", "acrobat", "adobe collab", "officeclicktorun",
        "officebackgroundtask", "javaw", "python", "node.exe", "npm", "docker",
        "vmware", "virtualbox", "teamviewer", "anydesk", "splashtop", "hamachi",
        "rustdesk", "tailscale", "crashplan", "carbonite", "icloud", "itunes",
        "skype", "zoom", "webex", "slack", "notion", "obs64", "obs.exe", "elgato",
        "logioptions", "logitech", "ghub", "surface", "phone link", "crossdevice",
        "nahimic", "dts", "maxxaudio", "sonic studio",
    ];

    if HIGH.iter().any(|k| hay.contains(k)) {
        (
            StartupImpact::High,
            crate::i18n::t(
                "Arka planda belirgin kaynak tüketebilir; açılış süresini uzatabilir. Genellikle devre dışı bırakıldığında bir sorun oluşmaz.",
                "Can consume significant background resources; can slow startup. Disabling it usually causes no problem.",
            ),
        )
    } else if MEDIUM.iter().any(|k| hay.contains(k)) {
        (
            StartupImpact::Medium,
            crate::i18n::t(
                "Orta düzey arka plan yükü; senkronizasyon, bildirim veya yardımcı özellikler çalışmayabilir.",
                "Medium-level background load; sync, notifications or helper features may not work.",
            ),
        )
    } else {
        (
            StartupImpact::Low,
            crate::i18n::t(
                "Hafif arka plan işlemi; devre dışı bırakmanın etkisi minimaldir.",
                "Lightweight background task; disabling has minimal effect.",
            ),
        )
    }
}

/// Windows güvenliği veya güncelleme altyapısını bozan zamanlanmış görevleri korur.
fn task_is_protected(task_path: &str) -> bool {
    let p = task_path.to_lowercase().replace('/', "\\");
    const PROTECTED_TASKS: &[&str] = &[
        "windows defender",
        "defender\\",
        "updateorchestrator",
        "exploitguard",
        "smartscreen",
        "reboot",
        "scheduledefrag",
        "silentcleanup",
        "device information\\",
        "windows error reporting\\",
    ];
    PROTECTED_TASKS.iter().any(|k| p.contains(k))
}

fn is_protected_entry(name: &str, command: &str) -> bool {
    let hay = format!("{} {}", name, command).to_lowercase().replace('/', "\\");

    // Windows güvenlik ve giriş bileşenleri
    const PROTECTED_KEYWORDS: &[&str] = &[
        "securityhealth",
        "windowss defender",
        "msmpeng",
        "smartscreen",
        "ctfmon",
        "tabtip",
        "textinputhost",
        "diskavo",
        "deep-clean",
        "deep_clean",
        "deep clean",
    ];
    if PROTECTED_KEYWORDS.iter().any(|k| hay.contains(k)) {
        return true;
    }

    // Sistem dizini altındaki çalıştırılabilirler
    const SYSTEM_MARKERS: &[&str] = &[
        "c:\\windows",
        "%systemroot%",
        "%windir%",
        "\\windows\\system32",
        "\\windows\\syswow64",
        "system32\\",
    ];
    SYSTEM_MARKERS.iter().any(|k| hay.contains(k))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_item_key_format() {
        let k = format!("{}|{}|{}", "HKCU", "Run", "Spotify");
        let parts: Vec<&str> = k.split('|').collect();
        assert_eq!(parts, vec!["HKCU", "Run", "Spotify"]);
    }

    #[test]
    fn test_classify_impact() {
        assert_eq!(
            classify_impact("Spotify", "C:\\Users\\x\\Spotify.exe").0,
            StartupImpact::High
        );
        assert_eq!(
            classify_impact("Steam", "steam.exe -silent").0,
            StartupImpact::High
        );
        assert_eq!(
            classify_impact("Docker Desktop", "docker desktop.exe").0,
            StartupImpact::Medium
        );
        assert_eq!(
            classify_impact("BilinmeyenArac", "C:\\tools\\arac.exe").0,
            StartupImpact::Low
        );
    }

    #[test]
    fn test_is_protected_entry() {
        assert!(is_protected_entry(
            "SecurityHealth",
            "C:\\Windows\\System32\\SecurityHealthSystray.exe"
        ));
        assert!(is_protected_entry("Herhangi", "C:\\Windows\\System32\\taskhostw.exe"));
        assert!(is_protected_entry("DEEP CLEAN", "deep-clean.exe"));
        assert!(!is_protected_entry("Spotify", "C:\\Users\\x\\Spotify.exe"));
    }

    #[test]
    fn test_display_name() {
        assert_eq!(display_name("Spotify", "C:\\x\\Spotify.exe"), "Spotify");
        assert_eq!(
            display_name("{1A2B3C}", "\"C:\\Program Files\\App\\app.exe\" /s"),
            "app"
        );
        assert_eq!(
            display_name("default", "C:\\tools\\arac.exe --flag"),
            "arac"
        );
    }

    #[test]
    fn test_source_label() {
        let run = source_label("HKCU", "Run");
        assert!(
            run == "User registry • Run" || run == "Kullanıcı Kaydı • Run",
            "unexpected run label: {run}"
        );
        let folder = source_label("FUSER", "StartupFolder");
        assert!(
            folder == "User Startup folder • Startup folder"
                || folder == "Kullanıcı Başlangıç Klasörü • Başlangıç Klasörü",
            "unexpected folder label: {folder}"
        );
    }

    #[test]
    fn test_requires_elevation() {
        assert!(!requires_elevation("HKCU"));
        assert!(!requires_elevation("FUSER"));
        assert!(requires_elevation("HKLM"));
        assert!(requires_elevation("HKLM32"));
        assert!(requires_elevation("FMACHINE"));
    }

    #[test]
    fn test_version_company_real_exe() {
        // Yayıncı okuma gerçek bir Windows exe'si üzerinde doğrulanır.
        let np = Path::new(r"C:\Windows\System32\notepad.exe");
        if np.is_file() {
            let company = version_company(np);
            assert!(company.is_some(), "sürüm bilgisi okunamadı");
            println!("notepad publisher: {:?}", company);
        }
    }

    #[test]
    fn test_resolve_exe_path_unquoted_spaces() {
        // Tırnaksız ve boşluklu yol
        let p = resolve_exe_path(r"C:\Windows\System32\notepad.exe /x");
        assert!(p.is_some());
    }

    #[test]
    fn test_command_to_reg_value_types() {
        let plain = command_to_reg_value("C:\\tools\\app.exe");
        assert_eq!(plain.vtype, RegType::REG_SZ);
        let expand = command_to_reg_value("%USERPROFILE%\\app.exe");
        assert_eq!(expand.vtype, RegType::REG_EXPAND_SZ);
        // UTF-16LE + null sonlandırıcı
        assert_eq!(plain.bytes.len() % 2, 0);
        assert_eq!(plain.bytes.last(), Some(&0));
    }
}
