//! Live hardware stats for the on-screen HUD overlay.
//!
//! Design: a background thread samples CPU/RAM/disk/GPU/FPS every second and
//! emits `hud-stats` events to every webview window. The HUD window is a small
//! transparent always-on-top window (see `toggle_hud_window`); the main window
//! uses the same frontend bundle with `#hud` as the route.
//!
//! - CPU/RAM/disk: `sysinfo`
//! - GPU: Windows performance counters via a short-lived PowerShell probe (no admin)
//! - FPS: PresentMon 2.x console (opsiyonel; admin önerilir ama elevation'suz da çalışır);
//!   FPS kare süresinden hesaplanır, olay tabanlıdır.

use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use sysinfo::{System, CpuRefreshKind};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};#[derive(Clone, Serialize, Deserialize)]
pub struct HudConfig {
    pub enabled: bool,
    pub corner: String, // tl | tr | bl | br
    pub cpu: bool,
    pub ram: bool,
    pub disk: bool,
    pub gpu: bool,
    pub fps: bool,
    pub opacity: u8, // 20..100
    #[serde(default)]
    pub monitor: Option<String>, // None = primary monitor, Some(name) = specific monitor
}

impl Default for HudConfig {
    fn default() -> Self {
        Self { enabled: false, corner: "tr".into(), cpu: true, ram: true, disk: true, gpu: true, fps: false, opacity: 80, monitor: None }
    }
}

#[derive(Clone, Serialize)]
pub struct HudMonitorInfo {
    pub id: String,
    pub label: String,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

#[derive(Clone, Serialize)]
pub struct HudStats {
    pub cpu: f32,
    pub ram: f32,
    pub disk: f32,
    pub gpu: Option<f32>,
    pub fps: Option<f32>,
    pub fps_available: bool,
    pub fps_needs_permission: bool,
}

static CONFIG: OnceLock<Mutex<HudConfig>> = OnceLock::new();
fn config() -> &'static Mutex<HudConfig> {
    CONFIG.get_or_init(|| Mutex::new(HudConfig::load()))
}

static SYS: OnceLock<Mutex<System>> = OnceLock::new();
fn sys() -> &'static Mutex<System> {
    SYS.get_or_init(|| {
        let mut s = System::new();
        s.refresh_cpu_specifics(CpuRefreshKind::everything());
        s.refresh_memory();
        Mutex::new(s)
    })
}

impl HudConfig {
    fn path() -> Option<std::path::PathBuf> {
        Some(crate::appdirs::roaming_dir().join("hud_config.json"))
    }
    pub fn load() -> HudConfig {
        if let Some(p) = Self::path() {
            if let Ok(s) = std::fs::read_to_string(&p) {
                if let Ok(c) = serde_json::from_str(&s) {
                    return c;
                }
            }
        }
        HudConfig::default()
    }
    pub fn save(&self) {
        if let Some(p) = Self::path() {
            let _ = std::fs::create_dir_all(p.parent().unwrap());
            if let Ok(json) = serde_json::to_string(self) {
                let _ = std::fs::write(&p, json);
            }
        }
    }
}

fn cpu_percent() -> f32 {
    let mut s = sys().lock().unwrap_or_else(|e| e.into_inner());
    s.refresh_cpu_specifics(CpuRefreshKind::everything());
    let cpus = s.cpus();
    if cpus.is_empty() { return 0.0 }
    cpus.iter().map(|c| c.cpu_usage()).sum::<f32>() / cpus.len() as f32
}

fn ram_percent() -> f32 {
    let mut s = sys().lock().unwrap_or_else(|e| e.into_inner());
    s.refresh_memory();
    let total = s.total_memory() as f64;
    if total <= 0.0 { 0.0 } else { (s.used_memory() as f64 / total * 100.0) as f32 }
}

fn disk_percent() -> f32 {
    let disks = sysinfo::Disks::new_with_refreshed_list();
    let mut max = 0f32;
    for d in &disks {
        let total = d.total_space();
        if total == 0 { continue }
        let used = total.saturating_sub(d.available_space()) as f64;
        let pct = (used / total as f64 * 100.0) as f32;
        if pct > max { max = pct }
    }
    max
}

/// Direct hardware GPU utilization for NVIDIA GPUs via dynamically loaded `nvml.dll`.
/// Matches NVIDIA App / MSI Afterburner 1:1 with ~0.05 ms overhead; gracefully returns `None`
/// on AMD/Intel systems without `nvml.dll` so we fall back to Windows PDH.
#[cfg(windows)]
mod nvml_probe {
    use std::sync::{Mutex, OnceLock};

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut std::ffi::c_void;
        fn GetProcAddress(h_module: *mut std::ffi::c_void, lp_proc_name: *const u8) -> *const std::ffi::c_void;
    }

    #[repr(C)]
    struct NvmlUtilization {
        gpu: u32,
        memory: u32,
    }

    type FnInit = unsafe extern "C" fn() -> i32;
    type FnGetCount = unsafe extern "C" fn(*mut u32) -> i32;
    type FnGetHandle = unsafe extern "C" fn(u32, *mut usize) -> i32;
    type FnGetUtil = unsafe extern "C" fn(usize, *mut NvmlUtilization) -> i32;

    struct Nvml {
        devices: Vec<usize>,
        get_util: FnGetUtil,
    }

    impl Nvml {
        fn init() -> Option<Self> {
            unsafe {
                let name: Vec<u16> = "nvml.dll\0".encode_utf16().collect();
                let lib = LoadLibraryW(name.as_ptr());
                if lib.is_null() {
                    return None;
                }
                let p_init = GetProcAddress(lib, b"nvmlInit_v2\0".as_ptr());
                let p_count = GetProcAddress(lib, b"nvmlDeviceGetCount_v2\0".as_ptr());
                let p_handle = GetProcAddress(lib, b"nvmlDeviceGetHandleByIndex_v2\0".as_ptr());
                let p_util = GetProcAddress(lib, b"nvmlDeviceGetUtilizationRates\0".as_ptr());
                if p_init.is_null() || p_count.is_null() || p_handle.is_null() || p_util.is_null() {
                    return None;
                }

                let f_init: FnInit = std::mem::transmute(p_init);
                let f_count: FnGetCount = std::mem::transmute(p_count);
                let f_handle: FnGetHandle = std::mem::transmute(p_handle);
                let f_util: FnGetUtil = std::mem::transmute(p_util);

                if f_init() != 0 {
                    return None;
                }
                let mut count: u32 = 0;
                if f_count(&mut count) != 0 || count == 0 {
                    return None;
                }
                let mut devices = Vec::with_capacity(count as usize);
                for i in 0..count {
                    let mut dev: usize = 0;
                    if f_handle(i, &mut dev) == 0 && dev != 0 {
                        devices.push(dev);
                    }
                }
                if devices.is_empty() {
                    return None;
                }
                Some(Self { devices, get_util: f_util })
            }
        }

        fn sample_gpu(&self) -> Option<f32> {
            let mut max_gpu: Option<u32> = None;
            for &dev in &self.devices {
                let mut util = NvmlUtilization { gpu: 0, memory: 0 };
                if unsafe { (self.get_util)(dev, &mut util) } == 0 {
                    let g = util.gpu.min(100);
                    max_gpu = Some(max_gpu.map_or(g, |m| m.max(g)));
                }
            }
            max_gpu.map(|v| v as f32)
        }
    }

    static NVML: OnceLock<Mutex<Option<Nvml>>> = OnceLock::new();

    pub fn sample_gpu() -> Option<f32> {
        let m = NVML.get_or_init(|| Mutex::new(Nvml::init()));
        let guard = m.lock().unwrap_or_else(|e| e.into_inner());
        guard.as_ref().and_then(|n| n.sample_gpu())
    }
}

/// Task Manager-style performance counters via native Windows `pdh.dll`:
/// GPU engine max utilization across all engines (fallback for AMD/Intel GPUs)
/// + PhysicalDisk `_Total` active time.
/// Zero PowerShell spawning, <1 ms per sample, safe on all Windows locales
/// (`PdhAddEnglishCounterW`).
#[cfg(windows)]
mod pdh_probe {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    const PDH_FMT_DOUBLE: u32 = 0x0000_0200;
    const PDH_MORE_DATA: u32 = 0x8000_07D2;
    const PDH_CSTATUS_VALID_DATA: u32 = 0;
    const PDH_CSTATUS_NEW_DATA: u32 = 1;

    #[repr(C)]
    struct PdhFmtCounterValue {
        c_status: u32,
        double_value: f64,
    }

    #[repr(C)]
    struct PdhFmtCounterValueItemW {
        sz_name: *const u16,
        fmt_value: PdhFmtCounterValue,
    }

    #[link(name = "pdh")]
    extern "system" {
        fn PdhOpenQueryW(data_source: *const u16, user_data: usize, query: *mut isize) -> u32;
        fn PdhAddEnglishCounterW(
            query: isize,
            full_counter_path: *const u16,
            user_data: usize,
            counter: *mut isize,
        ) -> u32;
        fn PdhCollectQueryData(query: isize) -> u32;
        fn PdhGetFormattedCounterValue(
            counter: isize,
            format: u32,
            counter_type: *mut u32,
            value: *mut PdhFmtCounterValue,
        ) -> u32;
        fn PdhGetFormattedCounterArrayW(
            counter: isize,
            format: u32,
            buffer_size: *mut u32,
            item_count: *mut u32,
            item_buffer: *mut u8,
        ) -> u32;
    }

    struct Query {
        handle: isize,
        gpu_counter: isize,
        disk_counter: isize,
        buf: Vec<u8>,
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    impl Query {
        fn init() -> Option<Self> {
            unsafe {
                let mut handle: isize = 0;
                if PdhOpenQueryW(std::ptr::null(), 0, &mut handle) != 0 || handle == 0 {
                    return None;
                }
                let mut gpu_counter: isize = 0;
                let gpu_path = wide(r"\GPU Engine(*)\Utilization Percentage");
                if PdhAddEnglishCounterW(handle, gpu_path.as_ptr(), 0, &mut gpu_counter) != 0 {
                    gpu_counter = 0;
                }
                let mut disk_counter: isize = 0;
                let disk_path = wide(r"\PhysicalDisk(_Total)\% Disk Time");
                if PdhAddEnglishCounterW(handle, disk_path.as_ptr(), 0, &mut disk_counter) != 0 {
                    disk_counter = 0;
                }
                // Prime baseline sample (rate counters require 2 samples to produce a delta)
                let _ = PdhCollectQueryData(handle);
                Some(Self {
                    handle,
                    gpu_counter,
                    disk_counter,
                    buf: Vec::new(),
                })
            }
        }

        fn sample(&mut self, want_gpu: bool, want_disk: bool) -> (Option<f32>, Option<f32>) {
            unsafe {
                if PdhCollectQueryData(self.handle) != 0 {
                    return (None, None);
                }
                let gpu = if want_gpu && self.gpu_counter != 0 {
                    let mut buf_size: u32 = 0;
                    let mut count: u32 = 0;
                    let r = PdhGetFormattedCounterArrayW(
                        self.gpu_counter,
                        PDH_FMT_DOUBLE,
                        &mut buf_size,
                        &mut count,
                        std::ptr::null_mut(),
                    );
                    if (r == PDH_MORE_DATA || r == 0) && buf_size > 0 && count > 0 {
                        if self.buf.len() < buf_size as usize {
                            self.buf.resize(buf_size as usize, 0);
                        }
                        let r2 = PdhGetFormattedCounterArrayW(
                            self.gpu_counter,
                            PDH_FMT_DOUBLE,
                            &mut buf_size,
                            &mut count,
                            self.buf.as_mut_ptr(),
                        );
                        if r2 == 0 {
                            let items = std::slice::from_raw_parts(
                                self.buf.as_ptr() as *const PdhFmtCounterValueItemW,
                                count as usize,
                            );
                            // Sum per (luid, engtype) and take the max engine load — same formula as Task Manager.
                            let mut by_engine: HashMap<String, f64> = HashMap::new();
                            for it in items {
                                if (it.fmt_value.c_status == PDH_CSTATUS_VALID_DATA
                                    || it.fmt_value.c_status == PDH_CSTATUS_NEW_DATA)
                                    && it.fmt_value.double_value.is_finite()
                                    && it.fmt_value.double_value >= 0.0
                                    && !it.sz_name.is_null()
                                {
                                    let mut len = 0usize;
                                    while *it.sz_name.add(len) != 0 && len < 256 {
                                        len += 1;
                                    }
                                    let name = String::from_utf16_lossy(std::slice::from_raw_parts(it.sz_name, len));
                                    let key = if let Some(idx) = name.find("luid_") {
                                        name[idx..].to_string()
                                    } else {
                                        name
                                    };
                                    *by_engine.entry(key).or_insert(0.0) += it.fmt_value.double_value;
                                }
                            }
                            by_engine
                                .values()
                                .copied()
                                .fold(None, |acc: Option<f64>, v| Some(acc.map_or(v, |a| a.max(v))))
                                .map(|v| v.clamp(0.0, 100.0) as f32)
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    None
                };

                let disk = if want_disk && self.disk_counter != 0 {
                    let mut ctype: u32 = 0;
                    let mut val = PdhFmtCounterValue { c_status: 0, double_value: 0.0 };
                    let r = PdhGetFormattedCounterValue(self.disk_counter, PDH_FMT_DOUBLE, &mut ctype, &mut val);
                    if r == 0
                        && (val.c_status == PDH_CSTATUS_VALID_DATA || val.c_status == PDH_CSTATUS_NEW_DATA)
                        && val.double_value.is_finite()
                        && val.double_value >= 0.0
                    {
                        Some(val.double_value.clamp(0.0, 100.0) as f32)
                    } else {
                        None
                    }
                } else {
                    None
                };

                (gpu, disk)
            }
        }
    }

    static QUERY: OnceLock<Mutex<Option<Query>>> = OnceLock::new();

    pub fn sample(want_gpu: bool, want_disk: bool) -> (Option<f32>, Option<f32>) {
        let m = QUERY.get_or_init(|| Mutex::new(Query::init()));
        let mut guard = m.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(q) = guard.as_mut() {
            q.sample(want_gpu, want_disk)
        } else {
            (None, None)
        }
    }
}

fn perf_probe(want_gpu: bool, want_disk: bool) -> (Option<f32>, Option<f32>) {
    #[cfg(windows)]
    {
        let nvml_gpu = if want_gpu { nvml_probe::sample_gpu() } else { None };
        let need_pdh_gpu = want_gpu && nvml_gpu.is_none();
        let (pdh_gpu, disk) = if need_pdh_gpu || want_disk {
            pdh_probe::sample(need_pdh_gpu, want_disk)
        } else {
            (None, None)
        };
        (nvml_gpu.or(pdh_gpu), disk)
    }
    #[cfg(not(windows))]
    {
        let _ = (want_gpu, want_disk);
        (None, None)
    }
}

/// Native Intel PresentMon Service API (`PresentMonAPI2Loader.dll`).
/// Talks to `PresentMonSharedService` (LocalSystem Windows service installed by Intel PresentMon)
/// over its IPC pipe, so FPS works on Windows 11 WITHOUT Administrator rights, WITHOUT
/// `Performance Log Users` group membership, and WITHOUT spawning a console child process.
#[cfg(windows)]
mod pm_service {
    use std::ffi::c_void;
    use std::path::PathBuf;

    const PM_STATUS_SUCCESS: u32 = 0;
    const PM_STATUS_SERVICE_ERROR: u32 = 4;
    const PM_STATUS_INVALID_PID: u32 = 6;
    const PM_STATUS_PIPE_ERROR: u32 = 12;
    const PM_STATUS_SESSION_NOT_OPEN: u32 = 13;

    const PM_METRIC_DISPLAYED_FPS: u32 = 11;
    const PM_METRIC_PRESENTED_FPS: u32 = 12;
    const PM_STAT_AVG: u32 = 1;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct PmQueryElement {
        metric: u32,
        stat: u32,
        device_id: u32,
        array_index: u32,
        data_offset: u64,
        data_size: u64,
    }

    type FnOpenSession = unsafe extern "C" fn(*mut *mut c_void) -> u32;
    type FnCloseSession = unsafe extern "C" fn(*mut c_void) -> u32;
    type FnStartTracking = unsafe extern "C" fn(*mut c_void, u32) -> u32;
    type FnStopTracking = unsafe extern "C" fn(*mut c_void, u32) -> u32;
    type FnSetEtwFlush = unsafe extern "C" fn(*mut c_void, u32) -> u32;
    type FnRegisterDynamic = unsafe extern "C" fn(
        *mut c_void,
        *mut *mut c_void,
        *mut PmQueryElement,
        u64,
        f64,
        f64,
    ) -> u32;
    type FnFreeDynamic = unsafe extern "C" fn(*mut c_void) -> u32;
    type FnPollDynamic = unsafe extern "C" fn(*mut c_void, u32, *mut u8, *mut u32) -> u32;

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut c_void;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *const c_void;
    }

    pub fn find_api_dll() -> Option<PathBuf> {
        for c in [
            r"C:\Program Files\Intel\PresentMon\SDK\PresentMonAPI2Loader.dll",
            r"C:\Program Files\Intel\PresentMon\PresentMonApplication\PresentMonAPI2Loader.dll",
            r"C:\Program Files (x86)\Intel\PresentMon\SDK\PresentMonAPI2Loader.dll",
            r"C:\Program Files (x86)\Intel\PresentMon\PresentMonApplication\PresentMonAPI2Loader.dll",
        ] {
            let p = PathBuf::from(c);
            if p.is_file() {
                return Some(p);
            }
        }
        None
    }

    fn process_exe_name(pid: u32) -> Option<String> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return None;
            }
            let mut buf = [0u16; 512];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len);
            CloseHandle(h);
            if ok == 0 || len == 0 {
                return None;
            }
            let full = String::from_utf16_lossy(&buf[..len as usize]);
            full.rsplit(['\\', '/']).next().map(|s| s.to_string())
        }
    }

    fn foreground_app_info() -> Option<(u32, Option<String>)> {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowThreadProcessId,
        };
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_null() {
                return None;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 || pid == std::process::id() {
                return None;
            }
            let name = process_exe_name(pid);
            if let Some(ref n) = name {
                if super::is_self_or_system_renderer(n) {
                    return None;
                }
            }
            Some((pid, name))
        }
    }

    fn visible_window_pids() -> std::collections::HashSet<u32> {
        use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextLengthW, GetWindowThreadProcessId, IsWindowVisible,
        };
        unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            if IsWindowVisible(hwnd) != 0 && GetWindowTextLengthW(hwnd) > 0 {
                let mut pid: u32 = 0;
                GetWindowThreadProcessId(hwnd, &mut pid);
                if pid != 0 {
                    let set = &mut *(lparam as *mut std::collections::HashSet<u32>);
                    set.insert(pid);
                }
            }
            1
        }
        let mut set = std::collections::HashSet::new();
        unsafe {
            EnumWindows(Some(cb), &mut set as *mut _ as LPARAM);
        }
        set
    }

    pub struct PmServiceSession {
        session: *mut c_void,
        query: *mut c_void,
        /// Foreground app PIDs (includes all sibling/GPU child PIDs with the same exe name).
        fg_pids: std::collections::HashSet<u32>,
        /// All currently tracked PIDs (foreground siblings + other visible window apps).
        tracked_pids: std::collections::HashSet<u32>,
        last_fg_name: Option<String>,
        last_refresh: std::time::Instant,
        logged_first_fps: bool,
        off_disp: usize,
        off_pres: usize,
        stride: usize,
        blob: Vec<u8>,
        sys: sysinfo::System,
        close_session: FnCloseSession,
        start_tracking: FnStartTracking,
        stop_tracking: FnStopTracking,
        free_dynamic: FnFreeDynamic,
        poll_dynamic: FnPollDynamic,
    }

    unsafe impl Send for PmServiceSession {}

    impl PmServiceSession {
        pub fn connect() -> Option<Self> {
            let dll_path = find_api_dll()?;
            let mut wide: Vec<u16> = dll_path.as_os_str().to_string_lossy().encode_utf16().collect();
            wide.push(0);
            let h = unsafe { LoadLibraryW(wide.as_ptr()) };
            if h.is_null() {
                super::log_hud(&format!("pm_service: LoadLibraryW failed for {}", dll_path.display()));
                return None;
            }
            macro_rules! sym {
                ($name:literal, $ty:ty) => {{
                    let p = unsafe { GetProcAddress(h, concat!($name, "\0").as_ptr()) };
                    if p.is_null() {
                        super::log_hud(concat!("pm_service: missing symbol ", $name));
                        return None;
                    }
                    unsafe { std::mem::transmute::<*const c_void, $ty>(p) }
                }};
            }
            let open_session = sym!("pmOpenSession", FnOpenSession);
            let close_session = sym!("pmCloseSession", FnCloseSession);
            let start_tracking = sym!("pmStartTrackingProcess", FnStartTracking);
            let stop_tracking = sym!("pmStopTrackingProcess", FnStopTracking);
            let set_etw_flush = sym!("pmSetEtwFlushPeriod", FnSetEtwFlush);
            let register_dynamic = sym!("pmRegisterDynamicQuery", FnRegisterDynamic);
            let free_dynamic = sym!("pmFreeDynamicQuery", FnFreeDynamic);
            let poll_dynamic = sym!("pmPollDynamicQuery", FnPollDynamic);

            let mut session: *mut c_void = std::ptr::null_mut();
            let st = unsafe { open_session(&mut session) };
            if st != PM_STATUS_SUCCESS || session.is_null() {
                super::log_hud(&format!("pm_service: pmOpenSession failed status={st}"));
                return None;
            }
            let _ = unsafe { set_etw_flush(session, 100) };

            let mut elements = [
                PmQueryElement {
                    metric: PM_METRIC_DISPLAYED_FPS,
                    stat: PM_STAT_AVG,
                    ..Default::default()
                },
                PmQueryElement {
                    metric: PM_METRIC_PRESENTED_FPS,
                    stat: PM_STAT_AVG,
                    ..Default::default()
                },
            ];
            let mut query: *mut c_void = std::ptr::null_mut();
            let st_q = unsafe {
                register_dynamic(
                    session,
                    &mut query,
                    elements.as_mut_ptr(),
                    elements.len() as u64,
                    1500.0,
                    100.0,
                )
            };
            if st_q != PM_STATUS_SUCCESS || query.is_null() {
                super::log_hud(&format!("pm_service: pmRegisterDynamicQuery failed status={st_q}"));
                unsafe { close_session(session) };
                return None;
            }
            let off_disp = elements[0].data_offset as usize;
            let off_pres = elements[1].data_offset as usize;
            let end0 = (elements[0].data_offset + elements[0].data_size) as usize;
            let end1 = (elements[1].data_offset + elements[1].data_size) as usize;
            let stride = end0.max(end1).max(16);
            super::log_hud(&format!(
                "pm_service: connected (off_disp={off_disp}, off_pres={off_pres}, stride={stride})"
            ));
            Some(Self {
                session,
                query,
                fg_pids: std::collections::HashSet::new(),
                tracked_pids: std::collections::HashSet::new(),
                last_fg_name: None,
                last_refresh: std::time::Instant::now() - std::time::Duration::from_secs(10),
                logged_first_fps: false,
                off_disp,
                off_pres,
                stride,
                blob: vec![0u8; stride * 16],
                sys: sysinfo::System::new(),
                close_session,
                start_tracking,
                stop_tracking,
                free_dynamic,
                poll_dynamic,
            })
        }

        fn refresh_tracked_pids(&mut self) -> Result<(), u32> {
            use sysinfo::{ProcessRefreshKind, ProcessesToUpdate};
            let fg = foreground_app_info();
            let fg_name_low = fg.as_ref().and_then(|(_, n)| n.as_ref()).map(|s| s.to_ascii_lowercase());
            let fg_changed = fg_name_low.is_some() && fg_name_low != self.last_fg_name;
            let periodic = self.last_refresh.elapsed() >= std::time::Duration::from_secs(3);
            if !fg_changed && !periodic && !self.tracked_pids.is_empty() {
                return Ok(());
            }
            self.last_refresh = std::time::Instant::now();
            if let Some(ref n) = fg_name_low {
                self.last_fg_name = Some(n.clone());
            }

            self.sys.refresh_processes_specifics(
                ProcessesToUpdate::All,
                ProcessRefreshKind::new(),
            );
            let self_pid = std::process::id();
            let vis_pids = visible_window_pids();
            let mut vis_names: std::collections::HashSet<String> = std::collections::HashSet::new();
            for (pid, proc_) in self.sys.processes() {
                let p = pid.as_u32();
                if vis_pids.contains(&p) {
                    let n = proc_.name().to_string_lossy().to_ascii_lowercase();
                    if !super::is_self_or_system_renderer(&n) {
                        vis_names.insert(n);
                    }
                }
            }
            // Also include live wallpaper engines when visible on desktop
            vis_names.insert("wallpaper32.exe".to_string());
            vis_names.insert("wallpaper64.exe".to_string());

            let mut new_fg: std::collections::HashSet<u32> = std::collections::HashSet::new();
            let mut desired: std::collections::HashSet<u32> = std::collections::HashSet::new();

            if let Some((fg_pid, _)) = fg {
                new_fg.insert(fg_pid);
                desired.insert(fg_pid);
            }
            // 1) All sibling PIDs of the foreground app (catches Chromium/Electron/game GPU child processes)
            if let Some(ref target_name) = self.last_fg_name {
                for (pid, proc_) in self.sys.processes() {
                    let p = pid.as_u32();
                    if p == self_pid { continue; }
                    if proc_.name().to_string_lossy().eq_ignore_ascii_case(target_name) {
                        new_fg.insert(p);
                        desired.insert(p);
                        if new_fg.len() >= 24 { break; }
                    }
                }
            }
            // 2) Other visible window apps & their sibling GPU processes (games on another monitor, videos, etc.)
            for (pid, proc_) in self.sys.processes() {
                if desired.len() >= 56 { break; }
                let p = pid.as_u32();
                if p == self_pid || desired.contains(&p) { continue; }
                let n = proc_.name().to_string_lossy().to_ascii_lowercase();
                if vis_names.contains(&n) && !super::is_self_or_system_renderer(&n) {
                    desired.insert(p);
                }
            }

            // Stop tracking processes no longer desired
            let to_stop: Vec<u32> = self.tracked_pids.difference(&desired).copied().collect();
            for p in to_stop {
                let _ = unsafe { (self.stop_tracking)(self.session, p) };
                self.tracked_pids.remove(&p);
            }
            // Start tracking new processes
            for p in desired {
                if !self.tracked_pids.contains(&p) {
                    let st = unsafe { (self.start_tracking)(self.session, p) };
                    if st == PM_STATUS_SUCCESS || st == 7 /* ALREADY_TRACKING */ {
                        self.tracked_pids.insert(p);
                    } else if st == PM_STATUS_PIPE_ERROR
                        || st == PM_STATUS_SESSION_NOT_OPEN
                        || st == PM_STATUS_SERVICE_ERROR
                    {
                        return Err(st);
                    }
                }
            }
            self.fg_pids = new_fg;
            Ok(())
        }

        fn poll_pid(&mut self, pid: u32) -> Result<Option<f32>, u32> {
            let max_sc = 16u32;
            let mut num_sc = max_sc;
            self.blob.fill(0);
            let st = unsafe { (self.poll_dynamic)(self.query, pid, self.blob.as_mut_ptr(), &mut num_sc) };
            match st {
                PM_STATUS_SUCCESS => {
                    let count = (num_sc as usize).min(max_sc as usize);
                    let mut best: Option<f32> = None;
                    for sc in 0..count {
                        let base = sc * self.stride;
                        if base + self.off_disp + 8 > self.blob.len()
                            || base + self.off_pres + 8 > self.blob.len()
                        {
                            break;
                        }
                        let disp = f64::from_le_bytes(
                            self.blob[base + self.off_disp..base + self.off_disp + 8]
                                .try_into()
                                .unwrap_or([0; 8]),
                        );
                        let pres = f64::from_le_bytes(
                            self.blob[base + self.off_pres..base + self.off_pres + 8]
                                .try_into()
                                .unwrap_or([0; 8]),
                        );
                        let fps = if disp.is_finite() && disp > 0.5 && disp < 10000.0 {
                            disp as f32
                        } else if pres.is_finite() && pres > 0.5 && pres < 10000.0 {
                            pres as f32
                        } else {
                            0.0
                        };
                        if fps > 0.5 {
                            best = Some(best.map_or(fps, |b| b.max(fps)));
                        }
                    }
                    Ok(best)
                }
                PM_STATUS_INVALID_PID => Err(PM_STATUS_INVALID_PID),
                PM_STATUS_PIPE_ERROR | PM_STATUS_SESSION_NOT_OPEN | PM_STATUS_SERVICE_ERROR => Err(st),
                _ => Ok(None),
            }
        }

        pub fn sample_fps(&mut self) -> Result<Option<f32>, u32> {
            self.refresh_tracked_pids()?;
            let pids: Vec<u32> = self.tracked_pids.iter().copied().collect();
            let mut fg_best: Option<(u32, f32)> = None;
            let mut bg_best: Option<(u32, f32)> = None;
            let mut dead: Vec<u32> = Vec::new();

            for pid in pids {
                match self.poll_pid(pid) {
                    Ok(Some(fps)) => {
                        if self.fg_pids.contains(&pid) {
                            if fg_best.map_or(true, |(_, b)| fps > b) {
                                fg_best = Some((pid, fps));
                            }
                        } else if bg_best.map_or(true, |(_, b)| fps > b) {
                            bg_best = Some((pid, fps));
                        }
                    }
                    Ok(None) => {}
                    Err(PM_STATUS_INVALID_PID) => dead.push(pid),
                    Err(fatal) => return Err(fatal),
                }
            }
            for p in dead {
                let _ = unsafe { (self.stop_tracking)(self.session, p) };
                self.tracked_pids.remove(&p);
                self.fg_pids.remove(&p);
            }
            let chosen = fg_best.or(bg_best);
            if let Some((pid, fps)) = chosen {
                if !self.logged_first_fps {
                    self.logged_first_fps = true;
                    let name = process_exe_name(pid).unwrap_or_else(|| "unknown".into());
                    super::log_hud(&format!("pm_service: first fps pid={pid} ({name}) fps={fps:.1}"));
                }
                Ok(Some(fps))
            } else {
                Ok(None)
            }
        }
    }

    impl Drop for PmServiceSession {
        fn drop(&mut self) {
            for pid in self.tracked_pids.drain() {
                let _ = unsafe { (self.stop_tracking)(self.session, pid) };
            }
            if !self.query.is_null() {
                let _ = unsafe { (self.free_dynamic)(self.query) };
            }
            if !self.session.is_null() {
                let _ = unsafe { (self.close_session)(self.session) };
            }
        }
    }
}

/// FPS via PresentMon 2.x (service API primary, console application fallback).
/// On Windows 11, PresentMonSharedService works without Administrator rights;
/// only the console CLI fallback requires Administrator privileges or membership
/// in `BUILTIN\Performance Log Users` (SID S-1-5-32-559).
static PRESENTMON_PATH: OnceLock<Mutex<Option<std::path::PathBuf>>> = OnceLock::new();
static FPS_NEEDS_PERMISSION: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn reset_presentmon_cache() {
    if let Some(m) = PRESENTMON_PATH.get() {
        *m.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
    FPS_NEEDS_PERMISSION.store(false, std::sync::atomic::Ordering::Relaxed);
}

pub fn fps_needs_permission() -> bool {
    FPS_NEEDS_PERMISSION.load(std::sync::atomic::Ordering::Relaxed)
}

fn find_presentmon_on_disk() -> Option<std::path::PathBuf> {
    // PresentMon 2.x: PresentMonConsoleApplication\PresentMon-<version>-x64.exe
    for dir in [
        r"C:\Program Files\Intel\PresentMon\PresentMonConsoleApplication",
        r"C:\Program Files\Intel\PresentMon",
    ] {
        if let Ok(entries) = std::fs::read_dir(dir) {
            let mut candidates: Vec<std::path::PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    let n = p
                        .file_name()
                        .map(|n| n.to_string_lossy().to_lowercase())
                        .unwrap_or_default();
                    n.starts_with("presentmon-") && n.ends_with(".exe")
                })
                .collect();
            candidates.sort();
            if let Some(p) = candidates.pop() {
                return Some(p);
            }
        }
    }
    for c in [
        r"C:\Program Files\Intel\PresentMon\PresentMonConsoleApplication\PresentMon.exe",
        r"C:\Program Files (x86)\Intel\GPA\PresentMon.exe",
        r"C:\Program Files\Intel\PresentMon\PresentMon.exe",
    ] {
        let p = std::path::PathBuf::from(c);
        if p.is_file() {
            return Some(p);
        }
    }
    // Check %PATH% (including WinGet Links) for PresentMon console binaries
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let direct = dir.join("PresentMon.exe");
            if direct.is_file() {
                return Some(direct);
            }
            if let Ok(entries) = std::fs::read_dir(&dir) {
                for e in entries.flatten() {
                    let p = e.path();
                    let n = p.file_name().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
                    if n.starts_with("presentmon-") && n.ends_with(".exe") && p.is_file() {
                        return Some(p);
                    }
                }
            }
        }
    }
    None
}

fn presentmon_path() -> Option<std::path::PathBuf> {
    let lock = PRESENTMON_PATH.get_or_init(|| Mutex::new(None));
    let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(ref p) = *guard {
        if p.is_file() {
            return Some(p.clone());
        }
        *guard = None;
    }
    let found = find_presentmon_on_disk();
    *guard = found.clone();
    found
}

/// PresentMon 2.x CSV başlığından (Application, MsBetweenPresents|FrameTime) sütun indekslerini bulur.
fn presentmon_columns(header: &str) -> Option<(usize, usize)> {
    let mut idx_app = None;
    let mut idx_ms = None;
    for (i, col) in header.split(',').enumerate() {
        match col.trim() {
            "Application" => idx_app = Some(i),
            // PresentMon 2.x çıktıları sürüme göre MsBetweenPresents VEYA FrameTime basıyor.
            "MsBetweenPresents" => idx_ms = Some(i),
            "FrameTime" if idx_ms.is_none() => idx_ms = Some(i),
            _ => {}
        }
    }
    Some((idx_app?, idx_ms?))
}

/// HUD'un kendi webview'ü ve masaüstü oluşturucuları gerçek oyun/uygulama FPS'i sayılmaz.
fn is_self_or_system_renderer(name: &str) -> bool {
    matches!(name.to_ascii_lowercase().as_str(), "msedgewebview2.exe" | "deep-clean.exe" | "diskavo.exe" | "dwm.exe" | "explorer.exe")
}

/// Son pencere içindeki karelerden FPS hesapla. En çok kare üreten adlı uygulama seçilir;
/// adı bilinmeyenler ('<unknown>', elevation yoksa) yalnızca başka seçenek yoksa kullanılır.
fn fps_from_frames<'a>(frames: impl Iterator<Item = &'a (Instant, String, f64)>) -> Option<f32> {
    use std::collections::HashMap;
    let mut per_app: HashMap<&str, (u64, f64)> = HashMap::new();
    for (_, app, ms) in frames {
        let e = per_app.entry(app.as_str()).or_default();
        e.0 += 1;
        e.1 += *ms;
    }
    let fps_of = |(c, s): &(u64, f64)| -> f32 { (*c as f64 * 1000.0 / *s) as f32 };
    // En az 2 kare olsun (tek karelik gürültüyü ele, düşük aktivitede '—' düşmesin).
    let named = per_app
        .iter()
        .filter(|(name, _)| **name != "<unknown>" && !is_self_or_system_renderer(name))
        .filter(|(_, v)| v.0 >= 2 && v.1 > 0.0)
        .map(|(_, v)| fps_of(v))
        .fold(None, |acc: Option<f32>, v| Some(acc.map_or(v, |a| a.max(v))));
    let unknown = per_app.get("<unknown>").filter(|v| v.0 >= 2 && v.1 > 0.0).map(fps_of);
    named.or(unknown).filter(|f| *f > 1.0)
}

/// Tam CSV metninden FPS (testler ve akış ayrıştırıcısı aynı sütun/FPS mantığını paylaşır).
#[cfg(test)]
fn parse_presentmon_fps(text: &str) -> Option<f32> {
    let mut lines = text.lines();
    let header = lines.by_ref().find(|l| l.starts_with("Application,"))?;
    let (ia, im) = presentmon_columns(header)?;
    let now = Instant::now();
    let frames: Vec<(Instant, String, f64)> = lines
        .filter_map(|l| {
            let p: Vec<&str> = l.split(',').collect();
            if p.len() <= ia.max(im) { return None; }
            let ms = p[im].trim().parse::<f64>().ok().filter(|m| *m > 0.0)?;
            Some((now, p[ia].to_string(), ms))
        })
        .collect();
    fps_from_frames(frames.iter())
}

/// HUD'un 1 Hz döngüsünü engellememesi için FPS ayrı bir iş parçacığında hesaplanır;
/// son değer buradan okunur.
static FPS_LATEST: OnceLock<Mutex<Option<f32>>> = OnceLock::new();
fn fps_latest() -> Option<f32> {
    FPS_LATEST.get_or_init(|| Mutex::new(None)).lock().unwrap_or_else(|e| e.into_inner()).clone()
}
fn set_fps_latest(v: Option<f32>) {
    *FPS_LATEST.get_or_init(|| Mutex::new(None)).lock().unwrap_or_else(|e| e.into_inner()) = v;
}

type FrameBuf = std::sync::Arc<Mutex<std::collections::VecDeque<(Instant, String, f64)>>>;

/// Uygulama görev yöneticisinden öldürülse bile PresentMon çocuğu kalmasın: süreç bir Job nesnesine
/// bağlanır (KILL_ON_JOB_CLOSE). Uygulama ölünce Windows handle'ı kapatır ve çocuk da sonlanır.
#[cfg(windows)]
fn bind_child_to_kill_job(child: &std::process::Child) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    static JOB: OnceLock<usize> = OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if h.is_null() { return 0; }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            h,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 { 0 } else { h as usize }
    });
    if job != 0 {
        unsafe { AssignProcessToJobObject(job as _, child.as_raw_handle() as _); }
    }
}

/// Önceki oturumdan (uygulama zorla kapatıldıysa) yetim kalmış ETW izleme oturumunu durdurur.
/// Yetim oturumlar PresentMon'un yeniden başlamasını engelleyip CPU/bellek tüketebilir.
fn stop_leaked_etw_session() {
    let mut cmd = std::process::Command::new("logman");
    cmd.args(["stop", "DeepCleanHUD", "-ets"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let _ = cmd.status();
}

/// PresentMon 2.x'i TEK SEFER başlatır ve akan CSV çıktısını okur. Eski sürüm her 3 sn'de yeni
/// bir süreç + ETW oturumu açıyordu (sürekli CPU yükü); şimdi oturum açık kalır, FPS son 3 sn'lik
/// kare penceresinden hesaplanır. FPS kapanınca süreç sonlandırılır.
fn start_presentmon(pm: &std::path::Path, frames: &FrameBuf) -> Option<std::process::Child> {
    use std::io::{BufRead, BufReader};
    let mut cmd = std::process::Command::new(pm);
    cmd.args([
        "--session_name", "DeepCleanHUD",
        "--stop_existing_session", // yalnızca bizim oturumumuzu temizler; kullanıcınınkini etkilemez
        "--set_circular_buffer_size", "4096",
        "--no_track_gpu", // GPU iş süresini izlemiyoruz; DXGI kare süresi yeterli
        "--output_stdout",
        "--no_console_stats",
        "--v2_metrics",
    ])
    .stdout(std::process::Stdio::piped())
    .stderr(std::process::Stdio::piped())
    .stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => { log_hud(&format!("presentmon: spawn FAILED: {e}")); return None; }
    };
    #[cfg(windows)]
    bind_child_to_kill_job(&child);
    log_hud(&format!("presentmon: started ({})", pm.display()));
    let header_seen = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    if let Some(stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut err_reader = BufReader::new(stderr);
            let mut ebuf = Vec::new();
            let mut logged = 0usize;
            loop {
                ebuf.clear();
                match err_reader.read_until(b'\n', &mut ebuf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                ebuf.retain(|b| *b != 0);
                let line = String::from_utf8_lossy(&ebuf).trim().to_string();
                if line.is_empty() { continue; }
                let low = line.to_ascii_lowercase();
                // PresentMon prints a harmless "warning: PresentMon requires elevated privilege..."
                // even when ETW capture works fine. Only treat actual error lines as permission blocks.
                let is_warning = low.starts_with("warning:");
                if !is_warning
                    && (low.contains("access denied")
                        || low.contains("failed to start trace session")
                        || low.contains("error: presentmon requires")
                        || low.contains("performance log users")
                        || low.contains("permission")
                        || low.contains("(5)"))
                {
                    FPS_NEEDS_PERMISSION.store(true, std::sync::atomic::Ordering::Relaxed);
                }
                if logged < 10 {
                    logged += 1;
                    log_hud(&format!("presentmon stderr: {line}"));
                }
            }
        });
    }
    let stdout = child.stdout.take()?;
    let frames = frames.clone();
    let header_seen_out = header_seen.clone();
    std::thread::spawn(move || {
        let mut cols: Option<(usize, usize)> = None;
        let mut logged_first = false;
        let mut reader = BufReader::new(stdout);
        let mut buf: Vec<u8> = Vec::new();
        loop {
            buf.clear();
            // Uyarı satırları UTF-16/geçersiz UTF-8 olabilir; bayt oku, hatalıyı atla (okuyucu ölmesin).
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => {
                    if !header_seen_out.load(std::sync::atomic::Ordering::Relaxed) {
                        log_hud("presentmon: stdout closed BEFORE CSV header (likely ETW permission error)");
                        FPS_NEEDS_PERMISSION.store(true, std::sync::atomic::Ordering::Relaxed);
                    } else {
                        log_hud("presentmon: stdout closed");
                    }
                    break;
                }
                Ok(_) => {}
            }
            buf.retain(|b| *b != 0);
            let line = String::from_utf8_lossy(&buf)
                .trim_start_matches('\u{feff}')
                .trim_end_matches(['\r', '\n'])
                .to_string();
            if cols.is_none() {
                if line.starts_with("Application,") {
                    cols = presentmon_columns(&line);
                    header_seen_out.store(true, std::sync::atomic::Ordering::Relaxed);
                    FPS_NEEDS_PERMISSION.store(false, std::sync::atomic::Ordering::Relaxed);
                    log_hud(&format!("presentmon: header found cols={cols:?}"));
                } else {
                    let low = line.to_ascii_lowercase();
                    if low.contains("access denied")
                        || low.contains("failed to start trace session")
                        || low.contains("performance log users")
                    {
                        FPS_NEEDS_PERMISSION.store(true, std::sync::atomic::Ordering::Relaxed);
                        log_hud(&format!("presentmon stdout err: {line}"));
                    }
                }
                continue;
            }
            let (ia, im) = cols.unwrap();
            let parts: Vec<&str> = line.split(',').collect();
            if parts.len() <= ia.max(im) {
                continue;
            }
            let Ok(ms) = parts[im].trim().parse::<f64>() else { continue }; // "NA" atla
            if ms <= 0.0 {
                continue;
            }
            if !logged_first {
                logged_first = true;
                FPS_NEEDS_PERMISSION.store(false, std::sync::atomic::Ordering::Relaxed);
                log_hud(&format!("presentmon: first frame app={} ms={ms}", parts[ia]));
            }
            let now = Instant::now();
            let mut q = frames.lock().unwrap_or_else(|e| e.into_inner());
            q.push_back((now, parts[ia].to_string(), ms));
            while q.front().map_or(false, |f| now.duration_since(f.0) > std::time::Duration::from_millis(2000)) {
                q.pop_front();
            }
        }
    });
    Some(child)
}

/// FPS'i arka planda örnekler (ana HUD döngüsünü beklemeden). Yalnızca HUD ve FPS açıkken çalışır.
/// Önce `PresentMonSharedService` API'sini dener (Windows 11'de yönetici izni olmadan çalışır);
/// servis yoksa/kapalıysa PresentMon konsol CLI'a düşer.
pub fn spawn_fps_sampler() {
    std::thread::spawn(|| {
        stop_leaked_etw_session();
        let frames: FrameBuf = Default::default();
        let mut child: Option<std::process::Child> = None;
        let mut retry_at = Instant::now();
        #[cfg(windows)]
        let mut svc: Option<pm_service::PmServiceSession> = None;
        #[cfg(windows)]
        let mut svc_retry_at = Instant::now();

        loop {
            let cfg = config().lock().unwrap_or_else(|e| e.into_inner()).clone();
            let want = cfg.enabled && cfg.fps;
            if want {
                // 1) Primary: PresentMonSharedService via PresentMonAPI2Loader.dll (no admin needed on Win 11!)
                #[cfg(windows)]
                {
                    if svc.is_none() && child.is_none() && Instant::now() >= svc_retry_at {
                        svc = pm_service::PmServiceSession::connect();
                        if svc.is_none() {
                            svc_retry_at = Instant::now() + std::time::Duration::from_secs(30);
                        } else {
                            FPS_NEEDS_PERMISSION.store(false, std::sync::atomic::Ordering::Relaxed);
                        }
                    }
                    if let Some(ref mut s) = svc {
                        match s.sample_fps() {
                            Ok(v) => {
                                FPS_NEEDS_PERMISSION.store(false, std::sync::atomic::Ordering::Relaxed);
                                set_fps_latest(v);
                                std::thread::sleep(std::time::Duration::from_millis(500));
                                continue;
                            }
                            Err(code) => {
                                log_hud(&format!("pm_service: disconnected (status={code}), will reconnect/fallback"));
                                svc = None;
                                svc_retry_at = Instant::now() + std::time::Duration::from_secs(15);
                            }
                        }
                    }
                }

                // 2) Fallback: PresentMon console CLI
                if let Some(c) = child.as_mut() {
                    if let Ok(Some(exit)) = c.try_wait() {
                        log_hud(&format!("presentmon: process exited unexpectedly ({exit})"));
                        child = None;
                        retry_at = Instant::now() + std::time::Duration::from_secs(10);
                    }
                }
                if child.is_none() && Instant::now() >= retry_at {
                    if let Some(pm) = presentmon_path() {
                        child = start_presentmon(&pm, &frames);
                        if child.is_none() {
                            retry_at = Instant::now() + std::time::Duration::from_secs(30);
                        }
                    }
                }
                let v = {
                    let mut q = frames.lock().unwrap_or_else(|e| e.into_inner());
                    let now = Instant::now();
                    while q.front().map_or(false, |f| now.duration_since(f.0) > std::time::Duration::from_millis(2000)) {
                        q.pop_front();
                    }
                    fps_from_frames(q.iter())
                };
                set_fps_latest(v);
            } else {
                #[cfg(windows)]
                {
                    svc = None;
                }
                if let Some(mut c) = child.take() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
                frames.lock().unwrap_or_else(|e| e.into_inner()).clear();
                set_fps_latest(None);
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    });
}

pub struct HudManager;

/// İlk açılış / pencere sorunlarını teşhis etmek için %APPDATA%\Diskavo\hud_debug.log'a yazar.
fn log_hud(msg: &str) {
    {
        let file = crate::appdirs::roaming_dir().join("hud_debug.log");
        let _ = std::fs::create_dir_all(file.parent().unwrap());
        use std::io::Write;
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
            let _ = writeln!(f, "[{ts}] {msg}");
        }
    }
}

impl HudManager {
    pub fn emit_loop(app: AppHandle) {
        std::thread::spawn(move || {
            let mut tick: u64 = 0;
            loop {
                tick = tick.wrapping_add(1);
                let cfg = config().lock().unwrap_or_else(|e| e.into_inner()).clone();
                // HUD kapalıyken hiçbir alt süreç/örnekleme çalıştırma.
                if cfg.enabled {
                    let cpu = cpu_percent();
                    let ram = ram_percent();
                    // Native PDH API (<1 ms, PowerShell yok): GPU + Disk aktif süre 500 ms'de bir canlı güncellenir.
                    let (gpu, disk_active) = if cfg.gpu || cfg.disk {
                        perf_probe(cfg.gpu, cfg.disk)
                    } else {
                        (None, None)
                    };
                    let gpu = if cfg.gpu { gpu } else { None };
                    let fps = if cfg.fps { fps_latest() } else { None };
                    // Disk: Görev Yöneticisi'ndeki "aktif süre" (probe başarısızsa doluluk yüzdesine düş).
                    let disk = if cfg.disk {
                        disk_active.unwrap_or_else(disk_percent)
                    } else {
                        0.0
                    };
                    let stats = HudStats {
                        cpu,
                        ram,
                        disk,
                        gpu,
                        fps,
                        fps_available: presentmon_path().is_some(),
                        fps_needs_permission: fps_needs_permission(),
                    };
                    let _ = app.emit("hud-stats", stats);
                }
                // Tam ekran oyunlar kendi pencerelerini "en üstte" yapar; HUD'ı saniyede bir en üstte yeniden iddia et (odak almadan)
                #[cfg(windows)]
                if tick % 2 == 0 && cfg.enabled && !crate::overlay::overlay_visible() {
                    if let Some(h) = app.get_webview_window("hud").and_then(|w| w.hwnd().ok()) {
                        crate::overlay::topmost_noactivate(h.0 as isize);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
        });
    }

    /// Apply config change: show/hide HUD window + reposition.
    pub fn apply(app: &AppHandle) -> Result<(), String> {
        let cfg = config().lock().unwrap_or_else(|e| e.into_inner()).clone();
        log_hud(&format!("apply: enabled={} corner={} cpu={} ram={} disk={} gpu={} fps={} opacity={}", cfg.enabled, cfg.corner, cfg.cpu, cfg.ram, cfg.disk, cfg.gpu, cfg.fps, cfg.opacity));
        if cfg.enabled {
            ensure_window(app)?;
            position_window(app, &cfg.corner, cfg.monitor.as_deref()).map_err(|e| {
                log_hud(&format!("position_window FAILED: {e}"));
                e
            })?;
            if let Some(w) = app.get_webview_window("hud") {
                #[cfg(windows)]
                if let Ok(h) = w.hwnd() {
                    crate::overlay::set_noactivate(h.0 as isize, true);
                    crate::overlay::show_noactivate(h.0 as isize);
                } else {
                    let _ = w.show();
                }
                #[cfg(not(windows))]
                let _ = w.show();
                let _ = w.set_ignore_cursor_events(true);
                log_hud("apply: HUD window shown");
            } else {
                log_hud("apply: WARN — HUD window missing after ensure_window");
            }
        } else if let Some(w) = app.get_webview_window("hud") {
            #[cfg(windows)]
            if let Ok(h) = w.hwnd() {
                crate::overlay::hide_win32(h.0 as isize);
            }
            let _ = w.hide();
            log_hud("apply: HUD window hidden");
        }
        Ok(())
    }
}

pub fn presentmon_available() -> bool {
    #[cfg(windows)]
    if pm_service::find_api_dll().is_some() {
        return true;
    }
    presentmon_path().is_some()
}

fn ensure_window(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window("hud").is_some() {
        log_hud("ensure_window: 'hud' window already exists");
        return Ok(());
    }
    log_hud("ensure_window: building HUD window");
    WebviewWindowBuilder::new(app, "hud", WebviewUrl::App("index.html#hud".into()))
        .title("Diskavo HUD")
        .inner_size(240.0, 36.0)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .focused(false)
        .build()
        .map_err(|e| {
            log_hud(&format!("ensure_window: BUILD FAILED: {e}"));
            e.to_string()
        })?;
    log_hud("ensure_window: HUD window built OK");
    Ok(())
}

fn monitor_id_of(m: &tauri::Monitor, idx: usize) -> String {
    m.name()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("monitor-{idx}"))
}

#[tauri::command]
pub fn hud_list_monitors(app: AppHandle) -> Vec<HudMonitorInfo> {
    let monitors = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten();
    let primary_pos = primary.as_ref().map(|p| (p.position().x, p.position().y, p.size().width, p.size().height));
    monitors
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let pos = m.position();
            let sz = m.size();
            let is_primary = primary_pos == Some((pos.x, pos.y, sz.width, sz.height));
            let id = monitor_id_of(m, i);
            let num = i + 1;
            let suffix = if is_primary {
                crate::i18n::l(" (Ana)", " (Primary)")
            } else {
                ""
            };
            let prefix = crate::i18n::l("Ekran", "Display");
            HudMonitorInfo {
                id,
                label: format!("{prefix} {num} — {}×{}{suffix}", sz.width, sz.height),
                width: sz.width,
                height: sz.height,
                is_primary,
            }
        })
        .collect()
}

fn position_window(app: &AppHandle, corner: &str, monitor_id: Option<&str>) -> Result<(), String> {
    let w = app.get_webview_window("hud").ok_or_else(|| "HUD window missing".to_string())?;
    let chosen = monitor_id
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .and_then(|wanted| {
            w.available_monitors()
                .ok()?
                .into_iter()
                .enumerate()
                .find(|(i, m)| monitor_id_of(m, *i) == wanted)
                .map(|(_, m)| m)
        });
    let monitor = match chosen {
        Some(m) => m,
        None => w
            .primary_monitor()
            .map_err(|e| e.to_string())?
            .or_else(|| w.current_monitor().ok().flatten())
            .ok_or_else(|| "no monitor".to_string())?,
    };
    let size = monitor.size();
    let pos = monitor.position();
    let scale = monitor.scale_factor();
    let margin_x = (16.0 * scale) as i32;
    let margin_y = (16.0 * scale) as i32;
    let win_w = (240.0 * scale) as i32;
    let win_h = (36.0 * scale) as i32;
    let (x, y) = match corner {
        "tl" => (pos.x + margin_x, pos.y + margin_y),
        "tr" => (pos.x + size.width as i32 - win_w - margin_x, pos.y + margin_y),
        "bl" => (pos.x + margin_x, pos.y + size.height as i32 - win_h - margin_y),
        _ => (pos.x + size.width as i32 - win_w - margin_x, pos.y + size.height as i32 - win_h - margin_y),
    };
    w.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x, y)))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn hud_fps_needs_permission() -> bool {
    fps_needs_permission()
}

/// Adds the current Windows user to `BUILTIN\Performance Log Users` (SID S-1-5-32-559)
/// via a single elevated UAC prompt so PresentMon FPS capture works on Windows 11
/// without needing to run Diskavo as Administrator every time.
#[tauri::command]
pub async fn grant_fps_permission() -> Result<(), String> {
    #[cfg(windows)]
    {
        let res = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            let inner = "$sid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-559'); \
                         $grp = $sid.Translate([System.Security.Principal.NTAccount]).Value.Split('\\')[-1]; \
                         Add-LocalGroupMember -Group $grp -Member \"$env:USERDOMAIN\\$env:USERNAME\" -ErrorAction SilentlyContinue";
            let outer = format!(
                "Start-Process powershell -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-NonInteractive','-Command','{}'",
                inner.replace('\'', "''")
            );
            let mut cmd = std::process::Command::new("powershell");
            cmd.args(["-NoProfile", "-NonInteractive", "-Command", &outer]);
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
            let status = cmd.status().map_err(|e| e.to_string())?;
            if status.success() {
                Ok(())
            } else {
                Err(crate::i18n::t(
                    "Yönetici onayı iptal edildi veya izin verilemedi.",
                    "Administrator approval was cancelled or permission could not be granted.",
                ))
            }
        })
        .await
        .map_err(|e| e.to_string())?;
        return res;
    }
    #[cfg(not(windows))]
    Ok(())
}

#[tauri::command]
pub fn hud_get_config() -> HudConfig {
    config().lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
pub async fn hud_set_config(
    app: AppHandle,
    enabled: bool,
    corner: String,
    cpu: bool,
    ram: bool,
    disk: bool,
    gpu: bool,
    fps: bool,
    opacity: u8,
    monitor: Option<String>,
) -> Result<(), String> {
    log_hud(&format!(
        "hud_set_config called: enabled={} corner={} fps={} opacity={opacity} monitor={monitor:?}",
        enabled, corner, fps
    ));
    {
        let mut cfg = config().lock().unwrap_or_else(|e| e.into_inner());
        cfg.enabled = enabled;
        cfg.corner = corner;
        cfg.cpu = cpu;
        cfg.ram = ram;
        cfg.disk = disk;
        cfg.gpu = gpu;
        cfg.fps = fps;
        cfg.opacity = opacity.clamp(20, 100);
        cfg.monitor = monitor.filter(|s| !s.trim().is_empty());
        cfg.save();
    }
    let cfg = config().lock().unwrap_or_else(|e| e.into_inner()).clone();
    let _ = app.emit("hud-config", cfg);
    HudManager::apply(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presentmon_fps_prefers_named_app_over_unknown() {
        let csv = "warning text line\nApplication,ProcessID,SwapChainAddress,MsBetweenPresents\n<unknown>,1,0x1,16.6\n<unknown>,1,0x1,16.5\n<unknown>,1,0x1,16.7\n<unknown>,1,0x1,16.6\n<unknown>,1,0x1,16.5\nRocketLeague.exe,2,0x2,5.5\nRocketLeague.exe,2,0x2,5.4\nRocketLeague.exe,2,0x2,5.6\nRocketLeague.exe,2,0x2,NA\nRocketLeague.exe,2,0x2,5.5\nRocketLeague.exe,2,0x2,5.4\n";
        let fps = parse_presentmon_fps(csv).expect("fps parsed");
        assert!(fps > 150.0 && fps < 200.0, "named app ~182fps expected, got {fps}");
    }

    #[test]
    fn presentmon_fps_falls_back_to_unknown_and_na_rows() {
        let csv = "Application,ProcessID,SwapChainAddress,MsBetweenPresents\n<unknown>,9,0x9,16.6\n<unknown>,9,0x9,NA\n<unknown>,9,0x9,16.7\n<unknown>,9,0x9,16.6\n<unknown>,9,0x9,16.5\n<unknown>,9,0x9,16.6\n";
        let fps = parse_presentmon_fps(csv).expect("fps parsed");
        assert!(fps > 55.0 && fps < 65.0, "60fps expected, got {fps}");
    }

    #[test]
    fn presentmon_fps_returns_none_when_empty() {
        assert_eq!(parse_presentmon_fps("warning only\n"), None);
        assert_eq!(parse_presentmon_fps(""), None);
    }
}

#[cfg(test)]
mod tests_v2 {
    use super::*;

    #[test]
    fn presentmon_fps_parses_frametime_header() {
        let csv = "warning text\nApplication,ProcessID,SwapChainAddress,PresentRuntime,CPUStartTime,FrameTime\n<unknown>,1,0x1,DXGI,1.0,16.6\n<unknown>,1,0x1,DXGI,2.0,16.5\n<unknown>,1,0x1,DXGI,3.0,16.7\n<unknown>,1,0x1,DXGI,4.0,16.6\n<unknown>,1,0x1,DXGI,5.0,16.5\nRocketLeague.exe,2,0x2,DXGI,1.0,5.5\nRocketLeague.exe,2,0x2,DXGI,2.0,5.4\nRocketLeague.exe,2,0x2,DXGI,3.0,5.6\nRocketLeague.exe,2,0x2,DXGI,4.0,NA\nRocketLeague.exe,2,0x2,DXGI,5.0,5.5\nRocketLeague.exe,2,0x2,DXGI,6.0,5.4\n";
        let fps = parse_presentmon_fps(csv).expect("fps parsed");
        assert!(fps > 150.0 && fps < 200.0, "named app ~182fps expected, got {fps}");
    }

    #[test]
    fn own_webview_is_not_counted_as_game_fps() {
        let csv = "Application,ProcessID,SwapChainAddress,FrameTime
msedgewebview2.exe,1,0x1,5.5
msedgewebview2.exe,1,0x1,5.5
msedgewebview2.exe,1,0x1,5.5
msedgewebview2.exe,1,0x1,5.5
msedgewebview2.exe,1,0x1,5.5
game.exe,2,0x2,16.6
game.exe,2,0x2,16.6
game.exe,2,0x2,16.6
game.exe,2,0x2,16.6
game.exe,2,0x2,16.6
";
        let fps = parse_presentmon_fps(csv).expect("fps parsed");
        assert!(fps > 55.0 && fps < 65.0, "game ~60fps expected, got {fps}");
    }
}
