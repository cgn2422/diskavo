//! Quick Converter radial picker — left-click and hold (~450 ms, without dragging)
//! on a convertible file in Windows File Explorer (`CabinetWClass`) or on the
//! Desktop (`Progman` / `WorkerW`) to open a circular format picker at the cursor;
//! picking a format converts the file into the Downloads folder.
//!
//! Only triggers when File Explorer or the Desktop is in the foreground and a
//! single convertible file is under the cursor / selected — never opens in games
//! or other apps.
//!
//! Office/kabuk COM'u tek tetikte bir kez PowerShell üzerinden kullanılır;
//! sürekli kanca ateşlemesinde COM çağrısı yapılmaz.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

#[cfg(windows)]
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, SetTimer, SetWindowsHookExW, TranslateMessage,
    MSLLHOOKSTRUCT, MSG, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WH_MOUSE_LL,
};

static APP: OnceLock<AppHandle> = OnceLock::new();
#[cfg(windows)]
static RIGHT: Mutex<Option<Hold>> = Mutex::new(None);
/// Radial açıkken sağ tık mesajları Explorer'a iletilmez (sahte menü çıkmasın).
#[cfg(windows)]
static RADIAL_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Komut satırından gelen `--radial <yol>` isteği: setup içinde imleçte gösterilecek.
static PENDING_RADIAL: Mutex<Option<String>> = Mutex::new(None);

/// Taze açılışta komut satırından gelen radial isteğini saklar.
pub fn set_pending_radial(path: String) {
    if let Ok(mut g) = PENDING_RADIAL.lock() {
        *g = Some(path);
    }
}

/// Setup içinde çağrılır; tutulmuş radial isteğini döndürür ve temizler.
pub fn take_pending_radial() -> Option<String> {
    PENDING_RADIAL.lock().ok().and_then(|mut g| g.take())
}

/// İkinci örnekten gelen `--radial` isteğini doğrudan açar (pencere zaten hazır).
pub fn show_radial_for(app: &AppHandle, file: String) {
    log_radial(&format!("show_radial_for requested: {file}"));
    let pos = cursor_pos();
    match show_radial_window(app.clone(), &file, pos) {
        Ok(()) => log_radial(&format!("show_radial_for ok: {file}")),
        Err(e) => log_radial(&format!("show_radial_for FAILED for {file}: {e}")),
    }
}

pub fn cursor_pos() -> (i32, i32) {
    #[cfg(windows)]
    {
        let mut p = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut p);
        }
        return (p.x, p.y);
    }
    #[cfg(not(windows))]
    {
        (400, 300)
    }
}

fn log_radial(msg: &str) {
    {
        let file = crate::appdirs::roaming_dir().join("hud_debug.log");
        let _ = std::fs::create_dir_all(file.parent().unwrap());
        use std::io::Write;
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
            let _ = writeln!(f, "[{ts}] radial: {msg}");
        }
    }
}

#[cfg(windows)]
struct Hold {
    start_pos: (i32, i32),
    started: Instant,
    moved: bool,
}

/// Dönüştürücünün kaynak olarak desteklediği uzantılar (converter.rs ile aynı liste).
const CONVERTIBLE_EXTS: [&str; 16] = [
    "pdf", "docx", "txt", "md", "markdown", "html", "htm", "csv", "json", "xlsx", "png", "jpg",
    "jpeg", "webp", "bmp", "gif",
];

/// Uygulama açılışında çağrılır (tepsi hazır olduktan sonra).
pub fn start_radial_watcher(app: AppHandle) {
    let _ = APP.set(app);
    #[cfg(windows)]
    {
        std::thread::spawn(|| unsafe { install_hook_and_loop() });
    }
}

#[cfg(windows)]
unsafe fn install_hook_and_loop() {
    let hook = SetWindowsHookExW(WH_MOUSE_LL, Some(low_level_mouse_proc), std::ptr::null_mut(), 0);
    if hook == 0 as _ {
        log_radial(&format!("low-level mouse hook FAILED (err {:?})", std::io::Error::last_os_error()));
        eprintln!("[Diskavo] radial: düşük seviye fare kancası kurulamadı");
        return;
    }
    log_radial("low-level mouse hook installed");
    SetTimer(0 as HWND, 1, 80, Some(hold_timer_proc));
    // 120 ms'de bir kontrol; sadece RIGHT dolu olduğunda anlamlı çalışır.
    let mut msg: MSG = std::mem::zeroed();
    while GetMessageW(&mut msg, 0 as HWND, 0, 0) > 0 {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
}

#[cfg(windows)]
unsafe extern "system" fn low_level_mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let info = &*(lparam as *const MSLLHOOKSTRUCT);
        let msg = wparam as u32;
        match msg {
            WM_LBUTTONDOWN => {
                if let Ok(mut guard) = RIGHT.lock() {
                    *guard = Some(Hold {
                        start_pos: (info.pt.x, info.pt.y),
                        started: Instant::now(),
                        moved: false,
                    });
                }
            }
            WM_LBUTTONUP => {
                if let Ok(mut guard) = RIGHT.lock() {
                    *guard = None;
                }
            }
            WM_MOUSEMOVE => {
                if let Ok(mut guard) = RIGHT.lock() {
                    if let Some(h) = guard.as_mut() {
                        let dx = (info.pt.x as i64) - (h.start_pos.0 as i64);
                        let dy = (info.pt.y as i64) - (h.start_pos.1 as i64);
                        if dx * dx + dy * dy > 64 && !h.moved {
                            log_radial("drag detected — radial cancelled");
                            h.moved = true;
                            *guard = None;
                        }
                    }
                }
            }
            _ => {}
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

#[cfg(windows)]
unsafe extern "system" fn hold_timer_proc(_hwnd: HWND, _msg: u32, _id: usize, _time: u32) {
    let held = match RIGHT.lock() {
        Ok(guard) => guard.as_ref().map(|h| (h.start_pos, h.started, h.moved)),
        Err(_) => return,
    };
    let Some((pos, started, moved)) = held else { return };
    if moved {
        return;
    }
    if started.elapsed() < Duration::from_millis(450) {
        return;
    }
    log_radial("left-hold threshold reached — evaluating selection");
    if let Ok(mut t) = RIGHT.lock() {
        *t = None;
    }
    if let Some(app) = APP.get() {
        let fg = foreground_kind();
        if fg != ForegroundKind::Other {
            let is_desktop = fg == ForegroundKind::Desktop;
            match single_convertible_selection(pos, is_desktop) {
                Some(file) => {
                    log_radial(&format!("triggered on ({}): {file}", if is_desktop { "desktop" } else { "explorer" }));
                    match show_radial_window(app.clone(), &file, pos) {
                        Ok(()) => {
                            log_radial("radial window shown");
                            RADIAL_ACTIVE.store(true, std::sync::atomic::Ordering::Relaxed);
                        }
                        Err(e) => log_radial(&format!("radial window FAILED: {e}")),
                    }
                }
                None => log_radial("no single convertible selection found"),
            }
        } else {
            log_radial("foreground not Explorer/Desktop — radial skipped");
        }
    }
}

#[cfg(windows)]
#[derive(Clone, Copy, PartialEq, Eq)]
enum ForegroundKind {
    Explorer,
    Desktop,
    Other,
}

/// Ön planda File Explorer (`CabinetWClass`) veya Masaüstü (`Progman` / `WorkerW` + `SHELLDLL_DefView`) var mı?
#[cfg(windows)]
fn foreground_kind() -> ForegroundKind {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, GetClassNameW, GetForegroundWindow,
    };
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd == 0 as HWND {
            return ForegroundKind::Other;
        }
        let mut class = [0u16; 256];
        let len = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32);
        if len == 0 {
            return ForegroundKind::Other;
        }
        let cls = String::from_utf16_lossy(&class[..len as usize]);
        if cls == "CabinetWClass" {
            return ForegroundKind::Explorer;
        }
        if cls == "Progman" {
            return ForegroundKind::Desktop;
        }
        if cls == "WorkerW" {
            let def_view: Vec<u16> = "SHELLDLL_DefView\0".encode_utf16().collect();
            if FindWindowExW(hwnd, 0 as HWND, def_view.as_ptr(), std::ptr::null()) != 0 as HWND {
                return ForegroundKind::Desktop;
            }
        }
        ForegroundKind::Other
    }
}

/// Explorer(lar)da veya Masaüstünde imlecin altındaki (veya tek seçili) dönüştürülebilir dosyayı döndürür.
/// Önce UI Automation ile imleç altındaki öğeyi, Explorer'da bulunamazsa tek seçili öğeyi kullanır.
#[cfg(windows)]
fn single_convertible_selection(cursor: (i32, i32), is_desktop: bool) -> Option<String> {
    let (cx, cy) = cursor;
    let desktop_flag = if is_desktop { "$true" } else { "$false" };
    let script = format!(r#"$mx = {cx}; $my = {cy}; $isDesktop = {desktop_flag}
$sig=@'
using System;
using System.Runtime.InteropServices;
public class NativeMethods {{
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public struct RECT {{ public int Left,Top,Right,Bottom; }}
}}
'@
if (-not ([System.Management.Automation.PSTypeName]'NativeMethods').Type) {{ Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue }}
try {{ Add-Type -AssemblyName UIAutomationClient -ErrorAction SilentlyContinue; Add-Type -AssemblyName UIAutomationTypes -ErrorAction SilentlyContinue }} catch {{}}

function Get-ItemUnderCursorName {{
  param($x,$y)
  try {{
    $pt = New-Object System.Windows.Point([double]$x,[double]$y)
    $el = [System.Windows.Automation.AutomationElement]::FromPoint($pt)
    for ($i=0; $i -lt 14 -and $el -ne $null; $i++) {{
      try {{
        $ct = $el.Current.ControlType.ProgrammaticName
        if ($ct -match 'ListItem|DataItem|TreeItem') {{
          $n = $el.Current.Name
          if ($n) {{ return $n.Trim() }}
        }}
      }} catch {{}}
      try {{ $el = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($el) }} catch {{ break }}
    }}
  }} catch {{}}
  return $null
}}

function Resolve-PathInWindow {{
  param($win,$nameHint)
  try {{
    $folderPath = $win.Document.Folder.Self.Path
    if (-not $folderPath -or -not $nameHint) {{ return $null }}
    # Tam yol/ad eşleşmesi
    $direct = Join-Path $folderPath $nameHint
    if (Test-Path -LiteralPath $direct -PathType Leaf) {{ return $direct }}
    # Uzantılar gizliyse görünen ad ile dosya adı/temel ad eşleştir — tekil veya seçimle doğrulanmış eşleşmeyi kabul et
    try {{
      $items = @(Get-ChildItem -LiteralPath $folderPath -Force -ErrorAction SilentlyContinue | Where-Object {{ -not $_.PSIsContainer }})
      if (-not $items -or $items.Count -eq 0) {{ return $null }}
      $exact = @($items | Where-Object {{ $_.Name -ieq $nameHint }})
      if ($exact.Count -eq 1) {{ return $exact[0].FullName }}
      $base = @($items | Where-Object {{ [System.IO.Path]::GetFileNameWithoutExtension($_.Name) -ieq $nameHint }})
      if ($base.Count -eq 1) {{ return $base[0].FullName }}
      if ($base.Count -gt 1) {{
        # Aynı temel adda birden fazla dosya varsa, bu penceredeki tek seçili öğe ile doğrula
        try {{
          $sel=$win.Document.SelectedItems()
          if ($sel -and $sel.Count -eq 1) {{
            $sp=$sel.Item(0).Path
            foreach($b in $base){{ if($b.FullName -ieq $sp){{ return $b.FullName }} }}
          }}
        }} catch {{}}
      }}
      # Hâlâ belirsizse yanlış dosya seçmemek için null dön
    }} catch {{}}
  }} catch {{}}
  return $null
}}

$nameHint = Get-ItemUnderCursorName $mx $my
if ($isDesktop) {{
  if (-not $nameHint) {{ exit 0 }}
  $exts = @('pdf','docx','txt','md','markdown','html','htm','csv','json','xlsx','png','jpg','jpeg','webp','bmp','gif')
  $desktopDirs = @(
    [Environment]::GetFolderPath('Desktop'),
    [Environment]::GetFolderPath('CommonDesktopDirectory')
  ) | Where-Object {{ $_ -and (Test-Path -LiteralPath $_ -PathType Container) }} | Select-Object -Unique
  foreach ($dir in $desktopDirs) {{
    $direct = Join-Path $dir $nameHint
    if (Test-Path -LiteralPath $direct -PathType Leaf) {{ $direct; exit 0 }}
    try {{
      $items = @(Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue | Where-Object {{ -not $_.PSIsContainer }})
      if (-not $items -or $items.Count -eq 0) {{ continue }}
      $exact = @($items | Where-Object {{ $_.Name -ieq $nameHint }})
      if ($exact.Count -eq 1) {{ $exact[0].FullName; exit 0 }}
      $base = @($items | Where-Object {{ [System.IO.Path]::GetFileNameWithoutExtension($_.Name) -ieq $nameHint }})
      if ($base.Count -eq 1) {{ $base[0].FullName; exit 0 }}
      if ($base.Count -gt 1) {{
        $conv = @($base | Where-Object {{ $e = $_.Extension.TrimStart('.').ToLowerInvariant(); $exts -contains $e }})
        if ($conv.Count -eq 1) {{ $conv[0].FullName; exit 0 }}
      }}
    }} catch {{}}
  }}
  exit 0
}}
$candCursor=@(); $candSel=@()
foreach ($win in (New-Object -ComObject Shell.Application).Windows()) {{
  try {{
    $hwndP=[IntPtr][int64]$win.hwnd
    if (-not [NativeMethods]::IsWindowVisible($hwndP)) {{ continue }}
    $r=New-Object NativeMethods+RECT
    if (-not [NativeMethods]::GetWindowRect($hwndP,[ref]$r)) {{ continue }}
    if ($mx -lt $r.Left -or $mx -gt $r.Right -or $my -lt $r.Top -or $my -gt $r.Bottom) {{ continue }}

    # 1) İmleç altındaki öğeyi çözmeyi dene (yalnızca tekil/emin eşleşme)
    if ($nameHint) {{
      $p = Resolve-PathInWindow $win $nameHint
      if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) {{ $candCursor += @{{ H = $hwndP; P = $p }} }}
    }}

    # 2) Fallback: tek seçili öğe
    $sel=$win.Document.SelectedItems()
    if ($sel -and $sel.Count -eq 1) {{
      $sp = $sel.Item(0).Path
      if ($sp -and (Test-Path -LiteralPath $sp -PathType Leaf)) {{ $candSel += @{{ H = $hwndP; P = $sp }} }}
    }}
  }} catch {{}}
}}

function Pick-Best($arr) {{
  if (-not $arr -or $arr.Count -eq 0) {{ return $null }}
  if ($arr.Count -eq 1) {{ return $arr[0].P }}
  $fg=[NativeMethods]::GetForegroundWindow()
  $match=$arr | Where-Object {{ $_.H -eq $fg }} | Select-Object -First 1
  if ($match) {{ return $match.P }}
  return ($arr | Sort-Object {{ [uint64]$_.H }} -Descending | Select-Object -First 1).P
}}

$best = Pick-Best $candCursor
if (-not $best) {{ $best = Pick-Best $candSel }}
if ($best) {{ $best; exit 0 }}
"#);
    let mut cmd = std::process::Command::new("powershell");
    cmd.arg("-NoProfile")
        .arg("-NonInteractive")
        .arg("-STA")
        .arg("-Command")
        .arg(&script);
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    let out = cmd.output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() || !std::path::Path::new(&text).is_file() {
        return None;
    }
    let ext = std::path::Path::new(&text)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())?;
    if CONVERTIBLE_EXTS.contains(&ext.as_str()) {
        Some(text)
    } else {
        None
    }
}

#[cfg(not(windows))]
fn single_convertible_selection(_cursor: (i32, i32), _is_desktop: bool) -> Option<String> {
    None
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 4);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// Pencereyi imlecin etrafına ortalar, bulunduğu monitörün içinde kalacak şekilde kaydırır (kenara yakın tıklamada halka kesilmesin).
fn place_window(window: &tauri::WebviewWindow, pos: (i32, i32)) {
    let (w, h) = window.outer_size().map(|s| (s.width as i32, s.height as i32)).unwrap_or((360, 360));
    let (mut x, mut y) = (pos.0 - w / 2, pos.1 - h / 2);
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST};
        let mon = MonitorFromPoint(windows_sys::Win32::Foundation::POINT { x: pos.0, y: pos.1 }, MONITOR_DEFAULTTONEAREST);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if !mon.is_null() && GetMonitorInfoW(mon, &mut mi) != 0 {
            let r = mi.rcWork;
            x = x.clamp(r.left, (r.right - w).max(r.left));
            y = y.clamp(r.top, (r.bottom - h).max(r.top));
        }
    }
    let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }));
}

fn show_radial_window(app: AppHandle, file: &str, pos: (i32, i32)) -> Result<(), String> {
    let encoded = url_encode(file);
    let target_hash = format!("#radial?file={encoded}");

    // Varsa aynı pencereyi yeniden kullan: yeni dosyaya gezinip reload ederek
    // state'i temiz tut (etiket çakışması ve kapatma yarışı yok).
    if let Some(window) = app.get_webview_window("radial") {
        place_window(&window, pos);
        let js = format!(
            "window.location.hash = '{}'; window.location.reload();",
            target_hash.replace('\\', "\\\\").replace('\'', "\\'")
        );
        let _ = window.eval(&js);
        let _ = window.show();
        let _ = window.set_ignore_cursor_events(false);
        let _ = window.set_focus();
        #[cfg(windows)]
        {
            RADIAL_ACTIVE.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        log_radial(&format!("radial window navigated for: {file}"));
        return Ok(());
    }

    let window = tauri::WebviewWindowBuilder::new(
        &app,
        "radial",
        tauri::WebviewUrl::App(format!("index.html{target_hash}").into()),
    )
    .title("Diskavo Hızlı Dönüştür")
    .inner_size(360.0, 360.0)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .focused(true)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;
    place_window(&window, pos);
    let _ = window.show();

    let _ = window.set_ignore_cursor_events(false);
    let _ = window.set_focus();
    #[cfg(windows)]
    {
        RADIAL_ACTIVE.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    log_radial(&format!("radial window shown for: {file}"));
    Ok(())
}

#[tauri::command]
pub fn radial_close(app: AppHandle) {
    if let Some(window) = app.get_webview_window("radial") {
        let _ = window.hide();
    }
    #[cfg(windows)]
    {
        RADIAL_ACTIVE.store(false, std::sync::atomic::Ordering::Relaxed);
        log_radial("radial window HIDDEN via command");
        if let Ok(mut guard) = RIGHT.lock() {
            *guard = None;
        }
    }
}

#[tauri::command]
pub fn radial_log(message: String) {
    log_radial(&format!("ui: {message}"));
}
