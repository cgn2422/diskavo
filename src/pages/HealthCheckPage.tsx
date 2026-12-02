import React, { useEffect, useState } from 'react';
import { HeartPulse, RefreshCw, ShieldCheck, Sparkles, ArrowRight, CheckCircle2, AlertTriangle } from 'lucide-react';
import { Card, Page, PageHeader, Button, Banner, Badge, EmptyState, cx } from '../components/ui';
import { getCleanupRecommendations, getMaintenanceSnapshot, formatBytes, cleanCandidates } from '../api';
import type { CleanupSummary, MaintenanceSnapshot } from '../types';
import type { NavTab } from '../components/Sidebar';
import { useI18n } from '../i18n';

export const HealthCheckPage: React.FC<{ onNavigate: (t: NavTab) => void, onToast: (m:string,e?:boolean)=>void }> = ({ onNavigate, onToast }) => {
  const { t } = useI18n();
  const [cleanup, setCleanup] = useState<CleanupSummary | null>(null);
  const [snap, setSnap] = useState<MaintenanceSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [selectedSafe, setSelectedSafe] = useState<string[]>([]);

  const run = async () => {
    setLoading(true);
    try {
      const [c, s] = await Promise.all([getCleanupRecommendations(), getMaintenanceSnapshot()]);
      setCleanup(c); setSnap(s);
      setSelectedSafe(c.candidates.filter(x => x.is_selected_by_default && x.risk_level === 'Low').map(x => x.id));
    } catch(e:any) { onToast(String(e), true); }
    finally { setLoading(false); }
  };
  useEffect(() => { run(); }, []);

  const safeBytes = cleanup ? cleanup.candidates.filter(c => selectedSafe.includes(c.id)).reduce((s,c)=>s+c.size,0) : 0;
  const issues = snap?.alerts.length || 0;

  const cleanSafe = async () => {
    if (selectedSafe.length === 0) { onToast(t('health.nothingSelected'), true); return; }
    if (!confirm(t('health.confirm').replace('{n}', String(selectedSafe.length)).replace('{size}', formatBytes(safeBytes)))) return;
    setRunning(true);
    try {
      const res = await cleanCandidates(selectedSafe);
      onToast(res.message || t('health.done'), !res.success);
      await run();
    } catch(e:any){ onToast(String(e), true); }
    finally { setRunning(false); }
  };

  return (
    <Page>
      <PageHeader title={t('health.title')} description={t('health.desc')} actions={<Button icon={RefreshCw} onClick={run} loading={loading}>{t('health.refresh')}</Button>} />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card title={t('health.safe.title')}><p className="text-2xl font-semibold text-fg">{formatBytes(cleanup?.low_risk_bytes || 0)}</p><p className="text-small text-fg-muted mt-1">{t('health.safe.desc')}</p></Card>
        <Card title={t('health.total.title')}><p className="text-2xl font-semibold text-fg">{formatBytes(cleanup?.estimated_reclaimable_bytes || 0)}</p><p className="text-small text-fg-muted mt-1">{t('health.total.desc').replace('{n}', String(cleanup?.total_candidates || 0))}</p></Card>
        <Card title={t('health.alerts.title')}><p className={cx('text-2xl font-semibold', issues>0?'text-warning':'text-success')}>{issues}</p><p className="text-small text-fg-muted mt-1">{issues>0?t('health.alerts.some'):t('health.alerts.none')}</p></Card>
      </div>

      <Card title={t('health.cleanup.title')} description={t('health.cleanup.desc')}>
        {!cleanup ? <EmptyState icon={HeartPulse} title={t('health.analyzing')} /> : cleanup.candidates.filter(c=>c.risk_level==='Low').length===0 ? <EmptyState icon={CheckCircle2} title={t('health.noLow.title')} description={t('health.noLow.desc')} /> : (
          <div className="space-y-3">
            {cleanup.candidates.filter(c=>c.risk_level==='Low').map(c => (
              <label key={c.id} className="flex items-start gap-3 border border-line rounded-md p-3 cursor-pointer hover:bg-subtle/40">
                <input type="checkbox" className="mt-1" checked={selectedSafe.includes(c.id)} onChange={e=> setSelectedSafe(s => e.target.checked ? [...s,c.id] : s.filter(x=>x!==c.id))} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2"><p className="font-medium text-fg">{c.name}</p><Badge tone="success">{t('health.lowRisk')}</Badge><span className="ml-auto text-small font-semibold tabular">{formatBytes(c.size)}</span></div>
                  <p className="text-small text-fg-muted mt-1">{c.description}</p>
                  <p className="text-caption text-fg-faint mt-1">{t('health.impact')}: {c.potential_impact}</p>
                </div>
              </label>
            ))}
            <div className="flex items-center gap-3 pt-1">
              <Button icon={Sparkles} onClick={cleanSafe} loading={running} disabled={selectedSafe.length===0}>{t('health.quarantineSelected')}</Button>
              <span className="text-small text-fg-muted">{t('health.selected').replace('{n}', String(selectedSafe.length)).replace('{size}', formatBytes(safeBytes))}</span>
              <Button variant="ghost" onClick={()=>onNavigate('cleanup')}>{t('health.detail')} <ArrowRight className="w-4 h-4"/></Button>
            </div>
          </div>
        )}
      </Card>

      {snap && snap.alerts.length>0 && (
        <Card title={t('health.maintenanceAlerts')} actions={<Button size="sm" variant="ghost" onClick={()=>onNavigate('maintenance')}>{t('health.center')} <ArrowRight className="w-4 h-4"/></Button>}>
          <div className="space-y-2">
            {snap.alerts.map(a => (
              <div key={a.id} className="flex items-start gap-2 text-small"><AlertTriangle className={cx('w-4 h-4 mt-0.5', a.severity==='critical'?'text-danger':'text-warning')} /><div><p className="font-medium text-fg">{a.title}</p><p className="text-fg-muted">{a.message}</p></div></div>
            ))}
          </div>
        </Card>
      )}

      <Banner tone="neutral" icon={ShieldCheck} title={t('health.principle.title')}>{t('health.principle.desc')}</Banner>
    </Page>
  );
};
