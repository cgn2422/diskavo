import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TrendingUp, TrendingDown, RefreshCw, FolderSearch, Sparkles, HardDrive, ArrowRight, Info } from 'lucide-react';
import { Badge, Banner, Button, Card, EmptyState, IconButton, Page, PageHeader, PathText, Select, Stat, cx, table } from '../components/ui';
import { formatBytes, getGrowthReport, openInExplorer } from '../api';
import type { GrowthEntry, GrowthKind, GrowthReport, ScanHistoryRecord } from '../types';
import type { NavTab } from '../components/Sidebar';
import { useI18n } from '../i18n';

interface Props {
  history: ScanHistoryRecord[];
  onNavigate: (tab: NavTab) => void;
}

type Filter = 'all' | GrowthKind;

export const GrowthPage: React.FC<Props> = ({ history, onNavigate }) => {
  const { t } = useI18n();
  const [report, setReport] = useState<GrowthReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [root, setRoot] = useState<string>('');

  const roots = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const h of history) {
      if (!seen.has(h.root_path)) {
        seen.add(h.root_path);
        out.push(h.root_path);
      }
    }
    return out;
  }, [history]);

  const load = useCallback(
    async (target?: string) => {
      setLoading(true);
      setError(null);
      try {
        setReport(await getGrowthReport(target || undefined));
      } catch (e: any) {
        setReport(null);
        setError(String(e));
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void load(root);
  }, [load, root]);

  const entries = useMemo(() => {
    if (!report) return [];
    if (filter === 'all') return report.entries;
    return report.entries.filter((e) => e.kind === filter);
  }, [report, filter]);

  // Fark çubuklarının ölçeği: en büyük mutlak değişim.
  const maxAbsDelta = useMemo(
    () => report?.entries.reduce((m, e) => Math.max(m, Math.abs(e.delta_bytes)), 0) ?? 0,
    [report]
  );

  const kindTone = (k: GrowthKind) =>
    k === 'grew' ? 'warning' : k === 'new' ? 'accent' : k === 'shrank' ? 'success' : k === 'removed' ? 'neutral' : 'neutral';

  const kindLabel = (k: GrowthKind) =>
    k === 'grew' ? t('growth.kind.grew') : k === 'new' ? t('growth.kind.new') : k === 'shrank' ? t('growth.kind.shrank') : k === 'removed' ? t('growth.kind.removed') : t('growth.kind.unchanged');

  const filters: Array<{ value: Filter; label: string }> = [
    { value: 'all', label: t('growth.filter.all') },
    { value: 'grew', label: t('growth.kind.grew') },
    { value: 'shrank', label: t('growth.kind.shrank') },
    { value: 'new', label: t('growth.kind.new') },
    { value: 'removed', label: t('growth.kind.removed') },
  ];

  return (
    <Page>
      <PageHeader
        title={t('growth.title')}
        description={t('growth.desc')}
        actions={
          <>
            {roots.length > 1 && (
              <Select
                aria-label={t('growth.root')}
                value={root}
                onChange={(e) => setRoot(e.target.value)}
                options={[{ value: '', label: t('growth.root.latest') }, ...roots.map((r) => ({ value: r, label: r }))]}
              />
            )}
            <Button variant="ghost" icon={RefreshCw} onClick={() => load(root)} loading={loading}>
              {t('common.refresh')}
            </Button>
            <Button icon={HardDrive} onClick={() => onNavigate('scan')}>
              {t('growth.goScan')}
            </Button>
          </>
        }
      />

      {error ? (
        <Card>
          <EmptyState
            icon={TrendingUp}
            title={t('growth.empty.title')}
            description={error}
            action={
              <Button icon={ArrowRight} onClick={() => onNavigate('scan')}>
                {t('growth.goScan')}
              </Button>
            }
          />
        </Card>
      ) : !report ? (
        <Card>
          <EmptyState icon={TrendingUp} title={t('common.loading')} />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <Stat
              label={t('growth.totalDelta')}
              value={`${report.total_delta_bytes > 0 ? '+' : ''}${formatBytes(Math.abs(report.total_delta_bytes))}`}
              tone={report.total_delta_bytes > 0 ? 'warning' : 'success'}
              hint={`${formatBytes(report.previous.total_bytes)} → ${formatBytes(report.latest.total_bytes)}`}
            />
            <Stat label={t('growth.grew')} value={formatBytes(report.grew_bytes)} tone="warning" hint={`${report.entries.filter((e) => e.kind === 'grew').length} ${t('growth.folders')}`} />
            <Stat label={t('growth.shrank')} value={formatBytes(report.shrank_bytes)} tone="success" hint={`${report.entries.filter((e) => e.kind === 'shrank').length} ${t('growth.folders')}`} />
            <Stat label={t('growth.added')} value={formatBytes(report.added_bytes)} tone="accent" hint={`${report.entries.filter((e) => e.kind === 'new').length} ${t('growth.folders')}`} />
          </div>

          <Banner tone="neutral" icon={Info} title={t('growth.scope.title')}>
            {t('growth.scope.desc')}
          </Banner>

          <Card
            title={t('growth.table.title')}
            description={`${report.root_path} · ${report.previous.scanned_at} → ${report.latest.scanned_at}`}
            padded={false}
            actions={
              <div className="flex items-center gap-1">
                {filters.map((f) => (
                  <button
                    key={f.value}
                    onClick={() => setFilter(f.value)}
                    aria-pressed={filter === f.value}
                    className={cx(
                      'h-7 px-2.5 rounded-md text-caption font-medium transition-colors',
                      filter === f.value ? 'bg-accent-soft text-accent' : 'text-fg-muted hover:bg-hover'
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            }
          >
            {entries.length === 0 ? (
              <EmptyState icon={Sparkles} title={t('growth.noRows.title')} description={t('growth.noRows.desc')} />
            ) : (
              <div className="overflow-x-auto">
                <table className={table.wrap}>
                  <thead>
                    <tr>
                      <th className={table.th}>{t('growth.col.folder')}</th>
                      <th className={cx(table.th, 'text-right w-[110px]')}>{t('growth.col.before')}</th>
                      <th className={cx(table.th, 'text-right w-[110px]')}>{t('growth.col.after')}</th>
                      <th className={cx(table.th, 'w-[220px]')}>{t('growth.col.delta')}</th>
                      <th className={cx(table.th, 'w-[40px]')} />
                    </tr>
                  </thead>
                  <tbody>
                    {entries.slice(0, 300).map((e: GrowthEntry) => {
                      const ratio = maxAbsDelta > 0 ? Math.abs(e.delta_bytes) / maxAbsDelta : 0;
                      const grew = e.delta_bytes > 0;
                      return (
                        <tr key={e.path} className={table.row}>
                          <td className={table.td}>
                            <div className="flex items-center gap-2 min-w-0">
                              <div className="min-w-0">
                                <p className="text-small text-fg truncate max-w-[420px]" title={e.path}>
                                  {e.path.split(/[\\/]/).pop() || e.path}
                                </p>
                                <PathText path={e.path} />
                              </div>
                              <Badge tone={kindTone(e.kind) as any}>{kindLabel(e.kind)}</Badge>
                            </div>
                          </td>
                          <td className={cx(table.td, 'text-right tabular text-fg-muted')}>{formatBytes(e.previous_bytes)}</td>
                          <td className={cx(table.td, 'text-right tabular')}>{formatBytes(e.current_bytes)}</td>
                          <td className={table.td}>
                            <div className="flex items-center gap-2">
                              {e.delta_bytes !== 0 &&
                                (grew ? (
                                  <TrendingUp className="w-3.5 h-3.5 text-warning shrink-0" aria-hidden />
                                ) : (
                                  <TrendingDown className="w-3.5 h-3.5 text-success shrink-0" aria-hidden />
                                ))}
                              <span className={cx('tabular font-medium w-[86px]', grew ? 'text-warning' : 'text-success')}>
                                {e.delta_bytes > 0 ? '+' : e.delta_bytes < 0 ? '−' : ''}
                                {formatBytes(Math.abs(e.delta_bytes))}
                              </span>
                              <div className="flex-1 h-1.5 rounded-full bg-subtle overflow-hidden min-w-[40px]">
                                <div
                                  className={cx('h-full rounded-full', grew ? 'bg-warning' : 'bg-success')}
                                  style={{ width: `${Math.max(2, ratio * 100)}%` }}
                                />
                              </div>
                            </div>
                          </td>
                          <td className={cx(table.td, 'text-right')}>
                            <IconButton icon={FolderSearch} label={t('growth.show')} onClick={() => void openInExplorer(e.path).catch(()=>{})} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <p className="text-caption text-fg-faint">
            {t('growth.footer').replace('{n}', String(report.snapshot_folders))}
          </p>
        </>
      )}
    </Page>
  );
};



