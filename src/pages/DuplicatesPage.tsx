import React, { useMemo, useState } from 'react';
import { FolderOpen, Play, Square, Copy, FolderSearch, Archive, CircleCheck, Wand2 } from 'lucide-react';
import { DuplicateResult, ScanProgress } from '../types';
import { findSimilarImages, formatBytes, formatDate, formatDuration, openInExplorer, SimilarGroup } from '../api';
import { Modal } from '../components/Modal';
import { ScanProgressBar } from '../components/ScanProgressBar';
import { Badge, Button, Card, Checkbox, EmptyState, IconButton, Page, PageHeader, Select, Stat, TextField, cx } from '../components/ui';
import { estimateEta, suggestKeepIndex } from '../insights';
import { useI18n } from '../i18n';

interface DuplicatesPageProps {
  currentDuplicates: DuplicateResult | null;
  selectedPath: string;
  isScanning: boolean;
  scanProgress: ScanProgress | null;
  scanStartedAt: number | null;
  onCancelScan: () => void;
  onPickFolder: () => void;
  onFindDuplicates: (path: string, minSize: number) => void;
  onQuarantineFiles: (paths: string[]) => void;
  isProcessing: boolean;
}

const KB = 1024;
const MB = 1024 * KB;

export const DuplicatesPage: React.FC<DuplicatesPageProps> = ({
  currentDuplicates,
  selectedPath,
  isScanning,
  scanProgress,
  scanStartedAt,
  onCancelScan,
  onPickFolder,
  onFindDuplicates,
  onQuarantineFiles,
  isProcessing,
}) => {
  const { t, lang } = useI18n();
  const [minSize, setMinSize] = useState<number>(MB);
  const [targetPath, setTargetPath] = useState(selectedPath || '');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [similar, setSimilar] = useState<SimilarGroup[] | null>(null);
  const [similarLoading, setSimilarLoading] = useState(false);
  const [similarSelected, setSimilarSelected] = useState<Set<string>>(new Set());
  const eta = estimateEta(scanProgress, scanStartedAt, t, lang === 'tr');
  const locale = lang === 'tr' ? 'tr-TR' : 'en-GB';

  const minSizeOptions = [
    { value: KB, label: t('dup.min.1kb') },
    { value: MB, label: t('dup.min.1mb') },
    { value: 10 * MB, label: t('dup.min.10mb') },
    { value: 50 * MB, label: t('dup.min.50mb') },
  ];

  React.useEffect(() => {
    if (selectedPath) setTargetPath(selectedPath);
  }, [selectedPath]);

  // Yeni sonuç gelince eski seçim geçersizdir
  React.useEffect(() => setSelected(new Set()), [currentDuplicates]);
  React.useEffect(() => setSimilarSelected(new Set()), [similar]);

  const groups = currentDuplicates?.groups ?? [];

  /** Keep the first entry in each ordered duplicate group, select the rest. */
  const applyPreset = (keep: 'newest' | 'oldest' | 'smart') => {
    const next = new Set<string>();
    for (const g of groups) {
      if (keep === 'smart') {
        const keepIdx = suggestKeepIndex(g.files);
        g.files.forEach((f, i) => { if (i !== keepIdx) next.add(f.path); });
        continue;
      }
      const sorted = [...g.files].sort((a, b) =>
        keep === 'newest' ? b.modified_timestamp - a.modified_timestamp : a.modified_timestamp - b.modified_timestamp
      );
      sorted.slice(1).forEach((f) => next.add(f.path));
    }
    setSelected(next);
  };

  const toggle = (path: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const selectedBytes = useMemo(() => {
    let sum = 0;
    for (const g of groups) for (const f of g.files) if (selected.has(f.path)) sum += f.size;
    return sum;
  }, [groups, selected]);

  const confirm = () => {
    setConfirmOpen(false);
    onQuarantineFiles(Array.from(selected));
    setSelected(new Set());
  };

  const runSimilar = async () => {
    if (!targetPath.trim()) return;
    setSimilarLoading(true);
    try { const [g] = await findSimilarImages(targetPath); setSimilar(g); } catch { setSimilar([]); } finally { setSimilarLoading(false); }
  };

  const selectSuggestedSimilar = () => {
    if (!similar) return;
    const next = new Set<string>();
    for (const g of similar) for (const f of g.files) if (f.path !== g.suggested_keep) next.add(f.path);
    setSimilarSelected(next);
  };

  const toggleSimilar = (path: string, keepPath?: string) => {
    if (keepPath && path === keepPath) return;
    setSimilarSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path); else next.add(path);
      return next;
    });
  };

  const similarSelectedBytes = useMemo(() => {
    if (!similar) return 0;
    let sum = 0;
    for (const g of similar) for (const f of g.files) if (similarSelected.has(f.path)) sum += f.size;
    return sum;
  }, [similar, similarSelected]);

  const similarReclaimable = useMemo(() => (similar || []).reduce((s, g) => s + g.reclaimable_bytes, 0), [similar]);

  return (
    <Page className="pb-24">
      <PageHeader title={t('dup.title')} description={t('dup.desc')} />

      <Card>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (targetPath.trim() && !isScanning) onFindDuplicates(targetPath, minSize);
          }}
        >
          <TextField
            icon={Copy}
            mono
            value={targetPath}
            onChange={(e) => setTargetPath(e.target.value)}
            placeholder={t('dup.folder')}
            aria-label={t('dup.folder')}
            className="flex-1 min-w-[280px]"
          />
          <Select options={minSizeOptions} value={minSize} onChange={(e) => setMinSize(Number(e.target.value))} disabled={isScanning} aria-label={t('dup.minSize')} />
          <Button type="button" icon={FolderOpen} onClick={onPickFolder} disabled={isScanning}>
            {t('common.browse')}
          </Button>
          {isScanning ? (
            <Button type="button" variant="danger" icon={Square} onClick={onCancelScan}>
              {t('common.cancel')}
            </Button>
          ) : (
            <Button type="submit" variant="primary" icon={Play} disabled={!targetPath.trim()}>
              {t('dup.find')}
            </Button>
          )}
        </form>
        {isScanning && <ScanProgressBar progress={scanProgress} label={t('dup.searching')} hint={eta} embedded />}
      </Card>

      {currentDuplicates && (
        <>
          <Card padded={false}>
            <div className="flex flex-wrap items-center">
              <div className="grid grid-cols-3 divide-x divide-line flex-1 min-w-[420px]">
                <div className="px-5 py-4">
                  <Stat label={t('dup.groups')} value={currentDuplicates.total_duplicate_groups.toLocaleString(locale)} />
                </div>
                <div className="px-5 py-4">
                  <Stat label={t('dup.copies')} value={currentDuplicates.total_duplicate_files.toLocaleString(locale)} />
                </div>
                <div className="px-5 py-4">
                  <Stat label={t('dup.reclaimable')} value={formatBytes(currentDuplicates.total_wasted_bytes)} hint={t('dup.duration').replace('{d}', formatDuration(currentDuplicates.duration_ms))} />
                </div>
              </div>
              {groups.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 px-5 py-4 border-l border-line">
                  <span className="text-small text-fg-muted mr-1">{t('dup.autoSelect')}:</span>
                  <Button size="sm" icon={Wand2} onClick={() => applyPreset('smart')} title={t('dup.smartHint')}>
                    {t('dup.smart')}
                  </Button>
                  <Button size="sm" onClick={() => applyPreset('newest')}>{t('dup.keepNewest')}</Button>
                  <Button size="sm" onClick={() => applyPreset('oldest')}>{t('dup.keepOldest')}</Button>
                </div>
              )}
            </div>
          </Card>

          {groups.length > 0 ? (
            <div className="space-y-3">
              {groups.map((g, gi) => {
                const selectedInGroup = g.files.filter((f) => selected.has(f.path)).length;
                return (
                  <Card key={g.hash} padded={false}>
                    <div className="flex items-center gap-3 px-5 py-2.5 border-b border-line bg-subtle/60 rounded-t-lg">
                      <span className="text-small font-semibold text-fg">{t('dup.group').replace('{n}', String(gi + 1))}</span>
                      <span className="text-small text-fg-muted tabular">
                        {t('dup.copiesEach').replace('{n}', String(g.files.length)).replace('{size}', formatBytes(g.size))}
                      </span>
                      <span className="ml-auto font-mono text-caption text-fg-faint" title={g.hash}>
                        SHA-256 {g.hash.slice(0, 12)}…
                      </span>
                    </div>
                    <ul>
                      {g.files.map((f) => {
                        const isSel = selected.has(f.path);
                        // Son korunan kopya seçilemez: her grupta en az bir dosya kalır
                        const lockLast = !isSel && selectedInGroup === g.files.length - 1;
                        return (
                          <li
                            key={f.path}
                            className={cx(
                              'group flex items-center gap-3 px-5 py-2.5 border-b border-line last:border-0 transition-colors',
                              isSel ? 'bg-accent-soft/60' : 'hover:bg-subtle/70'
                            )}
                          >
                            <span title={lockLast ? t('dup.lockHint') : undefined}>
                              <Checkbox checked={isSel} onChange={() => toggle(f.path)} disabled={lockLast} label={`${f.name} ${t('dup.selectForQuarantine')}`} />
                            </span>
                            <div className="flex-1 min-w-0">
                              <p className="text-small font-medium text-fg truncate">{f.name}</p>
                              <p className="font-mono text-caption text-fg-faint truncate selectable" title={f.path}>
                                {f.path}
                              </p>
                            </div>
                            <span className="text-small text-fg-muted tabular whitespace-nowrap">{formatDate(f.modified_timestamp)}</span>
                            <span className="w-28 flex justify-end">
                              {isSel ? <Badge tone="accent">{t('dup.willMove')}</Badge> : <Badge tone="success">{t('dup.willKeep')}</Badge>}
                            </span>
                            <IconButton icon={FolderSearch} label={t('common.show')} onClick={() => void openInExplorer(f.path).catch(()=>{})} className="opacity-60 group-hover:opacity-100" />
                          </li>
                        );
                      })}
                    </ul>
                  </Card>
                );
              })}
            </div>
          ) : (
            <Card>
              <EmptyState icon={CircleCheck} title={t('dup.none.title')} description={t('dup.none.desc')} />
            </Card>
          )}
        </>
      )}

      {!currentDuplicates && !isScanning && (
        <Card>
          <EmptyState icon={Copy} title={t('dup.noSearch.title')} description={t('dup.noSearch.desc')} />
        </Card>
      )}

      <Card title={t('dup.similar.title')} description={t('dup.similar.desc')}
        actions={<div className="flex items-center gap-2">
          {similar && similar.length > 0 && <Button size="sm" variant="ghost" icon={Wand2} onClick={selectSuggestedSimilar}>{t('dup.similar.keep')}</Button>}
          <Button size="sm" icon={Play} onClick={runSimilar} loading={similarLoading} disabled={!targetPath.trim()}>{t('dup.similar.find')}</Button>
        </div>}>
        {similar === null ? (
          <p className="text-small text-fg-muted">{t('dup.similar.run')}</p>
        ) : similar.length === 0 ? (
          <p className="text-small text-fg-muted">{t('dup.similar.none')}</p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-4 text-small text-fg-muted">
              <span>{t('dup.similar.groups').replace('{n}', String(similar.length))}</span>
              <span>{t('dup.similar.reclaim')}<span className="font-medium text-fg tabular">{formatBytes(similarReclaimable)}</span></span>
              {similarSelected.size > 0 && <span>{t('dup.similar.selected')}<span className="font-medium text-fg tabular">{t('dup.similar.files').replace('{n}', String(similarSelected.size)).replace('{size}', formatBytes(similarSelectedBytes))}</span></span>}
              {similarSelected.size > 0 && <Button size="sm" variant="primary" icon={Archive} onClick={() => onQuarantineFiles(Array.from(similarSelected))} disabled={isProcessing}>{t('dup.similar.quarantine')}</Button>}
            </div>
            {similar.slice(0, 12).map((g, i) => {
              const selectedInGroup = g.files.filter(f => similarSelected.has(f.path)).length;
              return (
                <div key={i} className="rounded-md border border-line overflow-hidden">
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-line bg-subtle/40">
                    <p className="text-small font-medium text-fg">{t('dup.similar.groupLine').replace('{n}', String(g.files.length)).replace('{size}', formatBytes(g.reclaimable_bytes))}</p>
                    <span className="text-caption text-fg-faint">{t('dup.similar.keepBest')}</span>
                  </div>
                  <ul>
                    {g.files.map((f) => {
                      const isKeep = f.path === g.suggested_keep;
                      const isSel = similarSelected.has(f.path);
                      const lockLast = !isSel && selectedInGroup === g.files.length - 1;
                      return (
                        <li key={f.path} className={cx('group flex items-center gap-3 px-4 py-2.5 border-b border-line last:border-0', isSel ? 'bg-subtle/70' : '')}>
                          <span title={isKeep ? t('dup.similar.suggestedKeep') : lockLast ? t('dup.lockHint') : undefined}>
                            <Checkbox checked={isKeep ? false : isSel} onChange={() => toggleSimilar(f.path, g.suggested_keep)} disabled={isKeep || lockLast} label={f.path} />
                          </span>
                          <div className="flex-1 min-w-0">
                            <p className="text-small text-fg truncate font-mono text-caption" title={f.path}>{f.path}</p>
                            <p className="text-caption text-fg-faint mt-0.5">{f.width}×{f.height} · {formatBytes(f.size)} · {formatDate(f.modified)}</p>
                          </div>
                          <span className="w-28 flex justify-end">{isKeep ? <Badge tone="success">{t('dup.similar.badgeKeep')}</Badge> : isSel ? <Badge tone="warning">{t('dup.similar.quarantineBadge')}</Badge> : <Badge tone="neutral">{t('dup.similar.candidate')}</Badge>}</span>
                          <IconButton icon={FolderSearch} label={t('common.show')} onClick={() => void openInExplorer(f.path).catch(()=>{})} />
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {selected.size > 0 && (
        <div className="fixed bottom-16 left-[calc(236px+50%)] -translate-x-1/2 z-30 animate-slide-up">
          <div className="flex items-center gap-4 pl-5 pr-2 py-2 rounded-lg bg-surface border border-line shadow-overlay">
            <span className="text-small text-fg tabular">
              {t('dup.selected').replace('{n}', String(selected.size)).replace('{size}', formatBytes(selectedBytes))}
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
        title={t('dup.modal.title')}
        description={t('dup.modal.desc').replace('{n}', String(selected.size)).replace('{size}', formatBytes(selectedBytes))}
        details={Array.from(selected)}
        confirmText={t('large.move')}
      />
    </Page>
  );
};



