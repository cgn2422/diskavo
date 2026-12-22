import { invoke } from '@tauri-apps/api/core';
import type {
  OrganizePlan, OrganizeMoveRequest, OrganizeApplyResult, OrganizeUndoResult, OrganizeBatchSummary, OrganizeDefaultFolder, OrganizeFolderReport,
} from './types';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import {
  AdminScanState,
  CleanupSummary,
  DriveInfo,
  DuplicateResult,
  OperationResult,
  QuarantineRecord,
  QuarantineRequest,
  ScanHistoryRecord,
  ScanProgress,
  ScanResult,
  StartupOverview,
  EmptyFolderResult,
} from './types';

/** Event emitted by the backend during scan / duplicate search (commands::SCAN_PROGRESS_EVENT). */
const SCAN_PROGRESS_EVENT = 'scan-progress';

// Helper to detect if running inside Tauri window
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** Tell the backend which UI language to use for backend-generated strings. */
export async function setBackendLanguage(lang: 'tr' | 'en'): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke('set_language', { lang });
  } catch (e) {
    console.warn('set_language failed:', e);
  }
}

export async function getBackendLanguage(): Promise<'tr' | 'en' | null> {
  if (!isTauri()) return null;
  try {
    const code = await invoke<string | null>('get_language');
    return code === 'tr' || code === 'en' ? code : null;
  } catch {
    return null;
  }
}

/** Language for demo/browser-mode strings (same localStorage key as i18n). */
const demoLang = (): 'tr' | 'en' =>
  typeof localStorage !== 'undefined' && localStorage.getItem('deepclean_lang') === 'tr' ? 'tr' : 'en';
const de = (tr: string, en: string): string => (demoLang() === 'en' ? en : tr);

/** HUD (on-screen stats overlay) */
export interface HudConfig {
  enabled: boolean;
  corner: string;
  cpu: boolean;
  ram: boolean;
  disk: boolean;
  gpu: boolean;
  fps: boolean;
  opacity: number;
  monitor?: string | null;
}

export interface HudMonitorInfo {
  id: string;
  label: string;
  width: number;
  height: number;
  is_primary: boolean;
}

export async function hudGetConfig(): Promise<HudConfig> {
  if (!isTauri()) {
    return { enabled: true, corner: 'tr', cpu: true, ram: true, disk: true, gpu: true, fps: false, opacity: 80, monitor: null };
  }
  return await invoke<HudConfig>('hud_get_config');
}

export async function hudSetConfig(cfg: HudConfig): Promise<void> {
  if (!isTauri()) return;
  await invoke('hud_set_config', { ...cfg, monitor: cfg.monitor ?? null });
}

export async function hudListMonitors(): Promise<HudMonitorInfo[]> {
  if (!isTauri()) {
    return [{ id: 'primary', label: 'Display 1 — 1920×1080 (Primary)', width: 1920, height: 1080, is_primary: true }];
  }
  return await invoke<HudMonitorInfo[]>('hud_list_monitors');
}

/** Encrypted password vault */
export interface VaultEntry {
  id: string;
  title: string;
  username: string;
  password: string;
  url: string;
  notes: string;
}

export interface VaultStatus {
  unlocked: boolean;
  file_exists: boolean;
  has_master: boolean;
}

export async function vaultStatus(): Promise<VaultStatus> {
  return await invoke<VaultStatus>('vault_status');
}
export async function vaultUnlock(master?: string | null): Promise<VaultEntry[]> {
  return await invoke<VaultEntry[]>('vault_unlock', { master: master ?? null });
}
export async function vaultLock(): Promise<void> { await invoke('vault_lock'); }
export async function vaultList(): Promise<VaultEntry[]> { return await invoke<VaultEntry[]>('vault_list'); }
export async function vaultAdd(entry: VaultEntry): Promise<VaultEntry[]> { return await invoke<VaultEntry[]>('vault_add', { entry }); }
export async function vaultUpdate(entry: VaultEntry): Promise<VaultEntry[]> { return await invoke<VaultEntry[]>('vault_update', { entry }); }
export async function vaultRemove(id: string): Promise<VaultEntry[]> { return await invoke<VaultEntry[]>('vault_remove', { id }); }
export async function vaultGenerate(length?: number): Promise<string> { return await invoke<string>('vault_generate', { length: length ?? 20 }); }
export async function vaultSetMaster(newMaster: string | null, currentMaster: string | null): Promise<void> {
  await invoke('vault_set_master', { newMaster, currentMaster });
}
export async function vaultExport(path: string): Promise<void> { await invoke('vault_export', { path }); }

/** Clipboard history */
export interface ClipItem {
  id: number;
  kind: 'text' | 'files' | 'image';
  text: string;
  preview: string;
  image_bmp_b64?: string | null;
  image_thumb_png_b64?: string | null;
  pinned: boolean;
  copied_at: number;
}

export async function cbHistory(): Promise<ClipItem[]> { if (!isTauri()) return []; return await invoke<ClipItem[]>('cb_history'); }
export async function cbCopy(id: number): Promise<void> { await invoke('cb_copy', { id }); }
export async function cbRemove(id: number): Promise<void> { await invoke('cb_remove', { id }); }
export async function cbTogglePin(id: number): Promise<void> { await invoke('cb_toggle_pin', { id }); }
export async function cbClear(): Promise<void> { await invoke('cb_clear'); }
export async function cbSetEnabled(enabled: boolean): Promise<void> { await invoke('cb_set_enabled', { enabled }); }
export async function cbEnabled(): Promise<boolean> { if (!isTauri()) return true; return await invoke<boolean>('cb_enabled'); }
export async function cbGetRetention(): Promise<string> { if (!isTauri()) return '7d'; return await invoke<string>('cb_get_retention'); }
export async function cbSetRetention(retention: string): Promise<void> { await invoke('cb_set_retention', { retention }); }
export async function getAutostart(): Promise<boolean> { if (!isTauri()) return false; return await invoke<boolean>('get_autostart'); }
export async function setAutostart(enabled: boolean): Promise<boolean> { return await invoke<boolean>('set_autostart', { enabled }); }

/** Internet speed test via Cloudflare endpoints (live progress events). */
export interface SpeedTestResult {
  ping_ms: number;
  jitter_ms: number;
  download_mbps: number;
  upload_mbps: number;
  server: string;
  isp?: string | null;
  city?: string | null;
  country?: string | null;
  colo?: string | null;
}
export type SpeedPhase = 'ping' | 'download' | 'upload';
export interface SpeedProgress { phase: SpeedPhase; mbps: number; ping_ms: number | null; progress: number; }

/** Test sırasında akan canlı ölçümleri dinler; dönen işlev dinlemeyi bırakır. */
export async function onSpeedProgress(cb: (p: SpeedProgress) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return await listen<SpeedProgress>('speedtest-progress', (e) => cb(e.payload));
}

export async function runSpeedTest(): Promise<SpeedTestResult> {
  if (!isTauri()) {
    return { ping_ms: 24, jitter_ms: 3.1, download_mbps: 94.6, upload_mbps: 21.4, server: 'demo', isp: 'Demo ISP', city: 'İstanbul', country: 'TR', colo: 'IST' };
  }
  return await invoke<SpeedTestResult>('run_speed_test');
}
export async function cancelSpeedTest(): Promise<void> {
  if (!isTauri()) return;
  await invoke('cancel_speed_test');
}

/** Overlay panel */
export interface AppWindowInfo {
  pid: number;
  process_name: string;
  title: string;
  memory_bytes: number;
  hwnd: number;
  cpu_percent: number;
  exe_path: string;
  is_critical: boolean;
}

export interface OverlayConfig {
  side: 'left' | 'right';
  width: number;
  hotkey: string;
}

export async function overlayToggle(): Promise<boolean> {
  if (!isTauri()) return false;
  return await invoke<boolean>('overlay_toggle');
}
export async function overlayShow(): Promise<void> { if (isTauri()) await invoke('overlay_show'); }
export async function overlayHide(): Promise<void> { if (isTauri()) await invoke('overlay_hide'); }
export async function overlayListApps(): Promise<AppWindowInfo[]> {
  if (!isTauri()) {
    return [
      { pid: 1234, process_name: 'notepad.exe', title: 'Adsız - Not Defteri', memory_bytes: 12_000_000, hwnd: 1, cpu_percent: 0.4, exe_path: 'C:\\Windows\\System32\\notepad.exe', is_critical: false },
      { pid: 5678, process_name: 'chrome.exe', title: 'Google Chrome', memory_bytes: 450_000_000, hwnd: 2, cpu_percent: 3.2, exe_path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', is_critical: false },
    ];
  }
  return await invoke<AppWindowInfo[]>('overlay_list_apps');
}
export async function overlayEndTask(hwnd: number, pid: number, force?: boolean): Promise<string> {
  if (!isTauri()) return 'closed';
  return await invoke<string>('overlay_end_task', { hwnd, pid, force: force ?? false });
}
export async function overlayGetConfig(): Promise<OverlayConfig> {
  if (!isTauri()) return { side: 'left', width: 460, hotkey: 'Alt+Q' };
  return await invoke<OverlayConfig>('overlay_get_config');
}
export async function overlaySetConfig(cfg: OverlayConfig): Promise<OverlayConfig> {
  if (!isTauri()) return cfg;
  return await invoke<OverlayConfig>('overlay_set_config', { cfg });
}
export async function overlayOpenTaskManager(): Promise<void> { if (isTauri()) await invoke('overlay_open_task_manager'); }
export async function overlayOpenFileLocation(path: string): Promise<void> { if (isTauri()) await invoke('overlay_open_file_location', { path }); }

/** Media & volume (overlay) */
export interface MediaState {
  has_session: boolean;
  title: string;
  artist: string;
  source: string;
  status: string;
  can_play_pause: boolean;
  can_next: boolean;
  can_prev: boolean;
  thumbnail_base64: string | null;
  thumb_key: string;
  volume: number;
  muted: boolean;
  volume_available: boolean;
  position_ms: number;
  duration_ms: number;
  can_seek: boolean;
}

export async function mediaGetState(knownThumbKey?: string): Promise<MediaState> {
  if (!isTauri()) {
    return {
      has_session: false, title: '', artist: '', source: '', status: 'none',
      can_play_pause: false, can_next: false, can_prev: false, thumbnail_base64: null, thumb_key: '',
      volume: 60, muted: false, volume_available: true,
      position_ms: 0, duration_ms: 0, can_seek: false,
    };
  }
  return await invoke<MediaState>('media_get_state', { knownThumbKey: knownThumbKey || null });
}
export async function mediaControl(action: 'play_pause' | 'next' | 'prev' | 'play' | 'pause'): Promise<void> {
  if (isTauri()) await invoke('media_control', { action });
}
export async function mediaSeek(positionMs: number): Promise<void> {
  if (isTauri()) await invoke('media_seek', { positionMs: Math.max(0, Math.round(positionMs)) });
}
export async function mediaSetVolume(level: number): Promise<void> {
  if (isTauri()) await invoke('media_set_volume', { level: Math.round(level) });
}
export async function mediaSetMute(muted: boolean): Promise<void> {
  if (isTauri()) await invoke('media_set_mute', { muted });
}
export async function mediaToggleMute(): Promise<boolean> {
  if (!isTauri()) return false;
  return await invoke<boolean>('media_toggle_mute');
}

/** HUD support */
export async function presentmonAvailable(): Promise<boolean> {
  if (!isTauri()) return false;
  return await invoke<boolean>('presentmon_available');
}
export async function installPresentmon(): Promise<void> {
  await invoke('install_presentmon');
}
export async function hudFpsNeedsPermission(): Promise<boolean> {
  if (!isTauri()) return false;
  return await invoke<boolean>('hud_fps_needs_permission');
}
export async function grantFpsPermission(): Promise<void> {
  await invoke('grant_fps_permission');
}

export async function getDrives(): Promise<DriveInfo[]> {
  if (!isTauri()) {
    return [
      {
        name: de('Yerel Disk (C:)', 'Local Disk (C:)'),
        mount_point: 'C:\\',
        total_bytes: 512 * 1024 * 1024 * 1024,
        available_bytes: 142 * 1024 * 1024 * 1024,
        used_bytes: 370 * 1024 * 1024 * 1024,
        file_system: 'NTFS',
        is_removable: false,
      },
      {
        name: de('Veri Deposu (D:)', 'Data Drive (D:)'),
        mount_point: 'D:\\',
        total_bytes: 1024 * 1024 * 1024 * 1024,
        available_bytes: 460 * 1024 * 1024 * 1024,
        used_bytes: 564 * 1024 * 1024 * 1024,
        file_system: 'NTFS',
        is_removable: false,
      },
    ];
  }
  return await invoke<DriveInfo[]>('get_drives');
}

export async function pickFolder(): Promise<string | null> {
  if (!isTauri()) {
    return 'C:\\Users\\Kullanici\\Downloads';
  }
  return await invoke<string | null>('pick_folder');
}

export async function pickSavePath(defaultName: string, extension: string): Promise<string | null> {
  if (!isTauri()) {
    return `C:\\Users\\Kullanici\\Desktop\\${defaultName}`;
  }
  return await invoke<string | null>('pick_save_path', { defaultName, extension });
}

export async function startScan(path: string, exclusions: string[] = []): Promise<ScanResult> {
  if (!isTauri()) {
    // Mock simulation for browser testing
    await new Promise((r) => setTimeout(r, 600));
    return {
      root_path: path,
      total_files: 1420,
      total_bytes: 18450000000,
      duration_ms: 1250,
      top_files: [
        {
          path: `${path}\\Windows10_22H2_Turkish_x64.iso`,
          name: 'Windows10_22H2_Turkish_x64.iso',
          extension: 'iso',
          size: 5800000000,
          modified_timestamp: 1700000000,
          category: 'Archive',
          is_readonly: false,
        },
        {
          path: `${path}\\Proje_Yedek_2026.zip`,
          name: 'Proje_Yedek_2026.zip',
          extension: 'zip',
          size: 3200000000,
          modified_timestamp: 1705000000,
          category: 'Archive',
          is_readonly: false,
        },
      ],
      top_folders: [
        {
          path: `${path}\\Buyuk_Klasor`,
          name: 'Buyuk_Klasor',
          size: 9000000000,
          file_count: 50,
          dir_count: 4,
          modified_timestamp: 1705000000,
        },
      ],
      category_stats: [
        { category: 'Archive', count: 12, total_size: 11000000000 },
        { category: 'Video', count: 4, total_size: 4000000000 },
        { category: 'Document', count: 85, total_size: 200000000 },
      ],
      extension_stats: [
        { extension: '.iso', count: 2, total_size: 7800000000 },
        { extension: '.zip', count: 10, total_size: 3200000000 },
      ],
      errors: exclusions.length ? [de(`${exclusions.length} hariç tutma kuralı uygulandı (demo).`, `${exclusions.length} exclusion rule(s) applied (demo).`)] : [],
    };
  }
  return await invoke<ScanResult>('start_scan', { path, exclusions });
}

export async function findEmptyFolders(path: string): Promise<EmptyFolderResult> {
  if (!isTauri()) {
    await new Promise((r) => setTimeout(r, 300));
    return { root_path: path, folders: [`${path}\\${de('BosKlasor', 'EmptyFolder')}`], errors: [] };
  }
  return await invoke<EmptyFolderResult>('find_empty_folders', { path });
}

export async function deleteEmptyFolders(root: string, folders: string[]): Promise<OperationResult> {
  if (!isTauri()) {
    return { success: true, message: `${folders.length} empty folders deleted.`, affected_count: folders.length, freed_bytes: 0, errors: [] };
  }
  return await invoke<OperationResult>('delete_empty_folders', { root, folders });
}

export interface SimilarFile { path: string; size: number; modified: number; width: number; height: number; }
export interface SimilarGroup { files: SimilarFile[]; suggested_keep: string; reclaimable_bytes: number; }
export async function findSimilarImages(path: string): Promise<[SimilarGroup[], string[]]> {
  if (!isTauri()) return [[], []];
  return await invoke<[SimilarGroup[], string[]]>('find_similar_images', { path });
}

export interface AppLibrary { name: string; path: string; exists: boolean; category: string; note: string; }
export async function detectAppLibraries(): Promise<AppLibrary[]> {
  if (!isTauri()) { return [{ name: 'Steam', path: 'C:\\Program Files (x86)\\Steam', exists: true, category: de('Oyun', 'Game'), note: 'Demo' }]; }
  return await invoke<AppLibrary[]>('detect_app_libraries');
}

export async function cancelScan(): Promise<void> {
  if (!isTauri()) return;
  await invoke('cancel_scan');
}

export async function getAdminScanState(): Promise<AdminScanState> {
  if (!isTauri()) {
    return { elevated: false, backup_privilege: false, pending_path: null };
  }
  return await invoke<AdminScanState>('get_admin_scan_state');
}

export async function relaunchElevated(): Promise<void> {
  if (!isTauri()) return;
  await invoke('relaunch_elevated');
}

export async function relaunchElevatedScan(path: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('relaunch_elevated_scan', { path });
}

export async function findDuplicates(path: string, minSizeBytes?: number): Promise<DuplicateResult> {
  if (!isTauri()) {
    await new Promise((r) => setTimeout(r, 700));
    return {
      root_path: path,
      total_duplicate_groups: 1,
      total_duplicate_files: 2,
      total_wasted_bytes: 350000000,
      duration_ms: 820,
      groups: [
        {
          hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
          size: 350000000,
          wasted_bytes: 350000000,
          files: [
            {
              path: `${path}\\Kamera_Yedek_1.mp4`,
              name: 'Kamera_Yedek_1.mp4',
              extension: 'mp4',
              size: 350000000,
              modified_timestamp: 1690000000,
              category: 'Video',
              is_readonly: false,
            },
            {
              path: `${path}\\AltKlasor\\Kamera_Kopya.mp4`,
              name: 'Kamera_Kopya.mp4',
              extension: 'mp4',
              size: 350000000,
              modified_timestamp: 1695000000,
              category: 'Video',
              is_readonly: false,
            },
          ],
        },
      ],
    };
  }
  return await invoke<DuplicateResult>('find_duplicates', { path, minSizeBytes });
}

export async function getCleanupRecommendations(): Promise<CleanupSummary> {
  if (!isTauri()) {
    return {
      total_candidates: 3,
      estimated_reclaimable_bytes: 4850000000,
      low_risk_bytes: 1850000000,
      medium_risk_bytes: 3000000000,
      high_risk_bytes: 0,
      candidates: [
        {
          id: 'mock_temp',
          name: de('Kullanıcı Geçici Dosyaları (Temp)', 'User Temp Files'),
          path: 'C:\\Users\\Kullanici\\AppData\\Local\\Temp',
          size: 1850000000,
          risk_level: 'Low',
          category: de('Geçici Dosyalar', 'Temporary Files'),
          description: de('24 saatten eski 340 adet geçici dosya.', '340 temporary files older than 24 hours.'),
          potential_impact: de('Sıfır etki. Güvenli temizlik alanı.', 'Zero impact. Safe cleanup area.'),
          is_selected_by_default: true,
        },
        {
          id: 'mock_chrome',
          name: de('Google Chrome Web Önbelleği', 'Google Chrome Web Cache'),
          path: 'C:\\Users\\Kullanici\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache',
          size: 3000000000,
          risk_level: 'Medium',
          category: de('Tarayıcı Önbelleği', 'Browser Cache'),
          description: de('Ziyaret edilen web sayfaları önbelleği.', 'Cache of visited web pages.'),
          potential_impact: de('Şifreler korunur. Sayfalar ilk açılışta verileri tekrar indirir.', 'Passwords stay intact. Pages re-download data on first open.'),
          is_selected_by_default: false,
        },
      ],
    };
  }
  return await invoke<CleanupSummary>('get_cleanup_recommendations');
}

export async function quarantineFiles(items: QuarantineRequest[]): Promise<OperationResult> {
  if (!isTauri()) {
    return {
      success: true,
      message: de(`${items.length} dosya karantinaya taşındı (Demo modu).`, `${items.length} file(s) moved to quarantine (demo mode).`),
      affected_count: items.length,
      freed_bytes: 0,
      errors: [],
    };
  }
  return await invoke<OperationResult>('quarantine_files', { items });
}

/** Collects the files of the selected cleanup candidates and quarantines them. */
export async function cleanCandidates(candidateIds: string[]): Promise<OperationResult> {
  if (!isTauri()) {
    return {
      success: true,
      message: de(`${candidateIds.length} temizlik adayı karantinaya taşındı (Demo modu).`, `${candidateIds.length} cleanup candidate(s) moved to quarantine (demo mode).`),
      affected_count: candidateIds.length,
      freed_bytes: 0,
      errors: [],
    };
  }
  return await invoke<OperationResult>('clean_candidates', { candidateIds });
}

/** Listens to live scan progress; the returned function unsubscribes. */
export async function onScanProgress(handler: (p: ScanProgress) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return await listen<ScanProgress>(SCAN_PROGRESS_EVENT, (event) => handler(event.payload));
}

export async function restoreQuarantine(recordId: number): Promise<void> {
  if (!isTauri()) return;
  await invoke('restore_quarantine', { recordId });
}

/** Deletes permanently; returns the number of freed bytes. */
export async function deleteQuarantinePermanent(recordId: number): Promise<number> {
  if (!isTauri()) return 0;
  return await invoke<number>('delete_quarantine_permanent', { recordId });
}

export async function verifyQuarantineIntegrity(): Promise<string[]> {
  if (!isTauri()) return [de('Karantina kayıtları ile disk tutarlı görünüyor. (Demo)', 'Quarantine records are consistent with disk. (Demo)')];
  return await invoke<string[]>('verify_quarantine_integrity');
}

export async function getQuarantineRecords(): Promise<QuarantineRecord[]> {
  if (!isTauri()) {
    return [
      {
        id: 1,
        original_path: 'C:\\Users\\Kullanici\\Downloads\\eski_dosya.zip',
        quarantine_path: 'C:\\Users\\Kullanici\\AppData\\Local\\DiskavoData\\Quarantine\\20261113_eski_dosya.zip',
        size: 54000000,
        sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
        quarantined_at: '2026-11-13 14:20:10',
        status: 'Quarantined',
      },
    ];
  }
  return await invoke<QuarantineRecord[]>('get_quarantine_records');
}

export async function getScanHistory(): Promise<ScanHistoryRecord[]> {
  if (!isTauri()) {
    return [
      {
        id: 1,
        root_path: 'C:\\Users\\Kullanici\\Downloads',
        total_files: 850,
        total_bytes: 14200000000,
        duration_ms: 980,
        scanned_at: '2026-11-13 13:45:00',
      },
    ];
  }
  return await invoke<ScanHistoryRecord[]>('get_scan_history');
}

export async function exportReportCsv(reportType: string, savePath: string): Promise<string> {
  if (!isTauri()) {
    return de(`CSV kaydedildi: ${savePath}`, `CSV saved: ${savePath}`);
  }
  return await invoke<string>('export_report_csv', { reportType, savePath });
}

export async function exportReportJson(reportType: string, savePath: string): Promise<string> {
  if (!isTauri()) {
    return de(`JSON kaydedildi: ${savePath}`, `JSON saved: ${savePath}`);
  }
  return await invoke<string>('export_report_json', { reportType, savePath });
}

export async function exportReportHtml(reportType: string, savePath: string): Promise<string> {
  if (!isTauri()) {
    return de(`HTML kaydedildi: ${savePath}`, `HTML saved: ${savePath}`);
  }
  return await invoke<string>('export_report_html', { reportType, savePath });
}

// ---------- Quick Converter ----------

export interface ConvertOutcome {
  output_path: string;
  written_bytes: number;
  source_format: string;
  target_format: string;
  note: string;
}

export async function pickConvertInput(): Promise<string | null> {
  if (!isTauri()) return null;
  return await invoke<string | null>('pick_convert_input');
}

export async function pickConvertOutput(suggested: string, target: string): Promise<string | null> {
  if (!isTauri()) return null;
  return await invoke<string | null>('pick_convert_output', { suggested, target });
}

export async function convertTargets(inputPath: string): Promise<string[]> {
  if (!isTauri()) {
    const ext = (inputPath.split('.').pop() || '').toLowerCase();
    if (ext === 'pdf') return ['txt', 'docx', 'md', 'html'];
    if (['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'].includes(ext)) return ['pdf'];
    return ['txt', 'md', 'html', 'pdf', 'docx'];
  }
  return await invoke<string[]>('convert_targets', { inputPath });
}

export async function suggestConvertOutput(inputPath: string, target: string): Promise<string> {
  if (!isTauri()) {
    return inputPath.replace(/\.[^./\\]+$/, '') + '.' + target;
  }
  return await invoke<string>('suggest_convert_output', { inputPath, target });
}

export async function convertFile(inputPath: string, outputPath: string, target: string): Promise<ConvertOutcome> {
  if (!isTauri()) {
    throw new Error(de('Dönüştürme yalnızca masaüstü uygulamasında çalışır.', 'Conversion only works in the desktop app.'));
  }
  return await invoke<ConvertOutcome>('convert_file', { inputPath, outputPath, target });
}

export async function exportReportPdf(reportType: string, savePath: string): Promise<string> {
  if (!isTauri()) {
    return de(`PDF kaydedildi: ${savePath}`, `PDF saved: ${savePath}`);
  }
  return await invoke<string>('export_report_pdf', { reportType, savePath });
}

// ---------- Windows Component Store & Explorer integration ----------

export interface WindowsComponentsReport {
  elevated: boolean;
  component_store_bytes: number | null;
  reclaimable_bytes: number | null;
  backups_bytes: number | null;
  update_cache_bytes: number;
  delivery_cache_bytes: number;
  windows_old_bytes: number;
  raw_output: string;
  notes: string[];
}

export async function analyzeWindowsComponents(): Promise<WindowsComponentsReport> {
  if (!isTauri()) {
    return {
      elevated: false,
      component_store_bytes: null,
      reclaimable_bytes: null,
      backups_bytes: null,
      update_cache_bytes: 0,
      delivery_cache_bytes: 0,
      windows_old_bytes: 0,
      raw_output: '',
      notes: [de('Bu analiz yalnızca masaüstü uygulamasında çalışır.', 'This analysis only works in the desktop app.')],
    };
  }
  return await invoke<WindowsComponentsReport>('analyze_windows_components');
}

export async function setExplorerIntegration(enabled: boolean): Promise<boolean> {
  if (!isTauri()) return false;
  return await invoke<boolean>('set_explorer_integration', { enabled });
}

export async function explorerIntegrationStatus(): Promise<boolean> {
  if (!isTauri()) return false;
  return await invoke<boolean>('explorer_integration_status');
}

export async function takePendingScan(): Promise<string | null> {
  if (!isTauri()) return null;
  return await invoke<string | null>('take_pending_scan');
}

/** Quarantine request coming from the right-click menu. */
export async function takePendingQuarantine(): Promise<string | null> {
  if (!isTauri()) return null;
  return await invoke<string | null>('take_pending_quarantine');
}

/** Conversion request coming from the right-click menu. */
export async function takePendingConvert(): Promise<string | null> {
  if (!isTauri()) return null;
  return await invoke<string | null>('take_pending_convert');
}

export async function openInExplorer(filePath: string): Promise<void> {
  if (!isTauri()) {
    console.log('Open in Explorer:', filePath);
    return;
  }
  await invoke('open_in_explorer', { filePath });
}

export async function openFile(filePath: string): Promise<void> {
  if (!isTauri()) {
    console.log('Open file:', filePath);
    return;
  }
  await invoke('open_file', { filePath });
}

export interface RecycleBinInfo { size_bytes: number; item_count: number; supported: boolean; note: string; }
export async function getRecycleBinInfo(): Promise<RecycleBinInfo> {
  if (!isTauri()) return { size_bytes: 0, item_count: 0, supported: false, note: de('Demo modunda desteklenmez.', 'Not supported in demo mode.') };
  return await invoke<RecycleBinInfo>('get_recycle_bin_info');
}
export async function emptyRecycleBin(): Promise<string> {
  if (!isTauri()) return de('Geri Dönüşüm Kutusu boşaltıldı. (Demo)', 'Recycle Bin emptied. (Demo)');
  return await invoke<string>('empty_recycle_bin');
}

export async function getStartupOverview(): Promise<StartupOverview> {
  if (!isTauri()) {
    return {
      items: [
        {
          id: 'HKCU|Run|Spotify',
          name: 'Spotify',
          command: '"C:\\Users\\Kullanici\\AppData\\Roaming\\Spotify\\Spotify.exe" --autostart',
          publisher: 'Spotify AB',
          source_label: de('Kullanıcı Kaydı • Run', 'User registry • Run'),
          location: 'Run',
          is_enabled: true,
          is_protected: false,
          impact: 'High',
          impact_description:
            de('Arka planda belirgin kaynak tüketebilir; açılış süresini uzatabilir.', 'May consume significant background resources; can slow startup.'),
        },
        {
          id: 'HKCU|Run|OneDrive',
          name: 'OneDrive',
          command: '"C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe" /background',
          publisher: 'Microsoft Corporation',
          source_label: de('Kullanıcı Kaydı • Run', 'User registry • Run'),
          location: 'Run',
          is_enabled: true,
          is_protected: false,
          impact: 'High',
          impact_description:
            de('Sürekli senkronizasyon yapar; açılış süresini belirgin uzatabilir.', 'Syncs continuously; can noticeably slow startup.'),
        },
        {
          id: 'HKLM|Run|SecurityHealth',
          name: de('Windows Güvenliği', 'Windows Security'),
          command: 'C:\\Windows\\System32\\SecurityHealthSystray.exe',
          publisher: 'Microsoft Corporation',
          source_label: de('Sistem Kaydı • Run', 'System registry • Run'),
          location: 'Run',
          is_enabled: true,
          is_protected: true,
          impact: 'Low',
          impact_description: de('Korumalı sistem girdisi.', 'Protected system entry.'),
        },
      ],
      recent_changes: [],
      enabled_count: 3,
      disabled_count: 0,
      protected_count: 1,
    };
  }
  return await invoke<StartupOverview>('get_startup_overview');
}

export async function setStartupItemEnabled(
  itemKey: string,
  enabled: boolean
): Promise<OperationResult> {
  if (!isTauri()) {
    return {
      success: true,
      message: enabled
        ? de('Başlangıç öğesi etkinleştirildi (Demo modu).', 'Startup item enabled (demo mode).')
        : de('Başlangıç öğesi devre dışı bırakıldı (Demo modu).', 'Startup item disabled (demo mode).'),
      affected_count: 1,
      freed_bytes: 0,
      errors: [],
    };
  }
  return await invoke<OperationResult>('set_startup_item_enabled', {
    itemKey,
    enabled,
  });
}

// ---------- Growth Detective ----------

/** Compare folder-level changes between the latest two scans (needs at least two scans). */
export async function getGrowthReport(rootPath?: string): Promise<import('./types').GrowthReport> {
  if (!isTauri()) {
    const base = rootPath || 'C:\\Users\\Kullanici';
    const prev = { id: 1, root_path: base, total_files: 18400, total_bytes: 214000000000, duration_ms: 42000, scanned_at: '2026-11-03 10:12:00' };
    const latest = { id: 2, root_path: base, total_files: 19720, total_bytes: 231500000000, duration_ms: 46000, scanned_at: '2026-11-17 09:40:00' };
    return {
      root_path: base,
      previous: prev,
      latest,
      total_delta_bytes: latest.total_bytes - prev.total_bytes,
      grew_bytes: 24300000000,
      shrank_bytes: 6800000000,
      added_bytes: 2200000000,
      removed_bytes: 900000000,
      snapshot_folders: 6,
      entries: [
        { path: `${base}\\AppData\\Local\\Docker`, previous_bytes: 12000000000, current_bytes: 31000000000, delta_bytes: 19000000000, kind: 'grew' },
        { path: `${base}\\Videos\\Kayitlar`, previous_bytes: 4200000000, current_bytes: 9400000000, delta_bytes: 5200000000, kind: 'grew' },
        { path: `${base}\\Projects\\site\\node_modules`, previous_bytes: 1800000000, current_bytes: 2200000000, delta_bytes: 400000000, kind: 'grew' },
        { path: `${base}\\Downloads`, previous_bytes: 9600000000, current_bytes: 2800000000, delta_bytes: -6800000000, kind: 'shrank' },
        { path: `${base}\\AppData\\Local\\Temp`, previous_bytes: 0, current_bytes: 2200000000, delta_bytes: 2200000000, kind: 'new' },
        { path: `${base}\\Eski_Yedek`, previous_bytes: 900000000, current_bytes: 0, delta_bytes: -900000000, kind: 'removed' },
      ],
    };
  }
  return await invoke<import('./types').GrowthReport>('get_growth_report', { rootPath: rootPath ?? null });
}

/** Tray "Check disk" click. */
export async function onTrayDiskCheck(handler: () => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return await listen('tray-disk-check', () => handler());
}

/** Threshold-exceeded notification from the background disk monitor. */
export async function onDiskPressure(handler: (drive: DriveInfo) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return await listen<DriveInfo>('disk-pressure', (event) => handler(event.payload));
}

/** Second instance launched (e.g. via Explorer right-click verb) — argv already processed by Rust. */
export async function onSecondInstance(handler: () => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return await listen('second-instance', () => handler());
}

// Utility formatter for human-readable byte sizes
/** Formats bytes: 4.85 GB (EN) · 4,85 GB (TR) */
export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes < 1) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  const value = bytes / Math.pow(k, idx);
  const digits = idx === 0 ? 0 : value >= 100 ? 0 : Math.max(0, decimals);
  return `${value.toLocaleString(demoLang() === 'en' ? 'en-GB' : 'tr-TR', { maximumFractionDigits: digits })} ${sizes[idx]}`;
}

/** Formats durations: 850 ms · 2.4 s · 3 min 12 s / 2,4 sn · 3 dk 12 sn */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toLocaleString(demoLang() === 'en' ? 'en-GB' : 'tr-TR', { maximumFractionDigits: 1 })} ${demoLang() === 'en' ? 's' : 'sn'}`;
  const m = Math.floor(s / 60);
  return `${m} ${demoLang() === 'en' ? 'min' : 'dk'} ${Math.round(s % 60)} ${demoLang() === 'en' ? 's' : 'sn'}`;
}

export function formatDate(timestampSec: number): string {
  if (!timestampSec) return '-';
  const d = new Date(timestampSec * 1000);
  return d.toLocaleDateString(demoLang() === 'en' ? 'en-GB' : 'tr-TR', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// ---------- Maintenance & Lifecycle ----------

export async function getMaintenanceSnapshot(): Promise<import('./types').MaintenanceSnapshot> {
  if (!isTauri()) {
    return {
      policy: { monitor_enabled: true, disk_usage_warn_percent: 85, disk_usage_critical_percent: 92, min_growth_mb: 1024, quarantine_age_warn_days: 14, lightweight_check_interval_min: 60 },
      drives: [], reclaimable_bytes: 0, quarantine_pending_count: 0, quarantine_pending_bytes: 0, quarantine_oldest_days: null, alerts: [], checked_at: new Date().toISOString(),
    };
  }
  return await invoke('get_maintenance_snapshot');
}

export async function setMaintenancePolicy(policy: import('./types').MaintenancePolicy): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_maintenance_policy', { policy });
}

export async function getLifecycleOperations(): Promise<import('./types').LifecycleOperation[]> {
  if (!isTauri()) return [];
  return await invoke('get_lifecycle_operations');
}

export async function lifecycleArchive(sources: string[], destZip: string): Promise<import('./types').LifecycleResult> {
  if (!isTauri()) return { success: false, message: 'Tauri gerekli.', operation: null, errors: [] };
  return await invoke('lifecycle_archive', { sources, destZip });
}

export async function lifecycleMove(sources: string[], destDir: string): Promise<import('./types').LifecycleResult> {
  if (!isTauri()) return { success: false, message: 'Tauri gerekli.', operation: null, errors: [] };
  return await invoke('lifecycle_move', { sources, destDir });
}

export async function lifecycleFreeze(sources: string[]): Promise<import('./types').LifecycleResult> {
  if (!isTauri()) return { success: false, message: 'Tauri gerekli.', operation: null, errors: [] };
  return await invoke('lifecycle_freeze', { sources });
}

export async function lifecycleUndo(operationId: number): Promise<import('./types').LifecycleResult> {
  if (!isTauri()) return { success: false, message: 'Tauri gerekli.', operation: null, errors: [] };
  return await invoke('lifecycle_undo', { operationId });
}

export async function getInstalledApps(): Promise<import('./types').InstalledApp[]> {
  if (!isTauri()) return [];
  return await invoke('get_installed_apps');
}

export async function launchUninstaller(uninstallString: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('launch_uninstaller', { uninstallString });
}

export async function findAppLeftovers(name: string, publisher: string, installLocation: string): Promise<import('./types').AppLeftover[]> {
  if (!isTauri()) return [];
  return await invoke('find_app_leftovers', { name, publisher, installLocation });
}

export async function removeAppLeftovers(items: import('./types').AppLeftover[]): Promise<{ removed: number; quarantined: number; errors: string[] }> {
  if (!isTauri()) return { removed: 0, quarantined: 0, errors: [] };
  return await invoke('remove_app_leftovers', { items });
}

export async function getIconForCommand(command: string): Promise<string | null> {
  if (!isTauri()) return null;
  try { return await invoke<string | null>('get_icon_for_command', { command }); } catch { return null; }
}

export async function getIconForInstalledApp(installLocation: string, uninstallString: string, displayIcon: string = ''): Promise<string | null> {
  if (!isTauri()) return null;
  try { return await invoke<string | null>('get_icon_for_installed_app', { installLocation, uninstallString, displayIcon }); } catch { return null; }
}

export async function openUrl(url: string): Promise<void> {
  if (!isTauri()) { window.open(url, '_blank'); return; }
  await invoke('open_url', { url });
}


/** Akıllı Düzenleyici (tarayıcı/demoda boş sonuç döner) */
export async function organizerDefaultFolders(): Promise<OrganizeDefaultFolder[]> {
  if (!isTauri()) return [];
  return await invoke<OrganizeDefaultFolder[]>('organizer_default_folders');
}
export async function organizerPlan(root: string, splitByYear: boolean): Promise<OrganizePlan> {
  if (!isTauri()) return { root, scanned: 0, items: [], skipped: [], total_bytes: 0 };
  return await invoke<OrganizePlan>('organizer_plan', { root, splitByYear });
}
export async function organizerApply(root: string, moves: OrganizeMoveRequest[]): Promise<OrganizeApplyResult> {
  if (!isTauri()) return { batch_id: null, moved: 0, bytes: 0, skipped: [] };
  return await invoke<OrganizeApplyResult>('organizer_apply', { root, moves });
}
export async function organizerHistory(): Promise<OrganizeBatchSummary[]> {
  if (!isTauri()) return [];
  return await invoke<OrganizeBatchSummary[]>('organizer_history');
}
export async function organizerUndo(batchId: string): Promise<OrganizeUndoResult> {
  if (!isTauri()) return { restored: 0, skipped: [] };
  return await invoke<OrganizeUndoResult>('organizer_undo', { batchId });
}
export async function organizerDescribe(path: string): Promise<OrganizeFolderReport> {
  if (!isTauri()) throw new Error('Desktop only');
  return await invoke<OrganizeFolderReport>('organizer_describe', { path });
}


/** Komut Paleti */
export interface PaletteApp { name: string; id: string; }
export interface PaletteFileHit { name: string; path: string; is_dir: boolean; mtime: number; score: number; }
export interface PaletteFileSearch { hits: PaletteFileHit[]; ready: boolean; building: boolean; count: number; }

export async function paletteApps(force = false): Promise<PaletteApp[]> {
  if (!isTauri()) return [];
  return await invoke<PaletteApp[]>('palette_apps', { force });
}
export async function paletteLaunchApp(id: string): Promise<void> { await invoke('palette_launch_app', { id }); }
export async function paletteSearchFiles(query: string, limit = 30): Promise<PaletteFileSearch> {
  if (!isTauri()) return { hits: [], ready: true, building: false, count: 0 };
  return await invoke<PaletteFileSearch>('palette_search_files', { query, limit });
}
export async function paletteOpenPath(path: string): Promise<void> { await invoke('palette_open_path', { path }); }
export async function paletteReveal(path: string): Promise<void> { await invoke('palette_reveal', { path }); }
export async function paletteFocusWindow(hwnd: number): Promise<boolean> { return await invoke<boolean>('palette_focus_window', { hwnd }); }
export async function paletteSystem(action: string): Promise<void> { await invoke('palette_system', { action }); }
export async function paletteWebSearch(query: string): Promise<void> { await invoke('palette_web_search', { query }); }
export async function paletteOpenMain(tab?: string): Promise<void> { await invoke('palette_open_main', { tab: tab ?? null }); }
export async function onNavigateTab(handler: (tab: string) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return await listen<string>('navigate-tab', (event) => handler(event.payload));
}

export async function palettePaste(delayMs?: number): Promise<void> { await invoke('palette_paste', { delayMs: delayMs ?? null }); }

/** Alt+Q panelinin görünür/gizli olduğunu bildirir (WebView2 visibilityState'e güvenilmez). */
export async function onOverlayVisibility(handler: (visible: boolean) => void): Promise<UnlistenFn> {
  if (!isTauri()) return () => {};
  return await listen<boolean>('overlay-visibility', (event) => handler(!!event.payload));
}

// ---- Sistem Merkezi + Oyun Modu + Mikser (Alt+Q paneli)
export interface SysGroup {
  key: string; name: string; pids: number[]; count: number;
  cpu_percent: number; memory_bytes: number; disk_bytes: number;
  protected: boolean; throttled: boolean;
}
export interface SysDiagnosis { kind: 'cpu' | 'ram' | 'disk'; culprit: string | null; detail: string }
export interface SysSnapshot {
  cpu_percent: number; mem_used: number; mem_total: number; cpu_cores: number;
  groups: SysGroup[]; diagnosis: SysDiagnosis[]; game_mode: boolean;
}
export interface GameModeResult { enabled: boolean; throttled_apps: number; throttled_procs: number; power_plan_switched: boolean }
export interface MixerApp {
  key: string; name: string; pids: number[]; volume: number; muted: boolean; peak: number; active: boolean; system_sounds: boolean;
}
export async function sysSnapshot(): Promise<SysSnapshot> { return await invoke<SysSnapshot>('sys_snapshot'); }
export async function sysCloseGroup(key: string): Promise<number> { return await invoke<number>('sys_close_group', { key }); }
export async function sysKillGroup(key: string): Promise<number> { return await invoke<number>('sys_kill_group', { key }); }
export async function sysSetPriority(key: string, level: 'low' | 'normal'): Promise<number> { return await invoke<number>('sys_set_priority', { key, level }); }
export async function sysGameModeStatus(): Promise<boolean> { return await invoke<boolean>('sys_game_mode_status'); }
export async function sysGameModeEnable(keep: string[], power: boolean): Promise<GameModeResult> { return await invoke<GameModeResult>('sys_game_mode_enable', { keep, power }); }
export async function sysGameModeDisable(): Promise<number> { return await invoke<number>('sys_game_mode_disable'); }
export async function mixerList(): Promise<MixerApp[]> { return await invoke<MixerApp[]>('mixer_list'); }
export async function mixerSetVolume(key: string, volume: number): Promise<number> { return await invoke<number>('mixer_set_volume', { key, volume }); }
export async function mixerSetMute(key: string, muted: boolean): Promise<number> { return await invoke<number>('mixer_set_mute', { key, muted }); }

/** Uygulama simgeleri: exe yolu -> PNG data URL (çıkarılamayanlar yer almaz) */
export async function appIcons(paths: string[]): Promise<Record<string, string>> {
  if (!isTauri() || paths.length === 0) return {};
  try { return await invoke<Record<string, string>>('app_icons', { paths }); } catch { return {}; }
}
