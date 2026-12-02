import { formatBytes, formatDate } from './api';
import { FileInfo, FolderInfo, QuarantineRecord, ScanHistoryRecord } from './types';

/** Short id for the i18n key: `hint.<id>.title` / `hint.<id>.detail` (see the i18n dictionary). */
export interface PathHint {
  id: string;
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
}

const rules: Array<{ test: (p: string, name: string) => boolean; hint: PathHint }> = [
  { test: (p, n) => /\\node_modules(\\|$)/i.test(p) || n === 'node_modules', hint: { id: 'deps', tone: 'warning' } },
  { test: (p, n) => /\\.git(\\|$)/i.test(p) || n === '.git', hint: { id: 'git', tone: 'warning' } },
  { test: (p) => /\\AppData\\Local\\Temp/i.test(p), hint: { id: 'temp', tone: 'success' } },
  { test: (p) => /Windows\\SoftwareDistribution\\Download/i.test(p), hint: { id: 'wupdate', tone: 'neutral' } },
  { test: (p) => /\\Downloads(\\|$)/i.test(p), hint: { id: 'downloads', tone: 'warning' } },
  { test: (p) => /\\Cache|\\Code Cache|\\GPUCache|\\ShaderCache|\\D3DSCache/i.test(p), hint: { id: 'cache', tone: 'accent' } },
  { test: (p) => /\\CrashDumps/i.test(p), hint: { id: 'crash', tone: 'success' } },
  { test: (p) => /\\.vscode|\\AppData\\Roaming\\Code/i.test(p), hint: { id: 'editor', tone: 'neutral' } },
  { test: (p) => /\.(vhdx?|iso)$/i.test(p), hint: { id: 'image', tone: 'accent' } },
];

export function getPathHint(path: string, name?: string): PathHint | null {
  const n = name ?? path.split(/[\\/]/).pop() ?? '';
  for (const r of rules) if (r.test(path, n)) return r.hint;
  return null;
}

export function daysSince(timestampSec: number): number {
  if (!timestampSec) return 0;
  return (Date.now() / 1000 - timestampSec) / 86400;
}

export function formatAge(timestampSec: number, t?: (k: string) => string): string {
  const d = daysSince(timestampSec);
  const local = typeof localStorage !== 'undefined' && localStorage.getItem('deepclean_lang') === 'en' ? 'en' : 'tr';
  const trLocal = local === 'tr';
  if (!t) {
    // No t() given (test/legacy): pick from localStorage language
    if (d < 1) return trLocal ? 'bugün' : 'today';
    if (d < 30) return trLocal ? `${Math.floor(d)} gün önce` : `${Math.floor(d)} days ago`;
    if (d < 365) return trLocal ? `${Math.floor(d / 30)} ay önce` : `${Math.floor(d / 30)} months ago`;
    return trLocal ? `${Math.floor(d / 365)} yıl+ önce` : `${Math.floor(d / 365)}+ years ago`;
  }
  if (d < 1) return t('age.today');
  if (d < 30) return t('age.days').replace('{n}', String(Math.floor(d)));
  if (d < 365) return t('age.months').replace('{n}', String(Math.floor(d / 30)));
  return t('age.years').replace('{n}', String(Math.floor(d / 365)));
}

export function compareHistory(records: ScanHistoryRecord[]) {
  if (records.length < 2) return null;
  const [latest, prev] = records;
  const sizeDiff = latest.total_bytes - prev.total_bytes;
  const fileDiff = latest.total_files - prev.total_files;
  return { latest, prev, sizeDiff, fileDiff };
}

export function quarantineOldestPending(records: QuarantineRecord[]): number {
  const pending = records.filter((r) => r.status === 'Quarantined');
  if (pending.length === 0) return 0;
  // quarantined_at is "YYYY-MM-DD HH:MM:SS" local string
  const oldest = pending.reduce((min, r) => (r.quarantined_at < min.quarantined_at ? r : min), pending[0]);
  const t = Date.parse(oldest.quarantined_at.replace(' ', 'T'));
  if (!Number.isFinite(t)) return 0;
  return (Date.now() - t) / 86400000;
}

export type TimeFilter = 'all' | 'untouched365' | 'untouched180' | 'recent30' | 'recent7';

export function matchesTimeFilter(ts: number, filter: TimeFilter): boolean {
  if (filter === 'all') return true;
  const d = daysSince(ts);
  if (filter === 'untouched365') return d >= 365;
  if (filter === 'untouched180') return d >= 180;
  if (filter === 'recent30') return d <= 30;
  if (filter === 'recent7') return d <= 7;
  return true;
}

export function suggestKeepIndex(files: FileInfo[]): number {
  // Prefer to keep: not in Downloads/Temp-like paths, shorter path, newer modified. Return index to keep.
  const score = (f: FileInfo) => {
    let s = 0;
    const p = f.path.toLowerCase();
    if (/\\downloads\\/.test(p)) s -= 3;
    if (/\\temp\\|\\cache\\/.test(p)) s -= 2;
    if (/\\program files|\\windows\\/.test(p)) s += 2;
    s += Math.max(0, 3 - Math.floor(f.path.length / 60));
    s += f.modified_timestamp / 1e12; // tiny tie-breaker for newer
    return s;
  };
  let best = 0;
  for (let i = 1; i < files.length; i++) if (score(files[i]) > score(files[best])) best = i;
  return best;
}

export function estimateEta(progress: { scanned_files: number; percent: number } | null, startedAt: number | null, t?: (k: string) => string, tr: boolean = true): string | null {
  if (!progress || !startedAt) return null;
  const elapsed = (Date.now() - startedAt) / 1000;
  if (elapsed < 3) return null;
  if (progress.percent > 0 && progress.percent < 100) {
    const remaining = (elapsed / progress.percent) * (100 - progress.percent);
    if (!Number.isFinite(remaining)) return null;
    if (t) {
      if (remaining < 60) return t('eta.left').replace('{n}', String(Math.max(1, Math.round(remaining))));
      const m = Math.floor(remaining / 60);
      const s = Math.round(remaining % 60);
      return t('eta.leftMin').replace('{m}', String(m)).replace('{s}', String(s));
    }
    if (remaining < 60) return `~${Math.max(1, Math.round(remaining))} ${tr ? 'sn kaldı' : 's left'}`;
    const m = Math.floor(remaining / 60);
    const s = Math.round(remaining % 60);
    return `~${m} ${tr ? 'dk' : 'min'} ${s} ${tr ? 'sn kaldı' : 's left'}`;
  }
  const rate = progress.scanned_files / elapsed;
  if (rate > 10) return t ? t('eta.rate').replace('{n}', rate.toFixed(0)) : `${rate.toFixed(0)} ${tr ? 'dosya/sn' : 'files/s'}`;
  return null;
}

export { formatBytes, formatDate };
export type { FileInfo, FolderInfo, ScanHistoryRecord };
