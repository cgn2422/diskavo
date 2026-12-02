import React, { useMemo, useState } from 'react';
import { ArrowRightLeft, HardDrive, Lightbulb, Copy } from 'lucide-react';
import { DriveInfo, ScanResult } from '../types';
import { formatBytes } from '../api';
import { Banner, Button, Card, EmptyState, Page, PageHeader, Select, Stat, UsageBar } from '../components/ui';
import { useI18n } from '../i18n';

export const StoragePlannerPage: React.FC<{ drives: DriveInfo[]; scan: ScanResult | null }> = ({ drives, scan }) => {
  const { t } = useI18n();
  const [target, setTarget] = useState('');
  const sorted = useMemo(() => [...drives].sort((a,b)=>(b.used_bytes/b.total_bytes)-(a.used_bytes/a.total_bytes)), [drives]);
  const emptiest = useMemo(() => [...drives].sort((a,b)=>(b.available_bytes-a.available_bytes))[0], [drives]);
  React.useEffect(() => { if (emptiest && !target) setTarget(emptiest.mount_point); }, [emptiest, target]);
  const sourceDrive = sorted[0];
  const suggestions = useMemo(() => {
    if (!scan) return [];
    const big = [...scan.top_folders].sort((a,b)=>b.size-a.size).slice(0,8);
    return big.map(f => ({ ...f, reason: /download|video|backup|yedek|iso|archive/i.test(f.path) ? t('planner.reasonCold') : t('planner.reasonBig') }));
  }, [scan, t]);
  const planText = suggestions.map(s => `- ${s.path} (${formatBytes(s.size)}) -> ${target || t('planner.pickTarget')}`).join('\n');
  return (
    <Page>
      <PageHeader title={t('planner.title')} description={t('planner.desc')} />
      {drives.length < 1 ? <Card><EmptyState icon={HardDrive} title={t('planner.noDrives')} /></Card> : (
        <>
          <Card title={t('planner.driveStatus')} padded={false}>
            <ul className="divide-y divide-line">
              {sorted.map(d => {
                const ratio = d.total_bytes?d.used_bytes/d.total_bytes:0;
                return <li key={d.mount_point} className="px-5 py-3"><div className="flex items-center justify-between gap-3"><div><p className="text-small font-medium">{d.name || d.mount_point} <span className="text-fg-faint">({d.mount_point})</span></p><p className="text-caption text-fg-muted">{t('planner.free').replace('{size}', formatBytes(d.available_bytes))} · {t('planner.used').replace('{n}', String(Math.round(ratio*100)))}</p></div><div className="w-48"><UsageBar value={ratio} /></div></div></li>;
              })}
            </ul>
          </Card>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card><Stat label={t('planner.fullest')} value={sourceDrive?`${Math.round((sourceDrive.used_bytes/sourceDrive.total_bytes)*100)}%`: '-'} hint={sourceDrive?.mount_point} /></Card>
            <Card><Stat label={t('planner.target')} value={emptiest?.mount_point || '-'} hint={emptiest?t('planner.free').replace('{size}', formatBytes(emptiest.available_bytes)):undefined} /></Card>
            <Card><Stat label={t('planner.candidates')} value={suggestions.length.toLocaleString('tr-TR')} hint={t('planner.bigFolders')} /></Card>
          </div>
          <Card title={t('planner.suggestions.title')} description={t('planner.suggestions.desc')} actions={<div className="flex items-center gap-2"><span className="text-caption text-fg-muted">{t('planner.targetLabel')}</span><Select value={target} onChange={e=>setTarget(e.target.value)} options={drives.map(d=>({value:d.mount_point,label:`${d.mount_point} (${formatBytes(d.available_bytes)})`}))} /></div>}>
            {!scan ? <p className="text-small text-fg-muted">{t('planner.runScan')}</p> : suggestions.length===0 ? <p className="text-small text-fg-muted">{t('planner.noSuggestions')}</p> : (
              <ul className="space-y-2">
                {suggestions.map(s => (
                  <li key={s.path} className="flex items-center gap-3 p-3 rounded-md border border-line">
                    <ArrowRightLeft className="w-4 h-4 text-accent shrink-0" />
                    <div className="flex-1 min-w-0"><p className="text-small font-medium truncate" title={s.path}>{s.path}</p><p className="text-caption text-fg-muted">{s.reason}</p></div>
                    <span className="text-small font-medium tabular">{formatBytes(s.size)}</span>
                    <span className="text-caption text-fg-faint">→ {target}</span>
                  </li>
                ))}
              </ul>
            )}
            {suggestions.length>0 && <Button size="sm" variant="ghost" icon={Copy} className="mt-3" onClick={()=>navigator.clipboard?.writeText(planText)}>{t('planner.copy')}</Button>}
          </Card>
          <Banner tone="warning" icon={Lightbulb} title={t('planner.note.title')}>{t('planner.note.desc')}</Banner>
        </>
      )}
    </Page>
  );
};
