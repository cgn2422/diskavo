import React, { useState } from 'react';
import { FileText, Download, TriangleAlert, HardDrive, Copy, Sparkles, Archive, History, LucideIcon, Eye } from 'lucide-react';
import { ScanHistoryRecord } from '../types';
import { formatBytes, formatDuration, pickSavePath, exportReportCsv, exportReportJson, exportReportHtml, exportReportPdf } from '../api';
import { Banner, Button, Card, EmptyState, Page, PageHeader, table, cx } from '../components/ui';
import { useI18n } from '../i18n';

type ReportType = 'scan' | 'duplicates' | 'cleanup' | 'quarantine';

interface ReportsPageProps {
  scanHistory: ScanHistoryRecord[];
  onNotification: (msg: string, isError?: boolean) => void;
  /** Which reports have data ready (last result is still in memory) */
  available: Record<ReportType, boolean>;
}

export const ReportsPage: React.FC<ReportsPageProps> = ({ scanHistory, onNotification, available }) => {
  const { t, lang } = useI18n();
  const [type, setType] = useState<ReportType>('scan');
  const [exporting, setExporting] = useState<'csv' | 'json' | 'html' | 'pdf' | null>(null);
  const locale = lang === 'tr' ? 'tr-TR' : 'en-GB';

  const reportTypes: Array<{ id: ReportType; title: string; description: string; icon: LucideIcon }> = [
    { id: 'scan', title: t('reports.type.scan'), description: t('reports.type.scanDesc'), icon: HardDrive },
    { id: 'duplicates', title: t('reports.type.dup'), description: t('reports.type.dupDesc'), icon: Copy },
    { id: 'cleanup', title: t('reports.type.cleanup'), description: t('reports.type.cleanupDesc'), icon: Sparkles },
    { id: 'quarantine', title: t('reports.type.quarantine'), description: t('reports.type.quarantineDesc'), icon: Archive },
  ];

  const doExport = async (format: 'csv' | 'json' | 'html' | 'pdf') => {
    try {
      setExporting(format);
      const stamp = new Date().toISOString().slice(0, 10);
      const savePath = await pickSavePath(`deep_clean_${type}_${stamp}.${format}`, format);
      if (savePath) {
        const msg = format === 'csv'
          ? await exportReportCsv(type, savePath)
          : format === 'json'
            ? await exportReportJson(type, savePath)
            : format === 'pdf'
              ? await exportReportPdf(type, savePath)
              : await exportReportHtml(type, savePath);
        onNotification(msg, false);
      }
    } catch (e: any) {
      onNotification(t('reports.exportError').replace('{e}', String(e)), true);
    } finally {
      setExporting(null);
    }
  };

  const ready = available[type];

  return (
    <Page>
      <PageHeader title={t('reports.title')} description={t('reports.desc')} />

      <Card title={t('reports.type.title')}>
        <div role="radiogroup" aria-label={t('reports.type.title')} className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {reportTypes.map((r) => {
            const Icon = r.icon;
            const activeType = type === r.id;
            const ok = available[r.id];
            return (
              <button
                key={r.id}
                role="radio"
                aria-checked={activeType}
                onClick={() => setType(r.id)}
                className={cx(
                  'text-left p-4 rounded-md border transition-colors duration-150',
                  activeType ? 'border-accent bg-accent-soft/60 ring-1 ring-accent' : 'border-line hover:border-line-strong hover:bg-subtle/70'
                )}
              >
                <Icon className={cx('w-5 h-5', activeType ? 'text-accent' : 'text-fg-faint')} aria-hidden />
                <p className="mt-3 text-body font-medium text-fg">{r.title}</p>
                <p className="mt-0.5 text-caption text-fg-muted">{r.description}</p>
                <p className={cx('mt-2 text-caption', ok ? 'text-success' : 'text-fg-faint')}>{ok ? t('reports.dataReady') : t('reports.runFirst')}</p>
              </button>
            );
          })}
        </div>

        <div className="mt-4 rounded-md border border-line bg-subtle/50 px-4 py-3 text-small text-fg-muted">
          <p className="font-medium text-fg flex items-center gap-2"><Eye className="w-4 h-4 text-fg-faint" /> {t('reports.preview.title')}</p>
          {type === 'scan' && <p className="mt-1">{t('reports.preview.scan')} {ready ? t('reports.preview.ready') : t('reports.preview.scanNot')}</p>}
          {type === 'duplicates' && <p className="mt-1">{t('reports.preview.dup')} {ready ? t('reports.preview.ready') : t('reports.preview.dupNot')}</p>}
          {type === 'cleanup' && <p className="mt-1">{t('reports.preview.cleanup')} {ready ? t('reports.preview.ready') : t('reports.preview.cleanupNot')}</p>}
          {type === 'quarantine' && <p className="mt-1">{t('reports.preview.quarantine')}</p>}
          <p className="mt-1 text-caption text-fg-faint">{t('reports.preview.note')}</p>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button variant="primary" icon={Download} onClick={() => doExport('csv')} disabled={!ready || exporting !== null} loading={exporting === 'csv'}>
            {t('reports.export.csv')}
          </Button>
          <Button icon={FileText} onClick={() => doExport('json')} disabled={!ready || exporting !== null} loading={exporting === 'json'}>
            {t('reports.export.json')}
          </Button>
          <Button icon={FileText} onClick={() => doExport('html')} disabled={!ready || exporting !== null} loading={exporting === 'html'}>
            {t('reports.export.html')}
          </Button>
          <Button icon={FileText} onClick={() => doExport('pdf')} disabled={!ready || exporting !== null} loading={exporting === 'pdf'}>
            {t('reports.export.pdf')}
          </Button>
        </div>
      </Card>

      <Banner tone="warning" icon={TriangleAlert} title={t('reports.warning.title')}>
        {t('reports.warning.desc')}
      </Banner>

      {scanHistory.length > 1 && (
        <Card title={t('reports.trend.title')} description={t('reports.trend.desc')}>
          <div className="space-y-2">
            {scanHistory.slice(0, 8).map((h) => {
              const max = Math.max(...scanHistory.slice(0, 8).map((x) => x.total_bytes), 1);
              return (
                <div key={h.id} className="grid grid-cols-[160px_1fr_110px] items-center gap-3 text-small">
                  <span className="text-fg-muted truncate tabular" title={h.scanned_at}>{h.scanned_at}</span>
                  <div className="h-2 rounded-full bg-subtle overflow-hidden"><div className="h-full bg-accent/70 rounded-full" style={{ width: `${(h.total_bytes / max) * 100}%` }} /></div>
                  <span className="text-right tabular font-medium text-fg">{formatBytes(h.total_bytes)}</span>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <Card title={t('reports.history.title')} description={t('reports.history.desc')} padded={false}>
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
              {scanHistory.map((h) => (
                <tr key={h.id} className={table.row}>
                  <td className={`${table.td} max-w-[420px]`}>
                    <span className="block font-mono text-caption truncate selectable" title={h.root_path}>
                      {h.root_path}
                    </span>
                  </td>
                  <td className={`${table.td} text-right tabular`}>{h.total_files.toLocaleString(locale)}</td>
                  <td className={`${table.td} text-right tabular`}>{formatBytes(h.total_bytes)}</td>
                  <td className={`${table.td} text-right tabular text-fg-muted`}>{formatDuration(h.duration_ms)}</td>
                  <td className={`${table.td} text-right tabular text-fg-muted whitespace-nowrap`}>{h.scanned_at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState icon={History} title={t('reports.empty.title')} description={t('reports.empty.desc')} />
        )}
      </Card>
    </Page>
  );
};
