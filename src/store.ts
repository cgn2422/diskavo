export interface ScanProfile { id: string; name: string; path: string; exclusions: string[]; }

const PROFILES_KEY = 'deepclean_profiles';
const PREFS_KEY = 'deepclean_prefs';

export function loadProfiles(): ScanProfile[] {
  try { return JSON.parse(localStorage.getItem(PROFILES_KEY) || '[]'); } catch { return []; }
}
export function saveProfiles(p: ScanProfile[]) { localStorage.setItem(PROFILES_KEY, JSON.stringify(p)); }

export interface Prefs {
  scanReminderDays: number;
  lastScanReminderAt?: number;
  /** Weekly auto-analysis (only while the app is open / in the tray). */
  autoWeeklyScan?: boolean;
  /** Last automatic analysis time (ms). */
  lastAutoScanAt?: number;
  /** Auto pilot: after the weekly analysis, low-risk candidates are quarantined with prior approval. */
  autoPilot?: boolean;
  /** Last location used by the automatic analysis. */
  lastScanPath?: string;
}
export function loadPrefs(): Prefs {
  try { return { scanReminderDays: 14, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; }
  catch { return { scanReminderDays: 14 }; }
}
export function savePrefs(p: Prefs) { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); }
