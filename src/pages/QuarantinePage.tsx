import React, { useMemo, useState } from 'react';
import { RotateCcw, Trash2, Search, Archive, RefreshCw, Info, Clock } from 'lucide-react';
import { QuarantineRecord, QuarantineStatus } from '../types';
import { formatBytes, verifyQuarantineIntegrity } from '../api';
import { Modal } from '../components/Modal';
import { Badge, Banner, Button, Card, Checkbox, EmptyState, IconButton, Page, PageHeader, Segmented, Select, Stat, TextField, Tone, table, cx } from '../components/ui';
import { quarantineOldestPending } from '../insights';
import { useI18n } from '../i18n';

interface QuarantinePageProps {
  records: QuarantineRecord[];
  onRestore: (recordIds: number[]) => void;
  onPermanentDelete: (recordIds: number[]) => void;
  onRefresh: () => void;
  isProcessing: boolean;
}

type Filter = QuarantineStatus | 'ALL';

const fileName = (p: string) => p.split(/[\\/]/).pop() || p;

export const QuarantinePage: React.FC<QuarantinePageProps> = ({ records, onRestore, onPermanentDelete, onRefresh, isProcessing }) => {
  const { t } = useI18n();
  const [filter, setFilter] = useState<Filter>('Quarantined');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [pending, setPending] = useState<{ action: 'restore' | 'delete'; ids: number[] } | null>(null);
  const [integrityMsg, setIntegrityMsg] = useState<string[] | null>(null);

  const statusMeta: Record<QuarantineStatus, { label: string; tone: Tone }> = {
    Quarantined: { label: t('quarantine.status.quarantined'), tone: 'accent' },
    Restored: { label: t('quarantine.status.restored'), tone: 'success' },
    PermanentlyDeleted: { label: t('quarantine.status.deleted'), tone: 'neutral' },
  };

  const runIntegrity = async () => { try { setIntegrityMsg(await verifyQuarantineIntegrity()); } catch (e: any) { setIntegrityMsg([String(e)]); } };
  const selectOlderThan = (days: number) => {
    const cutoff = Date.now() - days * 86400000;
    const ids = records.filter((r) => r.status === 'Quarantined').filter((r) => {
      const ts = Date.parse(r.quarantined_at.replace(' ', 'T'));
      return Number.isFinite(ts) && ts <= cutoff;
    }).map((r) => r.id);
    setSelected(new Set(ids));
  };

  const active = records.filter((r) => r.status === 'Quarantined');
  const activeBytes = active.reduce((s, r) => s + r.size, 0);
  const oldestDays = quarantineOldestPending(records);
  const counts = useMemo(
    () => ({
      Quarantined: active.length,
      Restored: records.filter((r) => r.status === 'Restored').length,
      PermanentlyDeleted: records.filter((r) => r.status === 'PermanentlyDeleted').length,
    }),
    [records, active.length]
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return records.filter(
      (r) => (filter === 'ALL' || r.status === filter) && (!q || r.original_path.toLowerCase().includes(q) || r.sha256.toLowerCase().startsWith(q))
    );
  }, [records, filter, query]);

  // Seçim yalnız "Karantinada" kayıtlar için anlamlıdır; liste değişince geçersizleri at
  React.useEffect(() => {
    setSelected((prev) => new Set([...prev].filter((id) => active.some((r) => r.id === id))));
  }, [records]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectable = visible.filter((r) => r.status === 'Quarantined');
  const selectedVisible = selectable.filter((r) => selected.has(r.id)).length;
  const allSelected = selectable.length > 0 && selectedVisible === selectable.length;
  const selectedRecords = active.filter((r) => selected.has(r.id));
  const selectedBytes = selectedRecords.reduce((s, r) => s + r.size, 0);

  const toggle = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) selectable.forEach((r) => next.delete(r.id));
      else selectable.forEach((r) => next.add(r.id));
      return next;
    });

  const pendingRecords = pending ? records.filter((r) => pending.ids.includes(r.id)) : [];
  const pendingBytes = pendingRecords.reduce((s, r) => s + r.size, 0);

  const confirm = () => {
    if (!pending) return;
    if (pending.action === 'restore') onRestore(pending.ids);
    else onPermanentDelete(pending.ids);
    setSelected((prev) => new Set([...prev].filter((id) => !pending.ids.includes(id))));
    setPending(null);
  };

  return (
    <Page className="pb-24">
      <PageHeader
        title={t('quarantine.title')}
        description={t('quarantine.desc')}
        actions={
          <>
            <Button variant="ghost" icon={Info} onClick={runIntegrity}>{t('quarantine.integrity')}</Button>
            <Button icon={RefreshCw} onClick={onRefresh} disabled={isProcessing}>{t('common.refresh')}</Button>
          </>
        }
      />

      {oldestDays >= 14 && (
        <Banner tone="warning" icon={Clock} title={t('quarantine.old.title')}>
          {t('quarantine.old.desc').replace('{n}', String(Math.floor(oldestDays))).replace('{size}', formatBytes(activeBytes))}
        </Banner>
      )}

      {integrityMsg && (
        <Banner tone={integrityMsg.length === 1 && (integrityMsg[0].includes('tutarlı') || integrityMsg[0].toLowerCase().includes('consistent')) ? 'success' : 'warning'} icon={Info} title={t('quarantine.integrity.title')}>
          <ul className="list-disc pl-4 space-y-0.5">{integrityMsg.map((m, i) => <li key={i}>{m}</li>)}</ul>
        </Banner>
      )}

      <Card padded={false}>
        <div className="grid grid-cols-3 divide-x divide-line">
          <div className="px-5 py-4">
            <Stat label={t('quarantine.stat.active')} value={active.length.toLocaleString('tr-TR')} hint={t('quarantine.files')} />
          </div>
          <div className="px-5 py-4">
            <Stat label={t('quarantine.stat.size')} value={formatBytes(activeBytes)} hint={t('quarantine.stat.sizeHint')} />
          </div>
          <div className="px-5 py-4">
            <Stat label={t('quarantine.stat.restored')} value={counts.Restored.toLocaleString('tr-TR')} hint={t('quarantine.stat.deletedHint').replace('{n}', counts.PermanentlyDeleted.toLocaleString('tr-TR'))} />
          </div>
        </div>
      </Card>

      <Card padded={false}>
        <div className="flex flex-wrap items-center gap-3 px-5 py-3 border-b border-line">
          <Segmented<Filter>
            label={t('quarantine.filter.status')}
            value={filter}
            onChange={(v) => setFilter(v)}
            options={[
              { value: 'Quarantined', label: t('quarantine.status.quarantined'), count: counts.Quarantined },
              { value: 'Restored', label: t('quarantine.status.restored'), count: counts.Restored },
              { value: 'PermanentlyDeleted', label: t('quarantine.status.deleted'), count: counts.PermanentlyDeleted },
              { value: 'ALL', label: t('quarantine.all'), count: records.length },
            ]}
          />
          <Select aria-label={t('quarantine.selectOlder')} value="" onChange={(e) => e.target.value && selectOlderThan(Number(e.target.value))} options={[{ value: '', label: t('quarantine.selectOlder') }, { value: '7', label: t('quarantine.older.7') }, { value: '30', label: t('quarantine.older.30') }, { value: '90', label: t('quarantine.older.90') }]} />
          <TextField icon={Search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('quarantine.search')} aria-label={t('quarantine.search')} className="ml-auto w-64" />
        </div>

        {visible.length > 0 ? (
          <table className={table.wrap}>
            <thead className={table.head}>
              <tr>
                <th className={`${table.th} w-10`}>
                  <Checkbox
                    checked={allSelected}
                    indeterminate={selectedVisible > 0 && !allSelected}
                    onChange={toggleAll}
                    disabled={selectable.length === 0}
                    label={t('quarantine.selectAll')}
                  />
                </th>
                <th className={table.th}>{t('quarantine.col.file')}</th>
                <th className={table.th}>{t('quarantine.col.status')}</th>
                <th className={table.th}>{t('quarantine.col.date')}</th>
                <th className={`${table.th} text-right`}>{t('quarantine.col.size')}</th>
                <th className={`${table.th} w-24`}>
                  <span className="sr-only">{t('quarantine.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => {
                const isQ = r.status === 'Quarantined';
                const isSel = selected.has(r.id);
                const meta = statusMeta[r.status];
                return (
                  <tr key={r.id} className={cx(table.row, 'group', isSel && 'bg-accent-soft/60 hover:bg-accent-soft')}>
                    <td className={table.td}>
                      {isQ && <Checkbox checked={isSel} onChange={() => toggle(r.id)} label={`${fileName(r.original_path)} ${t('quarantine.select')}`} />}
                    </td>
                    <td className={`${table.td} max-w-[460px]`}>
                      <p className={cx('font-medium truncate', !isQ && 'text-fg-muted')}>{fileName(r.original_path)}</p>
                      <p className="font-mono text-caption text-fg-faint truncate selectable" title={`${r.original_path}\nSHA-256: ${r.sha256}`}>
                        {r.original_path}
                      </p>
                    </td>
                    <td className={table.td}>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </td>
                    <td className={`${table.td} text-fg-muted tabular whitespace-nowrap`}>{r.quarantined_at}</td>
                    <td className={`${table.td} text-right font-medium tabular whitespace-nowrap`}>{formatBytes(r.size)}</td>
                    <td className={`${table.td} text-right`}>
                      {isQ && (
                        <div className="flex justify-end gap-0.5 opacity-70 group-hover:opacity-100 transition-opacity">
                          <IconButton icon={RotateCcw} label={t('common.restore')} onClick={() => setPending({ action: 'restore', ids: [r.id] })} disabled={isProcessing} />
                          <IconButton icon={Trash2} tone="danger" label={t('quarantine.deletePermanent')} onClick={() => setPending({ action: 'delete', ids: [r.id] })} disabled={isProcessing} />
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <EmptyState
            icon={Archive}
            title={records.length === 0 ? t('quarantine.empty.title') : t('quarantine.empty.filtered')}
            description={records.length === 0 ? t('quarantine.empty.desc') : undefined}
          />
        )}
      </Card>

      <Banner tone="neutral" icon={Info}>
        {t('quarantine.pathNote')} <span className="font-mono text-caption">%LOCALAPPDATA%\DiskavoData\Quarantine</span>. {t('quarantine.deleteNote')}
      </Banner>

      {selected.size > 0 && (
        <div className="fixed bottom-16 left-[calc(236px+50%)] -translate-x-1/2 z-30 animate-slide-up">
          <div className="flex items-center gap-3 pl-5 pr-2 py-2 rounded-lg bg-surface border border-line shadow-overlay">
            <span className="text-small text-fg tabular mr-1">
              {t('quarantine.selected').replace('{n}', String(selected.size)).replace('{size}', formatBytes(selectedBytes))}
            </span>
            <Button size="sm" icon={RotateCcw} onClick={() => setPending({ action: 'restore', ids: [...selected] })} disabled={isProcessing}>
              {t('common.restore')}
            </Button>
            <Button size="sm" variant="danger" icon={Trash2} onClick={() => setPending({ action: 'delete', ids: [...selected] })} disabled={isProcessing}>
              {t('quarantine.deletePermanent')}
            </Button>
          </div>
        </div>
      )}

      <Modal
        isOpen={pending?.action === 'restore'}
        onClose={() => setPending(null)}
        onConfirm={confirm}
        title={pendingRecords.length > 1 ? t('quarantine.modal.restoreMany').replace('{n}', String(pendingRecords.length)) : t('quarantine.modal.restoreOne')}
        description={t('quarantine.modal.restoreDesc')}
        details={pendingRecords.map((r) => r.original_path)}
        confirmText={t('common.restore')}
      />
      <Modal
        isOpen={pending?.action === 'delete'}
        onClose={() => setPending(null)}
        onConfirm={confirm}
        title={pendingRecords.length > 1 ? t('quarantine.modal.deleteMany').replace('{n}', String(pendingRecords.length)) : t('quarantine.modal.deleteOne')}
        description={t('quarantine.modal.deleteDesc').replace('{size}', formatBytes(pendingBytes))}
        details={pendingRecords.map((r) => r.original_path)}
        confirmText={t('quarantine.deletePermanent')}
        isDanger
        requiresCheckboxConfirmation
        checkboxLabel={t('quarantine.modal.checkbox')}
      />
    </Page>
  );
};
