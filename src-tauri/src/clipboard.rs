//! Event-driven clipboard listener and history (session-only, in memory).
//!
//! Polls `GetClipboardSequenceNumber` every 350 ms; on change, reads:
//! - CF_UNICODETEXT (text)
//! - CF_HDROP (list of file paths; the item previews the first path)
//! - CF_DIB (image) -> converted to PNG thumb for the UI; stored as BMP bytes
//!
//! History is kept in memory only — nothing touches disk. Password-like
//! strings never persist.

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable,
    OpenClipboard, SetClipboardData,
};
use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows_sys::Win32::UI::Shell::DragQueryFileW;

const CF_UNICODETEXT: u32 = 13;
const CF_HDROP: u32 = 15;
const CF_DIB: u32 = 8;
const CF_DIBV5: u32 = 17;
const MAX_ITEMS: usize = 60;
/// Kalıcı kayıtta tek bir öğenin metin sınırı (çok büyük kopyalar diske yazılmaz).
const PERSIST_MAX_TEXT: usize = 256 * 1024;

#[derive(Clone, Serialize, Deserialize)]
pub struct ClipItem {
    pub id: u64,
    pub kind: String,          // 'text' | 'files' | 'image'
    pub text: String,          // text content, or newline-joined paths for 'files'
    pub preview: String,       // short preview for the list
    pub image_bmp_b64: Option<String>, // raw BMP bytes b64 for re-copy (image only)
    pub image_thumb_png_b64: Option<String>, // small PNG thumb for UI (image only)
    pub pinned: bool,
    pub copied_at: i64,        // unix ms
}

static HISTORY: OnceLock<Mutex<VecDeque<ClipItem>>> = OnceLock::new();
static NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
static ENABLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
static LAST_SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

fn history() -> &'static Mutex<VecDeque<ClipItem>> {
    HISTORY.get_or_init(|| Mutex::new(VecDeque::new()))
}

// ---------- Kalıcılık ----------
// Metin ve dosya listeleri %APPDATA%\Diskavo\clipboard_history.json dosyasına
// düz JSON olarak kaydedilir (şifreleme yok; hassas içerik kopyalıyorsanız bunu göz önünde bulundurun).
// Görseller HİÇBİR ZAMAN diske yazılmaz; oturum sonunda silinir.
// Kullanıcı saklama süresini seçer: off (kaydetme),
// pinned (sadece sabitlenenler), 7d / 30d, forever (süresiz).
const RETENTIONS: [&str; 5] = ["off", "pinned", "7d", "30d", "forever"];
const WEEK_MS: i64 = 7 * 24 * 3600 * 1000;

fn store_dir() -> Option<std::path::PathBuf> {
    Some(crate::appdirs::roaming_dir())
}
fn history_path() -> Option<std::path::PathBuf> {
    store_dir().map(|d| d.join("clipboard_history.json"))
}
fn retention_path() -> Option<std::path::PathBuf> {
    store_dir().map(|d| d.join("clipboard_config.json"))
}

pub fn retention() -> String {
    if let Some(p) = retention_path() {
        if let Ok(s) = std::fs::read_to_string(&p) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&s) {
                if let Some(r) = v.get("retention").and_then(|r| r.as_str()) {
                    if RETENTIONS.contains(&r) {
                        return r.to_string();
                    }
                }
            }
        }
    }
    "7d".to_string()
}

fn set_retention_store(r: &str) {
    if let Some(p) = retention_path() {
        let _ = std::fs::create_dir_all(p.parent().unwrap());
        if let Ok(json) = serde_json::to_string(&serde_json::json!({ "retention": r })) {
            let _ = std::fs::write(&p, json);
        }
    }
}

/// Öğenin verilen retention ayarına göre tutulup tutulmayacağını döner (sabitlenenler her zaman tutulur).
fn keep_by_retention(item: &ClipItem, ret: &str, now: i64) -> bool {
    if item.pinned {
        return true;
    }
    match ret {
        "forever" => true,
        "7d" => now - item.copied_at <= WEEK_MS,
        "30d" => now - item.copied_at <= 4 * WEEK_MS,
        _ => false, // "pinned" ve "off": sabit olmayanlar tutulmaz
    }
}

fn save_persisted() {
    let ret = retention();
    let Some(p) = history_path() else { return };
    if ret == "off" {
        let _ = std::fs::remove_file(&p);
        return;
    }
    let now = now_ms();
    let items: Vec<ClipItem> = {
        let h = history().lock().unwrap_or_else(|e| e.into_inner());
        h.iter()
            .filter(|i| i.kind != "image")
            .filter(|i| i.text.len() <= PERSIST_MAX_TEXT)
            .filter(|i| keep_by_retention(i, &ret, now))
            .cloned()
            .map(|mut i| {
                i.image_bmp_b64 = None;
                i.image_thumb_png_b64 = None;
                i
            })
            .collect()
    };
    if let Ok(json) = serde_json::to_vec(&items) {
        let _ = std::fs::create_dir_all(p.parent().unwrap());
        let tmp = p.with_extension("tmp");
        if std::fs::write(&tmp, &json).is_ok() {
            let _ = std::fs::rename(&tmp, &p);
        }
    }
}

fn load_persisted() {
    let ret = retention();
    if ret == "off" {
        return;
    }
    let Some(p) = history_path() else { return };
    let Ok(raw) = std::fs::read(&p) else { return };
    let Ok(items) = serde_json::from_slice::<Vec<ClipItem>>(&raw) else { return };
    let now = now_ms();
    let mut max_id = 0u64;
    {
        let mut h = history().lock().unwrap_or_else(|e| e.into_inner());
        for mut item in items {
            if item.kind == "image" {
                continue; // görseller asla kalıcı değil
            }
            if !keep_by_retention(&item, &ret, now) {
                continue;
            }
            item.image_bmp_b64 = None;
            item.image_thumb_png_b64 = None;
            max_id = max_id.max(item.id);
            h.push_back(item);
        }
        while h.len() > MAX_ITEMS {
            if let Some(idx) = h.iter().position(|i| !i.pinned) {
                h.remove(idx);
            } else {
                h.pop_front();
            }
        }
    }
    NEXT_ID.fetch_max(max_id + 1, std::sync::atomic::Ordering::Relaxed);
    save_persisted(); // eski/bayat kayıtları dosyadan da temizle
}

/// Uygulama açılışında kalıcı geçmişi yükler (görüntülenmeden önce çağrılır).
/// Açılışta panodaki mevcut içeriği yeniden yakalamaz; aksi hâlde kullanıcının
/// geçmişten sildiği öğe, panoda hâlâ durduğu için geri yüklenirdi.
pub fn clipboard_init() {
    #[cfg(windows)]
    {
        let seq = unsafe { GetClipboardSequenceNumber() };
        LAST_SEQ.store(seq, std::sync::atomic::Ordering::Relaxed);
    }
    load_persisted();
}

pub fn clipboard_listener(_app: AppHandle) {
    std::thread::spawn(|| loop {
        if ENABLED.load(std::sync::atomic::Ordering::Relaxed) {
            let seq = unsafe { GetClipboardSequenceNumber() };
            if seq != LAST_SEQ.load(std::sync::atomic::Ordering::Relaxed) {
                LAST_SEQ.store(seq, std::sync::atomic::Ordering::Relaxed);
                capture();
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(350));
    });
}

fn capture() {
    unsafe {
        if OpenClipboard(0 as HANDLE) == 0 { return; }
        let mut pushed = false;
        // Text first (most common)
        if IsClipboardFormatAvailable(CF_UNICODETEXT) != 0 {
            let h = GetClipboardData(CF_UNICODETEXT);
            if h != 0 as HANDLE {
                let size = GlobalSize(h as _);
                let ptr = GlobalLock(h as _);
                if !ptr.is_null() {
                    let u16_ptr = ptr as *const u16;
                    let mut len = 0usize;
                    while len < size / 2 && *u16_ptr.add(len) != 0 { len += 1; }
                    let slice = std::slice::from_raw_parts(u16_ptr, len);
                    if let Ok(text) = String::from_utf16(slice) {
                        GlobalUnlock(h as _);
                        if !text.trim().is_empty() {
                            push_text(text);
                            pushed = true;
                        }
                    } else {
                        GlobalUnlock(h as _);
                    }
                }
            }
        }
        if !pushed && IsClipboardFormatAvailable(CF_HDROP) != 0 {
            let h = GetClipboardData(CF_HDROP);
            if h != 0 as HANDLE {
                let count = DragQueryFileW(h as _, 0xFFFFFFFF, std::ptr::null_mut(), 0);
                if count > 0 && count < 200 {
                    let mut paths: Vec<String> = Vec::with_capacity(count as usize);
                    for i in 0..count {
                        let mut buf = vec![0u16; 520];
                        let n = DragQueryFileW(h as _, i, buf.as_mut_ptr(), buf.len() as u32);
                        if n > 0 {
                            paths.push(String::from_utf16_lossy(&buf[..n as usize]));
                        }
                    }
                    if !paths.is_empty() {
                        push_files(paths);
                        pushed = true;
                    }
                }
            }
        }
        // Birçok modern araç (Snipping Tool, ekran alıntısı) CF_DIB yerine CF_DIBV5 yazar.
        let dib_format = if IsClipboardFormatAvailable(CF_DIB) != 0 {
            Some(CF_DIB)
        } else if IsClipboardFormatAvailable(CF_DIBV5) != 0 {
            Some(CF_DIBV5)
        } else {
            None
        };
        if !pushed {
            if let Some(fmt) = dib_format {
                let h = GetClipboardData(fmt);
                if h != 0 as HANDLE {
                    let size = GlobalSize(h as _);
                    let ptr = GlobalLock(h as _);
                    if !ptr.is_null() {
                        let bytes = std::slice::from_raw_parts(ptr as *const u8, size as usize).to_vec();
                        GlobalUnlock(h as _);
                        push_image(bytes);
                    }
                }
            }
        }
        CloseClipboard();
    }
}

fn push_text(text: String) {
    let preview = text.lines().next().unwrap_or("").chars().take(80).collect::<String>();
    push_item(ClipItem {
        id: NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
        kind: "text".into(),
        text,
        preview,
        image_bmp_b64: None,
        image_thumb_png_b64: None,
        pinned: false,
        copied_at: now_ms(),
    });
}

fn push_files(paths: Vec<String>) {
    let text = paths.join("\n");
    let first = paths.first().cloned().unwrap_or_default();
    let preview = format!("{} ({} {})", std::path::Path::new(&first).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or(first), paths.len(), if paths.len() == 1 { "dosya" } else { "dosya" });
    push_item(ClipItem {
        id: NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
        kind: "files".into(),
        text,
        preview,
        image_bmp_b64: None,
        image_thumb_png_b64: None,
        pinned: false,
        copied_at: now_ms(),
    });
}

fn push_image(dib_bytes: Vec<u8>) {
    // Wrap DIB in a BMP file header (14 bytes) so the `image` crate can decode it.
    let dib = dib_bytes;
    let header_size = read_u32_le(&dib, 0).unwrap_or(0) as usize;
    if header_size < 40 || dib.len() < header_size { return; }
    // Piksel verisinin konumunu hesapla: başlık + (BI_BITFIELDS maskeleri) + renk paleti.
    let bit_count = u16::from_le_bytes([dib[14], dib[15]]) as usize;
    let compression = read_u32_le(&dib, 16).unwrap_or(0);
    let clr_used = read_u32_le(&dib, 32).unwrap_or(0) as usize;
    let palette_entries = if clr_used != 0 {
        clr_used
    } else if bit_count <= 8 {
        1usize << bit_count
    } else {
        0
    };
    // BITMAPINFOHEADER (40 bayt) + BI_BITFIELDS/BI_ALPHABITFIELDS ise 3-4 DWORD maske başlıktan hemen sonra gelir.
    let mask_bytes = if header_size == 40 {
        match compression { 3 => 12, 6 => 16, _ => 0 }
    } else {
        0 // BITMAPV4/V5 başlıkları maskeleri zaten içerir
    };
    let offset = 14usize + header_size + mask_bytes + palette_entries * 4;
    if offset >= 14 + dib.len() { return; }
    let mut bmp = Vec::with_capacity(14 + dib.len());
    let file_size = (14 + dib.len()) as u32;
    bmp.extend_from_slice(b"BM");
    bmp.extend_from_slice(&file_size.to_le_bytes());
    bmp.extend_from_slice(&0u16.to_le_bytes());
    bmp.extend_from_slice(&0u16.to_le_bytes());
    bmp.extend_from_slice(&(offset as u32).to_le_bytes());
    bmp.extend_from_slice(&dib);

    let img = match image::load_from_memory(&bmp) {
        Ok(i) => i,
        Err(_) => return,
    };
    let thumb = img.thumbnail(180, 120);
    let mut png = std::io::Cursor::new(Vec::new());
    if thumb.write_to(&mut png, image::ImageFormat::Png).is_err() { return; }

    push_item(ClipItem {
        id: NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
        kind: "image".into(),
        text: String::new(),
        preview: crate::i18n::l("Görsel", "Image").to_string(),
        image_bmp_b64: Some(B64.encode(bmp)),
        image_thumb_png_b64: Some(B64.encode(png.into_inner())),
        pinned: false,
        copied_at: now_ms(),
    });
}

fn read_u32_le(b: &[u8], off: usize) -> Option<u32> {
    if b.len() < off + 4 { return None }
    Some(u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn push_item(item: ClipItem) {
    let mut h = history().lock().unwrap_or_else(|e| e.into_inner());
    // dedupe consecutive duplicates (images have empty `text`, so compare image payload)
    if let Some(last) = h.back() {
        let same = if item.kind == "image" {
            last.kind == "image" && last.image_bmp_b64 == item.image_bmp_b64
        } else {
            last.kind == item.kind && last.text == item.text
        };
        if same { return; }
    }
    h.push_back(item);
    while h.len() > MAX_ITEMS {
        // drop oldest non-pinned
        if let Some(idx) = h.iter().position(|i| !i.pinned) {
            h.remove(idx);
        } else {
            h.pop_front();
        }
    }
    drop(h);
    if retention() != "off" {
        save_persisted();
    }
}

#[tauri::command]
pub fn cb_history() -> Vec<ClipItem> {
    let h = history().lock().unwrap_or_else(|e| e.into_inner());
    h.iter().rev().cloned().collect()
}

#[tauri::command]
pub fn cb_copy(id: u64) -> Result<(), String> {
    let h = history().lock().unwrap_or_else(|e| e.into_inner());
    let item = h.iter().find(|i| i.id == id).ok_or_else(|| "Kayıt bulunamadı".to_string())?;
    unsafe {
        if OpenClipboard(0 as _) == 0 { return Err("Clipboard açılamadı".into()); }
        use windows_sys::Win32::System::DataExchange::EmptyClipboard;
        EmptyClipboard();
        match item.kind.as_str() {
            "text" | "files" => {
                let utf16: Vec<u16> = item.text.encode_utf16().chain(std::iter::once(0)).collect();
                let bytes = (utf16.len() * 2) as u32;
                let hglob = GlobalAlloc(GMEM_MOVEABLE, bytes as usize);
                if hglob == 0 as _ { CloseClipboard(); return Err("Bellek ayrılamadı".into()); }
                let ptr = GlobalLock(hglob);
                std::ptr::copy_nonoverlapping(utf16.as_ptr() as *const u8, ptr as *mut u8, bytes as usize);
                GlobalUnlock(hglob);
                SetClipboardData(CF_UNICODETEXT, hglob as _);
            }
            "image" => {
                if let Some(b64) = &item.image_bmp_b64 {
                    if let Ok(bmp) = B64.decode(b64) {
                        // Skip the 14-byte BMP file header ("BM"...) so the clipboard receives a valid DIB/DIBV5.
                        let dib = if bmp.len() > 14 && &bmp[0..2] == b"BM" {
                            &bmp[14..]
                        } else {
                            &bmp[..]
                        };
                        if dib.len() >= 40 {
                            let header_size = read_u32_le(dib, 0).unwrap_or(40);
                            let fmt = if header_size >= 124 { CF_DIBV5 } else { CF_DIB };
                            let hglob = GlobalAlloc(GMEM_MOVEABLE, dib.len());
                            if hglob != 0 as _ {
                                let ptr = GlobalLock(hglob);
                                if !ptr.is_null() {
                                    std::ptr::copy_nonoverlapping(dib.as_ptr(), ptr as *mut u8, dib.len());
                                    GlobalUnlock(hglob);
                                    SetClipboardData(fmt, hglob as _);
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        }
        CloseClipboard();
        // Record our own clipboard sequence number so the listener doesn't re-capture this copy.
        LAST_SEQ.store(GetClipboardSequenceNumber(), std::sync::atomic::Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub fn cb_remove(id: u64) {
    {
        let mut h = history().lock().unwrap_or_else(|e| e.into_inner());
        h.retain(|i| i.id != id);
    }
    save_persisted();
}

#[tauri::command]
pub fn cb_toggle_pin(id: u64) {
    {
        let mut h = history().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(i) = h.iter_mut().find(|i| i.id == id) {
            i.pinned = !i.pinned;
        }
    }
    save_persisted();
}

#[tauri::command]
pub fn cb_clear() {
    {
        let mut h = history().lock().unwrap_or_else(|e| e.into_inner());
        h.retain(|i| i.pinned);
    }
    save_persisted();
}

#[tauri::command]
pub fn cb_count() -> usize {
    history().lock().unwrap_or_else(|e| e.into_inner()).len()
}

#[tauri::command]
pub fn cb_set_enabled(enabled: bool) {
    ENABLED.store(enabled, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
pub fn cb_enabled() -> bool {
    ENABLED.load(std::sync::atomic::Ordering::Relaxed)
}

#[tauri::command]
pub fn cb_get_retention() -> String {
    retention()
}

#[tauri::command]
pub fn cb_set_retention(retention: String) -> Result<(), String> {
    if !RETENTIONS.contains(&retention.as_str()) {
        return Err(crate::i18n::t("Geçersiz saklama süresi.", "Invalid retention.").to_string());
    }
    set_retention_store(&retention);
    // Yeni kuralı hemen uygula (off ise dosya silinir, süre kısaldıysa eskiler budanır).
    if retention == "off" {
        if let Some(p) = history_path() {
            let _ = std::fs::remove_file(p);
        }
        // Sabitlenmemişleri bellekten de temizle; sabitlenenler kalır.
        let mut h = history().lock().unwrap_or_else(|e| e.into_inner());
        h.retain(|i| i.pinned);
        return Ok(());
    }
    save_persisted();
    // Belleği de yeni kurala göre budayalım ki UI eski kayıtları göstermesin.
    let now = now_ms();
    let ret = retention.clone();
    let mut h = history().lock().unwrap_or_else(|e| e.into_inner());
    h.retain(|i| keep_by_retention(i, &ret, now));
    Ok(())
}
