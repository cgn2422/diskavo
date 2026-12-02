import React, { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, AlertTriangle, Info, Settings2, HardDrive } from 'lucide-react';
import { Card, Page, PageHeader, Button, Badge, Banner, EmptyState, cx } from '../components/ui';
import { getMaintenanceSnapshot, setMaintenancePolicy, formatBytes, analyzeWindowsComponents, WindowsComponentsReport } from '../api';
import type { MaintenanceSnapshot, MaintenancePolicy } from '../types';
import type { NavTab } from '../components/Sidebar';
import { useI18n } from '../i18n';

export const MaintenanceCenterPage: React.FC<{ onNavigate: (t: NavTab) => void }> = ({ onNavigate }) => {
  const { t } = useI18n();
  const [snap, setSnap] = useState<MaintenanceSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [win, setWin] = useState<WindowsComponentsReport | null>(null);
  const [winBusy, setWinBusy] = useState(false);
  const [winErr, setWinErr] = useState<string | null>(null);

  const runWinAnalysis = async () => {
    setWinBusy(true);
    setWinErr(null);
    try {
      setWin(await analyzeWindowsComponents());
    } catch (e: any) {
      setWinErr(String(e));
    } finally {
      setWinBusy(false);
    }
  };

  const load = async () => { setLoading(true); try { setSnap(await getMaintenanceSnapshot()); } finally { setLoading(false); } };
  useEffect(() => { load(); }, []);

  const policy = snap?.policy;
  const update = (patch: Partial<MaintenancePolicy>) => { if (!snap) return; setSnap({ ...snap, policy: { ...snap.policy, ...patch } }); };
  const save = async () => { if (!snap) return; setSaving(true); setMsg(null); try { await setMaintenancePolicy(snap.policy); setMsg(t('maint.saved')); await load(); } catch(e:any){ setMsg(String(e)); } finally { setSaving(false); } };

  const sev = (s: string) => s==='critical' ? 'danger' : s==='warning' ? 'warning' : 'neutral';
  const sevIcon = (s: string) => s==='critical' ? AlertTriangle : s==='warning' ? AlertTriangle : Info;

  return (
    <Page>
      <PageHeader title={t('maint.title')} description={t('maint.desc')} actions={<Button icon={RefreshCw} onClick={load} loading={loading}>{t('maint.refresh')}</Button>} />
      {msg && <Banner tone="neutral" icon={Info} title={t('maint.status')}>{msg}</Banner>}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card title={t('maint.reclaim.title')}><p className="text-2xl font-semibold text-fg">{formatBytes(snap?.reclaimable_bytes || 0)}</p><p className="text-small text-fg-muted mt-1">{t('maint.reclaim.desc')}</p></Card>
        <Card title={t('maint.quarantine.title')}><p className="text-2xl font-semibold text-fg">{t('maint.quarantine.files').replace('{n}', String(snap?.quarantine_pending_count || 0))}</p><p className="text-small text-fg-muted mt-1">{formatBytes(snap?.quarantine_pending_bytes || 0)} · {snap?.quarantine_oldest_days != null ? t('maint.quarantine.oldest').replace('{n}', String(snap.quarantine_oldest_days)) : '—'}</p></Card>
        <Card title={t('maint.last.title')}><p className="text-small text-fg">{snap?.checked_at || '—'}</p><p className="text-small text-fg-muted mt-1">{t('maint.last.desc')}</p></Card>
      </div>

      <Card title={t('maint.alerts.title')} description={t('maint.alerts.desc')}>
        {!snap || snap.alerts.length === 0 ? <EmptyState icon={ShieldCheck} title={t('maint.alerts.empty.title')} description={t('maint.alerts.empty.desc')} /> : (
          <div className="space-y-3">
            {snap.alerts.map((a) => {
              const Icon = sevIcon(a.severity);
              return (
                <div key={a.id} className="border border-line rounded-md p-3 flex items-start gap-3 bg-subtle/30">
                  <Icon className={cx('w-5 h-5 mt-0.5', a.severity==='critical'?'text-danger':a.severity==='warning'?'text-warning':'text-accent')} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2"><p className="font-medium text-fg">{a.title}</p><Badge tone={sev(a.severity) as any}>{a.severity}</Badge></div>
                    <p className="text-small text-fg-muted mt-1">{a.message}</p>
                    <div className="mt-2 flex gap-2">
                      {a.suggested_action==='cleanup' && <Button size="sm" onClick={()=>onNavigate('cleanup')}>{t('maint.action.cleanup')}</Button>}
                      {a.suggested_action==='quarantine' && <Button size="sm" variant="secondary" onClick={()=>onNavigate('quarantine')}>{t('maint.action.quarantine')}</Button>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card title={<span className="flex items-center gap-2"><Settings2 className="w-4 h-4 text-fg-faint"/>{t('maint.policy.title')}</span>} description={t('maint.policy.desc')}>
        {policy && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-small">
            <label className="flex items-center gap-2"><input type="checkbox" checked={policy.monitor_enabled} onChange={e=>update({monitor_enabled:e.target.checked})} /> {t('maint.policy.monitor')}</label>
            <div />
            <label className="flex flex-col gap-1"><span className="text-fg-muted">{t('maint.policy.warn')}</span><input type="number" min={50} max={99} className="input bg-canvas border border-line rounded px-2 py-1" value={policy.disk_usage_warn_percent} onChange={e=>update({disk_usage_warn_percent:Number(e.target.value)})} /></label>
            <label className="flex flex-col gap-1"><span className="text-fg-muted">{t('maint.policy.critical')}</span><input type="number" min={50} max={99} className="input bg-canvas border border-line rounded px-2 py-1" value={policy.disk_usage_critical_percent} onChange={e=>update({disk_usage_critical_percent:Number(e.target.value)})} /></label>
            <label className="flex flex-col gap-1"><span className="text-fg-muted">{t('maint.policy.growth')}</span><input type="number" min={0} className="input bg-canvas border border-line rounded px-2 py-1" value={policy.min_growth_mb} onChange={e=>update({min_growth_mb:Number(e.target.value)})} /></label>
            <label className="flex flex-col gap-1"><span className="text-fg-muted">{t('maint.policy.age')}</span><input type="number" min={1} className="input bg-canvas border border-line rounded px-2 py-1" value={policy.quarantine_age_warn_days} onChange={e=>update({quarantine_age_warn_days:Number(e.target.value)})} /></label>
            <div className="md:col-span-2 flex gap-2 pt-1"><Button onClick={save} loading={saving}>{t('maint.policy.save')}</Button><span className="text-caption text-fg-faint self-center">{t('maint.policy.note')}</span></div>
          </div>
        )}
      </Card>

      <Card title={<span className="flex items-center gap-2"><HardDrive className="w-4 h-4 text-fg-faint"/>{t('maint.wincomp.title')}</span>} description={t('maint.wincomp.desc')} actions={<Button size="sm" icon={RefreshCw} onClick={runWinAnalysis} loading={winBusy}>{t('maint.wincomp.run')}</Button>}>
        {winErr && <p className="text-small text-danger">{winErr}</p>}
        {!win ? (
          <p className="text-small text-fg-muted">{t('maint.wincomp.idle')}</p>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-small">
              <div><p className="text-caption text-fg-faint">{t('maint.wincomp.store')}</p><p className="font-medium text-fg">{win.component_store_bytes != null ? formatBytes(win.component_store_bytes) : '—'}</p></div>
              <div><p className="text-caption text-fg-faint">{t('maint.wincomp.reclaimable')}</p><p className="font-medium text-fg">{win.reclaimable_bytes != null ? formatBytes(win.reclaimable_bytes) : '—'}</p></div>
              <div><p className="text-caption text-fg-faint">{t('maint.wincomp.backups')}</p><p className="font-medium text-fg">{win.backups_bytes != null ? formatBytes(win.backups_bytes) : '—'}</p></div>
              <div><p className="text-caption text-fg-faint">{t('maint.wincomp.updateCache')}</p><p className="font-medium text-fg">{formatBytes(win.update_cache_bytes)}</p></div>
              <div><p className="text-caption text-fg-faint">{t('maint.wincomp.delivery')}</p><p className="font-medium text-fg">{formatBytes(win.delivery_cache_bytes)}</p></div>
              <div><p className="text-caption text-fg-faint">{t('maint.wincomp.windowsOld')}</p><p className="font-medium text-fg">{formatBytes(win.windows_old_bytes)}</p></div>
            </div>
            {!win.elevated && <p className="text-caption text-warning">{t('maint.wincomp.needAdmin')}</p>}
            <ul className="text-caption text-fg-faint space-y-1">{win.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            {win.raw_output && (
              <details className="text-caption text-fg-muted">
                <summary className="cursor-pointer">{t('maint.wincomp.raw')}</summary>
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap font-mono text-[11px]">{win.raw_output}</pre>
              </details>
            )}
          </div>
        )}
      </Card>

      {snap && snap.drives.length>0 && (
        <Card title={<span className="flex items-center gap-2"><HardDrive className="w-4 h-4 text-fg-faint"/>{t('maint.drives.title')}</span>}>
          <div className="space-y-2">
            {snap.drives.map(d => { const pct = d.total_bytes? Math.round(d.used_bytes/d.total_bytes*100):0; return (
              <div key={d.mount_point} className="flex items-center gap-3 text-small"><span className="w-28 text-fg-muted truncate" title={d.mount_point}>{d.mount_point}</span><div className="flex-1 h-2 bg-line/40 rounded-full overflow-hidden"><div className={cx('h-full rounded-full', pct>=92?'bg-danger':pct>=85?'bg-warning':'bg-accent')} style={{width:`${pct}%`}} /></div><span className="w-40 text-right tabular text-fg-muted">{t('maint.drives.meta').replace('{n}', String(pct)).replace('{size}', formatBytes(d.available_bytes))}</span></div>
            ); })}
          </div>
        </Card>
      )}
    </Page>
  );
};
