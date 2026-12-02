import React from 'react';
import { Loader2 } from 'lucide-react';
import { ScanProgress } from '../types';
import { formatBytes } from '../api';
import { cx } from './ui';
import { useI18n } from '../i18n';

interface ScanProgressBarProps {
  progress: ScanProgress | null;
  /** Title text, e.g. "Disk scanning" */
  label: string;
  /** Estimated remaining time or rate, e.g. ETA */
  hint?: string | null;
  /** true: renders embedded inside another card (without its own frame). */
  embedded?: boolean;
}

/**
 * Tarama / yinelenen arama sırasında canlı ilerleme şeridi.
 * percent < 0 ise (toplam bilinmiyor) belirsiz animasyonlu çubuk gösterilir.
 */
export const ScanProgressBar: React.FC<ScanProgressBarProps> = ({ progress, label, hint, embedded = false }) => {
  const { t, lang } = useI18n();
  const locale = lang === 'tr' ? 'tr-TR' : 'en-GB';
  const percent = progress && progress.percent >= 0 ? Math.min(progress.percent, 100) : null;

  return (
    <div
      className={cx(embedded ? 'pt-4 mt-4 border-t border-line' : 'bg-surface border border-line rounded-lg p-4 shadow-raised', 'space-y-2.5')}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Loader2 className="w-4 h-4 text-accent animate-spin shrink-0" aria-hidden />
          <span className="text-small font-medium text-fg">{label}</span>
          {hint && <span className="text-caption text-fg-faint tabular">· {hint}</span>}
        </div>
        <span className="text-small text-fg-muted tabular shrink-0">
          {progress
            ? `${progress.scanned_files.toLocaleString(locale)} ${t('progress.files')} · ${formatBytes(progress.scanned_bytes)}`
            : t('progress.preparing')}
          {percent !== null && ` · ${t('scan.percent').replace('{n}', percent.toFixed(0))}`}
        </span>
      </div>

      <div
        className="h-1 w-full rounded-full bg-subtle overflow-hidden"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-label={label}
      >
        {percent !== null ? (
          <div className="h-full rounded-full bg-accent transition-[width] duration-300 ease-out" style={{ width: `${percent}%` }} />
        ) : (
          <div className="h-full w-1/3 rounded-full bg-accent animate-indeterminate" />
        )}
      </div>

      <p className="font-mono text-caption text-fg-faint truncate h-4" title={progress?.current_path}>
        {progress?.current_path || ' '}
      </p>
    </div>
  );
};
