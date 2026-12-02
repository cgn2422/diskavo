import React, { useEffect, useState } from 'react';
import { FolderOpen, Play, Square, ShieldCheck, ShieldAlert, HardDrive, FolderSearch, ExternalLink, File, Folder, TriangleAlert, Info, Save, Bookmark } from 'lucide-react';
import { ScanProgress, ScanResult } from '../types';
import { formatBytes, formatDate, formatDuration, openInExplorer } from '../api';
import { ScanProgressBar } from '../components/ScanProgressBar';
import { Banner, Button, Card, EmptyState, IconButton, Page, PageHeader, Select, Stat, TextField, table, cx } from '../components/ui';
import { categoryColor } from '../labels';
import { estimateEta, getPathHint } from '../insights';
import { loadProfiles, saveProfiles, ScanProfile } from '../store';
import { useI18n } from '../i18n';
import { FolderTree } from '../components/FolderTree';

interface ScanAnalysisPageProps {
  currentScan: ScanResult | null;
  selectedPath: string;
  isScanning: boolean;
  scanProgress: ScanProgress | null;
  scanStartedAt: number | null;
  /** Failures (e.g. executable-file block) are surfaced as a toast on the App side. */
  onOpenFile: (path: string) => void;
  onPickFolder: () => void;
  onStartScan: (path: string, exclusions?: string[]) => void;
  onCancelScan: () => void;
  isElevated: boolean;
  backupPrivilege: boolean;
  isAdminLaunching: boolean;
  onStartAdminScan: (path: string) => void;
}

export const ScanAnalysisPage: React.FC<ScanAnalysisPageProps> = ({
  currentScan,
  selectedPath,
  isScanning,
  scanProgress,
  scanStartedAt,
  onOpenFile,
  onPickFolder,
  onStartScan,
  onCancelScan,
  isElevated,
  backupPrivilege,
  isAdminLaunching,
  onStartAdminScan,
}) => {
  const { t, lang } = useI18n();
  const locale = lang === 'tr' ? 'tr-TR' : 'en-GB';
  const [customPath, setCustomPath] = useState(selectedPath || '');
  const [exclusionsText, setExclusionsText] = useState('');
  const [profiles, setProfiles] = useState<ScanProfile[]>(() => loadProfiles());
  const [profileId, setProfileId] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const eta = estimateEta(scanProgress, scanStartedAt, t, lang === 'tr');
  const exclusions = exclusionsText.split(/\n|,|;/).map((s) => s.trim()).filter(Boolean);

  useEffect(() => {
    if (selectedPath) setCustomPath(selectedPath);
  }, [selectedPath]);

  // Sürükle-bırak (Tauri file-drop olayı; web'de de metin/yol bırakılabilir)
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { getCurrentWebview } = await import('@tauri-apps/api/webview');
        unlisten = await getCurrentWebview().onDragDropEvent((event) => {
          if (event.payload.type === 'drop' && event.payload.paths?.[0]) {
            setCustomPath(event.payload.paths[0]);
          }
        });
      } catch { /* web/demo environment */ }
    })();
    return () => { unlisten?.(); };
  }, []);

  const saveProfile = () => {
    if (!customPath.trim()) return;
    const name = customPath.split(/[\\/]/).filter(Boolean).pop() || customPath;
    const p: ScanProfile = { id: String(Date.now()), name, path: customPath, exclusions };
    const next = [p, ...profiles.filter((x) => x.path !== p.path)].slice(0, 8);
    setProfiles(next); saveProfiles(next); setProfileId(p.id);
  };
  const applyProfile = (id: string) => {
    setProfileId(id);
    const p = profiles.find((x) => x.id === id); if (!p) return;
    setCustomPath(p.path); setExclusionsText(p.exclusions.join('\n'));
  };

  const canStart = customPath.trim().length > 0 && !isAdminLaunching;
  const topFiles = currentScan ? currentScan.top_files.slice(0, 10) : [];
  const folders = currentScan ? currentScan.top_folders.slice(0, 12) : [];
  const maxFolder = folders.reduce((m, f) => Math.max(m, f.size), 0);
  const categories = currentScan
    ? [...currentScan.category_stats].sort((a, b) => b.total_size - a.total_size).filter((c) => c.total_size > 0)
    : [];

  return (
    <Page>
      <PageHeader title={t('scan.title')} description={t('scan.desc')} />

      <Card>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (canStart && !isScanning) onStartScan(customPath, exclusions);
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <TextField icon={HardDrive} mono value={customPath} onChange={(e) => setCustomPath(e.target.value)} placeholder={t('scan.placeholder')} aria-label={t('scan.path')} className="flex-1 min-w-[280px]" />
            <Button type="button" icon={FolderOpen} onClick={onPickFolder} disabled={isScanning}>{t('common.browse')}</Button>
            {isScanning ? (
              <Button type="button" variant="danger" icon={Square} onClick={onCancelScan}>{t('common.cancel')}</Button>
            ) : (
              <>
                {!isElevated && (
                  <Button type="button" variant="ghost" icon={ShieldCheck} onClick={() => onStartAdminScan(customPath)} disabled={!canStart} loading={isAdminLaunching} title={t('scan.adminTitle')}>{t('scan.admin')}</Button>
                )}
                <Button type="submit" variant="primary" icon={Play} disabled={!canStart}>{t('common.analyze')}</Button>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex-1 min-w-[260px]">
              <span className="block text-caption text-fg-faint mb-1">{t('scan.exclusions')}</span>
              <textarea value={exclusionsText} onChange={(e) => setExclusionsText(e.target.value)} rows={2} className="w-full rounded-md border border-line bg-surface px-3 py-2 text-caption font-mono text-fg outline-none focus:border-accent focus:ring-2 focus:ring-accent/20" placeholder={t('scan.exclusionsPlaceholder')} />
            </label>
            <div className="flex items-center gap-2 pb-0.5">
              {profiles.length > 0 && (
                <Select aria-label={t('scan.profiles')} value={profileId} onChange={(e) => applyProfile(e.target.value)} options={[{ value: '', label: t('scan.profiles') }, ...profiles.map((p) => ({ value: p.id, label: `${p.name} (${p.path})` }))]} />
              )}
              <Button type="button" variant="ghost" icon={Save} onClick={saveProfile} disabled={!canStart} title={t('scan.saveProfileTitle')}>{t('scan.saveProfile')}</Button>
            </div>
          </div>
          {exclusions.length > 0 && <p className="text-caption text-fg-muted flex items-center gap-1.5"><Bookmark className="w-3.5 h-3.5" /> {t('scan.exclusionRules').replace('{n}', String(exclusions.length))}</p>}
        </form>

        <p className="mt-3 flex items-center gap-2 text-caption text-fg-muted">
          {isElevated ? (
            <>
              <ShieldCheck className="w-3.5 h-3.5 text-success" aria-hidden />
              {backupPrivilege ? t('scan.mode.adminOk') : t('scan.mode.adminPartial')}
            </>
          ) : (
            <>
              <ShieldAlert className="w-3.5 h-3.5 text-fg-faint" aria-hidden />
              {t('scan.mode.adminOff')}
            </>
          )}
        </p>

        {isScanning && <ScanProgressBar progress={scanProgress} label={t('scan.scanning')} hint={eta} embedded />}
      </Card>

      {currentScan ? (
        <>
          <Card padded={false}>
            <div className="grid grid-cols-2 md:grid-cols-4 divide-x divide-line">
              <div className="px-5 py-4">
                <Stat label={t('scan.stat.files')} value={currentScan.total_files.toLocaleString(locale)} />
              </div>
              <div className="px-5 py-4">
                <Stat label={t('scan.stat.size')} value={formatBytes(currentScan.total_bytes)} />
              </div>
              <div className="px-5 py-4">
                <Stat label={t('scan.stat.duration')} value={formatDuration(currentScan.duration_ms)} />
              </div>
              <div className="px-5 py-4">
                <Stat
                  label={t('scan.stat.errors')}
                  value={currentScan.errors.length.toLocaleString(locale)}
                  tone={currentScan.errors.length > 0 ? 'warning' : undefined}
                />
              </div>
            </div>
            <p className="px-5 py-2.5 border-t border-line font-mono text-caption text-fg-faint truncate selectable" title={currentScan.root_path}>
              {currentScan.root_path}
            </p>
          </Card>

          {currentScan.errors.length > 0 && (
            <Banner
              tone="warning"
              icon={TriangleAlert}
              title={t('scan.errors.title').replace('{n}', currentScan.errors.length.toLocaleString(locale))}
              action={
                <Button size="sm" variant="ghost" onClick={() => setShowErrors((s) => !s)}>
                  {showErrors ? t('scan.errors.hide') : t('scan.errors.details')}
                </Button>
              }
            >
              {t('scan.errors.desc')}
              {showErrors && (
                <ul className="mt-3 max-h-40 overflow-y-auto rounded-md bg-surface border border-line px-3 py-2 space-y-1">
                  {currentScan.errors.map((err, idx) => (
                    <li key={idx} className="font-mono text-caption text-fg-muted selectable">
                      {err}
                    </li>
                  ))}
                </ul>
              )}
            </Banner>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-[1fr_1.3fr] gap-6">
            <Card title={t('scan.cat.title')} description={t('scan.cat.desc')}>
              <div className="flex h-3 w-full rounded-md overflow-hidden bg-subtle gap-px" aria-hidden>
                {categories.map((c) => {
                  const pct = currentScan.total_bytes > 0 ? (c.total_size / currentScan.total_bytes) * 100 : 0;
                  return pct >= 0.4 ? <div key={c.category} className={categoryColor[c.category]} style={{ width: `${pct}%` }} /> : null;
                })}
              </div>
              <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2" aria-hidden>
                {categories.slice(0, 6).map((c) => {
                  const pct = currentScan.total_bytes > 0 ? (c.total_size / currentScan.total_bytes) * 100 : 0;
                  return (
                    <div key={c.category} className="rounded-md border border-line/70 bg-subtle/40 px-2.5 py-2" style={{ minHeight: `${Math.max(44, pct * 1.2)}px` }}>
                      <div className="flex items-center gap-1.5">
                        <span className={cx('w-2 h-2 rounded-[3px]', categoryColor[c.category])} />
                        <span className="text-caption font-medium text-fg truncate">{t(`category.${c.category}`)}</span>
                      </div>
                      <p className="mt-1 text-caption text-fg-muted tabular">{formatBytes(c.total_size)} · {t('scan.percent').replace('{n}', pct.toLocaleString(locale, { maximumFractionDigits: 0 }))}</p>
                    </div>
                  );
                })}
              </div>
              <ul className="mt-3 divide-y divide-line">
                {categories.map((c) => {
                  const pct = currentScan.total_bytes > 0 ? (c.total_size / currentScan.total_bytes) * 100 : 0;
                  return (
                    <li key={c.category} className="flex items-center gap-3 py-2 text-small">
                      <span className={cx('w-2.5 h-2.5 rounded-[3px] shrink-0', categoryColor[c.category])} aria-hidden />
                      <span className="flex-1 text-fg">{t(`category.${c.category}`)}</span>
                      <span className="text-fg-faint tabular w-20 text-right">{t('scan.files').replace('{n}', c.count.toLocaleString(locale))}</span>
                      <span className="text-fg-muted tabular w-12 text-right">{t('scan.percent').replace('{n}', pct.toLocaleString(locale, { maximumFractionDigits: pct < 10 ? 1 : 0 }))}</span>
                      <span className="text-fg font-medium tabular w-20 text-right">{formatBytes(c.total_size)}</span>
                    </li>
                  );
                })}
              </ul>
            </Card>

            <Card title={t('scan.folders.title')} description={t('scan.folders.desc')} padded={false}>
              {folders.length > 0 ? (
                <ul className="border-t border-line">
                  {folders.map((f) => {
                    const hint = getPathHint(f.path, f.name);
                    return (
                    <li key={f.path} className="group flex items-start gap-3 px-5 py-2.5 border-b border-line last:border-0 hover:bg-subtle/70">
                      <Folder className="w-4 h-4 text-fg-faint shrink-0 mt-0.5" aria-hidden />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="text-small font-medium text-fg truncate" title={f.path}>
                            {f.name}
                          </span>
                          <span className="text-small font-medium text-fg tabular shrink-0">{formatBytes(f.size)}</span>
                        </div>
                        <div className="mt-1 h-1 rounded-full bg-subtle overflow-hidden">
                          <div className="h-full bg-accent/70 rounded-full" style={{ width: `${maxFolder ? (f.size / maxFolder) * 100 : 0}%` }} />
                        </div>
                        <p className="mt-1 text-caption text-fg-faint tabular">
                          {t('scan.folder.meta').replace('{n}', f.file_count.toLocaleString(locale)).replace('{m}', f.dir_count.toLocaleString(locale))}
                        </p>
                        {hint && (
                          <p className="mt-1.5 text-caption text-fg-muted flex gap-1.5 items-start" title={t(`hint.${hint.id}.detail`)}>
                            <Info className="w-3.5 h-3.5 text-accent shrink-0 mt-px" aria-hidden />
                            <span><span className="font-medium text-fg">{t(`hint.${hint.id}.title`)}:</span> {t(`hint.${hint.id}.detail`)}</span>
                          </p>
                        )}
                      </div>
                      <IconButton icon={ExternalLink} label={t('common.show')} onClick={() => void openInExplorer(f.path).catch(()=>{})} className="opacity-60 group-hover:opacity-100 mt-0.5" />
                    </li>
                  );})}
                </ul>
              ) : (
                <EmptyState icon={Folder} title={t('scan.folder.noSub')} />
              )}
            </Card>
          </div>

          {currentScan.top_folders.length > 0 && (
            <Card title={t('scan.tree.title')} description={t('scan.tree.desc')}>
              <FolderTree folders={currentScan.top_folders} root={currentScan.root_path} />
            </Card>
          )}

          {currentScan.extension_stats.length > 0 && (
            <Card title={t('scan.ext.title')} description={t('scan.ext.desc')} padded={false}>
              <table className={table.wrap}>
                <thead className={table.head}><tr><th className={table.th}>{t('scan.ext.col.ext')}</th><th className={`${table.th} text-right`}>{t('scan.ext.col.files')}</th><th className={`${table.th} text-right`}>{t('scan.ext.col.size')}</th></tr></thead>
                <tbody>
                  {[...currentScan.extension_stats].sort((a,b)=>b.total_size-a.total_size).slice(0,12).map((e) => (
                    <tr key={e.extension} className={table.row}>
                      <td className={`${table.td} font-mono`}>{e.extension}</td>
                      <td className={`${table.td} text-right tabular`}>{e.count.toLocaleString(locale)}</td>
                      <td className={`${table.td} text-right tabular font-medium`}>{formatBytes(e.total_size)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          <Card title={t('scan.top.title')} padded={false}>
            {topFiles.length > 0 ? (
              <table className={table.wrap}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>{t('scan.top.col.file')}</th>
                    <th className={table.th}>{t('scan.top.col.type')}</th>
                    <th className={table.th}>{t('scan.top.col.modified')}</th>
                    <th className={`${table.th} text-right`}>{t('scan.top.col.size')}</th>
                    <th className={`${table.th} w-24`}>
                      <span className="sr-only">{t('scan.top.col.actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {topFiles.map((file) => {
                    const hint = getPathHint(file.path, file.name);
                    return (
                    <tr key={file.path} className={cx(table.row, 'group')}>
                      <td className={`${table.td} max-w-[420px]`}>
                        <div className="flex items-center gap-2.5 min-w-0">
                          <File className="w-4 h-4 text-fg-faint shrink-0" aria-hidden />
                          <div className="min-w-0">
                            <p className="font-medium truncate" title={file.name}>
                              {file.name}
                            </p>
                            <p className="font-mono text-caption text-fg-faint truncate selectable" title={file.path}>
                              {file.path}
                            </p>
                            {hint && <p className="text-caption text-accent mt-0.5 truncate" title={t(`hint.${hint.id}.detail`)}>{t(`hint.${hint.id}.title`)}: {t(`hint.${hint.id}.detail`)}</p>}
                          </div>
                        </div>
                      </td>
                      <td className={`${table.td} text-fg-muted whitespace-nowrap`}>{t(`category.${file.category}`)}</td>
                      <td className={`${table.td} text-fg-muted whitespace-nowrap tabular`}>{formatDate(file.modified_timestamp)}</td>
                      <td className={`${table.td} text-right font-medium tabular whitespace-nowrap`}>{formatBytes(file.size)}</td>
                      <td className={`${table.td} text-right`}>
                        <div className="flex justify-end gap-0.5 opacity-60 group-hover:opacity-100 transition-opacity">
                          <IconButton icon={FolderSearch} label={t('common.show')} onClick={() => void openInExplorer(file.path).catch(()=>{})} />
                          <IconButton icon={ExternalLink} label={t('large.open')} onClick={() => { void onOpenFile(file.path); }} />
                        </div>
                      </td>
                    </tr>
                  );})}
                </tbody>
              </table>
            ) : (
              <EmptyState icon={File} title={t('scan.noFiles.title')} description={t('scan.noFiles.desc')} />
            )}
          </Card>
        </>
      ) : (
        !isScanning && (
          <Card>
            <EmptyState
              icon={HardDrive}
              title={t('scan.empty.title')}
              description={t('scan.empty.desc')}
            />
          </Card>
        )
      )}
    </Page>
  );
};



