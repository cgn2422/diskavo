//! Alt+Q Komut Paleti arka ucu: kurulu uygulama listesi, dosya indeksi/arama ve güvenli "aç/odakla" eylemleri.
//!
//! CPU/RAM duyarlılığı: dosya indeksi yalnızca ilk dosya araması istendiğinde arka plan iş parçacığında kurulur;
//! sınırlıdır (en çok `MAX_ENTRIES` kayıt, kısıtlı derinlik, zaman bütçesi) ve arama sırasında 90 sn'den eskiyse
//! (ya da sonuç boşsa 5 sn'den eskiyse) yenilenir.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const MAX_ENTRIES: usize = 80_000;
const MAX_DEPTH: usize = 6;
const WALK_BUDGET: Duration = Duration::from_secs(12);
/// Arama sırasında indeks bundan eskiyse arka planda yenilenir (yeni dosyalar aranabilsin).
const SEARCH_REFRESH_AGE: Duration = Duration::from_secs(90);
const APPS_TTL: Duration = Duration::from_secs(30 * 60);

// ------------------------------------------------------------------ metin yardımcıları

/// Küçük harf + Türkçe karakterleri ASCII'ye indirger ("Özgeçmiş" → "ozgecmis").
pub fn fold(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'İ' | 'I' | 'ı' | 'i' => 'i',
            'Ş' | 'ş' => 's',
            'Ğ' | 'ğ' => 'g',
            'Ü' | 'ü' => 'u',
            'Ö' | 'ö' => 'o',
            'Ç' | 'ç' => 'c',
            other => other.to_lowercase().next().unwrap_or(other),
        })
        .collect()
}

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

// ------------------------------------------------------------------ uygulamalar

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaletteApp {
    pub name: String,
    /// shell:AppsFolder kimliği (AppID)
    pub id: String,
}

static APPS: OnceLock<Mutex<Option<(Instant, Vec<PaletteApp>)>>> = OnceLock::new();

#[cfg(windows)]
fn hidden_powershell(script: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    let wrapped = format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; {script}");
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &wrapped])
        .creation_flags(0x0800_0000)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// `Get-StartApps` çıktısı (Başlat menüsündeki her şey: klasik + Mağaza uygulamaları).
fn parse_start_apps(json: &str) -> Vec<PaletteApp> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return Vec::new() };
    let arr = match v {
        serde_json::Value::Array(a) => a,
        serde_json::Value::Object(_) => vec![v],
        _ => return Vec::new(),
    };
    let mut out: Vec<PaletteApp> = arr
        .iter()
        .filter_map(|o| {
            let name = o.get("Name")?.as_str()?.trim().to_string();
            let id = o.get("AppID")?.as_str()?.trim().to_string();
            if name.is_empty() || id.is_empty() {
                return None;
            }
            let lower = fold(&name);
            // Kaldırıcı/yardım/lisans gibi gürültü kayıtlarını ele
            if ["uninstall", "kaldir", "readme", "license", "lisans", "release notes", "documentation"].iter().any(|n| lower.contains(n)) {
                return None;
            }
            Some(PaletteApp { name, id })
        })
        .collect();
    out.sort_by(|a, b| fold(&a.name).cmp(&fold(&b.name)));
    out.dedup_by(|a, b| fold(&a.name) == fold(&b.name));
    out
}

pub fn list_apps(force: bool) -> Vec<PaletteApp> {
    let cell = APPS.get_or_init(|| Mutex::new(None));
    {
        let g = cell.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, list)) = g.as_ref() {
            if !force && at.elapsed() < APPS_TTL {
                return list.clone();
            }
        }
    }
    #[cfg(windows)]
    let list = hidden_powershell("Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress")
        .map(|j| parse_start_apps(&j))
        .unwrap_or_default();
    #[cfg(not(windows))]
    let list: Vec<PaletteApp> = Vec::new();
    if !list.is_empty() {
        *cell.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), list.clone()));
    }
    list
}

/// Başlat menüsü uygulamasını başlatır. Kimlik, `list_apps` çıktısında bulunmalıdır (rastgele komut çalıştırılmaz).
pub fn launch_app(id: &str) -> Result<(), String> {
    let known = list_apps(false).iter().any(|a| a.id == id);
    if !known {
        return Err("Bilinmeyen uygulama".into());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("shell:AppsFolder\\{id}"))
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        Err("Desteklenmiyor".into())
    }
}

// ------------------------------------------------------------------ dosya indeksi

struct Entry {
    path: String,
    name: String,
    fold: String,
    mtime: i64,
    is_dir: bool,
}

#[derive(Default)]
struct FileIndex {
    entries: Vec<Entry>,
    built_at: Option<Instant>,
}

static INDEX: OnceLock<Mutex<FileIndex>> = OnceLock::new();
static BUILDING: AtomicBool = AtomicBool::new(false);

fn index() -> &'static Mutex<FileIndex> {
    INDEX.get_or_init(|| Mutex::new(FileIndex::default()))
}

const SKIP_DIRS: &[&str] = &[
    "node_modules", ".git", ".svn", ".hg", "__pycache__", "target", "bin", "obj", "venv", ".venv", ".cache", ".gradle", ".next",
    "appdata", "$recycle.bin", "system volume information", ".idea", ".vs", "site-packages",
];

fn index_roots() -> Vec<PathBuf> {
    let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) else { return Vec::new() };
    let mut roots: Vec<PathBuf> = ["Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music"].iter().map(|d| home.join(d)).collect();
    for d in ["source", "repos", "projects", "projeler", "dev", "code", "work"] {
        roots.push(home.join(d));
    }
    for var in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        if let Some(od) = std::env::var_os(var).map(PathBuf::from) {
            for d in ["Desktop", "Documents", "Pictures"] {
                roots.push(od.join(d));
            }
        }
    }
    roots.sort();
    roots.dedup();
    roots.into_iter().filter(|p| p.is_dir()).collect()
}

fn is_hidden_or_system(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x6 != 0
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        false
    }
}

/// Genişlik öncelikli (BFS) tarama: her kök için adil bir kayıt payı ayrılır; böylece tek bir dev klasör
/// (ör. Masaüstündeki oyun klasörü) diğer kökleri aç bırakmaz. Sığ dosyalar her zaman önce indekslenir.
fn build_index_blocking(roots: &[PathBuf]) -> Vec<Entry> {
    build_index_capped(roots, MAX_ENTRIES, 8_000)
}

fn build_index_capped(roots: &[PathBuf], max_entries: usize, min_share: usize) -> Vec<Entry> {
    use std::collections::VecDeque;
    let started = Instant::now();
    let mut out: Vec<Entry> = Vec::new();
    let share = (max_entries / roots.len().max(1)).max(min_share);
    for root in roots {
        let root_cap = (out.len() + share).min(max_entries);
        let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
        queue.push_back((root.clone(), 0));
        while let Some((dir, depth)) = queue.pop_front() {
            if out.len() >= root_cap || started.elapsed() > WALK_BUDGET {
                break;
            }
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            for entry in rd.flatten() {
                if out.len() >= root_cap {
                    break;
                }
                let Ok(meta) = entry.metadata() else { continue };
                if meta.file_type().is_symlink() || is_hidden_or_system(&meta) {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                let path = entry.path();
                if meta.is_dir() {
                    let lower = name.to_lowercase();
                    if SKIP_DIRS.contains(&lower.as_str()) {
                        continue;
                    }
                    if depth + 1 < MAX_DEPTH {
                        queue.push_back((path.clone(), depth + 1));
                    }
                }
                let mtime = meta.modified().ok().and_then(|m| m.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0);
                out.push(Entry { fold: fold(&name), name, path: path.to_string_lossy().to_string(), mtime, is_dir: meta.is_dir() });
            }
        }
        if started.elapsed() > WALK_BUDGET {
            break;
        }
    }
    out
}

/// İndeks `max_age`'den eskiyse (ya da hiç yoksa) arka planda (düşük öncelik) yeniden kurar. Hemen döner.
fn refresh_if_older(max_age: Duration) {
    let stale = {
        let g = index().lock().unwrap_or_else(|e| e.into_inner());
        g.built_at.map_or(true, |t| t.elapsed() > max_age)
    };
    if !stale || BUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        // Çökme olsa bile "kuruluyor" bayrağı takılı kalmasın
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                BUILDING.store(false, Ordering::SeqCst);
            }
        }
        let _guard = Reset;
        // Not: iş ~0,2 sn sürer; düşük öncelik, yoğun CPU'da (oyun) iş parçacığını aç bırakıp indeksi eskitiyordu.
        let entries = build_index_blocking(&index_roots());
        let mut g = index().lock().unwrap_or_else(|e| e.into_inner());
        g.entries = entries;
        g.built_at = Some(Instant::now());
    });
}

/// Gerekirse arka planda indeks kurar/tazeler. Hemen döner.
pub fn ensure_index() {
    refresh_if_older(SEARCH_REFRESH_AGE);
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileHit {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub mtime: i64,
    pub score: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileSearch {
    pub hits: Vec<FileHit>,
    pub ready: bool,
    pub building: bool,
    pub count: usize,
}

/// Bir kaydın sorguya puanı (0 = eşleşmedi). Tüm jetonlar adda geçmeli; ad başı/sözcük başı/tam eşleşme ödüllendirilir.
fn score_entry(e: &Entry, tokens: &[String], now: i64) -> f32 {
    let mut score = 0.0f32;
    for tk in tokens {
        let Some(pos) = e.fold.find(tk.as_str()) else { return 0.0 };
        let word_start = pos == 0 || !e.fold.as_bytes()[pos - 1].is_ascii_alphanumeric();
        score += if e.fold == *tk { 100.0 } else if pos == 0 { 60.0 } else if word_start { 40.0 } else { 15.0 };
        score += (tk.len() as f32 / e.fold.len().max(1) as f32) * 20.0; // adın ne kadarını kapsıyor
    }
    // Yakın zamanda değişen dosyalar öne geçer (en çok +12)
    let age_days = ((now - e.mtime).max(0) as f32) / 86400.0;
    score += 12.0 / (1.0 + age_days / 14.0);
    if e.is_dir {
        score -= 3.0;
    }
    score
}

pub fn search_files(query: &str, limit: usize) -> FileSearch {
    ensure_index();
    let tokens: Vec<String> = fold(query).split_whitespace().map(|s| s.to_string()).collect();
    let (hits, ready, count) = {
        let g = index().lock().unwrap_or_else(|e| e.into_inner());
        let ready = g.built_at.is_some();
        let count = g.entries.len();
        if tokens.is_empty() || !ready {
            (Vec::new(), ready, count)
        } else {
            let now = now_secs();
            let mut scored: Vec<(f32, &Entry)> = g.entries.iter().filter_map(|e| { let s = score_entry(e, &tokens, now); (s > 0.0).then_some((s, e)) }).collect();
            scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
            scored.truncate(limit.clamp(1, 100));
            let hits: Vec<FileHit> = scored
                .into_iter()
                .map(|(score, e)| FileHit { name: e.name.clone(), path: e.path.clone(), is_dir: e.is_dir, mtime: e.mtime, score })
                .collect();
            (hits, ready, count)
        }
    };
    // Sonuç yoksa dosya yeni oluşturulmuş olabilir: indeks 5 sn'den eskiyse arka planda yenile (arayüz yeniden dener).
    if ready && hits.is_empty() && !tokens.is_empty() {
        refresh_if_older(Duration::from_secs(5));
    }
    FileSearch { hits, ready, building: BUILDING.load(Ordering::SeqCst), count }
}

// ------------------------------------------------------------------ eylemler

/// Dosya/klasörü varsayılan uygulamayla açar. Yalnızca var olan yollar; çalıştırılabilir/betik türleri engellenir.
pub fn open_path(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if !p.exists() {
        return Err("Yol bulunamadı".into());
    }
    if p.is_file() {
        let ext = p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
        if ["exe", "bat", "cmd", "ps1", "vbs", "js", "jse", "wsf", "msi", "scr", "com", "pif", "reg", "hta", "lnk"].contains(&ext.as_str()) {
            return Err("Güvenlik: çalıştırılabilir dosya türleri paletten açılmaz; klasörde göster'i kullanın".into());
        }
    }
    open::that(p).map_err(|e| e.to_string())
}

pub fn reveal_path(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if !p.exists() {
        return Err("Yol bulunamadı".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let target = path.trim_end_matches(['\\', '/']);
        if p.is_dir() {
            std::process::Command::new("explorer.exe").arg(target).spawn().map(|_| ()).map_err(|e| e.to_string())
        } else {
            std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{target}\"")).spawn().map(|_| ()).map_err(|e| e.to_string())
        }
    }
    #[cfg(not(windows))]
    {
        open::that(p.parent().unwrap_or(p)).map_err(|e| e.to_string())
    }
}

/// Bir pencereyi öne getirir (küçültülmüşse geri yükler). Windows'un ön plan kilidini aşmak için kısa bir Alt tuşu vurgusu kullanır.
#[cfg(windows)]
pub fn focus_window(hwnd: isize) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYEVENTF_KEYUP, VK_MENU};
    use windows_sys::Win32::UI::WindowsAndMessaging::{BringWindowToTop, IsIconic, IsWindow, SetForegroundWindow, ShowWindow, SW_RESTORE};
    unsafe {
        let h = hwnd as _;
        if IsWindow(h) == 0 {
            return false;
        }
        if IsIconic(h) != 0 {
            ShowWindow(h, SW_RESTORE);
        }
        keybd_event(VK_MENU as u8, 0, 0, 0);
        keybd_event(VK_MENU as u8, 0, KEYEVENTF_KEYUP, 0);
        BringWindowToTop(h);
        SetForegroundWindow(h) != 0
    }
}
#[cfg(not(windows))]
pub fn focus_window(_hwnd: isize) -> bool {
    false
}

/// İzin verilen sistem eylemleri: `lock`, `task_manager`, `settings:<sayfa>`.
pub fn run_system(action: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        match action {
            "lock" => std::process::Command::new("rundll32.exe").args(["user32.dll,LockWorkStation"]).creation_flags(0x0800_0000).spawn().map(|_| ()).map_err(|e| e.to_string()),
            "task_manager" => std::process::Command::new("taskmgr.exe").spawn().map(|_| ()).map_err(|e| e.to_string()),
            a if a.starts_with("settings:") => {
                let page = &a["settings:".len()..];
                if page.is_empty() || !page.chars().all(|c| c.is_ascii_lowercase() || c == '-') {
                    return Err("Geçersiz ayar sayfası".into());
                }
                open::that(format!("ms-settings:{page}")).map_err(|e| e.to_string())
            }
            _ => Err("Bilinmeyen eylem".into()),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = action;
        Err("Desteklenmiyor".into())
    }
}

fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Varsayılan tarayıcıda web araması açar (yalnızca kullanıcı açıkça seçtiğinde çağrılır).
pub fn web_search(query: &str) -> Result<(), String> {
    let q = query.trim();
    if q.is_empty() || q.len() > 300 {
        return Err("Geçersiz sorgu".into());
    }
    open::that(format!("https://www.google.com/search?q={}", url_encode(q))).map_err(|e| e.to_string())
}

/// Odak önceki pencereye döndükten sonra Ctrl+V gönderir (pano geçmişinden "yapıştır").
#[cfg(windows)]
pub fn send_paste() {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYEVENTF_KEYUP, VK_CONTROL};
    const VK_V: u8 = 0x56;
    unsafe {
        keybd_event(VK_CONTROL as u8, 0, 0, 0);
        keybd_event(VK_V, 0, 0, 0);
        keybd_event(VK_V, 0, KEYEVENTF_KEYUP, 0);
        keybd_event(VK_CONTROL as u8, 0, KEYEVENTF_KEYUP, 0);
    }
}
#[cfg(not(windows))]
pub fn send_paste() {}

// ------------------------------------------------------------------ Tauri komutları

#[tauri::command]
pub async fn palette_apps(force: Option<bool>) -> Vec<PaletteApp> {
    tauri::async_runtime::spawn_blocking(move || list_apps(force.unwrap_or(false))).await.unwrap_or_default()
}

#[tauri::command]
pub async fn palette_launch_app(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || launch_app(&id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn palette_search_files(query: String, limit: Option<usize>) -> FileSearch {
    tauri::async_runtime::spawn_blocking(move || search_files(&query, limit.unwrap_or(30)))
        .await
        .unwrap_or(FileSearch { hits: Vec::new(), ready: false, building: false, count: 0 })
}

#[tauri::command]
pub async fn palette_open_path(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_path(&path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn palette_reveal(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || reveal_path(&path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn palette_focus_window(hwnd: isize) -> bool {
    tauri::async_runtime::spawn_blocking(move || focus_window(hwnd)).await.unwrap_or(false)
}

#[tauri::command]
pub async fn palette_system(action: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || run_system(&action)).await.map_err(|e| e.to_string())?
}

/// Ana pencereyi öne getirir ve (varsa) belirtilen sayfaya yönlendirir (`navigate-tab` olayı).
#[tauri::command]
pub async fn palette_open_main(app: tauri::AppHandle, tab: Option<String>) -> Result<(), String> {
    use tauri::{Emitter, Manager};
    let w = app.get_webview_window("main").ok_or_else(|| "Ana pencere yok".to_string())?;
    let _ = w.show();
    let _ = w.unminimize();
    let _ = w.set_focus();
    if let Some(t) = tab {
        if t.is_empty() || t.len() > 40 || !t.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
            return Err("Geçersiz sayfa".into());
        }
        let _ = app.emit("navigate-tab", t);
    }
    Ok(())
}

/// Kısa bir gecikmeyle (panelin gizlenip odağın önceki pencereye dönmesi için) Ctrl+V gönderir.
#[tauri::command]
pub async fn palette_paste(delay_ms: Option<u64>) {
    let d = delay_ms.unwrap_or(220).clamp(50, 1500);
    let _ = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_millis(d));
        send_paste();
    })
    .await;
}

#[tauri::command]
pub async fn palette_web_search(query: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || web_search(&query)).await.map_err(|e| e.to_string())?
}

// ------------------------------------------------------------------ testler

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(name: &str, is_dir: bool, mtime: i64) -> Entry {
        Entry { path: format!("C:\\x\\{name}"), name: name.to_string(), fold: fold(name), mtime, is_dir }
    }
    fn toks(q: &str) -> Vec<String> {
        fold(q).split_whitespace().map(|s| s.to_string()).collect()
    }

    #[test]
    fn fold_handles_turkish() {
        assert_eq!(fold("Özgeçmiş ŞÜĞİI"), "ozgecmis sugii");
    }

    #[test]
    fn scoring_prefers_prefix_and_whole_word_and_requires_all_tokens() {
        let now = 1_700_000_000;
        let a = entry("fatura_mart.pdf", false, now);
        let b = entry("eski_fatura.pdf", false, now);
        let c = entry("rapor.pdf", false, now);
        let ta = toks("fatura");
        assert!(score_entry(&a, &ta, now) > score_entry(&b, &ta, now), "ad başı eşleşme daha yüksek olmalı");
        assert_eq!(score_entry(&c, &ta, now), 0.0);
        assert!(score_entry(&a, &toks("fatura mart"), now) > 0.0);
        assert_eq!(score_entry(&a, &toks("fatura nisan"), now), 0.0, "tüm jetonlar eşleşmeli");
        assert!(score_entry(&entry("Özgeçmiş.docx", false, now), &toks("ozgecmis"), now) > 0.0, "Türkçe katlama");
    }

    #[test]
    fn recent_files_rank_higher_and_dirs_slightly_lower() {
        let now = 1_700_000_000;
        let new = entry("proje.txt", false, now);
        let old = entry("proje.txt", false, now - 400 * 86400);
        let dir = entry("proje.txt", true, now);
        let t = toks("proje");
        assert!(score_entry(&new, &t, now) > score_entry(&old, &t, now));
        assert!(score_entry(&new, &t, now) > score_entry(&dir, &t, now));
    }

    #[test]
    fn parses_start_apps_and_drops_noise() {
        let j = r#"[{"Name":"Google Chrome","AppID":"Chrome"},{"Name":"Uninstall Foo","AppID":"x"},{"Name":"Hesap Makinesi","AppID":"Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"},{"Name":"google chrome","AppID":"dup"}]"#;
        let apps = parse_start_apps(j);
        let names: Vec<_> = apps.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names.len(), 2, "{names:?}");
        assert!(names.contains(&"Hesap Makinesi") && !names.iter().any(|n| n.contains("Uninstall")));
        // tek nesne (tek uygulama) de çözülür
        assert_eq!(parse_start_apps(r#"{"Name":"A","AppID":"a"}"#).len(), 1);
        assert!(parse_start_apps("bozuk").is_empty());
    }

    #[test]
    fn open_path_blocks_executables_and_missing_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let exe = tmp.path().join("kotu.exe");
        std::fs::write(&exe, b"x").unwrap();
        assert!(open_path(exe.to_str().unwrap()).unwrap_err().contains("Güvenlik"));
        assert!(open_path(tmp.path().join("yok.txt").to_str().unwrap()).is_err());
        assert!(run_system("rm -rf").is_err());
        assert!(run_system("settings:../etc").is_err());
        assert!(run_system("settings:").is_err());
    }

    #[test]
    fn url_encoding_is_safe() {
        assert_eq!(url_encode("a b&c=ş"), "a+b%26c%3D%C5%9F");
        assert!(web_search("   ").is_err());
    }

    #[test]
    fn walks_sample_tree_and_skips_noise_dirs() {
        let tmp = tempfile::tempdir().unwrap();
        let r = tmp.path();
        std::fs::create_dir_all(r.join("proje").join("node_modules").join("x")).unwrap();
        std::fs::write(r.join("proje").join("node_modules").join("x").join("gizli.js"), "x").unwrap();
        std::fs::write(r.join("proje").join("anasayfa.tsx"), "x").unwrap();
        let entries = build_index_blocking(&[r.to_path_buf()]);
        let names: Vec<_> = entries.iter().map(|e| e.name.as_str()).collect();
        assert!(names.contains(&"anasayfa.tsx") && names.contains(&"proje"));
        assert!(!names.contains(&"gizli.js"), "node_modules atlanmalı");
    }

    #[test]
    fn index_shares_budget_fairly_between_roots() {
        let tmp = tempfile::tempdir().unwrap();
        let big = tmp.path().join("a_buyuk");
        let small = tmp.path().join("z_kucuk");
        std::fs::create_dir_all(&big).unwrap();
        std::fs::create_dir_all(&small).unwrap();
        for i in 0..9000 {
            std::fs::write(big.join(format!("f{i}.txt")), "x").unwrap();
        }
        std::fs::write(small.join("onemli_belge.pdf"), "x").unwrap();
        // İki kök için pay = max(MAX/2, 8000) → ilk kök sınırı aşamaz; ikinci kök aç kalmamalı
        let entries = build_index_capped(&[big, small], 2_000, 1);
        assert!(entries.iter().any(|e| e.name == "onemli_belge.pdf"), "ikinci kök indekslenmeliydi ({} kayıt)", entries.len());
        assert!(entries.len() <= 2_000);
    }

    /// Elle çalıştırılır: gerçek kullanıcı klasörlerinde indeks süresi/sayısı (cargo test real_roots -- --ignored --nocapture).
    #[test]
    #[ignore]
    fn real_roots_debug() {
        let roots = index_roots();
        println!("roots: {roots:?}");
        for r in &roots {
            let t = Instant::now();
            let e = build_index_capped(&[r.clone()], MAX_ENTRIES, 1);
            println!("{:?}: {} kayıt, {:?}", r, e.len(), t.elapsed());
        }
        let t = Instant::now();
        let all = build_index_blocking(&roots);
        println!("toplam: {} kayıt, {:?}", all.len(), t.elapsed());
    }

    #[test]
    #[ignore]
    fn real_documents_finds_new_file() {
        let docs = PathBuf::from(std::env::var("USERPROFILE").unwrap()).join("Documents");
        let f = docs.join("dc_probe_zq77.txt");
        std::fs::write(&f, "x").unwrap();
        let roots = index_roots();
        let e = build_index_blocking(&roots);
        let found = e.iter().any(|x| x.name == "dc_probe_zq77.txt");
        let docs_count = e.iter().filter(|x| x.path.starts_with(&docs.to_string_lossy().to_string())).count();
        println!("bulundu={found} toplam={} documents_kayit={docs_count}", e.len());
        let top: Vec<_> = std::fs::read_dir(&docs).unwrap().flatten().count().to_string().into();
        println!("documents doğrudan öğe sayısı: {top:?}");
        let _ = std::fs::remove_file(&f);
        assert!(found);
    }
}
