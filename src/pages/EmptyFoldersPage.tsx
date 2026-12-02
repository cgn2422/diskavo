import React, { useState } from 'react';
import { FolderOpen, FolderX, Play, Search, ExternalLink, Trash2 } from 'lucide-react';
import { EmptyFolderResult } from '../types';
import { findEmptyFolders, openInExplorer, deleteEmptyFolders } from '../api';
import { Button, Card, Checkbox, EmptyState, IconButton, Page, PageHeader, TextField } from '../components/ui';
import { Modal } from '../components/Modal';
import { VirtualList } from '../components/VirtualList';
import { useI18n } from '../i18n';

export const EmptyFoldersPage: React.FC<{ selectedPath: string; onPickFolder: () => void; onNotify?: (message: string, isError?: boolean) => void }> = ({ selectedPath, onPickFolder, onNotify }) => {
  const { t } = useI18n();
  const [path, setPath] = useState(selectedPath || '');
  const [result, setResult] = useState<EmptyFolderResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  React.useEffect(() => { if (selectedPath) setPath(selectedPath); }, [selectedPath]);

  const run = async () => {
    if (!path.trim()) return;
    setLoading(true);
    try { setResult(await findEmptyFolders(path)); setSelected(new Set()); } finally { setLoading(false); }
  };

  const toggle = (f: string) => setSelected((prev) => { const n = new Set(prev); if (n.has(f)) n.delete(f); else n.add(f); return n; });

  const doDelete = async () => {
    if (!result || selected.size === 0) return;
    setDeleting(true);
    try {
      const r = await deleteEmptyFolders(result.root_path, Array.from(selected));
      const skipped = selected.size - r.affected_count;
      onNotify?.(
        t('empty.deleted').replace('{n}', String(r.affected_count)) + (skipped > 0 ? ' ' + t('empty.deleteSkipped').replace('{n}', String(skipped)) : ''),
        skipped > 0 && r.affected_count === 0,
      );
      setConfirmOpen(false);
      setResult(await findEmptyFolders(result.root_path));
      setSelected(new Set());
    } catch (e: any) {
      setConfirmOpen(false);
      onNotify?.(String(e?.message ?? e), true);
    } finally {
      setDeleting(false);
    }
  };

  const folders = (result?.folders ?? []).filter((f) => !query || f.toLowerCase().includes(query.toLowerCase()));
  const allVisibleSelected = folders.length > 0 && folders.every((f) => selected.has(f));
  const someVisibleSelected = folders.some((f) => selected.has(f));
  const toggleAllVisible = () => setSelected((prev) => { const n = new Set(prev); if (allVisibleSelected) folders.forEach((f) => n.delete(f)); else folders.forEach((f) => n.add(f)); return n; });

  return (
    <Page>
      <PageHeader title={t('empty.title')} description={t('empty.desc')} />
      <Card>
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); run(); }}>
          <TextField icon={FolderX} mono value={path} onChange={(e) => setPath(e.target.value)} placeholder={t('empty.placeholder')} className="flex-1 min-w-[280px]" />
          <Button type="button" icon={FolderOpen} onClick={onPickFolder}>{t('common.browse')}</Button>
          <Button type="submit" variant="primary" icon={Play} disabled={!path.trim()} loading={loading}>{t('empty.find')}</Button>
        </form>
      </Card>

      {result && (
        <Card title={t('empty.result').replace('{n}', result.folders.length.toLocaleString('tr-TR'))} description={result.root_path} padded={false}
          actions={<TextField icon={Search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('empty.search')} className="w-56" />}>
          {folders.length > 0 ? (
            <div className="border-t border-line">
              <div className="px-5 py-2 flex items-center gap-3 text-overline uppercase font-semibold text-fg-faint bg-subtle/60 border-b border-line">
                <Checkbox checked={allVisibleSelected} indeterminate={someVisibleSelected && !allVisibleSelected} onChange={toggleAllVisible} label={t('empty.selectAll')} />
                {t('empty.col.path')}
              </div>
              <VirtualList
                items={folders}
                rowHeight={40}
                height={Math.min(520, Math.max(160, folders.length * 40))}
                renderRow={(f) => (
                  <div className="h-10 flex items-center gap-3 px-5 border-b border-line hover:bg-subtle/70">
                    <Checkbox checked={selected.has(f)} onChange={() => toggle(f)} label={t('empty.select').replace('{name}', f.split('\\').pop() || f)} />
                    <span className="flex-1 font-mono text-caption text-fg truncate selectable" title={f}>{f}</span>
                    <IconButton icon={ExternalLink} label={t('empty.open')} onClick={() => void openInExplorer(f).catch(()=>{})} />
                  </div>
                )}
              />
            </div>
          ) : (
            <EmptyState icon={FolderX} title={t('empty.none.title')} description={result.folders.length ? t('empty.none.filtered') : t('empty.none.desc')} />
          )}
          {result.errors.length > 0 && <p className="px-5 py-3 text-caption text-warning border-t border-line">{t('empty.errors').replace('{n}', String(result.errors.length))}</p>}
        </Card>
      )}
      {selected.size > 0 && (
        <div className="fixed bottom-16 left-[calc(236px+50%)] -translate-x-1/2 z-30 animate-slide-up">
          <div className="flex items-center gap-4 pl-5 pr-2 py-2 rounded-lg bg-surface border border-line shadow-overlay">
            <span className="text-small text-fg tabular">{t('empty.selected').replace('{n}', String(selected.size))}</span>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>{t('empty.clear')}</Button>
            <Button size="sm" variant="danger" icon={Trash2} onClick={() => setConfirmOpen(true)} disabled={deleting}>{t('empty.delete')}</Button>
          </div>
        </div>
      )}
      <Modal
        isOpen={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => void doDelete()}
        title={t('empty.modal.title')}
        description={t('empty.modal.desc').replace('{n}', String(selected.size))}
        details={Array.from(selected)}
        confirmText={t('empty.delete')}
        isDanger
        isLoading={deleting}
      />
    </Page>
  );
};



