use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

use crate::cleanup_policy::CleanupPolicy;
use crate::database::DatabaseManager;
use crate::duplicate_detector::DuplicateDetector;
use crate::models::{
    CleanupSummary, DriveInfo, DuplicateResult, EmptyFolderResult, OperationResult, QuarantineRecord, QuarantineRequest,
    ScanHistoryRecord, ScanProgress, ScanResult, StartupOverview,
};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct RecycleBinInfo {
    pub size_bytes: u64,
    pub item_count: u64,
    pub supported: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppLibrary {
    pub name: String,
    pub path: String,
    pub exists: bool,
    pub category: String,
    pub note: String,
}
use crate::quarantine_manager::QuarantineManager;
use crate::report_engine::ReportEngine;
use crate::scanner::{ScanOptions, Scanner};

/// Event name the UI listens to for live scan / duplicate-search progress.
pub const SCAN_PROGRESS_EVENT: &str = "scan-progress";

/// Minimum interval between two progress events; keeps IPC traffic low.
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(150);

/// Extensions that would EXECUTE code when handed to the shell. `open_file`
/// refuses them; the user can still reveal such files in Explorer.
const EXECUTABLE_EXTENSIONS: &[&str] = &[
    "exe", "com", "scr", "pif", "msi", "msp", "msix", "msixbundle", "appx", "appxbundle",
    "appref-ms", "application", "bat", "cmd", "ps1", "psm1", "psd1", "ps1xml", "psc1", "vbs",
    "vbe", "js", "jse", "wsf", "wsh", "wsc", "hta", "cpl", "msc", "jar", "lnk", "url", "reg",
    "inf", "scf", "gadget", "settingcontent-ms", "dll", "sys",
];

/// Locks shared result state, recovering from a poisoned mutex instead of
/// panicking (the cached results are plain data and stay usable).
fn lock_recover<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Builds a throttled progress callback that forwards scanner progress to the UI.
fn progress_emitter(app: AppHandle) -> impl FnMut(ScanProgress) + Send {
    let mut last_emit: Option<Instant> = None;
    move |progress: ScanProgress| {
        let due = last_emit.map_or(true, |t| t.elapsed() >= PROGRESS_EMIT_INTERVAL);
        if due {
            last_emit = Some(Instant::now());
            let _ = app.emit(SCAN_PROGRESS_EVENT, progress);
        }
    }
}

pub struct AppState {
    pub db: Arc<DatabaseManager>,
    pub quarantine: Arc<QuarantineManager>,
    /// Cancellation for disk scans.
    pub cancel_flag: Arc<AtomicBool>,
    /// Cancellation for duplicate searches (separate so one task never resets the other).
    pub dup_cancel_flag: Arc<AtomicBool>,
    pub last_scan_result: Arc<Mutex<Option<ScanResult>>>,
    pub last_duplicate_result: Arc<Mutex<Option<DuplicateResult>>>,
    pub last_cleanup_summary: Arc<Mutex<Option<CleanupSummary>>>,
    pub elevated: bool,
    pub backup_privilege: bool,
    pub backup_mode: bool,
    pub pending_admin_scan: Arc<Mutex<Option<String>>>,
}

#[derive(serde::Serialize)]
pub struct AdminScanState {
    pub elevated: bool,
    pub backup_privilege: bool,
    pub pending_path: Option<String>,
}

#[tauri::command]
pub fn is_elevated() -> bool {
    #[cfg(windows)]
    {
        crate::win_backup::is_elevated()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Detect whether PresentMon (Intel) is reachable/present. Used by the HUD card.
#[tauri::command]
pub fn presentmon_available() -> bool {
    crate::hud::presentmon_available()
}

/// Try to install PresentMon silently via winget (official Intel package).
#[tauri::command]
pub async fn install_presentmon() -> Result<(), String> {
    let output = tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = std::process::Command::new("winget");
        cmd.args([
            "install",
            "Intel.PresentMon",
            "-e",
            "--accept-source-agreements",
            "--accept-package-agreements",
            "--silent",
        ]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        cmd.output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("winget çalıştırılamadı: {}", e))?;

    if output.status.success() {
        crate::hud::reset_presentmon_cache();
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&output.stderr);
        let out = String::from_utf8_lossy(&output.stdout);
        Err(crate::i18n::t(
            &format!("PresentMon kurulamadı: {}{}", out, err),
            &format!("Could not install PresentMon: {}{}", out, err),
        ))
    }
}

/// Saves the user's chosen UI language to disk and broadcasts it to all open windows
/// (main, overlay, radial, HUD) so every window and future restart uses the same language.
#[tauri::command]
pub fn set_language(app: AppHandle, lang: String) {
    crate::i18n::save_language(&lang);
    crate::shell_integration::refresh_if_enabled();
    let _ = app.emit("language-changed", crate::i18n::current_code());
}

/// Returns the persisted language code ("en" or "tr"), or null on a fresh install.
#[tauri::command]
pub fn get_language() -> Option<String> {
    crate::i18n::saved_code()
}

#[tauri::command]
pub fn get_admin_scan_state(state: State<'_, AppState>) -> AdminScanState {
    let pending = state
        .pending_admin_scan
        .lock()
        .ok()
        .and_then(|mut p| p.take());
    AdminScanState {
        elevated: state.elevated,
        backup_privilege: state.backup_privilege,
        pending_path: pending,
    }
}

#[tauri::command]
pub fn relaunch_elevated_scan(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        if crate::win_backup::is_elevated() {
            return Ok(());
        }
        crate::win_backup::relaunch_elevated_scan(&path)?;
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(500));
            std::process::exit(0);
        });
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err(crate::i18n::t("Yönetici tarama yalnızca Windows'ta desteklenir.", "Admin scan is only supported on Windows.").to_string())
    }
}

#[tauri::command]
pub fn relaunch_elevated() -> Result<(), String> {
    #[cfg(windows)]
    {
        crate::win_backup::relaunch_elevated()?;
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(500));
            std::process::exit(0);
        });
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err(crate::i18n::t("Yönetici olarak başlatma yalnızca Windows'ta desteklenir.", "Starting as administrator is only supported on Windows.").to_string())
    }
}

#[tauri::command]
pub fn get_drives() -> Result<Vec<DriveInfo>, String> {
    Ok(Scanner::get_drives())
}

#[tauri::command]
pub fn pick_folder() -> Result<Option<String>, String> {
    let folder = rfd::FileDialog::new()
        .set_title(crate::i18n::t("Taranacak Klasörü Seçin - Diskavo", "Select Folder to Scan - Diskavo"))
        .pick_folder();

    Ok(folder.map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn pick_save_path(default_name: String, extension: String) -> Result<Option<String>, String> {
    let filter_name = crate::i18n::t(&format!("{} Dosyası", extension.to_uppercase()), &format!("{} File", extension.to_uppercase()));
    let mut dialog = rfd::FileDialog::new()
        .set_title("Raporu Kaydet - Diskavo")
        .set_file_name(&default_name);

    if !extension.is_empty() {
        dialog = dialog.add_filter(&filter_name, &[&extension]);
    }

    let file = dialog.save_file();
    Ok(file.map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn start_scan(
    path: String,
    exclusions: Option<Vec<String>>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ScanResult, String> {
    state.cancel_flag.store(false, Ordering::SeqCst);

    let cancel_flag = state.cancel_flag.clone();
    let db = state.db.clone();
    let last_scan_result = state.last_scan_result.clone();
    let backup_mode = state.backup_mode;
    let exclusions = exclusions.unwrap_or_default();

    // Disk taraması uzun sürebilir; UI thread'ini bloklamamak için ayrı bir
    // blocking thread üzerinde çalıştırılır. Böylece pencere donmaz ve
    // "İptal Et" komutu tarama sürerken işlenebilir.
    let result = tauri::async_runtime::spawn_blocking(move || {
        let scanner = Scanner::new(cancel_flag);
        scanner.scan_path_with_options(
            &PathBuf::from(path),
            ScanOptions { backup_mode, exclusions },
            progress_emitter(app),
        )
    })
    .await
    .map_err(|e| crate::i18n::t(&format!("Tarama görevi başlatılamadı: {}", e), &format!("The scan task could not be started: {}", e)))?;

    // Boş ve hatasız taramalar (ör. içi boş klasör) geçmişe yazılmaz; dosya
    // bulunan ya da hata raporlayan her tarama kaydedilir.
    if !result.errors.is_empty() || result.total_files > 0 {
        if let Ok(scan_id) = db.insert_scan_history(
            &result.root_path,
            result.total_files,
            result.total_bytes,
            result.duration_ms,
        ) {
            // "Ne büyüdü?" karşılaştırması için bu taramanın en büyük
            // klasörlerini anlık görüntü olarak sakla.
            let folders: Vec<(String, u64, u64)> = result
                .top_folders
                .iter()
                .map(|f| (f.path.clone(), f.size, f.file_count))
                .collect();
            let _ = db.insert_folder_snapshot(scan_id, &folders);
        }
    }

    *lock_recover(&last_scan_result) = Some(result.clone());
    Ok(result)
}

/// Cancels whatever long-running search is active (disk scan and/or duplicate search).
#[tauri::command]
pub fn cancel_scan(state: State<'_, AppState>) -> Result<(), String> {
    state.cancel_flag.store(true, Ordering::SeqCst);
    state.dup_cancel_flag.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn find_duplicates(
    path: String,
    min_size_bytes: Option<u64>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DuplicateResult, String> {
    state.dup_cancel_flag.store(false, Ordering::SeqCst);

    let cancel_flag = state.dup_cancel_flag.clone();
    let last_duplicate_result = state.last_duplicate_result.clone();
    let min_size = min_size_bytes.unwrap_or(1024); // Default: minimum 1 KB

    let mut result = tauri::async_runtime::spawn_blocking(move || {
        let detector = DuplicateDetector::new(cancel_flag);
        detector.find_duplicates(&PathBuf::from(path), min_size, progress_emitter(app))
    })
    .await
    .map_err(|e| crate::i18n::t(&format!("Yinelenen dosya arama görevi başlatılamadı: {}", e), &format!("The duplicate search task could not be started: {}", e)))?;

    // Keep only files that still exist to avoid stale/non-existent results.
    let mut groups = Vec::new();
    let mut total_duplicate_files = 0usize;
    let mut total_wasted_bytes = 0u64;
    for mut g in result.groups.drain(..) {
        g.files.retain(|f| std::path::Path::new(&f.path).is_file());
        if g.files.len() > 1 {
            let wasted = (g.files.len() as u64 - 1) * g.size;
            g.wasted_bytes = wasted;
            total_duplicate_files += g.files.len();
            total_wasted_bytes += wasted;
            groups.push(g);
        }
    }
    result.groups = groups;
    result.total_duplicate_groups = result.groups.len();
    result.total_duplicate_files = total_duplicate_files;
    result.total_wasted_bytes = total_wasted_bytes;

    *lock_recover(&last_duplicate_result) = Some(result.clone());
    Ok(result)
}

#[tauri::command]
pub async fn get_cleanup_recommendations(
    state: State<'_, AppState>,
) -> Result<CleanupSummary, String> {
    let last_cleanup_summary = state.last_cleanup_summary.clone();

    let summary = tauri::async_runtime::spawn_blocking(CleanupPolicy::evaluate_system)
        .await
        .map_err(|e| crate::i18n::t(&format!("Temizlik analizi görevi başlatılamadı: {}", e), &format!("The cleanup analysis task could not be started: {}", e)))?;

    *lock_recover(&last_cleanup_summary) = Some(summary.clone());
    Ok(summary)
}

/// Quarantines user-selected files. Each item carries the size / mtime seen
/// during the scan so files changed since then are not touched.
#[tauri::command]
pub async fn quarantine_files(
    items: Vec<QuarantineRequest>,
    state: State<'_, AppState>,
) -> Result<OperationResult, String> {
    let quarantine = state.quarantine.clone();

    tauri::async_runtime::spawn_blocking(move || quarantine.quarantine_items(&items))
        .await
        .map_err(|e| crate::i18n::t(&format!("Karantina görevi başlatılamadı: {}", e), &format!("The quarantine task could not be started: {}", e)))
}

/// Cleans the selected cleanup candidates. The backend re-collects the exact
/// files of each candidate (age / depth rules included) and quarantines them
/// one by one; the folders themselves are never moved.
#[tauri::command]
pub async fn clean_candidates(
    candidate_ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<OperationResult, String> {
    let quarantine = state.quarantine.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let mut requests = Vec::new();
        for id in &candidate_ids {
            requests.extend(CleanupPolicy::collect_candidate_files(id)?);
        }
        Ok(quarantine.quarantine_items(&requests))
    })
    .await
    .map_err(|e| crate::i18n::t(&format!("Temizlik görevi başlatılamadı: {}", e), &format!("The cleanup task could not be started: {}", e)))?
}

#[tauri::command]
pub async fn restore_quarantine(record_id: i64, state: State<'_, AppState>) -> Result<(), String> {
    let quarantine = state.quarantine.clone();

    tauri::async_runtime::spawn_blocking(move || quarantine.restore_file(record_id))
        .await
        .map_err(|e| crate::i18n::t(&format!("Geri yükleme görevi başlatılamadı: {}", e), &format!("The restore task could not be started: {}", e)))?
}

#[tauri::command]
pub async fn delete_quarantine_permanent(
    record_id: i64,
    state: State<'_, AppState>,
) -> Result<u64, String> {
    let quarantine = state.quarantine.clone();

    tauri::async_runtime::spawn_blocking(move || quarantine.delete_permanently(record_id))
        .await
        .map_err(|e| crate::i18n::t(&format!("Kalıcı silme görevi başlatılamadı: {}", e), &format!("The permanent deletion task could not be started: {}", e)))?
}

#[tauri::command]
pub fn get_quarantine_records(state: State<'_, AppState>) -> Result<Vec<QuarantineRecord>, String> {
    state.quarantine.get_records()
}

#[tauri::command]
pub fn verify_quarantine_integrity(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let records = state.quarantine.get_records()?;
    let mut issues = Vec::new();
    for r in records.iter().filter(|r| matches!(r.status, crate::models::QuarantineStatus::Quarantined)) {
        let p = std::path::Path::new(&r.quarantine_path);
        if !p.exists() {
            issues.push(format!("Eksik dosya: #{} {}", r.id, r.original_path));
        }
    }
    if issues.is_empty() {
        issues.push(crate::i18n::t("Karantina kayıtları ile disk tutarlı görünüyor.", "Quarantine records are consistent with disk.").to_string());
    }
    Ok(issues)
}

#[tauri::command]
pub async fn find_empty_folders(path: String, state: State<'_, AppState>) -> Result<EmptyFolderResult, String> {
    state.cancel_flag.store(false, Ordering::SeqCst);
    let cancel_flag = state.cancel_flag.clone();
    let root = path.clone();
    let (folders, errors) = tauri::async_runtime::spawn_blocking(move || {
        crate::scanner::find_empty_folders(std::path::Path::new(&path), &cancel_flag)
    })
    .await
    .map_err(|e| crate::i18n::t(&format!("Boş klasör taraması başlatılamadı: {}", e), &format!("The empty-folder scan task could not be started: {}", e)))?;
    Ok(EmptyFolderResult { root_path: root, folders, errors })
}

/// Seçilen boş klasörleri siler. Her klasör silme anında yeniden doğrulanır:
/// seçilen kök içinde olmalı, kökün kendisi olmamalı, kritik sistem yolu / sembolik bağ olmamalı
/// ve hâlâ tamamen boş olmalı. `remove_dir` zaten yalnız boş klasörü siler; böylece tarama ile
/// silme arasında içine dosya konmuşsa klasöre dokunulmaz. İç içe boş klasörler en derinden başlanarak silinir.
#[tauri::command]
pub async fn delete_empty_folders(root: String, folders: Vec<String>) -> Result<OperationResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use crate::filesystem_safety::FilesystemSafety;
        let root_path = std::path::PathBuf::from(&root);
        let mut targets: Vec<std::path::PathBuf> = folders.iter().map(std::path::PathBuf::from).collect();
        targets.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
        targets.dedup();
        let mut deleted = 0usize;
        let mut errors: Vec<String> = Vec::new();
        for p in targets {
            let shown = p.display().to_string();
            if p == root_path || !FilesystemSafety::is_safe_within_root(&p, &root_path) {
                errors.push(crate::i18n::t(&format!("{shown}: seçilen kökün dışında, atlandı"), &format!("{shown}: outside the selected root, skipped")));
                continue;
            }
            if FilesystemSafety::is_critical_system_path(&p) || FilesystemSafety::is_symlink_or_reparse_point(&p) {
                errors.push(crate::i18n::t(&format!("{shown}: korumalı yol, atlandı"), &format!("{shown}: protected path, skipped")));
                continue;
            }
            if !p.is_dir() {
                errors.push(crate::i18n::t(&format!("{shown}: klasör artık yok"), &format!("{shown}: folder no longer exists")));
                continue;
            }
            match std::fs::read_dir(&p) {
                Ok(mut rd) => {
                    if rd.next().is_some() {
                        errors.push(crate::i18n::t(&format!("{shown}: artık boş değil, dokunulmadı"), &format!("{shown}: no longer empty, left untouched")));
                        continue;
                    }
                }
                Err(e) => { errors.push(format!("{shown}: {e}")); continue; }
            }
            match std::fs::remove_dir(&p) {
                Ok(()) => deleted += 1,
                Err(e) => errors.push(format!("{shown}: {e}")),
            }
        }
        let message = crate::i18n::t(
            &format!("{deleted} boş klasör silindi."),
            &format!("{deleted} empty folders deleted."),
        );
        OperationResult { success: deleted > 0 || errors.is_empty(), message, affected_count: deleted, freed_bytes: 0, errors }
    })
    .await
    .map_err(|e| crate::i18n::t(&format!("Silme görevi başlatılamadı: {e}"), &format!("The delete task could not be started: {e}")))
}

#[tauri::command]
pub fn get_scan_history(state: State<'_, AppState>) -> Result<Vec<ScanHistoryRecord>, String> {
    state
        .db
        .get_scan_history(50)
        .map_err(|e| crate::i18n::t(&format!("Geçmiş veritabanından okunamadı: {}", e), &format!("The history database could not be read: {}", e)))
}

#[tauri::command]
pub fn export_report_csv(
    report_type: String,
    save_path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let path = Path::new(&save_path);

    match report_type.as_str() {
        "scan" => {
            let scan_guard = lock_recover(&state.last_scan_result);
            let scan = scan_guard.as_ref().ok_or_else(|| crate::i18n::t("Henüz bir disk taraması yapılmadı.", "No disk scan has been run yet.").to_string())?;
            ReportEngine::export_files_csv(path, &scan.root_path, &scan.top_files, &scan.top_folders)
                .map_err(|e| crate::i18n::t(&format!("CSV kaydetme hatası: {}", e), &format!("Failed to save CSV: {}", e)))?;
        }
        "duplicates" => {
            let dup_guard = lock_recover(&state.last_duplicate_result);
            let dup = dup_guard.as_ref().ok_or_else(|| crate::i18n::t("Henüz bir yinelenen dosya taraması yapılmadı.", "No duplicate-file search has been run yet.").to_string())?;
            ReportEngine::export_duplicates_csv(path, &dup.root_path, &dup.groups)
                .map_err(|e| crate::i18n::t(&format!("CSV kaydetme hatası: {}", e), &format!("Failed to save CSV: {}", e)))?;
        }
        "cleanup" => {
            let clean_guard = lock_recover(&state.last_cleanup_summary);
            let clean = clean_guard.as_ref().ok_or_else(|| crate::i18n::t("Henüz bir temizlik analizi yapılmadı.", "No cleanup analysis has been run yet.").to_string())?;
            ReportEngine::export_cleanup_csv(path, &clean.candidates)
                .map_err(|e| crate::i18n::t(&format!("CSV kaydetme hatası: {}", e), &format!("Failed to save CSV: {}", e)))?;
        }
        "quarantine" => {
            let records = state.quarantine.get_records()?;
            ReportEngine::export_quarantine_csv(path, &records)
                .map_err(|e| crate::i18n::t(&format!("CSV kaydetme hatası: {}", e), &format!("Failed to save CSV: {}", e)))?;
        }
        _ => return Err(crate::i18n::t("Geçersiz rapor türü", "Invalid report type").to_string()),
    }

    Ok(crate::i18n::t(&format!("CSV raporu başarıyla kaydedildi: {}", save_path), &format!("CSV report saved successfully: {}", save_path)))
}

#[tauri::command]
pub fn export_report_json(
    report_type: String,
    save_path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let path = Path::new(&save_path);

    match report_type.as_str() {
        "scan" => {
            let scan_guard = lock_recover(&state.last_scan_result);
            let scan = scan_guard.as_ref().ok_or_else(|| crate::i18n::t("Henüz bir disk taraması yapılmadı.", "No disk scan has been run yet.").to_string())?;
            ReportEngine::export_json(path, &crate::i18n::t("Disk ve Klasör Analizi", "Disk and Folder Analysis"), scan)
                .map_err(|e| crate::i18n::t(&format!("JSON kaydetme hatası: {}", e), &format!("Failed to save JSON: {}", e)))?;
        }
        "duplicates" => {
            let dup_guard = lock_recover(&state.last_duplicate_result);
            let dup = dup_guard.as_ref().ok_or_else(|| crate::i18n::t("Henüz bir yinelenen dosya taraması yapılmadı.", "No duplicate-file search has been run yet.").to_string())?;
            ReportEngine::export_json(path, "Yinelenen Dosyalar Analizi", dup)
                .map_err(|e| crate::i18n::t(&format!("JSON kaydetme hatası: {}", e), &format!("Failed to save JSON: {}", e)))?;
        }
        "cleanup" => {
            let clean_guard = lock_recover(&state.last_cleanup_summary);
            let clean = clean_guard.as_ref().ok_or_else(|| crate::i18n::t("Henüz bir temizlik analizi yapılmadı.", "No cleanup analysis has been run yet.").to_string())?;
            ReportEngine::export_json(path, &crate::i18n::t("Güvenli Temizlik Önerileri", "Safe Cleanup Suggestions"), clean)
                .map_err(|e| crate::i18n::t(&format!("JSON kaydetme hatası: {}", e), &format!("Failed to save JSON: {}", e)))?;
        }
        "quarantine" => {
            let records = state.quarantine.get_records()?;
            ReportEngine::export_json(path, &crate::i18n::t("Karantina Geçmişi", "Quarantine History"), &records)
                .map_err(|e| crate::i18n::t(&format!("JSON kaydetme hatası: {}", e), &format!("Failed to save JSON: {}", e)))?;
        }
        _ => return Err(crate::i18n::t("Geçersiz rapor türü", "Invalid report type").to_string()),
    }

    Ok(crate::i18n::t(&format!("JSON raporu başarıyla kaydedildi: {}", save_path), &format!("JSON report saved successfully: {}", save_path)))
}

#[tauri::command]
pub fn export_report_html(
    report_type: String,
    save_path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let path = Path::new(&save_path);

    match report_type.as_str() {
        "scan" => {
            let scan_guard = lock_recover(&state.last_scan_result);
            let scan = scan_guard.as_ref().ok_or_else(|| crate::i18n::t("Henüz bir disk taraması yapılmadı.", "No disk scan has been run yet.").to_string())?;
            ReportEngine::export_html(path, &crate::i18n::t("Disk ve Klasör Analizi", "Disk and Folder Analysis"), scan)
                .map_err(|e| crate::i18n::t(&format!("HTML kaydetme hatası: {}", e), &format!("Failed to save HTML: {}", e)))?;
        }
        "duplicates" => {
            let dup_guard = lock_recover(&state.last_duplicate_result);
            let dup = dup_guard.as_ref().ok_or_else(|| crate::i18n::t("Henüz bir yinelenen dosya taraması yapılmadı.", "No duplicate-file search has been run yet.").to_string())?;
            ReportEngine::export_html(path, "Yinelenen Dosyalar Analizi", dup)
                .map_err(|e| crate::i18n::t(&format!("HTML kaydetme hatası: {}", e), &format!("Failed to save HTML: {}", e)))?;
        }
        "cleanup" => {
            let clean_guard = lock_recover(&state.last_cleanup_summary);
            let clean = clean_guard.as_ref().ok_or_else(|| crate::i18n::t("Henüz bir temizlik analizi yapılmadı.", "No cleanup analysis has been run yet.").to_string())?;
            ReportEngine::export_html(path, &crate::i18n::t("Güvenli Temizlik Önerileri", "Safe Cleanup Suggestions"), clean)
                .map_err(|e| crate::i18n::t(&format!("HTML kaydetme hatası: {}", e), &format!("Failed to save HTML: {}", e)))?;
        }
        "quarantine" => {
            let records = state.quarantine.get_records()?;
            ReportEngine::export_html(path, &crate::i18n::t("Karantina Geçmişi", "Quarantine History"), &records)
                .map_err(|e| crate::i18n::t(&format!("HTML kaydetme hatası: {}", e), &format!("Failed to save HTML: {}", e)))?;
        }
        _ => return Err(crate::i18n::t("Geçersiz rapor türü", "Invalid report type").to_string()),
    }

    Ok(crate::i18n::t(&format!("HTML raporu başarıyla kaydedildi: {}", save_path), &format!("HTML report saved successfully: {}", save_path)))
}

#[tauri::command]
pub fn open_in_explorer(file_path: String) -> Result<(), String> {
    let raw = file_path.trim().trim_matches('"').trim_end_matches(['\\', '/']).to_string();
    if raw.is_empty() { return Err(crate::i18n::t("Konum boş.", "The location is empty.").into()); }
    let p = PathBuf::from(&raw);

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let try_spawn = |cmd: &mut Command| -> Result<(), String> {
            cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
        };

        if p.is_dir() {
            try_spawn(Command::new("explorer").arg(&raw))
                .or_else(|_| try_spawn(Command::new("cmd").args(["/C", "start", "", &raw]).creation_flags(CREATE_NO_WINDOW)))
                .map_err(|e| crate::i18n::t(&format!("Konum açılamadı: {}", e), &format!("Could not open location: {}", e)))
        } else if p.is_file() {
            try_spawn(Command::new("explorer").raw_arg(format!(" /select,\"{}\"", raw)))
                .or_else(|_| try_spawn(Command::new("explorer").arg(p.parent().unwrap_or_else(|| Path::new(&raw)))))
                .map_err(|e| crate::i18n::t(&format!("Konum açılamadı: {}", e), &format!("Could not open location: {}", e)))
        } else if let Some(parent) = p.parent().filter(|pp| pp.exists()) {
            try_spawn(Command::new("explorer").arg(parent))
                .or_else(|_| try_spawn(Command::new("cmd").args(["/C", "start", "", &raw]).creation_flags(CREATE_NO_WINDOW)))
                .map_err(|e| crate::i18n::t(&format!("Konum açılamadı: {}", e), &format!("Could not open location: {}", e)))
        } else {
            try_spawn(Command::new("explorer").arg(&raw))
                .or_else(|_| try_spawn(Command::new("cmd").args(["/C", "start", "", &raw]).creation_flags(CREATE_NO_WINDOW)))
                .map_err(|e| crate::i18n::t(&format!("Konum açılamadı: {}", e), &format!("Could not open location: {}", e)))
        }
    }
    #[cfg(not(windows))]
    {
        if p.exists() {
            open::that(&raw).map_err(|e| crate::i18n::t(&format!("Konum açılamadı: {}", e), &format!("Could not open location: {}", e)))
        } else if let Some(parent) = p.parent() {
            open::that(parent).map_err(|e| crate::i18n::t(&format!("Konum açılamadı: {}", e), &format!("Could not open location: {}", e)))
        } else {
            Err(crate::i18n::t("Konum bulunamadı.", "Location not found.").to_string())
        }
    }
}

fn is_executable_path(path: &Path) -> bool {
    path.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .map_or(false, |ext| EXECUTABLE_EXTENSIONS.contains(&ext.as_str()))
}

/// Opens a file with its default application. Executable / script types are
/// refused so that a click in a file list can never run code.
#[tauri::command]
pub fn open_file(file_path: String) -> Result<(), String> {
    let p = Path::new(&file_path);
    if !p.is_file() {
        return Err(crate::i18n::t("Dosya bulunamadı.", "File not found.").to_string());
    }
    if is_executable_path(p) {
        return Err(crate::i18n::t(
            "GÜVENLİK: Çalıştırılabilir veya betik dosyaları uygulama içinden açılmaz. Dosyayı Gezgin'de göstermek için klasör simgesini kullanın.",
            "SECURITY: Executable or script files are not opened from the app. Use the folder icon to show the file in File Explorer.",
        ).to_string());
    }
    open::that(&file_path).map_err(|e| crate::i18n::t(&format!("Dosya açılamadı: {}", e), &format!("Could not open file: {}", e)))
}

#[tauri::command]
pub fn get_recycle_bin_info() -> Result<RecycleBinInfo, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let script = "(New-Object -ComObject Shell.Application).NameSpace(0xA).Items() | ForEach-Object { $_.Size } | Measure-Object -Sum | ForEach-Object { '{0}|{1}' -f $_.Count, ([long]($_.Sum)) }";
        let out = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| crate::i18n::t(&format!("Geri Dönüşüm Kutusu bilgisi alınamadı: {}", e), &format!("Could not get Recycle Bin info: {}", e)))?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if let Some((c, s)) = text.split_once('|') {
            let item_count = c.trim().parse::<u64>().unwrap_or(0);
            let size_bytes = s.trim().parse::<u64>().unwrap_or(0);
            return Ok(RecycleBinInfo { size_bytes, item_count, supported: true, note: crate::i18n::t("Windows Geri Dönüşüm Kutusu (tüm sürücüler)", "Windows Recycle Bin (all drives)").to_string() });
        }
        Ok(RecycleBinInfo { size_bytes: 0, item_count: 0, supported: true, note: crate::i18n::t("Geri Dönüşüm Kutusu boş veya okunamadı.", "Recycle Bin is empty or could not be read.").to_string() })
    }
    #[cfg(not(windows))]
    {
        Ok(RecycleBinInfo { size_bytes: 0, item_count: 0, supported: false, note: crate::i18n::t("Yalnızca Windows'ta desteklenir.", "Only supported on Windows.").to_string() })
    }
}

#[tauri::command]
pub async fn find_similar_images(path: String, state: State<'_, AppState>) -> Result<(Vec<crate::similar_media::SimilarGroup>, Vec<String>), String> {
    state.cancel_flag.store(false, Ordering::SeqCst);
    let cancel = state.cancel_flag.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::similar_media::find_similar_images(std::path::Path::new(&path), &cancel, 1500)
    }).await.map_err(|e| crate::i18n::t(&format!("Benzer görsel taraması başlatılamadı: {}", e), &format!("The similar-image scan task could not be started: {}", e)))
}

#[tauri::command]
pub fn detect_app_libraries() -> Vec<AppLibrary> {
    let mut libs = Vec::new();
    let pf = std::env::var_os("ProgramFiles").map(std::path::PathBuf::from);
    let pf86 = std::env::var_os("ProgramFiles(x86)").map(std::path::PathBuf::from);
    let lad = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from);
    let up = std::env::var_os("USERPROFILE").map(std::path::PathBuf::from);
    let candidates: Vec<(String, Option<std::path::PathBuf>, &str, String)> = vec![
        ("Steam".to_string(), pf86.as_ref().map(|p| p.join("Steam")), crate::i18n::l("Oyun", "Games"), crate::i18n::t("Steam kurulumu; steamapps/common ve shader cache büyük yer kaplayabilir.", "Steam install; steamapps/common and shader cache can take a lot of space.")),
        (crate::i18n::t("Steam Kütüphanesi", "Steam Library"), pf86.as_ref().map(|p| p.join("Steam").join("steamapps")), crate::i18n::l("Oyun", "Games"), crate::i18n::t("Oyun dosyaları ve indirme önbelleği.", "Game files and download cache.")),
        ("Epic Games".to_string(), pf.as_ref().map(|p| p.join("Epic Games")), crate::i18n::l("Oyun", "Games"), crate::i18n::t("Epic Games kütüphanesi ve cache.", "Epic Games library and cache.")),
        ("Ubisoft".to_string(), pf86.as_ref().map(|p| p.join("Ubisoft").join("Ubisoft Game Launcher")), crate::i18n::l("Oyun", "Games"), crate::i18n::t("Ubisoft Connect kurulumu/cache.", "Ubisoft Connect install/cache.")),
        ("EA / Origin".to_string(), pf.as_ref().map(|p| p.join("Electronic Arts")), crate::i18n::l("Oyun", "Games"), crate::i18n::t("EA uygulama ve oyun verileri.", "EA apps and game data.")),
        ("Adobe Cache".to_string(), lad.as_ref().map(|p| p.join("Adobe")), crate::i18n::l("Uygulama", "Apps"), crate::i18n::t("Adobe medya önbellekleri ve geçici veriler.", "Adobe media caches and temporary data.")),
        ("npm cache".to_string(), std::env::var_os("APPDATA").map(std::path::PathBuf::from).map(|p| p.join("npm-cache")), crate::i18n::l("Geliştirici", "Developer"), crate::i18n::t("Paket önbelleği; yeniden indirilebilir.", "Package cache; re-downloadable.")),
        ("pip cache".to_string(), lad.as_ref().map(|p| p.join("pip").join("Cache")), crate::i18n::l("Geliştirici", "Developer"), crate::i18n::t("Python paket önbelleği.", "Python package cache.")),
        ("NuGet cache".to_string(), up.as_ref().map(|p| p.join(".nuget").join("packages")), crate::i18n::l("Geliştirici", "Developer"), crate::i18n::t("NuGet paketleri; projeler restore edebilir.", "NuGet packages; projects can restore them.")),
        (crate::i18n::t("Docker/WSL verisi", "Docker/WSL data"), lad.as_ref().map(|p| p.join("Docker")), crate::i18n::l("Geliştirici", "Developer"), crate::i18n::t("Docker Desktop verileri (varsa büyük olabilir).", "Docker Desktop data (can be large if present).")),
    ];
    for (name, path, cat, note) in candidates {
        if let Some(p) = path {
            let exists = p.exists();
            libs.push(AppLibrary { name, path: p.to_string_lossy().to_string(), exists, category: cat.to_string(), note });
        }
    }
    libs
}

#[tauri::command]
pub fn empty_recycle_bin() -> Result<String, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let status = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", "Clear-RecycleBin -Force -ErrorAction Stop"])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| crate::i18n::t(&format!("İşlem başlatılamadı: {}", e), &format!("The operation could not be started: {}", e)))?;
        if status.success() {
            Ok(crate::i18n::t("Geri Dönüşüm Kutusu boşaltıldı.", "Recycle Bin emptied.").to_string())
        } else {
            Err(crate::i18n::t("Geri Dönüşüm Kutusu boşaltılamadı (boş olabilir veya izin gerekli).", "Recycle Bin could not be emptied (it may be empty or permission is required).").to_string())
        }
    }
    #[cfg(not(windows))]
    {
        Err(crate::i18n::t("Yalnızca Windows'ta desteklenir.", "Only supported on Windows.").to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executable_extensions_are_detected_case_insensitively() {
        assert!(is_executable_path(Path::new(r"C:\x\Setup.EXE")));
        assert!(is_executable_path(Path::new(r"C:\x\run.ps1")));
        assert!(is_executable_path(Path::new(r"C:\x\kisayol.lnk")));
        assert!(!is_executable_path(Path::new(r"C:\x\film.mp4")));
        assert!(!is_executable_path(Path::new(r"C:\x\README")));
    }
}

// ---------- Büyüme Dedektifi ("Ne büyüdü?") ----------

/// Son iki taramanın klasör anlık görüntülerini karşılaştırır. Aynı konumun
/// anlık görüntüsü olan en az iki taraması gerekir; yoksa açıklayıcı hata döner.
#[tauri::command]
pub fn get_growth_report(
    root_path: Option<String>,
    state: State<'_, AppState>,
) -> Result<crate::models::GrowthReport, String> {
    use std::collections::HashMap;

    let db = state.db.as_ref();
    let latest = db
        .get_latest_scans_with_snapshots(root_path.as_deref(), 1)
        .map_err(|e| e.to_string())?
        .into_iter()
        .next()
        .ok_or_else(|| {
            crate::i18n::t("Büyüme raporu için henüz yeterli veri yok. Bir klasörü tarayın; ikinci taramadan sonra fark burada görünür.", "Not enough data for a growth report yet. Scan a folder; differences will appear here after the second scan.")
                .to_string()
        })?;

    let previous = db
        .get_previous_scan_with_snapshot(&latest.root_path, latest.id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| {
            crate::i18n::t(&format!(
                "{} için karşılaştırılacak ikinci bir tarama yok. Aynı konumu yeniden tarayın.",
                latest.root_path
            ), &format!(
                "There is no second scan to compare for {}. Please re-scan the same location.",
                latest.root_path
            ))
        })?;

    let current = db
        .get_folder_snapshot(latest.id)
        .map_err(|e| e.to_string())?;
    let old = db
        .get_folder_snapshot(previous.id)
        .map_err(|e| e.to_string())?;

    let current_map: HashMap<&str, (u64, u64)> = current
        .iter()
        .map(|(p, s, c)| (p.as_str(), (*s, *c)))
        .collect();
    let old_map: HashMap<&str, (u64, u64)> = old.iter().map(|(p, s, c)| (p.as_str(), (*s, *c))).collect();

    let mut entries = Vec::with_capacity(current.len() + old.len());
    let (mut grew_bytes, mut shrank_bytes, mut added_bytes, mut removed_bytes) = (0u64, 0u64, 0u64, 0u64);

    for (path, size, _count) in &current {
        let prev_size = old_map.get(path.as_str()).map(|v| v.0).unwrap_or(0);
        let kind = if !old_map.contains_key(path.as_str()) {
            added_bytes += *size;
            "new"
        } else if *size > prev_size {
            grew_bytes += size - prev_size;
            "grew"
        } else if *size < prev_size {
            shrank_bytes += prev_size - *size;
            "shrank"
        } else {
            "unchanged"
        };
        entries.push(crate::models::GrowthEntry {
            path: path.clone(),
            previous_bytes: prev_size,
            current_bytes: *size,
            delta_bytes: *size as i64 - prev_size as i64,
            kind: kind.to_string(),
        });
    }

    for (path, size, _count) in &old {
        if !current_map.contains_key(path.as_str()) {
            removed_bytes += *size;
            entries.push(crate::models::GrowthEntry {
                path: path.clone(),
                previous_bytes: *size,
                current_bytes: 0,
                delta_bytes: -(*size as i64),
                kind: "removed".to_string(),
            });
        }
    }

    entries.sort_by(|a, b| b.delta_bytes.cmp(&a.delta_bytes));

    Ok(crate::models::GrowthReport {
        root_path: latest.root_path.clone(),
        total_delta_bytes: latest.total_bytes as i64 - previous.total_bytes as i64,
        previous,
        latest,
        snapshot_folders: entries.len(),
        entries,
        grew_bytes,
        shrank_bytes,
        added_bytes,
        removed_bytes,
    })
}

#[tauri::command]
pub async fn get_startup_overview(state: State<'_, AppState>) -> Result<StartupOverview, String> {
    #[cfg(windows)]
    {
        let db = state.db.clone();
        tauri::async_runtime::spawn_blocking(move || {
            crate::startup_manager::StartupManager::new(db).overview()
        })
        .await
        .map_err(|e| crate::i18n::t(&format!("Başlangıç taraması başlatılamadı: {}", e), &format!("The startup scan could not be started: {}", e)))?
    }
    #[cfg(not(windows))]
    {
        let _ = state;
        Err(crate::i18n::t("Başlangıç programları yönetimi yalnızca Windows'ta desteklenir.", "Startup program management is only supported on Windows.").to_string())
    }
}

#[tauri::command]
pub async fn set_startup_item_enabled(
    item_key: String,
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<OperationResult, String> {
    #[cfg(windows)]
    {
        let db = state.db.clone();
        tauri::async_runtime::spawn_blocking(move || {
            match crate::startup_manager::StartupManager::new(db).set_enabled(&item_key, enabled) {
                Ok(()) => Ok(OperationResult {
                    success: true,
                    message: if enabled {
                        crate::i18n::t("Başlangıç öğesi yeniden etkinleştirildi.", "Startup item re-enabled.").to_string()
                    } else {
                        crate::i18n::t("Başlangıç öğesi devre dışı bırakıldı; istediğiniz an geri alabilirsiniz.", "Startup item disabled; you can re-enable it any time.")
                            .to_string()
                    },
                    affected_count: 1,
                    freed_bytes: 0,
                    errors: vec![],
                }),
                Err(e) => Ok(OperationResult {
                    success: false,
                    message: e.clone(),
                    affected_count: 0,
                    freed_bytes: 0,
                    errors: vec![e],
                }),
            }
        })
        .await
        .map_err(|e| crate::i18n::t(&format!("İşlem başlatılamadı: {}", e), &format!("The operation could not be started: {}", e)))?
    }
    #[cfg(not(windows))]
    {
        let _ = (item_key, enabled, state);
        Err(crate::i18n::t("Başlangıç programları yönetimi yalnızca Windows'ta desteklenir.", "Startup program management is only supported on Windows.").to_string())
    }
}

// ---------- Bakım & İzleme ----------

use crate::models::{MaintenanceAlert, MaintenancePolicy, MaintenanceSnapshot, LifecycleOperation, LifecycleResult};

fn load_policy(db: &DatabaseManager) -> MaintenancePolicy {
    db.get_setting("maintenance_policy")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn map_lifecycle_row(row: (i64, String, String, String, String, String, i64, String, String, String)) -> LifecycleOperation {
    let (id, op_type, status, created_at, source_json, dest_path, total_bytes, _manifest_json, _undo_json, note) = row;
    let source_count = serde_json::from_str::<Vec<serde_json::Value>>(&source_json).map(|v| v.len()).unwrap_or(0);
    let can_undo = status == "completed" && (op_type == "archive" || op_type == "move" || op_type == "freeze");
    LifecycleOperation {
        id,
        op_type,
        status,
        created_at,
        source_count,
        total_bytes: total_bytes as u64,
        destination: dest_path,
        note,
        can_undo,
    }
}

fn format_bytes_local(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = bytes as f64; let mut i = 0;
    while v >= 1024.0 && i < 4 { v /= 1024.0; i += 1; }
    if i == 0 { format!("{} B", bytes) } else { format!("{:.2} {}", v, UNITS[i]) }
}

#[tauri::command]
pub async fn get_maintenance_snapshot(state: State<'_, AppState>) -> Result<MaintenanceSnapshot, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let policy = load_policy(&db);
        let drives = Scanner::get_drives();
        let cleanup = CleanupPolicy::evaluate_system();
        let records = db.get_quarantine_records().map_err(|e| e.to_string())?;
        let quarantined: Vec<_> = records.iter().filter(|r| matches!(r.status, crate::models::QuarantineStatus::Quarantined)).collect();
        let quarantine_pending_count = quarantined.len();
        let quarantine_pending_bytes: u64 = quarantined.iter().map(|r| r.size).sum();
        let quarantine_oldest_days = quarantined.iter().filter_map(|r| {
            chrono::NaiveDateTime::parse_from_str(&r.quarantined_at, "%Y-%m-%d %H:%M:%S").ok()
                .map(|dt| {
                    let days = (chrono::Local::now().naive_local() - dt).num_days();
                    if days < 0 { 0u32 } else { days as u32 }
                })
        }).max();

        let mut alerts: Vec<MaintenanceAlert> = Vec::new();
        for d in &drives {
            if d.total_bytes == 0 { continue; }
            let used_pct = ((d.used_bytes as f64 / d.total_bytes as f64) * 100.0).round() as u8;
            if used_pct >= policy.disk_usage_critical_percent {
                alerts.push(MaintenanceAlert {
                    id: format!("disk-critical-{}", d.mount_point),
                    severity: "critical".into(),
                    title: format!("Disk doluluk kritik: {}", d.mount_point),
                    message: crate::i18n::t(&format!("Kullanım %{} seviyesinde. Güvenli temizlik adaylarını gözden geçirip onayla karantinaya alabilirsiniz.", used_pct), &format!("Usage is at %{}. Review the safe cleanup candidates and quarantine them with your approval.", used_pct)),
                    suggested_action: "cleanup".into(),
                });
            } else if used_pct >= policy.disk_usage_warn_percent {
                alerts.push(MaintenanceAlert {
                    id: format!("disk-warn-{}", d.mount_point),
                    severity: "warning".into(),
                    title: crate::i18n::t(&format!("Disk doluluk yüksek: {}", d.mount_point), &format!("Disk usage high: {}", d.mount_point)),
                    message: crate::i18n::t(&format!("Kullanım %{} seviyesinde. Önleyici temizlik önerilir (otomatik silme yapılmaz).", used_pct), &format!("Usage is at %{}. Preventive cleanup is recommended (no automatic deletion).", used_pct)),
                    suggested_action: "cleanup".into(),
                });
            }
        }
        if let Some(days) = quarantine_oldest_days {
            if days >= policy.quarantine_age_warn_days && quarantine_pending_count > 0 {
                alerts.push(MaintenanceAlert {
                    id: "quarantine-age".into(),
                    severity: "info".into(),
                    title: "Karantinada bekleyen dosyalar var".into(),
                    message: crate::i18n::t(&format!("En eski kayıt {} gündür karantinada ({} dosya, {}). İsterseniz gözden geçirip kalıcı silebilirsiniz; bu işlem onay gerektirir.", days, quarantine_pending_count, format_bytes_local(quarantine_pending_bytes)), &format!("The oldest record has been in quarantine for {} days ({} files, {}). You can review and delete it permanently; this requires approval.", days, quarantine_pending_count, format_bytes_local(quarantine_pending_bytes))),
                    suggested_action: "quarantine".into(),
                });
            }
        }
        if cleanup.estimated_reclaimable_bytes >= policy.min_growth_mb.saturating_mul(1024 * 1024) {
            alerts.push(MaintenanceAlert {
                id: "reclaimable".into(),
                severity: "info".into(),
                title: crate::i18n::t("Güvenli temizlik adayları hazır", "Safe cleanup candidates are ready").into(),
                message: crate::i18n::t(&format!("Yaklaşık {} alan, onayınızla karantinaya alınabilecek adaylardan geri kazanılabilir.", format_bytes_local(cleanup.estimated_reclaimable_bytes)), &format!("About {} of space can be reclaimed from quarantinable candidates with your approval.", format_bytes_local(cleanup.estimated_reclaimable_bytes))),
                suggested_action: "cleanup".into(),
            });
        }

        Ok(MaintenanceSnapshot {
            policy,
            drives,
            reclaimable_bytes: cleanup.estimated_reclaimable_bytes,
            quarantine_pending_count,
            quarantine_pending_bytes,
            quarantine_oldest_days,
            alerts,
            checked_at: chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        })
    }).await.map_err(|e| crate::i18n::t(&format!("Bakım durumu alınamadı: {}", e), &format!("Could not read maintenance status: {}", e)))?
}

#[tauri::command]
pub fn set_maintenance_policy(policy: MaintenancePolicy, state: State<'_, AppState>) -> Result<(), String> {
    let json = serde_json::to_string(&policy).map_err(|e| e.to_string())?;
    state.db.set_setting("maintenance_policy", &json).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_lifecycle_operations(state: State<'_, AppState>) -> Result<Vec<LifecycleOperation>, String> {
    let rows = state.db.get_lifecycle_operations(100).map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(map_lifecycle_row).collect())
}

#[tauri::command]
pub async fn lifecycle_archive(sources: Vec<String>, dest_zip: String, state: State<'_, AppState>) -> Result<LifecycleResult, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        match crate::lifecycle_manager::archive_files(&sources, &dest_zip) {
            Ok((count, total, manifest, undo)) => {
                let source_json = serde_json::to_string(&sources).unwrap_or_else(|_| "[]".into());
                let id = db.insert_lifecycle_operation("archive", "completed", &source_json, &dest_zip, total, &manifest, &undo, &crate::i18n::t("Arşiv oluşturuldu; kaynak dosyalar korundu.", "Archive created; source files kept.")).map_err(|e| e.to_string())?;
                let op = map_lifecycle_row(db.get_lifecycle_operation(id).map_err(|e| e.to_string())?.ok_or_else(|| crate::i18n::t("Kayıt bulunamadı", "Record not found").to_string())?);
                Ok(LifecycleResult { success: true, message: crate::i18n::t(&format!("{} dosya arşivlendi ({}).", count, format_bytes_local(total)), &format!("{} file(s) archived ({}).", count, format_bytes_local(total))), operation: Some(op), errors: vec![] })
            }
            Err(e) => Ok(LifecycleResult { success: false, message: e.clone(), operation: None, errors: vec![e] })
        }
    }).await.map_err(|e| crate::i18n::t(&format!("Arşivleme başlatılamadı: {}", e), &format!("Archiving could not be started: {}", e)))?
}

#[tauri::command]
pub async fn lifecycle_move(sources: Vec<String>, dest_dir: String, state: State<'_, AppState>) -> Result<LifecycleResult, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        match crate::lifecycle_manager::move_verified(&sources, &dest_dir) {
            Ok((count, total, manifest, undo, dest)) => {
                let source_json = serde_json::to_string(&sources).unwrap_or_else(|_| "[]".into());
                let id = db.insert_lifecycle_operation("move", "completed", &source_json, &dest, total, &manifest, &undo, &crate::i18n::t("Doğrulanarak taşındı (kopyala-doğrula-sil).", "Moved with verification (copy-verify-delete).")).map_err(|e| e.to_string())?;
                let op = map_lifecycle_row(db.get_lifecycle_operation(id).map_err(|e| e.to_string())?.ok_or_else(|| crate::i18n::t("Kayıt bulunamadı", "Record not found").to_string())?);
                Ok(LifecycleResult { success: true, message: crate::i18n::t(&format!("{} dosya doğrulanarak taşındı ({}).", count, format_bytes_local(total)), &format!("{} file(s) moved with verification ({}).", count, format_bytes_local(total))), operation: Some(op), errors: vec![] })
            }
            Err(e) => Ok(LifecycleResult { success: false, message: e.clone(), operation: None, errors: vec![e] })
        }
    }).await.map_err(|e| crate::i18n::t(&format!("Taşıma başlatılamadı: {}", e), &format!("Move could not be started: {}", e)))?
}

#[tauri::command]
pub async fn lifecycle_freeze(sources: Vec<String>, state: State<'_, AppState>) -> Result<LifecycleResult, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let base = if let Some(dir) = crate::appdirs::local_dir() {
            dir.join("ColdStorage")
        } else { std::path::PathBuf::from("./cold_storage") };
        let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S").to_string();
        let dest_dir = base.join(stamp);
        let dest_str = dest_dir.to_string_lossy().to_string();
        match crate::lifecycle_manager::move_verified(&sources, &dest_str) {
            Ok((count, total, manifest, undo, dest)) => {
                let source_json = serde_json::to_string(&sources).unwrap_or_else(|_| "[]".into());
                let id = db.insert_lifecycle_operation("freeze", "completed", &source_json, &dest, total, &manifest, &undo, &crate::i18n::t("Soğuk depoya alındı (doğrulanarak taşındı).", "Archived to cold storage (moved with verification).")).map_err(|e| e.to_string())?;
                let op = map_lifecycle_row(db.get_lifecycle_operation(id).map_err(|e| e.to_string())?.ok_or_else(|| crate::i18n::t("Kayıt bulunamadı", "Record not found").to_string())?);
                Ok(LifecycleResult { success: true, message: crate::i18n::t(&format!("{} dosya soğuk depoya alındı ({}).", count, format_bytes_local(total)), &format!("{} file(s) archived to cold storage ({}).", count, format_bytes_local(total))), operation: Some(op), errors: vec![] })
            }
            Err(e) => Ok(LifecycleResult { success: false, message: e.clone(), operation: None, errors: vec![e] })
        }
    }).await.map_err(|e| crate::i18n::t(&format!("Dondurma başlatılamadı: {}", e), &format!("Freeze could not be started: {}", e)))?
}

#[tauri::command]
pub async fn lifecycle_undo(operation_id: i64, state: State<'_, AppState>) -> Result<LifecycleResult, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let row = db.get_lifecycle_operation(operation_id).map_err(|e| e.to_string())?.ok_or_else(|| crate::i18n::t("İşlem bulunamadı", "Operation not found").to_string())?;
        let (id, op_type, status, _created_at, _source_json, dest_path, _total_bytes, _manifest_json, undo_json, _note) = row;
        if status != "completed" { return Ok(LifecycleResult { success: false, message: crate::i18n::t("Bu işlem geri alınamaz durumda.", "This operation cannot be undone in its current state.").into(), operation: None, errors: vec![crate::i18n::t("completed değil", "not completed").into()] }); }
        match crate::lifecycle_manager::undo_operation(&op_type, &dest_path, &undo_json) {
            Ok(msg) => {
                db.update_lifecycle_status(id, "undone", Some(&msg)).map_err(|e| e.to_string())?;
                let op = map_lifecycle_row(db.get_lifecycle_operation(id).map_err(|e| e.to_string())?.ok_or_else(|| crate::i18n::t("Kayıt bulunamadı", "Record not found").to_string())?);
                Ok(LifecycleResult { success: true, message: msg, operation: Some(op), errors: vec![] })
            }
            Err(e) => Ok(LifecycleResult { success: false, message: e.clone(), operation: None, errors: vec![e] })
        }
    }).await.map_err(|e| crate::i18n::t(&format!("Geri alma başlatılamadı: {}", e), &format!("Undo could not be started: {}", e)))?
}
// ---------- Uygulama Kaldırma Yöneticisi ----------

use crate::models::InstalledApp;

#[cfg(windows)]
fn resolve_icon_paths_for_app(install_location: &str, display_icon: &str, uninstall_string: &str) -> Vec<std::path::PathBuf> {
    use std::path::PathBuf;

    fn expand_env(s: &str) -> String {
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
                        Err(_) => { out.push('%'); out.push_str(name); out.push('%'); }
                    }
                    rest = &after[end + 1..];
                }
                _ => { out.push('%'); rest = after; }
            }
        }
        out.push_str(rest);
        out
    }

    fn pick_path(s: &str) -> Option<PathBuf> {
        let t = expand_env(s.trim().trim_matches('"'));
        if t.is_empty() { return None; }
        // "C:\x\app.exe,0" veya "C:\x\app.ico,-1"
        let main = t.split(',').next().unwrap_or(&t).trim().trim_matches('"').to_string();
        if main.is_empty() { return None; }
        let p = PathBuf::from(&main);
        if p.is_file() { return Some(p); }
        None
    }

    fn push_unique(out: &mut Vec<PathBuf>, seen: &mut std::collections::HashSet<String>, p: PathBuf) {
        if !p.is_file() { return; }
        let k = p.to_string_lossy().to_lowercase();
        if seen.insert(k) { out.push(p); }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    // 1) DisplayIcon (en güvenilir ipucu)
    if let Some(p) = pick_path(display_icon) { push_unique(&mut candidates, &mut seen, p); }

    // 2) Uninstall exe
    let uninstall_exe = crate::startup_manager::resolve_exe_path(uninstall_string);
    if let Some(ref p) = uninstall_exe { push_unique(&mut candidates, &mut seen, p.clone()); }

    let loc_raw = expand_env(install_location.trim().trim_matches('"'));
    let loc = PathBuf::from(&loc_raw);

    if loc.is_file() {
        push_unique(&mut candidates, &mut seen, loc.clone());
    } else if loc.is_dir() {
        // DisplayIcon göreli yol olabilir
        let di = expand_env(display_icon.trim().trim_matches('"'));
        let di_main = di.split(',').next().unwrap_or(&di).trim().trim_matches('"');
        if !di_main.is_empty() {
            let rel = loc.join(di_main);
            push_unique(&mut candidates, &mut seen, rel);
        }

        if let Ok(rd) = std::fs::read_dir(&loc) {
            let entries: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).collect();
            let mut exes: Vec<PathBuf> = entries.iter().filter(|p| p.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("exe")).unwrap_or(false)).cloned().collect();
            let mut icos: Vec<PathBuf> = entries.iter().filter(|p| p.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("ico")).unwrap_or(false)).cloned().collect();
            exes.sort_by_key(|p| {
                let name = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
                let penalty = if name.contains("unins") || name.contains("uninstall") || name.contains("setup") || name.contains("update") || name.contains("crash") || name.contains("helper") || name.contains("installer") { 1i32 } else { 0i32 };
                let size = std::fs::metadata(p).map(|m| m.len() as i64).unwrap_or(0);
                (penalty, -size)
            });
            icos.sort_by_key(|p| std::cmp::Reverse(std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)));
            for p in exes.into_iter().take(8) { push_unique(&mut candidates, &mut seen, p); }
            for p in icos.into_iter().take(4) { push_unique(&mut candidates, &mut seen, p); }
        }
    }

    // 3) DisplayIcon göreli verilmişse uninstall klasörüne göre dene
    let di = expand_env(display_icon.trim().trim_matches('"'));
    let di_main = di.split(',').next().unwrap_or(&di).trim().trim_matches('"');
    if !di_main.is_empty() {
        let p = PathBuf::from(di_main);
        if !p.is_absolute() {
            if let Some(up) = uninstall_exe.as_ref().and_then(|e| e.parent().map(|d| d.to_path_buf())) {
                push_unique(&mut candidates, &mut seen, up.join(&p));
            }
        }
    }

    // 4) Uninstall klasöründeki exe/ico'lara da bak
    if let Some(up) = uninstall_exe.and_then(|e| e.parent().map(|d| d.to_path_buf())) {
        if up.is_dir() {
            if let Ok(rd) = std::fs::read_dir(&up) {
                let entries: Vec<PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).collect();
                let mut exes: Vec<PathBuf> = entries.iter().filter(|p| p.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("exe")).unwrap_or(false)).cloned().collect();
                let icos: Vec<PathBuf> = entries.iter().filter(|p| p.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("ico")).unwrap_or(false)).cloned().collect();
                exes.sort_by_key(|p| {
                    let name = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
                    let penalty = if name.contains("unins") || name.contains("uninstall") || name.contains("setup") || name.contains("update") || name.contains("crash") || name.contains("helper") { 1i32 } else { 0i32 };
                    let size = std::fs::metadata(p).map(|m| m.len() as i64).unwrap_or(0);
                    (penalty, -size)
                });
                for p in exes.into_iter().take(5) { push_unique(&mut candidates, &mut seen, p); }
                for p in icos.into_iter().take(3) { push_unique(&mut candidates, &mut seen, p); }
            }
        }
    }

    candidates
}

#[cfg(windows)]
fn read_uninstall_apps() -> Vec<InstalledApp> {
    use winreg::enums::*;
    use winreg::RegKey;
    let mut out: Vec<InstalledApp> = Vec::new();
    let roots: Vec<(winreg::HKEY, &str, &str)> = vec![
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", "HKLM64"),
        (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall", "HKLM32"),
        (HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", "HKCU"),
    ];
    for (hive, path, source) in roots {
        let root = RegKey::predef(hive);
        let key = match root.open_subkey(path) { Ok(k) => k, Err(_) => continue };
        for name in key.enum_keys().flatten() {
            let sub = match key.open_subkey(&name) { Ok(s) => s, Err(_) => continue };
            let display_name: String = sub.get_value("DisplayName").unwrap_or_default();
            if display_name.trim().is_empty() { continue; }
            let system_component: u32 = sub.get_value("SystemComponent").unwrap_or(0);
            let release_type: String = sub.get_value("ReleaseType").unwrap_or_default();
            if system_component == 1 { continue; }
            if release_type.eq_ignore_ascii_case("Security Update") || release_type.eq_ignore_ascii_case("Update") { continue; }
            let parent_key: String = sub.get_value("ParentKeyName").unwrap_or_default();
            if !parent_key.trim().is_empty() { continue; }
            let uninstall: String = sub.get_value("UninstallString").unwrap_or_else(|_| sub.get_value("QuietUninstallString").unwrap_or_default());
            if uninstall.trim().is_empty() { continue; }
            let publisher: String = sub.get_value("Publisher").unwrap_or_default();
            let version: String = sub.get_value("DisplayVersion").unwrap_or_default();
            let install_date: String = sub.get_value("InstallDate").unwrap_or_default();
            let install_location: String = sub.get_value("InstallLocation").unwrap_or_default();
            let display_icon: String = sub.get_value("DisplayIcon").unwrap_or_default();
            let est_kb: u64 = sub.get_value::<u32,_>("EstimatedSize").map(|v| v as u64).unwrap_or(0);
            let size_bytes = if est_kb > 0 { Some(est_kb * 1024) } else { None };
            out.push(InstalledApp {
                id: format!("{}\\{}\\{}", source, path, name),
                name: display_name,
                publisher,
                version,
                install_date,
                size_bytes,
                install_location,
                uninstall_string: uninstall,
                source: source.to_string(),
                display_icon,
                icon: None,
            });
        }
    }
    out.sort_by(|a,b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out.dedup_by(|a,b| a.name.eq_ignore_ascii_case(&b.name) && a.version == b.version && a.publisher == b.publisher);
    out
}

#[tauri::command]
pub async fn get_installed_apps() -> Result<Vec<InstalledApp>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| Ok(read_uninstall_apps()))
            .await
            .map_err(|e| crate::i18n::t(&format!("Uygulama listesi alınamadı: {}", e), &format!("Could not read the app list: {}", e)))?
    }
    #[cfg(not(windows))]
    {
        Ok(vec![])
    }
}

#[cfg(windows)]
fn split_command_line(input: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => { in_quotes = !in_quotes; }
            c if c.is_whitespace() && !in_quotes => {
                if !cur.is_empty() {
                    args.push(std::mem::take(&mut cur));
                }
            }
            _ => cur.push(c),
        }
    }
    if !cur.is_empty() { args.push(cur); }
    args
}

#[tauri::command]
pub async fn launch_uninstaller(uninstall_string: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        let cmdline = uninstall_string.trim().to_string();
        if cmdline.is_empty() { return Err(crate::i18n::t("Kaldırma komutu boş.", "The uninstall command is empty.").into()); }
        tauri::async_runtime::spawn_blocking(move || {
            // cmd.exe penceresi açmadan doğrudan kaldırıcıyı başlat (daha az "şüpheli" görünür, daha doğru).
            let parts = split_command_line(&cmdline);
            if parts.is_empty() { return Err(crate::i18n::t("Kaldırma komutu boş.", "The uninstall command is empty.").into()); }
            let program = &parts[0];
            let mut command = std::process::Command::new(program);
            if parts.len() > 1 {
                command.args(&parts[1..]);
            }
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000); // CREATE_NO_WINDOW (GUI kaldırıcıyı etkilemez)
            }
            command.spawn().map_err(|e| {
                // Bazı kayıt defteri komutları özel/göreli durumlar içerebilir; son çare olarak cmd /C ile dene ama pencereyi gizle.
                if let Ok(_) = {
                    use std::os::windows::process::CommandExt;
                    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                    std::process::Command::new("cmd")
                        .arg("/C")
                        .raw_arg(format!(" {}", cmdline))
                        .creation_flags(CREATE_NO_WINDOW)
                        .spawn()
                } {
                    return String::new();
                }
                crate::i18n::t(&format!("Kaldırıcı başlatılamadı: {}", e), &format!("The uninstaller could not be started: {}", e))
            }).map(|_| ()).or_else(|msg| if msg.is_empty() { Ok(()) } else { Err(msg) })
        }).await.map_err(|e| crate::i18n::t(&format!("Kaldırıcı başlatılamadı: {}", e), &format!("The uninstaller could not be started: {}", e)))?
    }
    #[cfg(not(windows))]
    {
        let _ = uninstall_string;
        Err(crate::i18n::t("Yalnızca Windows'ta desteklenir.", "Only supported on Windows.").into())
    }
}
#[tauri::command]
pub async fn get_icon_for_command(command: String, state: State<'_, AppState>) -> Result<Option<String>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let exe = match crate::startup_manager::resolve_exe_path(&command) {
            Some(p) => p,
            None => return Ok(None),
        };
        if let Some(icon) = crate::startup_manager::extract_icon_cached(&exe, &db) {
            return Ok(Some(icon));
        }
        // Bazı başlangıç öğelerinde asıl exe ikonsuz olabilir; aynı klasördeki .ico veya diğer exeleri dene
        if let Some(parent) = exe.parent() {
            if let Ok(rd) = std::fs::read_dir(parent) {
                let mut extras: Vec<std::path::PathBuf> = rd.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| {
                    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                    (ext == "ico" || ext == "exe") && p != &exe
                }).collect();
                extras.sort_by_key(|p| {
                    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                    let prio = if ext == "ico" { 0 } else { 1 };
                    let name = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
                    let bad = if name.contains("unins") || name.contains("uninstall") || name.contains("update") || name.contains("helper") { 1 } else { 0 };
                    (prio, bad, std::cmp::Reverse(std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)))
                });
                for p in extras.into_iter().take(6) {
                    if let Some(icon) = crate::startup_manager::extract_icon_cached(&p, &db) {
                        return Ok(Some(icon));
                    }
                }
            }
        }
        Ok(None)
    })
    .await
    .map_err(|e| crate::i18n::t(&format!("İkon alınamadı: {}", e), &format!("Could not load the icon: {}", e)))?
}

#[tauri::command]
pub async fn get_icon_for_installed_app(install_location: String, uninstall_string: String, display_icon: String, state: State<'_, AppState>) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let db = state.db.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let paths = resolve_icon_paths_for_app(&install_location, &display_icon, &uninstall_string);
            for p in paths {
                if let Some(icon) = crate::startup_manager::extract_icon_cached(&p, &db) {
                    return Ok(Some(icon));
                }
            }
            Ok(None)
        })
        .await
        .map_err(|e| crate::i18n::t(&format!("İkon alınamadı: {}", e), &format!("Could not load the icon: {}", e)))?
    }
    #[cfg(not(windows))]
    {
        let _ = (install_location, uninstall_string, display_icon, state);
        Ok(None)
    }
}

#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    let u = url.trim();
    if !(u.starts_with("https://") || u.starts_with("http://")) {
        return Err(crate::i18n::t("Yalnızca http/https bağlantıları açılabilir.", "Only http/https links can be opened.").into());
    }
    open::that(u).map_err(|e| crate::i18n::t(&format!("Bağlantı açılamadı: {}", e), &format!("The link could not be opened: {}", e)))
}

// ---------- Uygulama kaldırma artıkları ----------

// AppLeftover is defined in models.rs and re-exported/used; keep command-level struct out to avoid duplication.
use crate::models::AppLeftover;

fn normalize_token(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(|c| c.to_lowercase()).collect()
}

fn app_match_tokens(name: &str, publisher: &str) -> Vec<String> {
    let stop = [
        "app", "application", "software", "inc", "ltd", "llc", "corp", "corporation", "company", "co",
        "the", "for", "and", "with", "version", "update", "installer", "setup", "windows", "microsoft",
        "uygulama", "yazilim", "surum", "guncelleme", "kurulum",
    ];
    let mut out: Vec<String> = Vec::new();
    for src in [name, publisher] {
        for part in src.split(|c: char| !c.is_alphanumeric()) {
            let t = normalize_token(part);
            if t.len() < 3 { continue; }
            if stop.iter().any(|s| *s == t) { continue; }
            if !out.iter().any(|x| x == &t) { out.push(t); }
        }
    }
    // Fallback: adın tamamından anlamlı bir belirteç üret (kısa adlar için de)
    if out.is_empty() {
        let t = normalize_token(name);
        if t.len() >= 3 { out.push(t); }
    } else {
        let full = normalize_token(name);
        if full.len() >= 4 && !out.iter().any(|x| x == &full) && !stop.iter().any(|s| *s == full) {
            out.push(full);
        }
    }
    // En ayırt edici (daha uzun) belirteçleri öne al, ama çok kısa/gevşek tek belirteçle gürültüyü azalt
    out.sort_by(|a, b| b.len().cmp(&a.len()));
    out.truncate(8);
    out
}

fn path_is_critical(p: &std::path::Path) -> bool {
    crate::filesystem_safety::FilesystemSafety::is_critical_system_path(p)
}

fn dir_size(path: &std::path::Path) -> u64 {
    let mut total = 0u64;
    for entry in walkdir::WalkDir::new(path).follow_links(false).into_iter().filter_map(|e| e.ok()) {
        if entry.file_type().is_file() {
            if let Ok(m) = entry.metadata() { total = total.saturating_add(m.len()); }
        }
    }
    total
}

fn leftover_id(kind: &str, path: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(kind.as_bytes());
    h.update(b"|");
    h.update(path.to_lowercase().as_bytes());
    let out = h.finalize();
    out.iter().take(12).map(|b| format!("{:02x}", b)).collect::<String>()
}

fn push_fs_leftover(out: &mut Vec<AppLeftover>, path: std::path::PathBuf, reason: String) {
    let canon = path.canonicalize().unwrap_or(path.clone());
    let pstr = canon.to_string_lossy().to_string();
    if out.iter().any(|x| x.kind != "registry" && (x.path.eq_ignore_ascii_case(&pstr))) {
        return;
    }
    if !canon.exists() { return; }
    let is_dir = canon.is_dir();
    let size = if is_dir { dir_size(&canon) } else { std::fs::metadata(&canon).map(|m| m.len()).unwrap_or(0) };
    let kind = if is_dir { "folder" } else { "file" }.to_string();
    out.push(AppLeftover { id: leftover_id(&kind, &pstr), path: pstr, size, kind, reason });
}

fn scan_roots_for_leftovers(roots: &[std::path::PathBuf], tokens: &[String], out: &mut Vec<AppLeftover>, reason_prefix: &str, depth: usize) {
    for root in roots {
        if !root.exists() { continue; }
        let rd = match std::fs::read_dir(root) { Ok(r) => r, Err(_) => continue };
        for entry in rd.filter_map(|e| e.ok()) {
            let p = entry.path();
            if path_is_critical(&p) { continue; }
            let name = entry.file_name().to_string_lossy().to_string();
            let norm = normalize_token(&name);
            let matched = tokens.iter().any(|t| !t.is_empty() && norm.contains(t));
            if matched {
                let reason = format!("{}: {}", reason_prefix, name);
                push_fs_leftover(out, p.clone(), reason);
                continue;
            }
            // one level deeper for common vendor\app structures
            if depth > 0 && p.is_dir() {
                if let Ok(rd2) = std::fs::read_dir(&p) {
                    for e2 in rd2.filter_map(|e| e.ok()) {
                        let p2 = e2.path();
                        if path_is_critical(&p2) { continue; }
                        let n2 = e2.file_name().to_string_lossy().to_string();
                        let norm2 = normalize_token(&n2);
                        if tokens.iter().any(|t| !t.is_empty() && norm2.contains(t)) {
                            push_fs_leftover(out, p2, format!("{}: {}\\{}", reason_prefix, name, n2));
                        }
                    }
                }
            }
        }
    }
}

#[cfg(windows)]
fn scan_registry_leftovers(tokens: &[String], out: &mut Vec<AppLeftover>) {
    use winreg::enums::*;
    use winreg::RegKey;

    fn push_reg(out: &mut Vec<AppLeftover>, display: &str, reason: &str) {
        if out.iter().any(|x| x.kind == "registry" && x.path.eq_ignore_ascii_case(display)) { return; }
        out.push(AppLeftover { id: leftover_id("registry", display), path: display.to_string(), size: 0, kind: "registry".into(), reason: reason.to_string() });
    }

    fn scan_subkeys(root: &RegKey, root_label: &str, base: &str, tokens: &[String], out: &mut Vec<AppLeftover>, depth: usize) {
        let key = match root.open_subkey(base) { Ok(k) => k, Err(_) => return };
        for name in key.enum_keys().flatten().take(400) {
            let norm = normalize_token(&name);
            let full = format!("{}\\{}\\{}", root_label, base, name);
            if tokens.iter().any(|t| !t.is_empty() && norm.contains(t)) {
                // Uninstall kayıtlarını "kalıntı" olarak önermeyelim (uygulama hâlâ yüklü olabilir) - yalnızca Software dalları
                if !base.to_lowercase().contains("uninstall") {
                    push_reg(out, &full, &crate::i18n::t("Kayıt defteri kalıntısı", "Registry leftover"));
                }
                continue;
            }
            if depth > 0 {
                let subbase = format!("{}\\{}", base, name);
                if let Ok(sub) = root.open_subkey(&subbase) {
                    for n2 in sub.enum_keys().flatten().take(200) {
                        let norm2 = normalize_token(&n2);
                        if tokens.iter().any(|t| !t.is_empty() && norm2.contains(t)) {
                            let full2 = format!("{}\\{}\\{}", root_label, subbase, n2);
                            if !subbase.to_lowercase().contains("uninstall") {
                                push_reg(out, &full2, &crate::i18n::t("Kayıt defteri kalıntısı", "Registry leftover"));
                            }
                        }
                    }
                }
            }
        }
    }

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    scan_subkeys(&hkcu, "HKCU", "Software", tokens, out, 1);
    scan_subkeys(&hklm, "HKLM", "SOFTWARE", tokens, out, 1);
    scan_subkeys(&hklm, "HKLM", "SOFTWARE\\WOW6432Node", tokens, out, 1);
}

#[cfg(not(windows))]
fn scan_registry_leftovers(_tokens: &[String], _out: &mut Vec<AppLeftover>) {}

fn collect_leftovers(name: &str, publisher: &str, install_location: &str) -> Vec<AppLeftover> {
    let tokens = app_match_tokens(name, publisher);
    let mut out: Vec<AppLeftover> = Vec::new();
    if tokens.is_empty() { return out; }

    // 1) Install location itself (if specific app folder, not a broad root)
    let inst = install_location.trim();
    if !inst.is_empty() {
        let p = std::path::PathBuf::from(inst);
        if p.exists() && !path_is_critical(&p) {
            let lower = inst.to_lowercase();
            let dominated = lower == "c:\\" || lower == "c:/" || lower.ends_with(":\\program files") || lower.ends_with(":\\program files (x86)");
            if !dominated {
                push_fs_leftover(&mut out, p, crate::i18n::t("Kurulum klasörü", "Installation folder").to_string());
            }
        }
    }

    let local = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from);
    let roaming = std::env::var_os("APPDATA").map(std::path::PathBuf::from);
    let progdata = std::env::var_os("PROGRAMDATA").map(std::path::PathBuf::from);
    let userprofile = std::env::var_os("USERPROFILE").map(std::path::PathBuf::from);

    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    if let Some(ref r) = local { roots.push(r.clone()); if r.join("Programs").exists() { roots.push(r.join("Programs")); } }
    if let Some(ref r) = roaming { roots.push(r.clone()); }
    if let Some(ref r) = progdata { roots.push(r.clone()); }
    scan_roots_for_leftovers(&roots, &tokens, &mut out, &crate::i18n::t("Uygulama verisi kalıntısı", "App data leftover"), 1);

    // Belgeler ve kullanıcı klasörleri (daha hedefli, TR/EN ve OneDrive dahil)
    if let Some(ref up) = userprofile {
        let mut user_roots = vec![
            up.join("Documents"),
            up.join("Belgeler"),
            up.join("Saved Games"),
            up.join("Desktop"),
            up.join(crate::i18n::t("Masaüstü", "Desktop")),
            up.join("Masaustu"),
            up.join("OneDrive").join("Documents"),
            up.join("OneDrive").join("Belgeler"),
            up.join("Videos"),
            up.join("Videolar"),
            up.join("Pictures"),
            up.join("Resimler"),
            up.join("Music"),
            up.join(crate::i18n::t("Müzik", "Music")),
        ];
        user_roots.retain(|p| p.exists());
        user_roots.sort();
        user_roots.dedup();
        if !user_roots.is_empty() {
            scan_roots_for_leftovers(&user_roots, &tokens, &mut out, &crate::i18n::t("Kullanıcı klasörü kalıntısı", "User folder leftover"), 1);
        }
    }

    // Kayıt defteri (yalnızca Windows)
    scan_registry_leftovers(&tokens, &mut out);

    // Önce dosya/klasörleri boyuta göre, sonra kayıt defterini sırala
    out.sort_by(|a,b| {
        let ak = if a.kind == "registry" { 1 } else { 0 };
        let bk = if b.kind == "registry" { 1 } else { 0 };
        ak.cmp(&bk).then(b.size.cmp(&a.size)).then(a.path.cmp(&b.path))
    });
    out.truncate(80);
    out
}

#[tauri::command]
pub async fn find_app_leftovers(name: String, publisher: String, install_location: String) -> Result<Vec<AppLeftover>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(collect_leftovers(&name, &publisher, &install_location)))
        .await
        .map_err(|e| crate::i18n::t(&format!("Kalıntılar taranamadı: {}", e), &format!("Leftovers could not be scanned: {}", e)))?
}

#[derive(serde::Serialize)]
pub struct RemoveLeftoversResult {
    pub quarantined: usize,
    pub removed: usize,
    pub errors: Vec<String>,
}

#[cfg(windows)]
fn delete_registry_path(path: &str) -> Result<(), String> {
    use winreg::enums::*;
    use winreg::RegKey;
    let (hive, rest) = if let Some(r) = path.strip_prefix("HKCU\\") { (HKEY_CURRENT_USER, r) }
        else if let Some(r) = path.strip_prefix("HKEY_CURRENT_USER\\") { (HKEY_CURRENT_USER, r) }
        else if let Some(r) = path.strip_prefix("HKLM\\") { (HKEY_LOCAL_MACHINE, r) }
        else if let Some(r) = path.strip_prefix("HKEY_LOCAL_MACHINE\\") { (HKEY_LOCAL_MACHINE, r) }
        else { return Err(crate::i18n::t("Desteklenmeyen kayıt defteri kökü", "Unsupported registry root").into()); };
    let parts: Vec<&str> = rest.rsplitn(2, '\\').collect();
    if parts.len() != 2 { return Err(crate::i18n::t("Geçersiz kayıt defteri yolu", "Invalid registry path").into()); }
    let name = parts[0];
    let parent = parts[1];
    let root = RegKey::predef(hive);
    let pk = root.open_subkey_with_flags(parent, KEY_WRITE | KEY_READ).map_err(|e| crate::i18n::t(&format!("Kayıt anahtarı açılamadı: {}", e), &format!("Could not open the registry key: {}", e)))?;
    pk.delete_subkey_all(name).map_err(|e| crate::i18n::t(&format!("Kayıt anahtarı silinemedi: {}", e), &format!("Could not delete the registry key: {}", e)))
}

#[cfg(not(windows))]
fn delete_registry_path(_path: &str) -> Result<(), String> { Err(crate::i18n::t("Yalnızca Windows'ta desteklenir", "Only supported on Windows").into()) }

#[tauri::command]
pub async fn remove_app_leftovers(items: Vec<AppLeftover>, state: State<'_, AppState>) -> Result<RemoveLeftoversResult, String> {
    let quarantine = state.quarantine.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut quarantined = 0usize;
        let mut removed = 0usize;
        let mut errors: Vec<String> = Vec::new();

        // 1) Kayıt defteri kalıntıları: tek tek sil
        for it in items.iter().filter(|i| i.kind == "registry") {
            match delete_registry_path(&it.path) {
                Ok(_) => removed += 1,
                Err(e) => errors.push(format!("{}: {}", it.path, e)),
            }
        }

        // 2) Dosya/klasör kalıntıları: güvenli şekilde karantinaya taşı (geri alınabilir)
        let fs_paths: Vec<String> = items.iter().filter(|i| i.kind != "registry").map(|i| i.path.clone()).collect();
        if !fs_paths.is_empty() {
            let res = quarantine.quarantine_files(&fs_paths);
            quarantined += res.affected_count;
            errors.extend(res.errors);
        }

        Ok(RemoveLeftoversResult { quarantined, removed, errors })
    })
    .await
    .map_err(|e| crate::i18n::t(&format!("Kalıntılar temizlenemedi: {}", e), &format!("Leftovers could not be cleaned: {}", e)))?
}
