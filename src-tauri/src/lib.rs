pub mod cleanup_policy;
pub mod commands;
pub mod converter;
pub mod i18n;
pub mod hud;
pub mod vault;
pub mod clipboard;
pub mod speedtest;
pub mod radial;
pub mod overlay;
pub mod organizer;
pub mod palette;
pub mod sysmon;
pub mod mixer;
pub mod icons;
pub mod appdirs;
pub mod media;
pub mod database;
pub mod duplicate_detector;
pub mod filesystem_safety;
pub mod models;
pub mod quarantine_manager;
pub mod report_engine;
pub mod scanner;
pub mod shell_integration;
pub mod similar_media;
pub mod windows_components;
pub mod lifecycle_manager;
#[cfg(windows)]
pub mod startup_manager;
#[cfg(windows)]
pub mod win_backup;

use std::sync::atomic::AtomicBool;
use std::sync::atomic::{AtomicBool as TrayFlag, Ordering as FlagOrdering};
use std::sync::{Arc, Mutex};
use database::DatabaseManager;
use quarantine_manager::QuarantineManager;
use commands::AppState;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};

/// Tray başarıyla kuruldu mu? Kurulamadıysa pencereyi kapatmak uygulamayı
/// gerçekten kapatır (kullanıcı görünmez bir süreçte mahsur kalmaz).
static TRAY_READY: TrayFlag = TrayFlag::new(false);

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Tepsi simgesi 32×32 RGBA olarak çizilir: mavi yuvarlatılmış kare içinde
/// beyaz disk halkası. Böylece PNG/ICO çözücü özelliğine ihtiyaç kalmaz.
fn tray_icon_image() -> tauri::image::Image<'static> {
    const S: f32 = 32.0;
    const R: f32 = 7.0;
    let mut rgba = vec![0u8; (S as usize) * (S as usize) * 4];

    for y in 0..S as usize {
        for x in 0..S as usize {
            let cx = x as f32 + 0.5;
            let cy = y as f32 + 0.5;
            let dx = (cx - S / 2.0).abs() - (S / 2.0 - R);
            let dy = (cy - S / 2.0).abs() - (S / 2.0 - R);
            let dist = dx.max(0.0).hypot(dy.max(0.0)) + dx.max(dy).min(0.0) - R;
            let i = (y * S as usize + x) * 4;
            if dist <= 0.0 {
                // Disk halkası: merkeze uzaklık 7–10 px arası beyaz.
                let ring = ((cx - 16.0).hypot(cy - 16.0) - 8.5).abs() <= 1.8;
                if ring {
                    rgba[i] = 255;
                    rgba[i + 1] = 255;
                    rgba[i + 2] = 255;
                } else {
                    rgba[i] = 26;
                    rgba[i + 1] = 115;
                    rgba[i + 2] = 232;
                }
                rgba[i + 3] = 255;
            }
        }
    }

    tauri::image::Image::new_owned(rgba, S as u32, S as u32)
}

/// Tepsi simgesi: göster / diski kontrol et / çıkış.
fn setup_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "tray-show", crate::i18n::l("Göster", "Show"), true, None::<&str>)?;
    let check = MenuItem::with_id(app, "tray-check", crate::i18n::l("Diski kontrol et", "Check disk"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", crate::i18n::l("Çıkış", "Quit"), true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &check, &quit])?;

    let builder = TrayIconBuilder::with_id("main-tray")
        .icon(tray_icon_image())
        .tooltip(crate::i18n::l("Diskavo — disk bekçisi", "Diskavo — disk watchdog"))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-show" => show_main_window(app),
            "tray-check" => {
                let _ = app.emit("tray-disk-check", ());
            }
            "tray-quit" => {
                TRAY_READY.store(false, FlagOrdering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    builder.build(app)?;
    TRAY_READY.store(true, FlagOrdering::SeqCst);
    Ok(())
}

/// Uygulama açık kaldığı sürece (tepside) disk doluluğunu izler: tepsi
/// ipucunu günceller ve eşik aşılırsa arayüze `disk-pressure` olayı yayar.
/// Hiçbir dosya bu iş parçacığında taşınmaz veya silinmez.
fn start_disk_watch(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        // Açılışta kısa bir gecikme: ilk pencere çizimi ve veritabanı hazır olsun.
        std::thread::sleep(std::time::Duration::from_secs(20));
        loop {
            let drives = crate::scanner::Scanner::get_drives();
            let worst = drives
                .iter()
                .filter(|d| d.total_bytes > 0)
                .max_by(|a, b| {
                    let pa = a.used_bytes as f64 / a.total_bytes as f64;
                    let pb = b.used_bytes as f64 / b.total_bytes as f64;
                    pa.partial_cmp(&pb).unwrap_or(std::cmp::Ordering::Equal)
                });

            if let Some(drive) = worst {
                let pct = ((drive.used_bytes as f64 / drive.total_bytes as f64) * 100.0).round() as u8;
                if let Some(tray) = app.tray_by_id("main-tray") {
                    let _ = tray.set_tooltip(Some(format!(
                        "Diskavo — {} %{} {full}",
                        drive.mount_point, pct,
                        full = crate::i18n::l("dolu", "full")
                    )));
                }
                if pct >= 85 {
                    let _ = app.emit("disk-pressure", drive.clone());
                }
            }

            std::thread::sleep(std::time::Duration::from_secs(15 * 60));
        }
    });
}

pub fn parse_admin_scan_arg(args: &[String]) -> Option<String> {
    args.iter()
        .position(|a| a == "--admin-scan")
        .and_then(|i| args.get(i + 1))
        .filter(|p| !p.trim().is_empty())
        .cloned()
}

pub fn is_elevated_relaunch(args: &[String]) -> bool {
    args.iter().any(|a| a == "--elevated")
}

/// Explorer sağ tık menüsünden gelen `--scan <yol>` isteği.
pub fn parse_scan_arg(args: &[String]) -> Option<String> {
    parse_flag_value(args, "--scan")
}

/// Sağ tık menüsünden gelen `--quarantine <yol>` isteği.
pub fn parse_quarantine_arg(args: &[String]) -> Option<String> {
    parse_flag_value(args, "--quarantine")
}

/// Sağ tık menüsünden gelen `--convert <yol>` isteği.
pub fn parse_convert_arg(args: &[String]) -> Option<String> {
    parse_flag_value(args, "--convert")
}

/// Explorer sağ tık menüsündeki "Diskavo · Hızlı Dönüştür" girdisinden gelen istek.
pub fn parse_radial_arg(args: &[String]) -> Option<String> {
    parse_flag_value(args, "--radial")
}

fn parse_flag_value(args: &[String], flag: &str) -> Option<String> {
    args.iter()
        .position(|a| a == flag)
        .and_then(|i| args.get(i + 1))
        .filter(|p| !p.trim().is_empty())
        .cloned()
}

pub fn run() {
    // Debug log to stderr (visible when console subsystem active in debug builds)
    eprintln!("[Diskavo] Starting application...");

    let args: Vec<String> = std::env::args().collect();
    let pending_admin_scan = parse_admin_scan_arg(&args);
    if let Some(scan_path) = parse_scan_arg(&args) {
        shell_integration::set_pending_scan(scan_path);
    }
    if let Some(path) = parse_quarantine_arg(&args) {
        shell_integration::set_pending_quarantine(path);
    }
    if let Some(path) = parse_convert_arg(&args) {
        shell_integration::set_pending_convert(path);
    }
    if let Some(path) = parse_radial_arg(&args) {
        crate::radial::set_pending_radial(path);
    }

    #[cfg(windows)]
    let elevated = win_backup::is_elevated();
    #[cfg(not(windows))]
    let elevated = false;

    #[cfg(windows)]
    let backup_privilege = if elevated {
        win_backup::enable_backup_privilege().is_ok()
    } else {
        false
    };
    #[cfg(not(windows))]
    let backup_privilege = false;

    // The old non-elevated process exits within 500 ms. The new process waits
    // before Tauri/WebView2 and SQLite start, otherwise the WebView2 user-data
    // folder and the debug port can clash between the two instances.
    if pending_admin_scan.is_some() || is_elevated_relaunch(&args) {
        std::thread::sleep(std::time::Duration::from_millis(1200));
    }

    let db_path = DatabaseManager::default_path();
    eprintln!("[Diskavo] Database path: {:?}", db_path);

    let db = match DatabaseManager::new(db_path) {
        Ok(db) => {
            eprintln!("[Diskavo] Database initialized successfully");
            Arc::new(db)
        }
        Err(e) => {
            eprintln!("[Diskavo] FATAL: Database init failed: {}", e);
            panic!("Veritabanı başlatılamadı: {}", e);
        }
    };

    let quarantine = Arc::new(QuarantineManager::new(db.clone(), None));
    eprintln!("[Diskavo] Quarantine manager initialized");

    let state = AppState {
        db,
        quarantine,
        cancel_flag: Arc::new(AtomicBool::new(false)),
        dup_cancel_flag: Arc::new(AtomicBool::new(false)),
        last_scan_result: Arc::new(Mutex::new(None)),
        last_duplicate_result: Arc::new(Mutex::new(None)),
        last_cleanup_summary: Arc::new(Mutex::new(None)),
        elevated,
        backup_privilege,
        backup_mode: elevated && backup_privilege,
        pending_admin_scan: Arc::new(Mutex::new(pending_admin_scan)),
    };

    eprintln!("[Diskavo] Building Tauri app...");

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // İkinci örnekten gelen komut satırı argümanlarını işle
            if let Some(p) = parse_scan_arg(&argv) { shell_integration::set_pending_scan(p); }
            if let Some(p) = parse_quarantine_arg(&argv) { shell_integration::set_pending_quarantine(p); }
            if let Some(p) = parse_convert_arg(&argv) { shell_integration::set_pending_convert(p); }
            if let Some(p) = parse_radial_arg(&argv) {
                crate::radial::show_radial_for(app, p);
            } else {
                show_main_window(app);
            }
            let _ = app.emit("second-instance", ());
        }))
        .manage(state)
        .setup(|app| {
            eprintln!("[Diskavo] Setup callback running...");
            // Load persisted language preference before building tray/windows (defaults to English on fresh install)
            crate::i18n::init();
            // Önceki oturumdan kalan Oyun Modu önceliklerini geri yükle (çökme kurtarma)
            std::thread::spawn(crate::sysmon::restore_on_startup);
            // --background ile açıldıysa (açılışta çalıştır) pencereyi gizle; tepsiye tıklayınca görünür.
            let background_launch = std::env::args().any(|a| a == "--background");
            match app.get_webview_window("main") {
                Some(window) => {
                    if background_launch {
                        eprintln!("[Diskavo] Background launch: main window stays hidden");
                        if let Err(e) = window.hide() {
                            eprintln!("[Diskavo] window.hide() FAILED: {}", e);
                        }
                    } else {
                    eprintln!("[Diskavo] Found main window, showing and focusing...");
                    match window.show() {
                        Ok(_) => eprintln!("[Diskavo] window.show() succeeded"),
                        Err(e) => eprintln!("[Diskavo] window.show() FAILED: {}", e),
                    }
                    match window.set_focus() {
                        Ok(_) => eprintln!("[Diskavo] window.set_focus() succeeded"),
                        Err(e) => eprintln!("[Diskavo] window.set_focus() FAILED: {}", e),
                    }
                    }
                }
                None => {
                    eprintln!("[Diskavo] WARNING: Could not find 'main' window!");
                }
            }

            if let Err(e) = setup_tray(app.handle()) {
                eprintln!("[Diskavo] Tray kurulamadı (pencere kapatınca uygulama kapanır): {}", e);
            }
            crate::hud::HudManager::emit_loop(app.handle().clone());
            crate::hud::HudManager::apply(&app.handle()).ok();
            crate::hud::spawn_fps_sampler();
            crate::clipboard::clipboard_init();
            crate::clipboard::clipboard_listener(app.handle().clone());
            crate::radial::start_radial_watcher(app.handle().clone());
            crate::overlay::start_overlay_hotkey(app.handle().clone());
            // Sağ tık entegrasyonu: ilk açılışta otomatik aç, sonraki
            // açılışlarda girdileri güncel tut (kullanıcı kapattıysa dokunma).
            #[cfg(windows)]
            shell_integration::migrate_legacy_autostart();
            shell_integration::auto_enable_explorer_integration();
            start_disk_watch(app.handle().clone());
            // Komut satırından gelen --radial isteği varsa imleçte aç.
            if let Some(file) = crate::radial::take_pending_radial() {
                crate::radial::show_radial_for(&app.handle(), file);
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Tray varsa kapatma düğmesi pencereyi gizler; süreç tepside
                // çalışmaya devam eder. Çıkış için tepsi menüsü kullanılır.
                if TRAY_READY.load(FlagOrdering::SeqCst) && window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_drives,
            commands::pick_folder,
            commands::pick_save_path,
            commands::start_scan,
            commands::cancel_scan,
            commands::find_duplicates,
            commands::find_empty_folders,
            commands::delete_empty_folders,
            crate::organizer::organizer_default_folders,
            crate::organizer::organizer_plan,
            crate::organizer::organizer_apply,
            crate::organizer::organizer_history,
            crate::organizer::organizer_undo,
            crate::organizer::organizer_describe,
            crate::palette::palette_apps,
            crate::palette::palette_launch_app,
            crate::palette::palette_search_files,
            crate::palette::palette_open_path,
            crate::palette::palette_reveal,
            crate::palette::palette_focus_window,
            crate::icons::app_icons,
            crate::palette::palette_system,
            crate::palette::palette_web_search,
            crate::palette::palette_open_main,
            crate::mixer::mixer_list,
            crate::mixer::mixer_set_volume,
            crate::mixer::mixer_set_mute,
            crate::sysmon::sys_snapshot,
            crate::sysmon::sys_close_group,
            crate::sysmon::sys_kill_group,
            crate::sysmon::sys_set_priority,
            crate::sysmon::sys_game_mode_status,
            crate::sysmon::sys_game_mode_enable,
            crate::sysmon::sys_game_mode_disable,
            crate::palette::palette_paste,
            commands::find_similar_images,
            commands::detect_app_libraries,
            commands::get_cleanup_recommendations,
            commands::quarantine_files,
            commands::clean_candidates,
            commands::restore_quarantine,
            commands::delete_quarantine_permanent,
            commands::get_quarantine_records,
            commands::verify_quarantine_integrity,
            commands::get_scan_history,
            commands::export_report_csv,
            commands::export_report_json,
            commands::export_report_html,
            commands::open_in_explorer,
            commands::open_file,
            commands::get_recycle_bin_info,
            commands::empty_recycle_bin,
            commands::is_elevated,
            commands::get_admin_scan_state,
            commands::relaunch_elevated_scan,
            commands::relaunch_elevated,
            commands::get_startup_overview,
            commands::set_startup_item_enabled,
            commands::get_maintenance_snapshot,
            commands::set_maintenance_policy,
            commands::get_growth_report,
            commands::get_lifecycle_operations,
            commands::lifecycle_archive,
            commands::lifecycle_move,
            commands::lifecycle_freeze,
            commands::lifecycle_undo,
            commands::get_installed_apps,
            commands::launch_uninstaller,
            commands::find_app_leftovers,
            commands::remove_app_leftovers,
            commands::get_icon_for_command,
            commands::get_icon_for_installed_app,
            commands::open_url,
            converter::pick_convert_input,
            converter::pick_convert_output,
            converter::convert_file,
            converter::convert_targets,
            converter::suggest_convert_output,
            converter::export_report_pdf,
            windows_components::analyze_windows_components,
            shell_integration::set_explorer_integration,
            shell_integration::explorer_integration_status,
            shell_integration::take_pending_scan,
            shell_integration::take_pending_quarantine,
            shell_integration::take_pending_convert,
            shell_integration::get_autostart,
            shell_integration::set_autostart,
            commands::set_language,
            commands::get_language,
            commands::presentmon_available,
            commands::install_presentmon,
            crate::hud::hud_get_config,
            crate::hud::hud_set_config,
            crate::hud::hud_list_monitors,
            crate::hud::hud_fps_needs_permission,
            crate::hud::grant_fps_permission,
            crate::vault::vault_status,
            crate::vault::vault_unlock,
            crate::vault::vault_lock,
            crate::vault::vault_list,
            crate::vault::vault_generate,
            crate::vault::vault_add,
            crate::vault::vault_update,
            crate::vault::vault_remove,
            crate::vault::vault_set_master,
            crate::vault::vault_export,
            crate::clipboard::cb_history,
            crate::clipboard::cb_copy,
            crate::clipboard::cb_remove,
            crate::clipboard::cb_toggle_pin,
            crate::clipboard::cb_clear,
            crate::clipboard::cb_count,
            crate::clipboard::cb_set_enabled,
            crate::clipboard::cb_enabled,
            crate::clipboard::cb_get_retention,
            crate::clipboard::cb_set_retention,
            crate::speedtest::run_speed_test,
            crate::speedtest::cancel_speed_test,
            crate::converter::convert_to_downloads,
            crate::radial::radial_close,
            crate::radial::radial_log,
            crate::overlay::overlay_toggle,
            crate::overlay::overlay_show,
            crate::overlay::overlay_hide,
            crate::overlay::overlay_list_apps,
            crate::overlay::overlay_end_task,
            crate::overlay::overlay_get_config,
            crate::overlay::overlay_set_config,
            crate::overlay::overlay_open_task_manager,
            crate::overlay::overlay_open_file_location,
            crate::media::media_get_state,
            crate::media::media_control,
            crate::media::media_seek,
            crate::media::media_set_volume,
            crate::media::media_set_mute,
            crate::media::media_toggle_mute,
        ])
        .run(tauri::generate_context!())
        .expect("Diskavo başlatılırken hata oluştu");
}
