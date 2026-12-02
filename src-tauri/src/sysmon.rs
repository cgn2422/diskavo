//! Sistem Merkezi: "Bilgisayarı yavaşlatan ne?" ve Oyun Modu.
//!
//! - Kalıcı bir `sysinfo::System` tutulur; yalnızca arayüz çağırdığında (panel görünürken) yenilenir.
//! - Süreçler çalıştırılabilir dosya adına göre gruplanır (Chrome'un 30 süreci tek satır olur).
//! - Oyun Modu arka plandaki ağır uygulamaların önceliğini düşürür; eski öncelikler diske yazılır,
//!   böylece uygulama çökse bile "geri al" çalışır. Hiçbir süreç sonlandırılmaz.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ProcGroup {
    /// Küçük harfli çalıştırılabilir ad (kimlik)
    pub key: String,
    /// Gösterim adı (ilk sürecin gerçek yazımı)
    pub name: String,
    pub pids: Vec<u32>,
    pub count: usize,
    /// Toplam CPU (tüm çekirdeklere göre 0-100)
    pub cpu_percent: f32,
    pub memory_bytes: u64,
    /// Son yenilemeden beri okunan+yazılan bayt
    pub disk_bytes: u64,
    /// Sistem/oturum için kritik: kapatılamaz, önceliği değiştirilemez
    pub protected: bool,
    /// Önceliği Oyun Modu tarafından düşürülmüş mü
    pub throttled: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Diagnosis {
    /// "ok" | "cpu" | "ram" | "disk"
    pub kind: String,
    /// Suçlu grup anahtarı (varsa)
    pub culprit: Option<String>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SysSnapshot {
    pub cpu_percent: f32,
    pub mem_used: u64,
    pub mem_total: u64,
    pub groups: Vec<ProcGroup>,
    pub diagnosis: Vec<Diagnosis>,
    pub game_mode: bool,
    pub cpu_cores: usize,
}

static SYS: OnceLock<Mutex<System>> = OnceLock::new();

fn sys() -> &'static Mutex<System> {
    SYS.get_or_init(|| Mutex::new(System::new()))
}

/// Silinirse sistem bozulur ya da oturum kapanır: dokunulmaz.
pub fn is_protected_name(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    matches!(
        n.as_str(),
        "system" | "system idle process" | "registry" | "smss.exe" | "csrss.exe" | "wininit.exe" | "services.exe"
            | "lsass.exe" | "winlogon.exe" | "fontdrvhost.exe" | "dwm.exe" | "memory compression" | "spoolsv.exe"
            | "sihost.exe" | "taskhostw.exe" | "explorer.exe" | "svchost.exe" | "audiodg.exe" | "ctfmon.exe"
            | "searchhost.exe" | "startmenuexperiencehost.exe" | "shellexperiencehost.exe" | "runtimebroker.exe"
            | "deep-clean.exe" | "diskavo.exe" | "msmpeng.exe" | "securityhealthservice.exe" | "wudfhost.exe" | "dllhost.exe"
            | "conhost.exe" | "lsaiso.exe" | "secure system" | "presentmon.exe"
    )
}

/// Ham süreç girdisi (sysinfo'dan bağımsız; test edilebilsin diye).
#[derive(Debug, Clone)]
pub struct RawProc {
    pub pid: u32,
    pub name: String,
    pub cpu: f32,
    pub mem: u64,
    pub disk: u64,
}

/// Süreçleri ada göre gruplar; en çok kaynak kullanan üstte. `cores` CPU yüzdesini 0-100'e çeker.
pub fn group_processes(procs: &[RawProc], cores: usize, throttled: &HashSet<u32>) -> Vec<ProcGroup> {
    let cores = cores.max(1) as f32;
    let mut map: HashMap<String, ProcGroup> = HashMap::new();
    for p in procs {
        if p.name.is_empty() {
            continue;
        }
        let key = p.name.to_ascii_lowercase();
        let g = map.entry(key.clone()).or_insert_with(|| ProcGroup {
            protected: is_protected_name(&p.name),
            key,
            name: p.name.clone(),
            pids: Vec::new(),
            count: 0,
            cpu_percent: 0.0,
            memory_bytes: 0,
            disk_bytes: 0,
            throttled: false,
        });
        g.pids.push(p.pid);
        g.count += 1;
        g.cpu_percent += p.cpu / cores;
        g.memory_bytes += p.mem;
        g.disk_bytes += p.disk;
        if throttled.contains(&p.pid) {
            g.throttled = true;
        }
    }
    let mut v: Vec<ProcGroup> = map.into_values().filter(|g| g.key != "system idle process").collect();
    // CPU, sonra bellek; kararlı sıra için ada göre
    v.sort_by(|a, b| {
        b.cpu_percent
            .partial_cmp(&a.cpu_percent)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(b.memory_bytes.cmp(&a.memory_bytes))
            .then(a.key.cmp(&b.key))
    });
    v
}

/// Teşhis: sistemi yavaşlatan şey (varsa) ve nedeni. Yalnızca eşikler aşılınca konuşur.
pub fn diagnose(cpu_total: f32, mem_used: u64, mem_total: u64, groups: &[ProcGroup]) -> Vec<Diagnosis> {
    let mut out = Vec::new();
    let top_cpu = groups.iter().filter(|g| !g.protected).max_by(|a, b| a.cpu_percent.partial_cmp(&b.cpu_percent).unwrap_or(std::cmp::Ordering::Equal));
    if cpu_total >= 70.0 {
        if let Some(g) = top_cpu.filter(|g| g.cpu_percent >= 10.0) {
            out.push(Diagnosis {
                kind: "cpu".into(),
                culprit: Some(g.key.clone()),
                detail: format!("{}|{:.0}|{:.0}", g.name, g.cpu_percent, cpu_total),
            });
        } else {
            out.push(Diagnosis { kind: "cpu".into(), culprit: None, detail: format!("|0|{:.0}", cpu_total) });
        }
    }
    let ram_pct = if mem_total > 0 { mem_used as f64 / mem_total as f64 * 100.0 } else { 0.0 };
    if ram_pct >= 85.0 {
        let top_mem = groups.iter().filter(|g| !g.protected).max_by_key(|g| g.memory_bytes);
        out.push(Diagnosis {
            kind: "ram".into(),
            culprit: top_mem.map(|g| g.key.clone()),
            detail: format!("{}|{:.0}|{:.0}", top_mem.map(|g| g.name.as_str()).unwrap_or(""), top_mem.map(|g| g.memory_bytes as f64 / 1_048_576.0).unwrap_or(0.0), ram_pct),
        });
    }
    if let Some(g) = groups.iter().filter(|g| !g.protected).max_by_key(|g| g.disk_bytes) {
        if g.disk_bytes >= 50 * 1_048_576 {
            out.push(Diagnosis { kind: "disk".into(), culprit: Some(g.key.clone()), detail: format!("{}|{:.0}", g.name, g.disk_bytes as f64 / 1_048_576.0) });
        }
    }
    out
}

/// Oyun Modu'nda önceliği düşürülecek gruplar: korumasız, öne çıkan/korunan değil, gözle görülür kaynak kullanan.
pub fn pick_game_targets(groups: &[ProcGroup], keep: &HashSet<String>) -> Vec<String> {
    groups
        .iter()
        .filter(|g| !g.protected && !g.throttled && !keep.contains(&g.key))
        .filter(|g| g.cpu_percent >= 1.0 || g.memory_bytes >= 300 * 1_048_576)
        .map(|g| g.key.clone())
        .collect()
}

// ------------------------------------------------------------------ Windows süreç önceliği

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LedgerEntry {
    pid: u32,
    /// Süreç yeniden kullanılmış pid olmasın diye ad da saklanır
    name: String,
    original_class: u32,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Ledger {
    entries: Vec<LedgerEntry>,
    /// Oyun Modu'nun açtığı güç planı (varsa geri yüklenecek GUID)
    prev_power_scheme: Option<String>,
}

fn ledger_path() -> PathBuf {
    crate::appdirs::local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("gamemode_ledger.json")
}

fn read_ledger() -> Ledger {
    std::fs::read_to_string(ledger_path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn write_ledger(l: &Ledger) {
    let p = ledger_path();
    if l.entries.is_empty() && l.prev_power_scheme.is_none() {
        let _ = std::fs::remove_file(&p);
        return;
    }
    if let Some(d) = p.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    if let Ok(s) = serde_json::to_string_pretty(l) {
        let _ = std::fs::write(&p, s);
    }
}

#[cfg(windows)]
mod prio {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        GetPriorityClass, OpenProcess, SetPriorityClass, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION,
    };

    pub const BELOW_NORMAL: u32 = 0x4000;

    pub fn get(pid: u32) -> Option<u32> {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return None;
            }
            let c = GetPriorityClass(h);
            CloseHandle(h);
            (c != 0).then_some(c)
        }
    }

    pub fn set(pid: u32, class: u32) -> bool {
        unsafe {
            let h = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
            if h.is_null() {
                return false;
            }
            let ok = SetPriorityClass(h, class) != 0;
            CloseHandle(h);
            ok
        }
    }
}

#[cfg(not(windows))]
mod prio {
    pub const BELOW_NORMAL: u32 = 0;
    pub fn get(_: u32) -> Option<u32> { None }
    pub fn set(_: u32, _: u32) -> bool { false }
}

fn refresh_procs(s: &mut System) {
    s.refresh_cpu_usage();
    s.refresh_memory();
    s.refresh_processes_specifics(
        ProcessesToUpdate::All,
        ProcessRefreshKind::new().with_cpu().with_memory().with_disk_usage(),
    );
}

fn raw_procs(s: &System) -> Vec<RawProc> {
    s.processes()
        .iter()
        .map(|(pid, p)| {
            let d = p.disk_usage();
            RawProc {
                pid: pid.as_u32(),
                name: p.name().to_string_lossy().to_string(),
                cpu: p.cpu_usage(),
                mem: p.memory(),
                disk: d.read_bytes + d.written_bytes,
            }
        })
        .collect()
}

fn throttled_pids() -> HashSet<u32> {
    read_ledger().entries.iter().map(|e| e.pid).collect()
}

fn snapshot_blocking() -> SysSnapshot {
    let mut s = sys().lock().unwrap_or_else(|e| e.into_inner());
    refresh_procs(&mut s);
    let cores = s.cpus().len().max(1);
    let thr = throttled_pids();
    let groups = group_processes(&raw_procs(&s), cores, &thr);
    let cpu_total = s.global_cpu_usage();
    let (used, total) = (s.used_memory(), s.total_memory());
    let diagnosis = diagnose(cpu_total, used, total, &groups);
    SysSnapshot {
        cpu_percent: cpu_total,
        mem_used: used,
        mem_total: total,
        groups: groups.into_iter().take(40).collect(),
        diagnosis,
        game_mode: !thr.is_empty(),
        cpu_cores: cores,
    }
}

#[tauri::command]
pub async fn sys_snapshot() -> Result<SysSnapshot, String> {
    tauri::async_runtime::spawn_blocking(snapshot_blocking).await.map_err(|e| e.to_string())
}

fn pids_of(key: &str) -> Vec<u32> {
    let mut s = sys().lock().unwrap_or_else(|e| e.into_inner());
    s.refresh_processes_specifics(ProcessesToUpdate::All, ProcessRefreshKind::new());
    s.processes()
        .iter()
        .filter(|(_, p)| p.name().to_string_lossy().to_ascii_lowercase() == key)
        .map(|(pid, _)| pid.as_u32())
        .collect()
}

/// Uygulamanın pencerelerine WM_CLOSE gönderir (kaydetme sorusu çıkabilir; zorla sonlandırmaz).
#[cfg(windows)]
fn close_windows_of(pids: &HashSet<u32>) -> usize {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_CLOSE};
    struct Ctx<'a> { pids: &'a HashSet<u32>, sent: usize }
    unsafe extern "system" fn cb(hwnd: HWND, lp: LPARAM) -> i32 {
        let ctx = &mut *(lp as *mut Ctx);
        if IsWindowVisible(hwnd) == 0 { return 1; }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if ctx.pids.contains(&pid) && PostMessageW(hwnd, WM_CLOSE, 0, 0) != 0 { ctx.sent += 1; }
        1
    }
    let mut ctx = Ctx { pids, sent: 0 };
    unsafe { EnumWindows(Some(cb), &mut ctx as *mut Ctx as LPARAM); }
    ctx.sent
}

#[cfg(not(windows))]
fn close_windows_of(_: &HashSet<u32>) -> usize { 0 }

fn guard_key(key: &str) -> Result<(), String> {
    if is_protected_name(key) {
        return Err("protected".into());
    }
    Ok(())
}

/// Uygulamayı nazikçe kapatır (pencerelerine kapat mesajı). Korumalı süreçlerde hata döner.
#[tauri::command]
pub async fn sys_close_group(key: String) -> Result<usize, String> {
    guard_key(&key)?;
    tauri::async_runtime::spawn_blocking(move || {
        let pids: HashSet<u32> = pids_of(&key).into_iter().collect();
        if pids.is_empty() { return Err("not_found".to_string()); }
        let n = close_windows_of(&pids);
        if n == 0 { Err("no_window".to_string()) } else { Ok(n) }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Uygulamayı zorla sonlandırır. Yalnızca kullanıcı onayından sonra çağrılmalıdır.
#[tauri::command]
pub async fn sys_kill_group(key: String) -> Result<usize, String> {
    guard_key(&key)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut s = sys().lock().unwrap_or_else(|e| e.into_inner());
        s.refresh_processes_specifics(ProcessesToUpdate::All, ProcessRefreshKind::new());
        let mut n = 0;
        for p in s.processes().values() {
            if p.name().to_string_lossy().to_ascii_lowercase() == key && p.kill() { n += 1; }
        }
        if n == 0 { Err("not_found".to_string()) } else { Ok(n) }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn throttle_pids(pids: &[u32], name: &str, class: u32, ledger: &mut Ledger) -> usize {
    let mut n = 0;
    for &pid in pids {
        if pid == std::process::id() { continue; }
        let Some(orig) = prio::get(pid) else { continue };
        if orig == class { continue; }
        if prio::set(pid, class) {
            if !ledger.entries.iter().any(|e| e.pid == pid) {
                ledger.entries.push(LedgerEntry { pid, name: name.to_string(), original_class: orig });
            }
            n += 1;
        }
    }
    n
}

/// Tek bir grubun önceliğini düşürür ("low") ya da eski haline getirir ("normal").
#[tauri::command]
pub async fn sys_set_priority(key: String, level: String) -> Result<usize, String> {
    guard_key(&key)?;
    tauri::async_runtime::spawn_blocking(move || {
        let pids = pids_of(&key);
        let mut ledger = read_ledger();
        let n = if level == "normal" {
            restore_matching(&mut ledger, |e| e.name.to_ascii_lowercase() == key)
        } else {
            throttle_pids(&pids, &key, prio::BELOW_NORMAL, &mut ledger)
        };
        write_ledger(&ledger);
        Ok(n)
    })
    .await
    .map_err(|e: tauri::Error| e.to_string())?
}

/// Ledger'daki eşleşen kayıtları geri yükler (pid hâlâ aynı adlı süreçse). Geri yüklenen sayıyı döner.
fn restore_matching(ledger: &mut Ledger, pred: impl Fn(&LedgerEntry) -> bool) -> usize {
    let live: HashMap<u32, String> = {
        let mut s = sys().lock().unwrap_or_else(|e| e.into_inner());
        s.refresh_processes_specifics(ProcessesToUpdate::All, ProcessRefreshKind::new());
        s.processes().iter().map(|(p, pr)| (p.as_u32(), pr.name().to_string_lossy().to_ascii_lowercase())).collect()
    };
    let mut n = 0;
    ledger.entries.retain(|e| {
        if !pred(e) { return true; }
        if live.get(&e.pid).is_some_and(|nm| *nm == e.name.to_ascii_lowercase()) && prio::set(e.pid, e.original_class) {
            n += 1;
        }
        false // süreç yoksa kaydı da at
    });
    n
}

#[derive(Debug, Clone, Serialize)]
pub struct GameModeResult {
    pub enabled: bool,
    pub throttled_apps: usize,
    pub throttled_procs: usize,
    pub power_plan_switched: bool,
}

fn powercfg_active() -> Option<String> {
    let out = std::process::Command::new("powercfg").arg("/getactivescheme").output().ok()?;
    let s = String::from_utf8_lossy(&out.stdout);
    s.split_whitespace().find(|t| t.len() == 36 && t.matches('-').count() == 4).map(|t| t.to_string())
}

const HIGH_PERF: &str = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";

fn powercfg_set(guid: &str) -> bool {
    std::process::Command::new("powercfg").args(["/setactive", guid]).status().map(|s| s.success()).unwrap_or(false)
}

fn game_mode_state() -> bool {
    !read_ledger().entries.is_empty()
}

#[tauri::command]
pub async fn sys_game_mode_status() -> bool {
    game_mode_state()
}

/// Oyun Modu: arka plandaki ağır uygulamaların önceliğini düşürür. `keep` listesindekilere (ör. müzik çalan
/// uygulama) ve öndeki uygulamaya dokunulmaz. `power` true ise Yüksek Performans güç planına geçer.
#[tauri::command]
pub async fn sys_game_mode_enable(keep: Vec<String>, power: bool) -> Result<GameModeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut keep: HashSet<String> = keep.into_iter().map(|k| k.to_ascii_lowercase()).collect();
        if let Some(fg) = foreground_exe() { keep.insert(fg); }
        // Şu an ses çıkaran uygulamalar (müzik/sohbet) kesilmesin
        keep.extend(crate::mixer::audible_now());
        let snap_groups = {
            let mut s = sys().lock().unwrap_or_else(|e| e.into_inner());
            refresh_procs(&mut s);
            // CPU ölçümü için ikinci bir örnek gerekir; kısa bekleyip yeniden oku
            drop(s);
            std::thread::sleep(std::time::Duration::from_millis(400));
            let mut s = sys().lock().unwrap_or_else(|e| e.into_inner());
            refresh_procs(&mut s);
            let cores = s.cpus().len().max(1);
            group_processes(&raw_procs(&s), cores, &HashSet::new())
        };
        let targets = pick_game_targets(&snap_groups, &keep);
        let mut ledger = read_ledger();
        let (mut apps, mut procs) = (0usize, 0usize);
        for g in snap_groups.iter().filter(|g| targets.contains(&g.key)) {
            let n = throttle_pids(&g.pids, &g.name, prio::BELOW_NORMAL, &mut ledger);
            if n > 0 { apps += 1; procs += n; }
        }
        let mut switched = false;
        if power && ledger.prev_power_scheme.is_none() {
            if let Some(cur) = powercfg_active() {
                if !cur.eq_ignore_ascii_case(HIGH_PERF) && powercfg_set(HIGH_PERF) {
                    ledger.prev_power_scheme = Some(cur);
                    switched = true;
                }
            }
        }
        write_ledger(&ledger);
        Ok(GameModeResult { enabled: true, throttled_apps: apps, throttled_procs: procs, power_plan_switched: switched })
    })
    .await
    .map_err(|e: tauri::Error| e.to_string())?
}

/// Oyun Modu'nu kapatır: tüm öncelikleri ve güç planını eski haline getirir.
#[tauri::command]
pub async fn sys_game_mode_disable() -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut ledger = read_ledger();
        let n = restore_matching(&mut ledger, |_| true);
        if let Some(prev) = ledger.prev_power_scheme.take() {
            powercfg_set(&prev);
        }
        write_ledger(&ledger);
        Ok(n)
    })
    .await
    .map_err(|e: tauri::Error| e.to_string())?
}

/// Uygulama kapanırken/başlarken: eski bir oturumdan kalan düşük öncelikleri geri yükler (çökme kurtarma).
pub fn restore_on_startup() {
    if read_ledger().entries.is_empty() && read_ledger().prev_power_scheme.is_none() {
        return;
    }
    let mut ledger = read_ledger();
    restore_matching(&mut ledger, |_| true);
    if let Some(prev) = ledger.prev_power_scheme.take() {
        powercfg_set(&prev);
    }
    write_ledger(&ledger);
}

#[cfg(windows)]
fn foreground_exe() -> Option<String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let pid = unsafe {
        let h = GetForegroundWindow();
        if h.is_null() { return None; }
        let mut pid = 0u32;
        GetWindowThreadProcessId(h, &mut pid);
        pid
    };
    let s = sys().lock().unwrap_or_else(|e| e.into_inner());
    s.process(sysinfo::Pid::from_u32(pid)).map(|p| p.name().to_string_lossy().to_ascii_lowercase())
}

#[cfg(not(windows))]
fn foreground_exe() -> Option<String> { None }

#[cfg(test)]
mod tests {
    use super::*;

    fn rp(pid: u32, name: &str, cpu: f32, mem_mb: u64, disk_mb: u64) -> RawProc {
        RawProc { pid, name: name.into(), cpu, mem: mem_mb * 1_048_576, disk: disk_mb * 1_048_576 }
    }

    #[test]
    fn groups_by_exe_and_sums() {
        let v = vec![rp(1, "chrome.exe", 40.0, 300, 0), rp(2, "Chrome.exe", 40.0, 200, 0), rp(3, "game.exe", 20.0, 100, 0)];
        let g = group_processes(&v, 4, &HashSet::new());
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].key, "chrome.exe");
        assert_eq!(g[0].count, 2);
        assert!((g[0].cpu_percent - 20.0).abs() < 0.01); // (40+40)/4
        assert_eq!(g[0].memory_bytes, 500 * 1_048_576);
    }

    #[test]
    fn idle_process_hidden_and_protected_flagged() {
        let v = vec![rp(0, "System Idle Process", 300.0, 0, 0), rp(4, "svchost.exe", 5.0, 50, 0)];
        let g = group_processes(&v, 4, &HashSet::new());
        assert_eq!(g.len(), 1);
        assert!(g[0].protected);
    }

    #[test]
    fn diagnose_names_cpu_culprit_not_protected() {
        let v = vec![rp(1, "svchost.exe", 200.0, 50, 0), rp(2, "miner.exe", 160.0, 50, 0)];
        let g = group_processes(&v, 4, &HashSet::new());
        let d = diagnose(90.0, 4_000, 16_000, &g);
        assert_eq!(d[0].kind, "cpu");
        assert_eq!(d[0].culprit.as_deref(), Some("miner.exe"));
    }

    #[test]
    fn diagnose_quiet_system_says_nothing() {
        let v = vec![rp(1, "a.exe", 4.0, 50, 0)];
        let g = group_processes(&v, 4, &HashSet::new());
        assert!(diagnose(5.0, 4_000, 16_000, &g).is_empty());
    }

    #[test]
    fn diagnose_ram_and_disk() {
        let v = vec![rp(1, "big.exe", 1.0, 9000, 120)];
        let g = group_processes(&v, 4, &HashSet::new());
        let d = diagnose(10.0, 14_500, 16_000, &g);
        assert!(d.iter().any(|x| x.kind == "ram" && x.culprit.as_deref() == Some("big.exe")));
        assert!(d.iter().any(|x| x.kind == "disk"));
    }

    #[test]
    fn game_targets_skip_keep_protected_and_idle() {
        let v = vec![
            rp(1, "chrome.exe", 40.0, 800, 0),
            rp(2, "spotify.exe", 8.0, 300, 0),
            rp(3, "explorer.exe", 40.0, 100, 0),
            rp(4, "tiny.exe", 0.1, 10, 0),
            rp(5, "updater.exe", 20.0, 40, 0),
        ];
        let g = group_processes(&v, 4, &HashSet::new());
        let keep: HashSet<String> = ["spotify.exe".to_string()].into();
        let t = pick_game_targets(&g, &keep);
        assert!(t.contains(&"chrome.exe".to_string()));
        assert!(t.contains(&"updater.exe".to_string()));
        assert!(!t.contains(&"spotify.exe".to_string()));
        assert!(!t.contains(&"explorer.exe".to_string()));
        assert!(!t.contains(&"tiny.exe".to_string()));
    }

    #[test]
    fn protected_names_cover_session_critical() {
        for n in ["explorer.exe", "DWM.exe", "deep-clean.exe", "diskavo.exe", "lsass.exe"] {
            assert!(is_protected_name(n), "{n}");
        }
        assert!(!is_protected_name("chrome.exe"));
    }

    #[test]
    fn ledger_roundtrip_json() {
        let l = Ledger { entries: vec![LedgerEntry { pid: 7, name: "a.exe".into(), original_class: 0x20 }], prev_power_scheme: Some("x".into()) };
        let s = serde_json::to_string(&l).unwrap();
        let b: Ledger = serde_json::from_str(&s).unwrap();
        assert_eq!(b.entries[0].pid, 7);
        assert_eq!(b.prev_power_scheme.as_deref(), Some("x"));
    }

    #[cfg(windows)]
    #[test]
    fn priority_roundtrip_on_own_child() {
        // Kendi başlattığımız bir alt süreçte öncelik düşür / geri al (kullanıcı uygulamalarına dokunmaz)
        let mut child = std::process::Command::new("cmd").args(["/c", "ping -n 6 127.0.0.1 >nul"]).stdout(std::process::Stdio::null()).spawn().unwrap();
        let pid = child.id();
        let orig = prio::get(pid).expect("get");
        assert!(prio::set(pid, prio::BELOW_NORMAL));
        assert_eq!(prio::get(pid), Some(prio::BELOW_NORMAL));
        assert!(prio::set(pid, orig));
        assert_eq!(prio::get(pid), Some(orig));
        let _ = child.kill();
    }
}
