import React, { useMemo } from 'react';
import { History, TrendingUp, TrendingDown, ArrowRight } from 'lucide-react';
import { ScanHistoryRecord } from '../types';
import { formatBytes } from '../api';
import { Button, Card, EmptyState, Page, PageHeader, Stat, table } from '../components/ui';
import type { NavTab } from '../components/Sidebar';
import { useI18n } from '../i18n';

export const TimeMachinePage: React.FC<{ history: ScanHistoryRecord[]; onNavigate?: (tab: NavTab) => void }> = ({ history, onNavigate }) => {
  const { t } = useI18n();
  const sorted = useMemo(() => [...history].sort((a,b)=>a.scanned_at.localeCompare(b.scanned_at)), [history]);
  const diffs = useMemo(() => sorted.slice(1).map((h, i) => ({ from: sorted[i], to: h, size: h.total_bytes - sorted[i].total_bytes, files: h.total_files - sorted[i].total_files })), [sorted]);
  const maxBytes = Math.max(...sorted.map(h=>h.total_bytes), 1);
  return (
    <Page>
      <PageHeader title={t('time.title')} description={t('time.desc')} />
      {sorted.length === 0 ? (
        <Card><EmptyState icon={History} title={t('time.empty.title')} description={t('time.empty.desc')} /></Card>
      ) : (
        <>
          <Card title={t('time.timeline.title')} description={t('time.timeline.desc')}>
            <div className="space-y-2">
              {sorted.map((h) => (
                <div key={h.id} className="grid grid-cols-[170px_1fr_120px_90px] items-center gap-3 text-small">
                  <span className="font-mono text-caption text-fg-muted tabular" title={h.scanned_at}>{h.scanned_at}</span>
                  <div className="h-3 rounded-full bg-subtle overflow-hidden"><div className="h-full bg-accent/70 rounded-full" style={{ width: `${(h.total_bytes/maxBytes)*100}%` }} /></div>
                  <span className="text-right font-medium tabular">{formatBytes(h.total_bytes)}</span>
                  <span className="text-right text-fg-muted tabular">{h.total_files.toLocaleString('tr-TR')} {t('time.files')}</span>
                </div>
              ))}
            </div>
          </Card>
          {diffs.length > 0 && (
            <Card title={t('time.diff.title')} description={t('time.diff.desc')} padded={false}>
              <table className={table.wrap}>
                <thead className={table.head}><tr><th className={table.th}>{t('time.col.period')}</th><th className={`${table.th} text-right`}>{t('time.col.size')}</th><th className={`${table.th} text-right`}>{t('time.col.files')}</th><th className={table.th}>{t('time.col.comment')}</th></tr></thead>
                <tbody>
                  {[...diffs].reverse().map((d, i) => (
                    <tr key={i} className={table.row}>
                      <td className={table.td}><span className="text-caption text-fg-muted">{d.from.scanned_at}</span> <ArrowRight className="inline w-3 h-3 mx-1"/> <span className="text-caption">{d.to.scanned_at}</span><div className="font-mono text-caption text-fg-faint truncate" title={d.to.root_path}>{d.to.root_path}</div></td>
                      <td className={`${table.td} text-right tabular font-medium ${d.size<=0?'text-success':'text-warning'}`}>{d.size<=0?<TrendingDown className="inline w-4 h-4 mr-1"/>:<TrendingUp className="inline w-4 h-4 mr-1"/>}{d.size>0?'+':''}{formatBytes(Math.abs(d.size))}</td>
                      <td className={`${table.td} text-right tabular`}>{d.files>0?'+':''}{d.files.toLocaleString('tr-TR')}</td>
                      <td className={`${table.td} text-fg-muted`}>{d.size>0?t('time.comment.grow'):d.size<0?t('time.comment.shrink'):t('time.comment.same')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card><Stat label={t('time.total')} value={sorted.length.toLocaleString('tr-TR')} /></Card>
            <Card><Stat label={t('time.latest')} value={formatBytes(sorted[sorted.length-1].total_bytes)} hint={sorted[sorted.length-1].scanned_at} /></Card>
            <Card><Stat label={t('time.first')} value={formatBytes(sorted[0].total_bytes)} hint={sorted[0].scanned_at} /></Card>
          </div>
          {onNavigate && (
            <div>
              <Button variant="ghost" icon={TrendingUp} onClick={() => onNavigate('growth')}>{t('time.openGrowth')}</Button>
            </div>
          )}
        </>
      )}
    </Page>
  );
};
