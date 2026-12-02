import { FileCategory, RiskLevel } from './types';
import type { Tone } from './components/ui';

/** Category colors: fixed mapping from the chart palette (tailwind `chart-*`). */
export const categoryColor: Record<FileCategory, string> = {
  Video: 'bg-chart-1',
  Archive: 'bg-chart-4',
  Image: 'bg-chart-2',
  Audio: 'bg-chart-5',
  Document: 'bg-chart-3',
  Executable: 'bg-chart-6',
  Code: 'bg-chart-6',
  System: 'bg-chart-6',
  Other: 'bg-chart-6',
};

/** Returns risk metadata with labels resolved via t(). */
export function getRiskMeta(t: (k: string) => string): Record<RiskLevel, { label: string; tone: Tone }> {
  return {
    Low: { label: t('risk.low'), tone: 'success' },
    Medium: { label: t('risk.medium'), tone: 'warning' },
    High: { label: t('risk.high'), tone: 'danger' },
    CriticalBlocked: { label: t('risk.blocked'), tone: 'neutral' },
  };
}
