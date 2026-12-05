//! Alt+Q (varsayılan) ile açılıp kapanan kenar overlay paneli (HUD, pano, açık uygulamalar).
//! Performans: panel kapalıyken liste/polling yok; pencere gizliyken ağır iş yapılmaz.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

static APP: OnceLock<AppHandle> = OnceLock::new();
static VISIBLE: AtomicBool = AtomicBool::new(false);
static SYS: OnceLock<Mutex<sysinfo::System>> = OnceLock::new();
static CFG: OnceLock<Mutex<OverlayConfig>> = OnceLock::new();

#[cfg(windows)]
static HOTKEY_THREAD_ID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

#[cfg(windows)]
use windows_sys::Win32::Foundation::{HWND, LPARAM};
#[cfg(windows)]
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT,
};
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetMessageW, PostThreadMessageW, TranslateMessage, MSG, WM_APP, WM_HOTKEY,
};

const HOTKEY_ID: i32 = 1;
#[cfg(windows)]
const WM_APP_REBIND: u32 = WM_APP + 42;
#[cfg(windows)]
const WM_APP_TOGGLE: u32 = WM_APP + 43;

// Düşük seviyeli klavye kancası için etkin kısayol. Bazı tam ekran oyunlar klavyeyi özel modda alıp
// RegisterHotKey iletilerini engelliyor; kanca tuşu oyundan önce görür.
#[cfg(windows)]
static HK_MODS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
#[cfg(windows)]
static HK_VK: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
#[cfg(windows)]
static HK_DOWN: AtomicBool = AtomicBool::new(false);
// Panel açılmadan önce ön planda olan pencere (oyun) ve panelin odaksız açılıp açılmadığı
#[cfg(windows)]
static PREV_FG: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);
#[cfg(windows)]
static GAME_SHOWN: AtomicBool = AtomicBool::new(false);
// Oyunun ClipCursor kısıtı ve imleç konumu: panel kapanınca geri yüklenir ki fare 2. monitöre kaçmasın
#[cfg(windows)]
static SAVED_CLIP: Mutex<Option<(i32, i32, i32, i32)>> = Mutex::new(None);
#[cfg(windows)]
static SAVED_CURSOR: Mutex<Option<(i32, i32)>> = Mutex::new(None);

#[cfg(windows)]
unsafe extern "system" fn kb_hook_proc(code: i32, wparam: usize, lparam: LPARAM) -> isize {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{CallNextHookEx, KBDLLHOOKSTRUCT, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP};
    if code >= 0 {
        let k = &*(lparam as *const KBDLLHOOKSTRUCT);
        let vk = HK_VK.load(Ordering::Relaxed);
        if vk != 0 && k.vkCode == vk {
            let w = wparam as u32;
            if w == WM_KEYDOWN || w == WM_SYSKEYDOWN {
                let want = HK_MODS.load(Ordering::Relaxed) & !MOD_NOREPEAT;
                let mut have = 0u32;
                if GetAsyncKeyState(VK_MENU as i32) < 0 { have |= MOD_ALT; }
                if GetAsyncKeyState(VK_CONTROL as i32) < 0 { have |= MOD_CONTROL; }
                if GetAsyncKeyState(VK_SHIFT as i32) < 0 { have |= MOD_SHIFT; }
                if have == want {
                    // Tuş tekrarında ikinci kez tetikleme; iş kanca dışında, ileti döngüsünde yapılır (kanca zaman aşımına uğramasın)
                    if !HK_DOWN.swap(true, Ordering::SeqCst) {
                        let tid = HOTKEY_THREAD_ID.load(Ordering::SeqCst);
                        if tid != 0 { PostThreadMessageW(tid, WM_APP_TOGGLE, 0, 0); }
                    }
                    return 1;
                }
            } else if (w == WM_KEYUP || w == WM_SYSKEYUP) && HK_DOWN.swap(false, Ordering::SeqCst) {
                return 1;
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OverlayConfig {
    pub side: String,      // "left" | "right"
    pub width: u32,        // logical px, e.g. 420/460/520
    pub hotkey: String,    // "Alt+Q" | "Alt+W" | "Alt+Z" | "Ctrl+Shift+Space"
}

impl Default for OverlayConfig {
    fn default() -> Self {
        Self { side: "left".into(), width: 460, hotkey: "Alt+Q".into() }
    }
}

fn cfg_path() -> Option<std::path::PathBuf> {
    Some(crate::appdirs::roaming_dir().join("overlay_config.json"))
}

fn load_config() -> OverlayConfig {
    if let Some(p) = cfg_path() {
        if let Ok(data) = std::fs::read_to_string(&p) {
            if let Ok(mut c) = serde_json::from_str::<OverlayConfig>(&data) {
                c.side = if c.side == "right" { "right".into() } else { "left".into() };
                c.width = c.width.clamp(380, 640);
                if parse_hotkey(&c.hotkey).is_none() { c.hotkey = "Alt+Q".into(); }
                return c;
            }
        }
    }
    OverlayConfig::default()
}

fn save_config(cfg: &OverlayConfig) {
    if let Some(p) = cfg_path() {
        if let Some(parent) = p.parent() { let _ = std::fs::create_dir_all(parent); }
        if let Ok(json) = serde_json::to_string_pretty(cfg) { let _ = std::fs::write(p, json); }
    }
}

fn config() -> &'static Mutex<OverlayConfig> {
    CFG.get_or_init(|| Mutex::new(load_config()))
}

fn sys() -> &'static Mutex<sysinfo::System> {
    SYS.get_or_init(|| Mutex::new(sysinfo::System::new()))
}

#[cfg(windows)]
fn parse_hotkey(label: &str) -> Option<(u32, u32)> {
    // returns (mods, vk)
    match label {
        "Alt+Q" => Some((MOD_ALT | MOD_NOREPEAT, 0x51)),
        "Alt+W" => Some((MOD_ALT | MOD_NOREPEAT, 0x57)),
        "Alt+Z" => Some((MOD_ALT | MOD_NOREPEAT, 0x5A)),
        "Ctrl+Shift+Space" => Some((MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, 0x20)), // VK_SPACE
        "Ctrl+Alt+Q" => Some((MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, 0x51)),
        _ => None,
    }
}

fn log_overlay(msg: &str) {
    {
        let file = crate::appdirs::roaming_dir().join("hud_debug.log");
        let _ = std::fs::create_dir_all(file.parent().unwrap());
        use std::io::Write;
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
            let _ = writeln!(f, "[{ts}] overlay: {msg}");
        }
    }
}

pub fn start_overlay_hotkey(app: AppHandle) {
    let _ = APP.set(app);
    let _ = config(); // ensure loaded
    #[cfg(windows)]
    {
        std::thread::spawn(|| unsafe { hotkey_loop() });
    }
}

#[cfg(windows)]
unsafe fn hotkey_loop() {
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    let tid = GetCurrentThreadId();
    HOTKEY_THREAD_ID.store(tid, Ordering::SeqCst);

    let initial = config().lock().unwrap_or_else(|e| e.into_inner()).hotkey.clone();
    if let Some((mods, vk)) = parse_hotkey(&initial) {
        HK_MODS.store(mods, Ordering::SeqCst);
        HK_VK.store(vk, Ordering::SeqCst);
        let ok = RegisterHotKey(0 as HWND, HOTKEY_ID, mods, vk);
        if ok == 0 {
            log_overlay(&format!("RegisterHotKey {} FAILED: {:?}", initial, std::io::Error::last_os_error()));
        } else {
            log_overlay(&format!("RegisterHotKey {} installed", initial));
        }
    }

    let hook = windows_sys::Win32::UI::WindowsAndMessaging::SetWindowsHookExW(13 /* WH_KEYBOARD_LL */, Some(kb_hook_proc), std::ptr::null_mut(), 0);
    log_overlay(&format!("keyboard hook {}", if hook.is_null() { "FAILED" } else { "installed" }));

    let mut msg: MSG = std::mem::zeroed();
    let mut last_toggle = std::time::Instant::now() - std::time::Duration::from_secs(5);
    while GetMessageW(&mut msg, 0 as HWND, 0, 0) > 0 {
        let hot = (msg.message == WM_HOTKEY && msg.wParam as i32 == HOTKEY_ID) || msg.message == WM_APP_TOGGLE;
        if hot {
            // Kanca ve RegisterHotKey aynı basışta ikisi de gelirse tek kez çalış
            if last_toggle.elapsed() > std::time::Duration::from_millis(250) {
                last_toggle = std::time::Instant::now();
                if let Some(app) = APP.get() { let _ = toggle_overlay(app); }
            }
        } else if msg.message == WM_APP_REBIND {
            let _ = UnregisterHotKey(0 as HWND, HOTKEY_ID);
            let desired = config().lock().unwrap_or_else(|e| e.into_inner()).hotkey.clone();
            if let Some((mods, vk)) = parse_hotkey(&desired) {
                HK_MODS.store(mods, Ordering::SeqCst);
                HK_VK.store(vk, Ordering::SeqCst);
                let ok = RegisterHotKey(0 as HWND, HOTKEY_ID, mods, vk);
                if ok == 0 {
                    log_overlay(&format!("Rebind {} FAILED: {:?}", desired, std::io::Error::last_os_error()));
                } else {
                    log_overlay(&format!("Rebind {} installed", desired));
                }
            } else {
                log_overlay(&format!("Rebind failed: invalid hotkey {}", desired));
            }
        }
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
}

#[cfg(windows)]
fn request_rebind() {
    let tid = HOTKEY_THREAD_ID.load(Ordering::SeqCst);
    if tid != 0 {
        unsafe { let _ = PostThreadMessageW(tid, WM_APP_REBIND, 0, 0); }
    }
}

pub fn toggle_overlay(app: &AppHandle) -> Result<bool, String> {
    let show = !VISIBLE.load(Ordering::SeqCst);
    if show { show_overlay(app)?; } else { hide_overlay(app); }
    Ok(show)
}

pub fn show_overlay(app: &AppHandle) -> Result<(), String> {
    ensure_window(app)?;
    position_overlay(app)?;
    if let Some(w) = app.get_webview_window("overlay") {
        // Tam ekran uygulama ön plandaysa odağı ALMA: oyun odak kaybedince küçülüyor. Panel fareyle kullanılır.
        #[cfg(windows)]
        {
            let game = fullscreen_app_in_front();
            remember_foreground(game);
            let hwnd = w.hwnd().ok().map(|h| h.0 as isize);
            if let Some(h) = hwnd {
                if game {
                    // Use SW_SHOWNOACTIVATE directly — Tauri's w.show() calls SW_SHOW which steals focus and minimizes fullscreen games.
                    set_noactivate(h, true);
                    show_noactivate(h);
                    free_cursor_to(h);
                    log_overlay("shown without focus (fullscreen app in front)");
                } else {
                    set_noactivate(h, false);
                    let _ = w.show();
                    let _ = w.set_focus();
                    force_to_front(h);
                }
            } else {
                let _ = w.show();
            }
        }
        #[cfg(not(windows))]
        { let _ = w.show(); let _ = w.set_focus(); }
    }
    VISIBLE.store(true, Ordering::SeqCst);
    // WebView2 gizli pencerede de document.visibilityState='visible' bildirir; arayüz yoklamalarını bu olayla durdurur/başlatır.
    let _ = app.emit("overlay-visibility", true);
    log_overlay("shown");
    Ok(())
}

/// Pencereyi en üst katmana alıp ön plana getirir. Windows, ön plandaki (ör. tam ekran oyun) uygulamanın
/// iş parçacığına bağlanmadan başka bir pencerenin ön plana geçmesine izin vermez; kısa süreliğine bağlanır.
#[cfg(windows)]
fn force_to_front(hwnd: isize) {
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::System::Threading::AttachThreadInput;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow, SetWindowPos,
        HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    };
    unsafe {
        let hwnd = hwnd as HWND;
        let fg = GetForegroundWindow();
        let cur = GetCurrentThreadId();
        let fg_tid = if fg.is_null() { 0 } else { GetWindowThreadProcessId(fg, std::ptr::null_mut()) };
        let attached = fg_tid != 0 && fg_tid != cur && AttachThreadInput(cur, fg_tid, 1) != 0;
        SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW | SWP_NOACTIVATE);
        BringWindowToTop(hwnd);
        let ok = SetForegroundWindow(hwnd);
        if attached { AttachThreadInput(cur, fg_tid, 0); }
        log_overlay(&format!("force_to_front fg_tid={} attached={} setfg={}", fg_tid, attached, ok != 0));
    }
}

/// Pencereyi Win32 düzeyinde doğrudan gizler (SW_SHOWNOACTIVATE ile açılan pencerelerde
/// Tauri'nin iç görünürlük bayrağı false kalsa bile pencere kesin olarak gizlenir).
#[cfg(windows)]
pub(crate) fn hide_win32(hwnd: isize) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
    unsafe {
        ShowWindow(hwnd as HWND, SW_HIDE);
    }
}

/// Pencereyi başka pencereleri etkinleştirmeden görünür yapıp en üst katmana alır (oyunu alta almaz).
#[cfg(windows)]
pub(crate) fn show_noactivate(hwnd: isize) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
    unsafe {
        ShowWindow(hwnd as HWND, SW_SHOWNOACTIVATE);
    }
    topmost_noactivate(hwnd);
}

/// Pencereyi başka pencereleri etkinleştirmeden en üst katmanda tutar (tam ekran oyunlar kendi pencerelerini de "en üstte" yapar).
#[cfg(windows)]
pub(crate) fn topmost_noactivate(hwnd: isize) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW};
    unsafe { SetWindowPos(hwnd as HWND, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW); }
}

/// WS_EX_NOACTIVATE: pencereye tıklamak/göstermek ön plandaki uygulamayı (oyunu) etkisizleştirmez, küçültmez.
#[cfg(windows)]
pub(crate) fn set_noactivate(hwnd: isize, on: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE};
    const WS_EX_NOACTIVATE: isize = 0x0800_0000;
    unsafe {
        let h = hwnd as HWND;
        let cur = GetWindowLongPtrW(h, GWL_EXSTYLE);
        let new = if on { cur | WS_EX_NOACTIVATE } else { cur & !WS_EX_NOACTIVATE };
        if new != cur { SetWindowLongPtrW(h, GWL_EXSTYLE, new); }
    }
}

/// Ön plandaki (bu uygulamaya ait olmayan) pencere bir monitörün tamamını kaplıyor mu? (tam ekran oyun/video)
#[cfg(windows)]
fn fullscreen_app_in_front() -> bool {
    use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId};
    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_null() { return false; }
        let mut pid = 0u32;
        GetWindowThreadProcessId(fg, &mut pid);
        if pid == 0 || pid == std::process::id() { return false; }
        let mut cls = [0u16; 64];
        let n = GetClassNameW(fg, cls.as_mut_ptr(), 64);
        let cls = String::from_utf16_lossy(&cls[..n.max(0) as usize]);
        if matches!(cls.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd") { return false; }
        let mut r: windows_sys::Win32::Foundation::RECT = std::mem::zeroed();
        if GetWindowRect(fg, &mut r) == 0 { return false; }
        let mon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(mon, &mut mi) == 0 { return false; }
        r.left <= mi.rcMonitor.left && r.top <= mi.rcMonitor.top && r.right >= mi.rcMonitor.right && r.bottom >= mi.rcMonitor.bottom
    }
}

/// Oyun imleci kilitlemiş/gizlemiş olabilir: mevcut ClipCursor kısıtını ve imleç konumunu
/// kaydeder, kısıtı geçici kaldırıp imleci panelin ortasına taşır ki panele tıklanabilsin.
#[cfg(windows)]
fn free_cursor_to(hwnd: isize) {
    use windows_sys::Win32::Foundation::{POINT, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ClipCursor, GetClipCursor, GetCursorPos, GetSystemMetrics, GetWindowRect, SetCursorPos,
        SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    };
    unsafe {
        let mut clip: RECT = std::mem::zeroed();
        if GetClipCursor(&mut clip) != 0 {
            let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            let restricted = clip.left > vx
                || clip.top > vy
                || clip.right < vx + vw
                || clip.bottom < vy + vh;
            if let Ok(mut g) = SAVED_CLIP.lock() {
                *g = if restricted {
                    Some((clip.left, clip.top, clip.right, clip.bottom))
                } else {
                    None
                };
            }
        }
        let mut pt = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut pt) != 0 {
            if let Ok(mut g) = SAVED_CURSOR.lock() {
                *g = Some((pt.x, pt.y));
            }
        }
        ClipCursor(std::ptr::null());
        let mut r: RECT = std::mem::zeroed();
        if GetWindowRect(hwnd as HWND, &mut r) != 0 {
            SetCursorPos((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        }
    }
}

/// Panel kapanınca oyunun eski ClipCursor kısıtını ve imleç konumunu geri yükler
/// (aksi hâlde Borderless oyunda kamera çevirirken fare 2. monitöre kaçar).
#[cfg(windows)]
fn restore_game_cursor() {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{ClipCursor, GetWindowRect, SetCursorPos};
    let saved_clip = SAVED_CLIP.lock().ok().and_then(|mut g| g.take());
    let saved_cur = SAVED_CURSOR.lock().ok().and_then(|mut g| g.take());
    if !GAME_SHOWN.load(Ordering::SeqCst) {
        return;
    }
    unsafe {
        if let Some((x, y)) = saved_cur {
            SetCursorPos(x, y);
        } else {
            let prev = PREV_FG.load(Ordering::SeqCst);
            if prev != 0 {
                let mut r: RECT = std::mem::zeroed();
                if GetWindowRect(prev as HWND, &mut r) != 0 {
                    SetCursorPos((r.left + r.right) / 2, (r.top + r.bottom) / 2);
                }
            }
        }
        if let Some((left, top, right, bottom)) = saved_clip {
            let r = RECT { left, top, right, bottom };
            ClipCursor(&r);
            log_overlay(&format!("restored ClipCursor ({left},{top},{right},{bottom})"));
        }
    }
}

#[cfg(windows)]
fn foreground_is_ours() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_null() { return false; }
        let mut pid = 0u32;
        GetWindowThreadProcessId(fg, &mut pid);
        pid == std::process::id()
    }
}

/// Panel açılırken ön plandaki (bize ait olmayan) pencereyi hatırlar.
#[cfg(windows)]
fn remember_foreground(game: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let fg = GetForegroundWindow();
        let mut pid = 0u32;
        if !fg.is_null() { GetWindowThreadProcessId(fg, &mut pid); }
        PREV_FG.store(if !fg.is_null() && pid != std::process::id() { fg as isize } else { 0 }, Ordering::SeqCst);
        GAME_SHOWN.store(game, Ordering::SeqCst);
    }
}

/// Panel kapanınca oyunu geri getirir: küçülmüşse açar, ön plan bizdeyse ya da kaybolduysa oyuna verir.
/// (Kullanıcı panelden başka bir pencereye geçtiyse ona dokunmaz.)
#[cfg(windows)]
fn restore_previous_foreground(was_ours: bool) {
    use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, IsIconic, IsWindow, SetForegroundWindow, ShowWindow, SW_RESTORE,
    };
    let prev = PREV_FG.load(Ordering::SeqCst);
    if prev == 0 { return; }
    unsafe {
        let h = prev as HWND;
        if IsWindow(h) == 0 { return; }
        let game = GAME_SHOWN.load(Ordering::SeqCst);
        let fg = GetForegroundWindow();
        let mut pid = 0u32;
        let fg_tid = if fg.is_null() { 0 } else { GetWindowThreadProcessId(fg, &mut pid) };
        let ours_or_none = fg.is_null() || pid == std::process::id();
        let iconic = IsIconic(h) != 0;
        if fg == h && !iconic { return; }
        if !(was_ours || ours_or_none || (game && iconic)) { return; }
        if iconic { ShowWindow(h, SW_RESTORE); }
        let cur = GetCurrentThreadId();
        let attached = fg_tid != 0 && fg_tid != cur && AttachThreadInput(cur, fg_tid, 1) != 0;
        let ok = SetForegroundWindow(h);
        if attached { AttachThreadInput(cur, fg_tid, 0); }
        log_overlay(&format!("restore foreground: iconic={} ok={}", iconic, ok != 0));
    }
}

pub fn overlay_visible() -> bool { VISIBLE.load(Ordering::SeqCst) }

pub fn hide_overlay(app: &AppHandle) {
    // Kapatmadan önce ön plan panelin kendisiyse (odak almıştı), kapanınca eski pencereye dönülmeli
    #[cfg(windows)]
    let was_ours = foreground_is_ours();
    if let Some(w) = app.get_webview_window("overlay") {
        #[cfg(windows)]
        if let Ok(h) = w.hwnd() {
            hide_win32(h.0 as isize);
        }
        let _ = w.hide();
    }
    VISIBLE.store(false, Ordering::SeqCst);
    #[cfg(windows)]
    {
        restore_previous_foreground(was_ours);
        restore_game_cursor();
        // Etkinleştirme değişimi eşzamansız olabilir: kısa süre sonra bir kez daha kontrol et
        std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_millis(180)); restore_previous_foreground(was_ours); });
    }
    let _ = app.emit("overlay-visibility", false);
    log_overlay("hidden");
}

fn ensure_window(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window("overlay").is_some() { return Ok(()); }
    log_overlay("creating overlay window");
    let window = WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("index.html#overlay".into()))
        .title("Diskavo Overlay")
        .inner_size(460.0, 800.0)
        .decorations(false)
        .transparent(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;

    let app_handle = app.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            hide_overlay(&app_handle);
        }
    });
    Ok(())
}

fn position_overlay(app: &AppHandle) -> Result<(), String> {
    let w = app.get_webview_window("overlay").ok_or_else(|| "overlay window missing".to_string())?;
    let monitor = w.current_monitor().map_err(|e| e.to_string())?
        .or_else(|| w.primary_monitor().ok().flatten())
        .ok_or_else(|| "no monitor".to_string())?;
    let size = monitor.size();
    let pos = monitor.position();
    let scale = monitor.scale_factor();
    let cfg = config().lock().unwrap_or_else(|e| e.into_inner()).clone();
    let width_logical = (cfg.width as f64).clamp(380.0, 640.0);
    let height_logical = (size.height as f64 / scale).max(600.0);
    let mon_x = pos.x as f64 / scale;
    let mon_y = pos.y as f64 / scale;
    let mon_w = size.width as f64 / scale;
    let x = if cfg.side == "right" { mon_x + mon_w - width_logical } else { mon_x };
    let _ = w.set_size(tauri::LogicalSize::new(width_logical, height_logical));
    w.set_position(tauri::LogicalPosition::new(x, mon_y)).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize)]
pub struct AppWindowInfo {
    pub pid: u32,
    pub process_name: String,
    pub title: String,
    pub memory_bytes: u64,
    pub hwnd: isize,
    pub cpu_percent: f32,
    pub exe_path: String,
    pub is_critical: bool,
}

fn is_critical_process(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    matches!(n.as_str(),
        "system" | "registry" | "smss.exe" | "csrss.exe" | "wininit.exe" | "services.exe" |
        "lsass.exe" | "winlogon.exe" | "fontdrvhost.exe" | "dwm.exe" | "memory compression" |
        "spoolsv.exe" | "sihost.exe" | "taskhostw.exe"
    )
}

#[tauri::command]
pub async fn overlay_list_apps() -> Vec<AppWindowInfo> {
    // Süreç taraması ana (UI) thread'ini bloke etmesin.
    #[cfg(windows)]
    { tauri::async_runtime::spawn_blocking(list_apps_windows).await.unwrap_or_default() }
    #[cfg(not(windows))]
    { Vec::new() }
}

#[cfg(windows)]
fn list_apps_windows() -> Vec<AppWindowInfo> {
    use std::collections::{HashMap, HashSet};
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        IsWindowVisible, GetWindow,
    };

    struct Ctx { items: Vec<(isize, u32, String)> }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> i32 {
        let ctx = &mut *(lparam as *mut Ctx);
        if IsWindowVisible(hwnd) == 0 { return 1; }
        let _ = GetWindow(hwnd, 4 /* GW_OWNER */);
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 { return 1; }
        let mut buf = vec![0u16; (len as usize) + 1];
        let got = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if got <= 0 { return 1; }
        let title = String::from_utf16_lossy(&buf[..got as usize]).trim().to_string();
        if title.is_empty() { return 1; }
        if matches!(title.as_str(), "Diskavo Overlay" | "Diskavo HUD" | "Diskavo Hızlı Dönüştür" | "DEEP CLEAN Overlay" | "DEEP CLEAN HUD" | "DEEP CLEAN Hızlı Dönüştür") { return 1; }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 || pid == std::process::id() { return 1; }
        ctx.items.push((hwnd as isize, pid, title));
        1
    }

    let mut ctx = Ctx { items: Vec::new() };
    unsafe { EnumWindows(Some(enum_proc), &mut ctx as *mut Ctx as LPARAM); }

    let mut by_pid: HashMap<u32, (String, u64, f32, String)> = HashMap::new();
    {
        let mut s = sys().lock().unwrap_or_else(|e| e.into_inner());
        s.refresh_processes(sysinfo::ProcessesToUpdate::All);
        // second refresh helps stabilize cpu usage over time; cheap if called periodically
        for (pid, proc_) in s.processes() {
            let p = pid.as_u32();
            let name = proc_.name().to_string_lossy().to_string();
            let mem = proc_.memory();
            let cpu = proc_.cpu_usage();
            let exe = proc_.exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
            by_pid.insert(p, (name, mem, cpu, exe));
        }
    }

    let mut out: Vec<AppWindowInfo> = Vec::new();
    let mut seen: HashSet<(u32, String)> = HashSet::new();
    for (hwnd, pid, title) in ctx.items {
        let key = (pid, title.clone());
        if !seen.insert(key) { continue; }
        let (process_name, memory_bytes, cpu_percent, exe_path) = by_pid.get(&pid).cloned()
            .unwrap_or_else(|| ("Unknown".to_string(), 0, 0.0, String::new()));
        let is_critical = is_critical_process(&process_name);
        out.push(AppWindowInfo { pid, process_name, title, memory_bytes, hwnd, cpu_percent, exe_path, is_critical });
    }
    out.sort_by(|a, b| b.memory_bytes.cmp(&a.memory_bytes).then(a.process_name.cmp(&b.process_name)));
    out
}

#[tauri::command]
pub async fn overlay_end_task(hwnd: isize, pid: u32, force: Option<bool>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || end_task_blocking(hwnd, pid, force.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn end_task_blocking(hwnd: isize, pid: u32, force: bool) -> Result<String, String> {
    use windows_sys::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, IsWindow, SMTO_ABORTIFHUNG, SMTO_NORMAL, WM_CLOSE};

    if pid == std::process::id() { return Err("Cannot terminate self".to_string()); }

    // Critical process guard (unless forced after explicit confirmation)
    if !force {
        let mut s = sys().lock().unwrap_or_else(|e| e.into_inner());
        s.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[sysinfo::Pid::from_u32(pid)]));
        if let Some(proc_) = s.process(sysinfo::Pid::from_u32(pid)) {
            let name = proc_.name().to_string_lossy().to_string();
            if is_critical_process(&name) {
                return Err("CRITICAL_PROCESS".to_string());
            }
        }
    }

    if !force && hwnd != 0 {
        unsafe {
            if IsWindow(hwnd as HWND) != 0 {
                let mut result: usize = 0;
                let _ = SendMessageTimeoutW(hwnd as HWND, WM_CLOSE, 0 as WPARAM, 0 as LPARAM,
                    SMTO_ABORTIFHUNG | SMTO_NORMAL, 1500, &mut result as *mut usize as *mut _);
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(1200));
        unsafe { if hwnd != 0 && IsWindow(hwnd as HWND) == 0 { return Ok("closed".to_string()); } }
    }

    terminate_pid(pid)?;
    Ok("terminated".to_string())
}

#[cfg(not(windows))]
fn end_task_blocking(_hwnd: isize, _pid: u32, _force: bool) -> Result<String, String> {
    Err("Not supported".to_string())
}

#[cfg(windows)]
fn terminate_pid(pid: u32) -> Result<(), String> {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    unsafe {
        let h: HANDLE = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if h.is_null() { return Err(format!("OpenProcess failed: {:?}", std::io::Error::last_os_error())); }
        let ok = TerminateProcess(h, 1);
        CloseHandle(h);
        if ok == 0 { return Err(format!("TerminateProcess failed: {:?}", std::io::Error::last_os_error())); }
    }
    Ok(())
}

#[tauri::command]
pub async fn overlay_toggle(app: AppHandle) -> Result<bool, String> { toggle_overlay(&app) }

#[tauri::command]
pub async fn overlay_show(app: AppHandle) -> Result<(), String> { show_overlay(&app) }

#[tauri::command]
pub fn overlay_hide(app: AppHandle) -> Result<(), String> { hide_overlay(&app); Ok(()) }

#[tauri::command]
pub fn overlay_get_config() -> OverlayConfig {
    config().lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
pub async fn overlay_set_config(app: AppHandle, cfg: OverlayConfig) -> Result<OverlayConfig, String> {
    let mut next = cfg;
    next.side = if next.side == "right" { "right".into() } else { "left".into() };
    next.width = next.width.clamp(380, 640);
    #[cfg(windows)]
    if parse_hotkey(&next.hotkey).is_none() { next.hotkey = "Alt+Q".into(); }
    let hotkey_changed;
    {
        let mut c = config().lock().unwrap_or_else(|e| e.into_inner());
        hotkey_changed = c.hotkey != next.hotkey;
        *c = next.clone();
    }
    save_config(&next);
    // apply position/size immediately
    let _ = position_overlay(&app);
    #[cfg(windows)]
    if hotkey_changed { request_rebind(); }
    Ok(next)
}

#[tauri::command]
pub fn overlay_open_task_manager() -> Result<(), String> {
    std::process::Command::new("taskmgr.exe")
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn overlay_open_file_location(path: String) -> Result<(), String> {
    if path.is_empty() { return Err("No path".to_string()); }
    std::process::Command::new("explorer.exe")
        .args(["/select,", &path])
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}
