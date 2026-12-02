import React from 'react';
import { FolderOpen, Archive, ShieldCheck, History, ArrowRight, HardDrive, RefreshCw, TrendingDown, TrendingUp, Clock } from 'lucide-react';
import { CleanupSummary, DriveInfo, QuarantineRecord, ScanHistoryRecord } from '../types';
import { formatBytes, formatDuration } from '../api';
import { DriveRow } from '../components/DriveRow';
import { NavTab } from '../components/Sidebar';
import { Banner, Button, Card, Dot, EmptyState, Page, PageHeader, Stat, table } from '../components/ui';
import { compareHistory, quarantineOldestPending } from '../insights';
import { loadPrefs } from '../store';
import { useI18n } from '../i18n';

interface OverviewPageProps {
  drives: DriveInfo[];
  scanHistory: ScanHistoryRecord[];
  cleanupSummary: CleanupSummary | null;
  quarantineRecords: QuarantineRecord[];
  onSelectDrive: (path: string) => void;
  onPickFolder: () => void;
  onNavigate: (tab: NavTab) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  isScanning: boolean;
}

export const OverviewPage: React.FC<OverviewPageProps> = ({
  drives,
  scanHistory,
  cleanupSummary,
  quarantineRecords,
  onSelectDrive,
  onPickFolder,
  onNavigate,
  onRefresh,
  isRefreshing,
  isScanning,
}) => {
  const { t } = useI18n();
  const activeQuarantine = quarantineRecords.filter((r) => r.status === 'Quarantined');
  const quarantineBytes = activeQuarantine.reduce((s, r) => s + r.size, 0);
  const reclaimable = cleanupSummary?.estimated_reclaimable_bytes ?? 0;
  const comparison = compareHistory(scanHistory);
  const quarantineAgeDays = quarantineOldestPending(quarantineRecords);
  const prefs = loadPrefs();
  const lastScanAt = scanHistory[0]?.scanned_at ? Date.parse(scanHistory[0].scanned_at.replace(' ', 'T')) : 0;
  const daysSinceScan = lastScanAt ? (Date.now() - lastScanAt) / 86400000 : Infinity;
  const needsScanReminder = prefs.scanReminderDays > 0 && daysSinceScan >= prefs.scanReminderDays;

  const riskRows = [
    { label: t('overview.risk.low'), hint: t('overview.risk.lowHint'), bytes: cleanupSummary?.low_risk_bytes ?? 0, tone: 'success' as const },
    { label: t('overview.risk.medium'), hint: t('overview.risk.mediumHint'), bytes: cleanupSummary?.medium_risk_bytes ?? 0, tone: 'warning' as const },
    { label: t('overview.risk.high'), hint: t('overview.risk.highHint'), bytes: cleanupSummary?.high_risk_bytes ?? 0, tone: 'danger' as const },
  ];

  const reminderText = Number.isFinite(daysSinceScan)
    ? t('overview.reminder.days').replace('{n}', String(Math.floor(daysSinceScan)))
    : t('overview.reminder.none');

  const trust = [t('overview.trust.1'), t('overview.trust.2'), t('overview.trust.3'), t('overview.trust.4')];

  return (
    <Page>
      <PageHeader
        title={t('overview.title')}
        description={t('overview.desc')}
        actions={
          <>
            <Button variant="ghost" icon={RefreshCw} onClick={onRefresh} loading={isRefreshing}>
              {t('common.refresh')}
            </Button>
            <Button icon={FolderOpen} onClick={onPickFolder} disabled={isScanning}>
              {t('overview.pickFolder')}
            </Button>
          </>
        }
      />

      {needsScanReminder && (
        <Banner tone="accent" icon={Clock} title={t('overview.reminder.title')}>
          {reminderText} {t('overview.reminder.hint')}
        </Banner>
      )}

      {quarantineAgeDays >= 14 && (
        <Banner tone="warning" icon={Clock} title={t('overview.quarantineWarning.title')}>
          {t('overview.quarantineWarning.desc').replace('{n}', String(Math.floor(quarantineAgeDays)))}
        </Banner>
      )}

      {comparison && (
        <Card title={t('overview.compare.title')} description={`${comparison.latest.root_path} · ${comparison.prev.scanned_at} → ${comparison.latest.scanned_at}`}>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
            <div>
              <p className="text-caption font-medium text-fg-faint">{t('overview.compare.sizeDiff')}</p>
              <p className={`mt-1 text-heading font-semibold tabular flex items-center gap-1.5 ${comparison.sizeDiff <= 0 ? 'text-success' : 'text-warning'}`}>
                {comparison.sizeDiff <= 0 ? <TrendingDown className="w-4 h-4" /> : <TrendingUp className="w-4 h-4" />}
                {comparison.sizeDiff > 0 ? '+' : ''}{formatBytes(Math.abs(comparison.sizeDiff))}
              </p>
            </div>
            <div>
              <p className="text-caption font-medium text-fg-faint">{t('overview.compare.fileDiff')}</p>
              <p className="mt-1 text-heading font-semibold text-fg tabular">{comparison.fileDiff > 0 ? '+' : ''}{comparison.fileDiff.toLocaleString('tr-TR')}</p>
            </div>
            <Stat label={t('overview.compare.previous')} value={formatBytes(comparison.prev.total_bytes)} hint={`${comparison.prev.total_files.toLocaleString('tr-TR')} ${t('overview.files')}`} />
            <Stat label={t('overview.compare.latest')} value={formatBytes(comparison.latest.total_bytes)} hint={`${comparison.latest.total_files.toLocaleString('tr-TR')} ${t('overview.files')}`} />
          </div>
          <div className="mt-3 pt-3 border-t border-line">
            <Button size="sm" variant="ghost" onClick={() => onNavigate('growth')}>
              {t('overview.compare.openGrowth')} <ArrowRight className="w-3.5 h-3.5" aria-hidden />
            </Button>
          </div>
        </Card>
      )}

      <Card title={t('overview.drives.title')} description={t('overview.drives.desc')} padded={false}>
        {drives.length > 0 ? (
          <ul className="divide-y divide-line">
            {drives.map((d) => (
              <DriveRow key={d.mount_point} drive={d} onScan={onSelectDrive} isScanning={isScanning} />
            ))}
          </ul>
        ) : (
          <EmptyState icon={HardDrive} title={t('overview.drives.empty.title')} description={t('overview.drives.empty.desc')} />
        )}
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-6 items-start">
        <Card
          title={t('overview.reclaim.title')}
          description={t('overview.reclaim.desc')}
          actions={
            <Button size="sm" variant="ghost" onClick={() => onNavigate('cleanup')}>
              {t('overview.reclaim.go')} <ArrowRight className="w-3.5 h-3.5" aria-hidden />
            </Button>
          }
        >
          <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
            <div className="min-w-[10rem] pr-2">
              <p className="text-caption font-medium text-fg-faint">{t('overview.reclaim.estimated')}</p>
              <p className="mt-1 text-[26px] leading-none font-semibold text-fg tabular">{formatBytes(reclaimable)}</p>
              <p className="mt-2 text-small text-fg-muted">{t('overview.reclaim.categories').replace('{n}', String(cleanupSummary?.total_candidates ?? 0))}</p>
            </div>
            <ul className="flex-1 min-w-[240px] divide-y divide-line/80">
              {riskRows.map((r) => (
                <li key={r.label} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                  <Dot tone={r.tone} />
                  <div className="flex-1 min-w-0">
                    <p className="text-small font-medium text-fg">{r.label}</p>
                    <p className="text-caption text-fg-faint truncate">{r.hint}</p>
                  </div>
                  <span className="text-small font-medium text-fg tabular">{formatBytes(r.bytes)}</span>
                </li>
              ))}
            </ul>
          </div>
        </Card>

        <Card
          title={t('overview.quarantine.title')}
          description={t('overview.quarantine.desc')}
          actions={
            <Button size="sm" variant="ghost" onClick={() => onNavigate('quarantine')}>
              {t('overview.quarantine.open')} <ArrowRight className="w-3.5 h-3.5" aria-hidden />
            </Button>
          }
        >
          <div className="grid grid-cols-2 gap-6">
            <Stat label={t('overview.quarantine.pending')} value={activeQuarantine.length.toLocaleString('tr-TR')} />
            <Stat label={t('overview.quarantine.size')} value={formatBytes(quarantineBytes)} />
          </div>
          <p className="mt-4 flex items-center gap-2 text-caption text-fg-muted leading-relaxed">
            <Archive className="w-3.5 h-3.5 text-fg-faint shrink-0" aria-hidden />
            {t('overview.quarantine.note')}
          </p>
        </Card>
      </div>

      <Card
        title={t('overview.history.title')}
        padded={false}
        actions={
          scanHistory.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => onNavigate('reports')}>
              {t('overview.history.all')} <ArrowRight className="w-3.5 h-3.5" aria-hidden />
            </Button>
          )
        }
      >
        {scanHistory.length > 0 ? (
          <table className={table.wrap}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>{t('overview.col.location')}</th>
                <th className={`${table.th} text-right`}>{t('overview.col.files')}</th>
                <th className={`${table.th} text-right`}>{t('overview.col.size')}</th>
                <th className={`${table.th} text-right`}>{t('overview.col.duration')}</th>
                <th className={`${table.th} text-right`}>{t('overview.col.date')}</th>
              </tr>
            </thead>
            <tbody>
              {scanHistory.slice(0, 5).map((h) => (
                <tr key={h.id} className={table.row}>
                  <td className={`${table.td} max-w-[360px]`}>
                    <span className="block font-mono text-caption text-fg truncate selectable" title={h.root_path}>
                      {h.root_path}
                    </span>
                  </td>
                  <td className={`${table.td} text-right tabular`}>{h.total_files.toLocaleString('tr-TR')}</td>
                  <td className={`${table.td} text-right tabular`}>{formatBytes(h.total_bytes)}</td>
                  <td className={`${table.td} text-right tabular text-fg-muted`}>{formatDuration(h.duration_ms)}</td>
                  <td className={`${table.td} text-right tabular text-fg-muted whitespace-nowrap`}>{h.scanned_at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState icon={History} title={t('overview.history.empty.title')} description={t('overview.history.empty.desc')} />
        )}
      </Card>

      <ul className="grid grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-2 text-caption text-fg-muted">
        {trust.map((label) => (
          <li key={label} className="flex items-center gap-2">
            <ShieldCheck className="w-3.5 h-3.5 text-success shrink-0" aria-hidden />
            {label}
          </li>
        ))}
      </ul>
    </Page>
  );
};
