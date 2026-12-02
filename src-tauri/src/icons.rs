//! Uygulama simgeleri: bir .exe yolundan Windows simgesini çıkarıp PNG (data URL) olarak verir.
//! Sonuçlar (başarısızlar dahil) bellekte tutulur; aynı yol için shell'e ikinci kez gidilmez.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

fn cache() -> &'static Mutex<HashMap<String, Option<String>>> {
    static C: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Verilen exe yolları için `yol -> data:image/png;base64,...` döner. Simgesi çıkarılamayanlar sonuçta yer almaz.
#[tauri::command]
pub async fn app_icons(paths: Vec<String>) -> HashMap<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = HashMap::new();
        for p in paths.into_iter().filter(|p| !p.is_empty()).take(80) {
            let cached = cache().lock().unwrap_or_else(|e| e.into_inner()).get(&p).cloned();
            let v = match cached {
                Some(v) => v,
                None => {
                    let v = extract(&p);
                    cache().lock().unwrap_or_else(|e| e.into_inner()).insert(p.clone(), v.clone());
                    v
                }
            };
            if let Some(url) = v { out.insert(p, url); }
        }
        out
    })
    .await
    .unwrap_or_default()
}

/// Anahtar bir dosya/klasör yolu ya da `shell:AppsFolder\<AppID>` olabilir (Başlat menüsü uygulamaları, UWP dahil).
/// Önce kabuğun görüntü fabrikası denenir (yüksek çözünürlüklü, alfa kanallı gerçek simge); olmazsa eski yol.
#[cfg(windows)]
fn extract(path: &str) -> Option<String> {
    use base64::Engine;
    // Kabuk/GDI çağrıları eşzamanlı iş parçacıklarında aralıklı başarısız oluyordu; tek tek çalıştır (her yol bir kez çıkarılır)
    static LOCK: Mutex<()> = Mutex::new(());
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let png = extract_shell_item(path).or_else(|| extract_legacy(path))?;
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)))
}

/// HBITMAP -> RGBA. `premultiplied`: kabuk bitmap'leri önceden alfa ile çarpılmış gelir; düz renge çevrilir.
#[cfg(windows)]
unsafe fn bitmap_rgba(hbm: *mut core::ffi::c_void, mask: *mut core::ffi::c_void, premultiplied: bool) -> Option<(Vec<u8>, u32, u32)> {
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::Graphics::Gdi::{CreateCompatibleDC, DeleteDC, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS};
    if hbm.is_null() { return None; }
    let mut bm: BITMAP = zeroed();
    if GetObjectW(hbm, size_of::<BITMAP>() as i32, &mut bm as *mut BITMAP as *mut _) == 0 { return None; }
    let (w, h) = (bm.bmWidth, bm.bmHeight);
    if w <= 0 || h <= 0 || w > 512 || h > 512 { return None; }
    let n = (w * h) as usize;
    let dc = CreateCompatibleDC(std::ptr::null_mut());
    if dc.is_null() { return None; }
    let mut bi: BITMAPINFO = zeroed();
    bi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    bi.bmiHeader.biWidth = w;
    bi.bmiHeader.biHeight = -h; // yukarıdan aşağıya
    bi.bmiHeader.biPlanes = 1;
    bi.bmiHeader.biBitCount = 32;
    bi.bmiHeader.biCompression = BI_RGB;
    let mut bi_mask = bi;
    let mut px = vec![0u8; n * 4];
    let got = GetDIBits(dc, hbm, 0, h as u32, px.as_mut_ptr() as *mut _, &mut bi, DIB_RGB_COLORS);
    let mut m = vec![0u8; n * 4];
    let got_mask = !mask.is_null() && GetDIBits(dc, mask, 0, h as u32, m.as_mut_ptr() as *mut _, &mut bi_mask, DIB_RGB_COLORS) != 0;
    DeleteDC(dc);
    if got == 0 { return None; }

    // Eski tip simgelerde alfa yoktur: şeffaflık maske bitmap'inden gelir (0 = opak)
    let has_alpha = px.chunks_exact(4).any(|c| c[3] != 0);
    let pre = premultiplied && has_alpha && px.chunks_exact(4).all(|c| c[0] <= c[3] && c[1] <= c[3] && c[2] <= c[3]);
    let mut rgba = vec![0u8; n * 4];
    for i in 0..n {
        let (b, g, r, a0) = (px[i * 4], px[i * 4 + 1], px[i * 4 + 2], px[i * 4 + 3]);
        let a = if has_alpha { a0 } else if got_mask && m[i * 4] != 0 { 0 } else { 255 };
        let un = |c: u8| if pre && a > 0 && a < 255 { ((c as u32 * 255 + a as u32 / 2) / a as u32).min(255) as u8 } else { c };
        rgba[i * 4] = un(r);
        rgba[i * 4 + 1] = un(g);
        rgba[i * 4 + 2] = un(b);
        rgba[i * 4 + 3] = a;
    }
    Some((rgba, w as u32, h as u32))
}

#[cfg(windows)]
fn encode_png(rgba: Vec<u8>, w: u32, h: u32) -> Option<Vec<u8>> {
    let img = image::RgbaImage::from_raw(w, h, rgba)?;
    let mut buf = std::io::Cursor::new(Vec::new());
    img.write_to(&mut buf, image::ImageFormat::Png).ok()?;
    Some(buf.into_inner())
}

#[cfg(windows)]
fn extract_shell_item(path: &str) -> Option<Vec<u8>> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY};
    use windows_sys::Win32::Graphics::Gdi::DeleteObject;
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let f: IShellItemImageFactory = SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None).ok()?;
        let hbm = f.GetImage(SIZE { cx: 64, cy: 64 }, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK).ok()?;
        let raw = hbm.0 as *mut core::ffi::c_void;
        let res = bitmap_rgba(raw, std::ptr::null_mut(), true);
        DeleteObject(raw as _);
        let (rgba, w, h) = res?;
        encode_png(rgba, w, h)
    }
}

#[cfg(windows)]
fn extract_legacy(path: &str) -> Option<Vec<u8>> {
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::Graphics::Gdi::DeleteObject;
    use windows_sys::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
    use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let mut info: SHFILEINFOW = zeroed();
        let r = SHGetFileInfoW(wide.as_ptr(), 0, &mut info, size_of::<SHFILEINFOW>() as u32, SHGFI_ICON | SHGFI_LARGEICON);
        if r == 0 || info.hIcon.is_null() { return None; }
        let hicon = info.hIcon;
        let mut ii: ICONINFO = zeroed();
        if GetIconInfo(hicon, &mut ii) == 0 {
            DestroyIcon(hicon);
            return None;
        }
        let res = bitmap_rgba(ii.hbmColor, ii.hbmMask, false);
        if !ii.hbmColor.is_null() { DeleteObject(ii.hbmColor); }
        if !ii.hbmMask.is_null() { DeleteObject(ii.hbmMask); }
        DestroyIcon(hicon);
        let (rgba, w, h) = res?;
        encode_png(rgba, w, h)
    }
}

#[cfg(not(windows))]
fn extract(_path: &str) -> Option<String> { None }

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn notepad_has_icon() {
        let p = r"C:\Windows\System32\notepad.exe";
        if !std::path::Path::new(p).exists() { return; }
        let url = extract(p).expect("simge çıkmalı");
        assert!(url.starts_with("data:image/png;base64,"));
        assert!(url.len() > 200);
    }

    #[test]
    fn folder_and_start_menu_app_have_icons() {
        let folder = extract(r"C:\Windows").expect("klasör simgesi");
        assert!(folder.starts_with("data:image/png;base64,"));
        let calc = extract(r"shell:AppsFolder\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App");
        // Hesap Makinesi kurulu olmayabilir; varsa PNG olmalı
        if let Some(u) = calc { assert!(u.starts_with("data:image/png;base64,")); }
    }

    #[test]
    fn missing_file_gives_none_or_generic() {
        // Olmayan yol çökmemeli; shell genel bir simge de verebilir
        let _ = extract(r"C:\bu\yol\yok\x.exe");
    }
}

