import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Lock, ShieldAlert, Power, History, Search } from 'lucide-react';
import { StartupItem, StartupOverview } from '../types';
import { Badge, Banner, Button, Card, EmptyState, Page, PageHeader, Segmented, Switch, Tone, table, cx } from '../components/ui';
import { getIconForCommand } from '../api';
import { useI18n } from '../i18n';

interface StartupPageProps {
  overview: StartupOverview | null;
  onRefresh: () => void;
  onToggle: (item: StartupItem, enabled: boolean) => void;
  isProcessing: boolean;
  isElevated: boolean;
  isAdminLaunching: boolean;
  onRequestAdmin: () => void;
}

function needsAdmin(itemId: string): boolean {
  return itemId.startsWith('HKLM') || itemId.startsWith('FMACHINE|');
}

type Filter = 'all' | 'enabled' | 'disabled';
type ImpactFilter = 'all' | StartupItem['impact'];

export const StartupPage: React.FC<StartupPageProps> = ({ overview, onRefresh, onToggle, isProcessing, isElevated, isAdminLaunching, onRequestAdmin }) => {
  const { t } = useI18n();
  const [filter, setFilter] = useState<Filter>('all');
  const [impactFilter, setImpactFilter] = useState<ImpactFilter>('all');
  const [q, setQ] = useState('');
  const [iconMap, setIconMap] = useState<Record<string, string | null>>({});
  const iconFetched = useRef<Set<string>>(new Set());
  const rawItems = overview?.items ?? [];
  const items = useMemo(() => rawItems.map((i) => (iconMap[i.id] ? { ...i, icon: iconMap[i.id] } : i)), [rawItems, iconMap]);
  const hasAdminItems = items.some((i) => !i.is_protected && needsAdmin(i.id));

  useEffect(() => {
    let cancelled = false;
    const queue = rawItems.filter((i) => !iconFetched.current.has(i.id) && !i.icon).map((i) => ({ id: i.id, command: i.command }));
    if (queue.length === 0) return;
    queue.forEach((q) => iconFetched.current.add(q.id));
    const run = async () => {
      const concurrency = 2;
      let idx = 0;
      const worker = async () => {
        while (idx < queue.length && !cancelled) {
          const cur = queue[idx++];
          try {
            const icon = await getIconForCommand(cur.command);
            if (!cancelled && icon) setIconMap((m) => (m[cur.id] ? m : { ...m, [cur.id]: icon }));
          } catch { /* ignore */ }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
    };
    void run();
    return () => { cancelled = true; };
  }, [rawItems]);

  const impactMeta: Record<StartupItem['impact'], { label: string; tone: Tone }> = {
    High: { label: t('startup.impact.high'), tone: 'warning' },
    Medium: { label: t('startup.impact.medium'), tone: 'neutral' },
    Low: { label: t('startup.impact.low'), tone: 'neutral' },
  };

  const visible = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items.filter((i) => {
      if (filter === 'enabled' && !i.is_enabled) return false;
      if (filter === 'disabled' && i.is_enabled) return false;
      if (impactFilter !== 'all' && i.impact !== impactFilter) return false;
      if (s && ![i.name, i.publisher, i.command, i.source_label].join(' ').toLowerCase().includes(s)) return false;
      return true;
    });
  }, [items, filter, impactFilter, q]);

  return (
    <Page>
      <PageHeader
        title={t('startup.title')}
        description={t('startup.desc')}
        actions={
          <>
            {!isElevated && hasAdminItems && (
              <Button variant="ghost" icon={ShieldAlert} onClick={onRequestAdmin} loading={isAdminLaunching}>
                {t('startup.admin')}
              </Button>
            )}
            <Button icon={RefreshCw} onClick={onRefresh} disabled={isProcessing}>
              {t('common.refresh')}
            </Button>
          </>
        }
      />

      {!isElevated && hasAdminItems && (
        <Banner tone="warning" icon={ShieldAlert} title={t('startup.adminBanner.title')}>
          {t('startup.adminBanner.desc')}
        </Banner>
      )}

      <Card padded={false}>
        <div className="flex flex-wrap items-center gap-3 px-5 py-3 border-b border-line">
          <Segmented<Filter>
            label={t('startup.filter.status')}
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: t('startup.all'), count: items.length },
              { value: 'enabled', label: t('startup.enabled'), count: overview?.enabled_count ?? 0 },
              { value: 'disabled', label: t('startup.disabled'), count: overview?.disabled_count ?? 0 },
            ]}
          />
          <div className="flex items-center gap-2 text-small">
            {(['all','High','Medium','Low'] as ImpactFilter[]).map(v => (
              <button key={v} onClick={()=>setImpactFilter(v)} className={cx('px-2.5 py-1 rounded-md border transition-colors', impactFilter===v?'border-accent bg-accent-soft/50 text-fg':'border-line text-fg-muted hover:bg-subtle')}>{v==='all'?t('startup.impact.all'):impactMeta[v as StartupItem['impact']].label}</button>
            ))}
          </div>
          <div className="relative ml-auto min-w-[220px]">
            <Search className="w-4 h-4 text-fg-faint absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={q} onChange={e=>setQ(e.target.value)} placeholder={t('common.search')} className="w-full bg-canvas border border-line rounded pl-9 pr-3 py-1.5 text-small" />
          </div>
          {overview && <span className="text-small text-fg-muted w-full sm:w-auto">{t('startup.showing').replace('{n}', String(visible.length)).replace('{m}', String(items.length)).replace('{p}', String(overview.protected_count))}</span>}
        </div>

        {visible.length > 0 ? (
          <table className={table.wrap}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>{t('startup.col.app')}</th>
                <th className={table.th}>{t('startup.col.publisher')}</th>
                <th className={table.th}>{t('startup.col.source')}</th>
                <th className={table.th}>{t('startup.col.impact')}</th>
                <th className={`${table.th} text-right`}>{t('startup.col.enabled')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => {
                const adminLocked = !isElevated && needsAdmin(item.id) && !item.is_protected;
                const impact = impactMeta[item.impact] ?? impactMeta.Low;
                return (
                  <tr key={item.id} className={table.row}>
                    <td className={`${table.td} max-w-[360px]`}>
                      <div className="flex items-center gap-3 min-w-0">
                        {item.icon ? (
                          <img src={item.icon} alt="" className="w-7 h-7 rounded shrink-0 object-contain" />
                        ) : (
                          <div className="w-7 h-7 rounded shrink-0 bg-subtle border border-line flex items-center justify-center text-fg-faint">
                            {item.is_protected ? <Lock className="w-3.5 h-3.5" aria-label={t('startup.protected')} /> : <span className="text-[11px] font-medium text-fg-muted">{(item.name || '?').trim().charAt(0).toUpperCase()}</span>}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className={cx('font-medium truncate', !item.is_enabled && 'text-fg-muted')}>
                            {item.name}
                            {item.is_protected && <span className="ml-2 text-caption font-normal text-fg-faint">{t('startup.protected')}</span>}
                            {adminLocked && <span className="ml-2 text-caption font-normal text-warning">{t('startup.adminNeeded')}</span>}
                          </p>
                          <p className="font-mono text-caption text-fg-faint truncate selectable" title={item.command}>
                            {item.command}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className={`${table.td} text-fg-muted max-w-[160px] truncate`} title={item.publisher}>
                      {item.publisher || '—'}
                    </td>
                    <td className={`${table.td} text-fg-muted max-w-[180px] truncate`} title={item.source_label}>
                      {item.source_label}
                    </td>
                    <td className={table.td} title={item.impact_description}>
                      <div className="flex flex-col gap-0.5">
                        <Badge tone={impact.tone}>{impact.label}</Badge>
                        <span className="text-caption text-fg-faint line-clamp-2 max-w-[260px]">{item.impact_description}</span>
                      </div>
                    </td>
                    <td className={`${table.td} text-right`}>
                      <Switch
                        checked={item.is_enabled}
                        disabled={isProcessing || item.is_protected || adminLocked}
                        onChange={() => onToggle(item, !item.is_enabled)}
                        label={t('startup.switch').replace('{name}', item.name)}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <EmptyState icon={Power} title={overview ? t('startup.emptyFiltered') : t('common.loading')} />
        )}
      </Card>

      {overview && overview.recent_changes.length > 0 && (
        <Card title={t('startup.recent.title')} padded={false}>
          <ul className="border-t border-line">
            {overview.recent_changes.slice(0, 8).map((c) => (
              <li key={c.id} className="flex items-center gap-3 px-5 py-2 border-b border-line last:border-0 text-small">
                <History className="w-3.5 h-3.5 text-fg-faint" aria-hidden />
                <span className="flex-1 text-fg truncate">{c.item_name}</span>
                <Badge tone={c.action === 'enabled' ? 'success' : 'neutral'}>{c.action === 'enabled' ? t('startup.action.enabled') : t('startup.action.disabled')}</Badge>
                <span className="w-36 text-right text-fg-faint tabular">{c.changed_at}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
};
