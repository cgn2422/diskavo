import React, { useMemo, useState } from 'react';
import { Search, File, FolderSearch, ExternalLink, Archive, Files } from 'lucide-react';
import { FileCategory, ScanResult } from '../types';
import { formatBytes, formatDate, openInExplorer } from '../api';
import { Modal } from '../components/Modal';
import { Button, Card, Checkbox, EmptyState, IconButton, Page, PageHeader, Select, TextField, table, cx } from '../components/ui';
import { getPathHint, matchesTimeFilter, TimeFilter } from '../insights';
import { useI18n } from '../i18n';

interface LargeFilesPageProps {
  currentScan: ScanResult | null;
  onQuarantineFiles: (paths: string[]) => void;
  /** Failures (e.g. executable-file block) are surfaced as a toast on the App side. */
  onOpenFile: (path: string) => void;
  isProcessing: boolean;
}

const MB = 1024 * 1024;

export const LargeFilesPage: React.FC<LargeFilesPageProps> = ({ currentScan, onQuarantineFiles, onOpenFile, isProcessing }) => {
  const { t, lang } = useI18n();
  const [minSize, setMinSize] = useState<number>(0);
  const [category, setCategory] = useState<string>('ALL');
  const [time, setTime] = useState<TimeFilter>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);

  const sizeOptions = [
    { value: 0, label: t('large.size.all') },
    { value: 50 * MB, label: t('large.size.50') },
    { value: 100 * MB, label: t('large.size.100') },
    { value: 500 * MB, label: t('large.size.500') },
    { value: 1024 * MB, label: t('large.size.1gb') },
  ];
  const categoryOptions: Array<{ value: string; label: string }> = [
    { value: 'ALL', label: t('large.cat.all') },
    ...(['Video', 'Archive', 'Image', 'Audio', 'Document', 'Executable', 'Code', 'Other'] as FileCategory[]).map((c) => ({
      value: c,
      label: t(`category.${c}`),
    })),
  ];
  const timeOptions: Array<{ value: TimeFilter; label: string }> = [
    { value: 'all', label: t('large.time.all') },
    { value: 'untouched365', label: t('large.time.365') },
    { value: 'untouched180', label: t('large.time.180') },
    { value: 'recent30', label: t('large.time.30') },
    { value: 'recent7', label: t('large.time.7') },
  ];

  const ageLabel = (modified: number) => {
    const days = (Date.now() / 1000 - modified) / 86400;
    if (days < 1) return t('age.today');
    if (days < 30) return t('age.days').replace('{n}', String(Math.floor(days)));
    if (days < 365) return t('age.months').replace('{n}', String(Math.floor(days / 30)));
    return t('age.years');
  };

  const files = currentScan?.top_files ?? [];

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files.filter(
      (f) =>
        f.size >= minSize &&
        (category === 'ALL' || f.category === category) &&
        matchesTimeFilter(f.modified_timestamp, time) &&
        (!q || f.name.toLowerCase().includes(q) || f.extension.toLowerCase().includes(q))
    );
  }, [files, minSize, category, time, query]);

  const selectedFiles = files.filter((f) => selected.has(f.path));
  const selectedBytes = selectedFiles.reduce((s, f) => s + f.size, 0);
  const visibleSelected = visible.filter((f) => selected.has(f.path)).length;
  const allVisibleSelected = visible.length > 0 && visibleSelected === visible.length;

  const toggle = (path: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const toggleAllVisible = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visible.forEach((f) => next.delete(f.path));
      else visible.forEach((f) => next.add(f.path));
      return next;
    });

  const confirm = () => {
    setConfirmOpen(false);
    onQuarantineFiles(selectedFiles.map((f) => f.path));
    setSelected(new Set());
  };

  return (
    <Page className="pb-24">
      <PageHeader
        title={t('large.title')}
        description={
          currentScan ? (
            <>
              {t('large.desc').replace('{n}', files.length.toLocaleString(lang === 'tr' ? 'tr-TR' : 'en-GB'))}
              <span className="block mt-0.5 font-mono text-caption text-fg-faint truncate selectable" title={currentScan.root_path}>
                {currentScan.root_path}
              </span>
            </>
          ) : (
            t('large.noScanDesc')
          )
        }
      />

      {!currentScan ? (
        <Card>
          <EmptyState icon={Files} title={t('large.empty.title')} description={t('large.empty.desc')} />
        </Card>
      ) : (
        <Card padded={false}>
          <div className="flex flex-wrap items-center gap-2 px-5 py-3">
            <TextField
              icon={Search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('large.search')}
              aria-label={t('large.search')}
              className="w-56"
            />
            <Select options={sizeOptions} value={minSize} onChange={(e) => setMinSize(Number(e.target.value))} aria-label={t('large.sizeFilter')} />
            <Select options={categoryOptions} value={category} onChange={(e) => setCategory(e.target.value)} aria-label={t('large.typeFilter')} />
            <Select options={timeOptions} value={time} onChange={(e) => setTime(e.target.value as TimeFilter)} aria-label={t('large.timeFilter')} />
            <span className="ml-auto text-small text-fg-muted tabular">{t('large.results').replace('{n}', visible.length.toLocaleString(lang === 'tr' ? 'tr-TR' : 'en-GB'))}</span>
          </div>

          {visible.length > 0 ? (
            <table className={table.wrap}>
              <thead className={table.head}>
                <tr>
                  <th className={`${table.th} w-10`}>
                    <Checkbox
                      checked={allVisibleSelected}
                      indeterminate={visibleSelected > 0 && !allVisibleSelected}
                      onChange={toggleAllVisible}
                      label={t('large.selectAll')}
                    />
                  </th>
                  <th className={table.th}>{t('large.col.file')}</th>
                  <th className={table.th}>{t('large.col.type')}</th>
                  <th className={table.th}>{t('large.col.modified')}</th>
                  <th className={`${table.th} text-right`}>{t('large.col.size')}</th>
                  <th className={`${table.th} w-24`}>
                    <span className="sr-only">{t('large.col.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((f) => {
                  const isSel = selected.has(f.path);
                  const hint = getPathHint(f.path, f.name);
                  return (
                    <tr key={f.path} className={cx(table.row, 'group cursor-pointer', isSel && 'bg-accent-soft/60 hover:bg-accent-soft')} onClick={() => toggle(f.path)}>
                      <td className={table.td}>
                        <Checkbox checked={isSel} onChange={() => toggle(f.path)} label={t('large.select').replace('{name}', f.name)} />
                      </td>
                      <td className={`${table.td} max-w-[440px]`}>
                        <div className="flex items-center gap-2.5 min-w-0">
                          <File className="w-4 h-4 text-fg-faint shrink-0" aria-hidden />
                          <div className="min-w-0">
                            <p className="font-medium truncate" title={f.name}>
                              {f.name}
                            </p>
                            <p className="font-mono text-caption text-fg-faint truncate selectable" title={f.path}>
                              {f.path}
                            </p>
                            {hint && <p className="text-caption text-fg-muted mt-0.5 truncate" title={t(`hint.${hint.id}.detail`)}><span className="text-accent font-medium">{t(`hint.${hint.id}.title`)}:</span> {t(`hint.${hint.id}.detail`)}</p>}
                          </div>
                        </div>
                      </td>
                      <td className={`${table.td} text-fg-muted whitespace-nowrap`}>{t(`category.${f.category}`)}</td>
                      <td className={`${table.td} text-fg-muted whitespace-nowrap tabular`} title={formatDate(f.modified_timestamp)}>{ageLabel(f.modified_timestamp)}</td>
                      <td className={`${table.td} text-right font-medium tabular whitespace-nowrap`}>{formatBytes(f.size)}</td>
                      <td className={`${table.td} text-right`} onClick={(e) => e.stopPropagation()}>
                        <div className="flex justify-end gap-0.5 opacity-60 group-hover:opacity-100 transition-opacity">
                          <IconButton icon={FolderSearch} label={t('common.show')} onClick={() => void openInExplorer(f.path).catch(()=>{})} />
                          <IconButton icon={ExternalLink} label={t('large.open')} onClick={() => onOpenFile(f.path)} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <EmptyState icon={Search} title={t('large.noMatch.title')} description={t('large.noMatch.desc')} />
          )}
        </Card>
      )}

      {currentScan && files.length > 1 && (() => {
        const media = files.filter((f) => ['Image', 'Video', 'Audio'].includes(f.category));
        const groups: Array<{ key: string; items: typeof files }> = [];
        const used = new Set<string>();
        for (let i = 0; i < media.length; i++) {
          if (used.has(media[i].path)) continue;
          const a = media[i];
          const stem = a.name.replace(/\.[^.]+$/, '').toLowerCase().slice(0, 24);
          const bucket = media.filter((b) => !used.has(b.path) && b.category === a.category && b !== a && Math.abs(b.size - a.size) / Math.max(a.size, 1) < 0.03 && (b.name.toLowerCase().includes(stem.slice(0, 8)) || stem.length > 6 && b.name.toLowerCase().slice(0, 24).includes(stem.slice(0, 12))));
          if (bucket.length) { [a, ...bucket].forEach((x) => used.add(x.path)); groups.push({ key: a.path, items: [a, ...bucket] }); }
          if (groups.length >= 5) break;
        }
        if (!groups.length) return null;
        return (
          <Card title={t('large.similar.title')} description={t('large.similar.desc')}>
            <div className="space-y-3">
              {groups.map((g) => (
                <div key={g.key} className="rounded-md border border-line p-3">
                  <ul className="space-y-1.5">
                    {g.items.map((f) => (
                      <li key={f.path} className="flex items-center justify-between gap-3 text-small">
                        <span className="truncate" title={f.path}><span className="font-medium text-fg">{f.name}</span> <span className="text-fg-faint">· {formatBytes(f.size)}</span></span>
                        <Button size="sm" variant="ghost" onClick={() => void openInExplorer(f.path).catch(()=>{})}>{t('common.show')}</Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Card>
        );
      })()}

      {selected.size > 0 && (
        <div className="fixed bottom-16 left-[calc(236px+50%)] -translate-x-1/2 z-30 animate-slide-up">
          <div className="flex items-center gap-4 pl-5 pr-2 py-2 rounded-lg bg-surface border border-line shadow-overlay">
            <span className="text-small text-fg tabular">
              {t('large.selected').replace('{n}', String(selected.size)).replace('{size}', formatBytes(selectedBytes))}
            </span>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              {t('large.clear')}
            </Button>
            <Button size="sm" variant="primary" icon={Archive} onClick={() => setConfirmOpen(true)} disabled={isProcessing}>
              {t('large.move')}
            </Button>
          </div>
        </div>
      )}

      <Modal
        isOpen={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={confirm}
        title={t('large.modal.title')}
        description={t('large.modal.desc').replace('{n}', String(selected.size)).replace('{size}', formatBytes(selectedBytes))}
        details={selectedFiles.map((f) => f.path)}
        confirmText={t('large.move')}
      />
    </Page>
  );
};



