//! Windows bileşen deposu / güncelleme önbelleği analizi.
//!
//! Yalnızca **okuma** yapar: DISM analizi, klasör boyutları ve tahmini
//! kazanılabilir alan raporlanır. Hiçbir dosya veya bileşen bu modülde
//! silinmez; temizlik kararı kullanıcıya (Windows Araçları / DISM) bırakılır.

use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
pub struct WindowsComponentsReport {
    /// Uygulama yönetici olarak mı çalışıyor (DISM analizi bunu gerektirir)?
    pub elevated: bool,
    /// DISM "bileşen deposunun gerçek boyutu" (bayt).
    pub component_store_bytes: Option<u64>,
    /// DISM "geri kazanılabilir paketler" (bayt).
    pub reclaimable_bytes: Option<u64>,
    /// DISM "yedekler ve devre dışı özellikler" (bayt).
    pub backups_bytes: Option<u64>,
    /// `Windows\SoftwareDistribution\Download` boyutu.
    pub update_cache_bytes: u64,
    /// Teslim iyileştirme (Delivery Optimization) önbelleği.
    pub delivery_cache_bytes: u64,
    /// `C:\Windows.old` (önceki kurulum yedeği) boyutu.
    pub windows_old_bytes: u64,
    /// DISM'in ham çıktısı (şeffaflık için arayüzde gösterilir).
    pub raw_output: String,
    /// Ek açıklamalar / uyarılar.
    pub notes: Vec<String>,
}

fn dir_size(path: &str) -> u64 {
    let p = Path::new(path);
    if !p.exists() {
        return 0;
    }
    walkdir::WalkDir::new(p)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

/// "123.45 MB" / "1.2 GB" gibi metinlerden bayt değeri çıkarır.
fn parse_size_mb(line: &str) -> Option<u64> {
    let lower = line.to_lowercase();
    let bytes: Vec<char> = lower.chars().collect();
    // Son sayıyı bul (ondalık ayırıcı . veya ,).
    let mut end = None;
    for (i, c) in bytes.iter().enumerate().rev() {
        if c.is_ascii_digit() {
            end = Some(i);
            break;
        }
    }
    let end = end?;
    let mut start = end;
    while start > 0 && (bytes[start - 1].is_ascii_digit() || bytes[start - 1] == '.' || bytes[start - 1] == ',') {
        start -= 1;
    }
    let num: String = bytes[start..=end].iter().collect();
    let value: f64 = num.replace(',', ".").parse().ok()?;
    let tail: String = bytes[end + 1..].iter().collect();
    let multiplier = if tail.contains("gb") {
        1024.0 * 1024.0 * 1024.0
    } else if tail.contains("mb") {
        1024.0 * 1024.0
    } else if tail.contains("kb") {
        1024.0
    } else {
        return None;
    };
    Some((value * multiplier) as u64)
}

/// Windows konsol komutlarının (DISM / PowerShell) çıktısı sistemin OEM veya
/// ANSI kod sayfasıyla gelir; UTF-8 sanılıp `from_utf8_lossy` ile okunursa
/// Türkçe karakterler bozulur ("Bileşen" → "Bile\u{FFFD}en"). Önce UTF-8
/// denenir, değilse OEM/ANSI kod sayfasıyla çözülür.
pub fn decode_console_output(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    #[cfg(windows)]
    {
        if let Some(s) = decode_with_codepage(bytes, 1) {
            return s;
        }
        if let Some(s) = decode_with_codepage(bytes, 0) {
            return s;
        }
    }
    String::from_utf8_lossy(bytes).to_string()
}

#[cfg(windows)]
fn decode_with_codepage(bytes: &[u8], codepage: u32) -> Option<String> {
    use windows_sys::Win32::Globalization::MultiByteToWideChar;
    let len = bytes.len() as i32;
    let needed = unsafe { MultiByteToWideChar(codepage, 0, bytes.as_ptr(), len, std::ptr::null_mut(), 0) };
    if needed <= 0 {
        return None;
    }
    let mut buf = vec![0u16; needed as usize];
    let written = unsafe { MultiByteToWideChar(codepage, 0, bytes.as_ptr(), len, buf.as_mut_ptr(), needed) };
    if written <= 0 {
        return None;
    }
    buf.truncate(written as usize);
    Some(String::from_utf16_lossy(&buf))
}

#[cfg(windows)]
fn run_dism_analyze() -> String {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    match Command::new("dism")
        .args(["/Online", "/Cleanup-Image", "/AnalyzeComponentStore"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(out) => {
            let mut text = decode_console_output(&out.stdout);
            if text.trim().is_empty() {
                text = decode_console_output(&out.stderr);
            }
            text
        }
        Err(e) => format!("DISM çalıştırılamadı: {}", e),
    }
}

#[cfg(not(windows))]
fn run_dism_analyze() -> String {
    "Bu analiz yalnızca Windows'ta desteklenir.".to_string()
}

pub fn analyze() -> WindowsComponentsReport {
    let elevated = {
        #[cfg(windows)]
        {
            crate::win_backup::is_elevated()
        }
        #[cfg(not(windows))]
        {
            false
        }
    };

    let raw_output = run_dism_analyze();
    let mut component_store_bytes = None;
    let mut reclaimable_bytes = None;
    let mut backups_bytes = None;

    for line in raw_output.lines() {
        let lower = line.to_lowercase();
        if lower.contains("actual size") || lower.contains("gerçek boyut") || lower.contains("gercek boyut") {
            component_store_bytes = parse_size_mb(line).or(component_store_bytes);
        } else if lower.contains("reclaimable") || lower.contains("geri kazanılabilir") || lower.contains("geri kazanilabilir") {
            reclaimable_bytes = parse_size_mb(line).or(reclaimable_bytes);
        } else if lower.contains("backups and disabled") || lower.contains("yedekler") {
            backups_bytes = parse_size_mb(line).or(backups_bytes);
        }
    }

    let update_cache_bytes = dir_size(r"C:\Windows\SoftwareDistribution\Download");
    let delivery_cache_bytes = dir_size(
        r"C:\Windows\ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization",
    );
    let windows_old_bytes = dir_size(r"C:\Windows.old");

    let mut notes = Vec::new();
    if !elevated {
        notes.push(
            "DISM analizi yönetici izni gerektirir. Yönetici olarak çalıştırırsanız bileşen deposu ayrıntıları da dolar."
                .to_string(),
        );
    }
    if raw_output.contains("Error") || raw_output.contains("Hata") {
        notes.push("DISM analizi tamamlanamadı; ham çıktıyı kontrol edin.".to_string());
    }
    notes.push(
        "Bu ekran yalnızca rapor üretir. Bileşen deposunu küçültmek Windows'un kendi aracıyla (DISM /StartComponentCleanup) ve bilinçli olarak yapılmalıdır."
            .to_string(),
    );

    WindowsComponentsReport {
        elevated,
        component_store_bytes,
        reclaimable_bytes,
        backups_bytes,
        update_cache_bytes,
        delivery_cache_bytes,
        windows_old_bytes,
        raw_output,
        notes,
    }
}

#[tauri::command]
pub async fn analyze_windows_components() -> Result<WindowsComponentsReport, String> {
    tauri::async_runtime::spawn_blocking(analyze)
        .await
        .map_err(|e| format!("Analiz iptal edildi: {}", e))
}
