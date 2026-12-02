import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { PackageMinus, RefreshCw, Search, ExternalLink, FolderOpen, Info, Eraser, X, AlertTriangle } from 'lucide-react';
import { Card, Button, EmptyState, Checkbox, IconButton, Badge, cx } from './ui';
import { getInstalledApps, launchUninstaller, openInExplorer, formatBytes, findAppLeftovers, getIconForInstalledApp, getIconForCommand, removeAppLeftovers } from '../api';
import type { InstalledApp, AppLeftover } from '../types';
import { useI18n } from '../i18n';

interface Props {
  /** Card title; when omitted the default is used. */
  title?: string;
  description?: string;
}

/** Lists all installed applications with search, refresh and uninstall options.
 *  Shared by the Uninstall page and the App Library. */
export const InstalledAppsTable: React.FC<Props> = ({ title, description }) => {
  const { t, lang } = useI18n();
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [scanningAppId, setScanningAppId] = useState<string | null>(null);
  const [leftoversApp, setLeftoversApp] = useState<InstalledApp | null>(null);
  const [leftovers, setLeftovers] = useState<AppLeftover[]>([]);
  const [leftoverSelected, setLeftoverSelected] = useState<Set<string>>(new Set());
  const [leftoverModalOpen, setLeftoverModalOpen] = useState(false);
  const [leftoverBusy, setLeftoverBusy] = useState(false);
  const iconFetched = useRef<Set<string>>(new Set());
  const locale = lang === 'tr' ? 'tr-TR' : 'en-GB';

  const load = async () => {
    setLoading(true); setMsg(null);
    try {
      const list = await getInstalledApps();
      setApps(list);
    } catch(e:any){ setMsg(String(e)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  useEffect(() => {
    let cancelled = false;
    const queue = apps.filter((a) => !iconFetched.current.has(a.id) && !a.icon);
    if (queue.length === 0) return;
    queue.forEach((a) => iconFetched.current.add(a.id));
    const run = async () => {
      const concurrency = 4;
      let idx = 0;
      const worker = async () => {
        while (idx < queue.length && !cancelled) {
          const cur = queue[idx++];
          try {
            let icon = await getIconForInstalledApp(cur.install_location || '', cur.uninstall_string || '', cur.display_icon || '');
            if (!icon) {
            // Some applications can't resolve the uninstall/display icon; try the command path instead
              icon = await getIconForCommand(cur.uninstall_string || '');
            }
            if (!icon && cur.install_location) {
              icon = await getIconForCommand(cur.install_location);
            }
            if (!cancelled && icon) {
              setApps((prev) => prev.map((a) => (a.id === cur.id && !a.icon ? { ...a, icon } : a)));
            }
          } catch { /* ignore */ }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
    };
    void run();
    return () => { cancelled = true; };
  }, [apps]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return apps;
    return apps.filter(a => [a.name, a.publisher, a.version].join(' ').toLowerCase().includes(s));
  }, [apps, q]);

  const uninstall = async (app: InstalledApp) => {
    setBusy(app.id); setMsg(null);
    try { await launchUninstaller(app.uninstall_string); setMsg(t('uninstall.msg.started').replace('{name}', app.name)); }
    catch(e:any){ setMsg(String(e)); }
    finally { setBusy(null); }
  };

  const scanLeftovers = async (app: InstalledApp) => {
    setScanningAppId(app.id);
    setMsg(null);
    try {
      const found = await findAppLeftovers(app.name, app.publisher || '', app.install_location || '');
      if (!found || found.length === 0) {
        setMsg(t('uninstall.leftovers.none').replace('{name}', app.name));
        return;
      }
      setLeftoversApp(app);
      setLeftovers(found);
      setLeftoverSelected(new Set(found.map(f => f.id)));
      setLeftoverModalOpen(true);
    } catch (e: any) {
      setMsg(String(e));
    } finally {
      setScanningAppId(null);
    }
  };

  const toggleLeftover = (id: string) => {
    setLeftoverSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const confirmRemoveLeftovers = async () => {
    if (!leftoversApp || leftovers.length === 0) return;
    const selected = leftovers.filter(l => leftoverSelected.has(l.id));
    if (selected.length === 0) return;
    setLeftoverBusy(true);
    try {
      const res = await removeAppLeftovers(selected);
      const parts: string[] = [];
      if (res.quarantined > 0) parts.push(t('uninstall.leftovers.quarantined').replace('{n}', String(res.quarantined)));
      if (res.removed > 0) parts.push(t('uninstall.leftovers.registryRemoved').replace('{n}', String(res.removed)));
      const nothing = t('uninstall.leftovers.nothing');
      const ok = res.errors.length === 0;
      setMsg(ok
        ? t('uninstall.leftovers.done').replace('{name}', leftoversApp.name).replace('{parts}', parts.join(', ') || nothing)
        : t('uninstall.leftovers.partial').replace('{name}', leftoversApp.name).replace('{parts}', parts.join(', ') || nothing).replace('{errors}', res.errors.slice(0, 3).join('; ') + (res.errors.length > 3 ? ` (+${res.errors.length - 3})` : '')));
      setLeftoverModalOpen(false);
      setLeftovers([]);
      setLeftoverSelected(new Set());
      setLeftoversApp(null);
    } catch (e: any) {
      setMsg(String(e));
    } finally {
      setLeftoverBusy(false);
    }
  };

  const selectedLeftovers = leftovers.filter(l => leftoverSelected.has(l.id));
  const leftoverTotal = selectedLeftovers.reduce((s, l) => s + l.size, 0);

  return (
    <>
      <Card padded={false} title={title} description={description}>
        <div className="flex flex-wrap items-center gap-3 px-5 py-4 border-b border-line">
          <div className="relative flex-1 min-w-[220px] max-w-xl">
            <Search className="w-4 h-4 text-fg-faint absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={q} onChange={e=>setQ(e.target.value)} placeholder={t('uninstall.search')} className="w-full bg-canvas border border-line rounded-md pl-9 pr-3 py-2 text-small focus:outline-none focus:ring-2 focus:ring-accent/30" />
          </div>
          <span className="text-small text-fg-muted">{t('uninstall.count').replace('{n}', filtered.length.toLocaleString(locale))}</span>
          <Button size="sm" variant="ghost" icon={RefreshCw} onClick={load} loading={loading}>{t('common.refresh')}</Button>
        </div>
        {msg && <div className="px-5 py-3 text-small text-fg-muted border-b border-line"><span className="inline-flex items-start gap-2"><Info className="w-4 h-4 text-fg-faint mt-0.5 shrink-0" />{msg}</span></div>}
        {filtered.length === 0 ? <EmptyState icon={PackageMinus} title={loading ? t('common.loading') : t('uninstall.none')} /> : (
          <ul className="divide-y divide-line max-h-[560px] overflow-auto">
            {filtered.map(app => (
              <li key={app.id} className="px-5 py-4 flex flex-col sm:flex-row sm:items-center gap-4 hover:bg-subtle/30 transition-colors">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  {app.icon ? (
                    <img src={app.icon} alt="" className="w-10 h-10 rounded-md shrink-0 object-contain bg-canvas border border-line p-1" />
                  ) : (
                    <div className="w-10 h-10 rounded-md shrink-0 bg-subtle border border-line flex items-center justify-center text-sm font-semibold text-fg-muted">
                      {(app.name || '?').trim().charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="font-medium text-fg truncate" title={app.name}>{app.name}</p>
                      {app.version && <span className="text-caption text-fg-faint">{app.version}</span>}
                    </div>
                    <p className="text-small text-fg-muted mt-0.5 truncate" title={app.publisher || ''}>{app.publisher || t('uninstall.publisher.unknown')}</p>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-caption text-fg-faint">
                      {app.size_bytes ? <span>{formatBytes(app.size_bytes)}</span> : null}
                      {app.install_date ? <span>{t('uninstall.installed.on').replace('{date}', app.install_date)}</span> : null}
                    </div>
                    {app.install_location && <p className="text-caption text-fg-faint font-mono truncate mt-1" title={app.install_location}>{app.install_location}</p>}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:justify-end shrink-0">
                  {app.install_location && <Button size="sm" variant="ghost" icon={FolderOpen} onClick={async ()=>{ try { await openInExplorer(app.install_location!); } catch(e:any){ setMsg(String(e)); } }}>{t('uninstall.location')}</Button>}
                  <Button size="sm" variant="ghost" icon={Eraser} loading={scanningAppId===app.id} onClick={()=>scanLeftovers(app)} title={t('uninstall.leftovers.tip')}>{t('uninstall.leftovers.title')}</Button>
                  <Button size="sm" variant="secondary" icon={ExternalLink} loading={busy===app.id} onClick={()=>uninstall(app)}>{t('uninstall.uninstall')}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {leftoverModalOpen && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/40 dark:bg-black/60 animate-fade-in"
          onMouseDown={(e) => { if (e.target === e.currentTarget && !leftoverBusy) { setLeftoverModalOpen(false); setLeftovers([]); setLeftoverSelected(new Set()); setLeftoversApp(null); } }}
        >
          <div role="dialog" aria-modal="true" className="w-full max-w-[720px] bg-surface border border-line rounded-lg shadow-overlay animate-pop-in overflow-hidden">
            <div className="flex items-start gap-3 px-5 pt-5">
              <div className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 bg-warning-soft text-warning">
                <AlertTriangle className="w-[18px] h-[18px]" aria-hidden />
              </div>
              <div className="flex-1 min-w-0 pt-0.5">
                <h3 className="text-heading font-semibold text-fg">{leftoversApp ? t('uninstall.leftovers.modal.title').replace('{name}', leftoversApp.name) : t('uninstall.leftovers.modal.titleGeneric')}</h3>
                <p className="mt-1 text-small text-fg-muted">{t('uninstall.leftovers.modal.desc').replace('{n}', String(leftovers.length))}</p>
              </div>
              <IconButton icon={X} label={t('common.close')} onClick={() => { if (!leftoverBusy) { setLeftoverModalOpen(false); setLeftovers([]); setLeftoverSelected(new Set()); setLeftoversApp(null); } }} disabled={leftoverBusy} className="-mr-2 -mt-1" />
            </div>

            <div className="mx-5 mt-3 flex items-center justify-between gap-3 text-small">
              <span className="text-fg-muted">{t('uninstall.leftovers.selected').replace('{n}', String(selectedLeftovers.length)).replace('{total}', String(leftovers.length))}{leftoverTotal > 0 ? t('uninstall.leftovers.files').replace('{size}', formatBytes(leftoverTotal)) : ''}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setLeftoverSelected(new Set(leftovers.map(l => l.id)))} disabled={leftoverBusy}>{t('uninstall.leftovers.selectAll')}</Button>
                <Button size="sm" variant="ghost" onClick={() => setLeftoverSelected(new Set())} disabled={leftoverBusy}>{t('uninstall.leftovers.clearSelection')}</Button>
              </div>
            </div>

            <ul className="mx-5 mt-3 max-h-[360px] overflow-y-auto rounded-md border border-line bg-subtle divide-y divide-line">
              {leftovers.map((l) => {
                const checked = leftoverSelected.has(l.id);
                const kindLabel = l.kind === 'registry' ? t('uninstall.leftovers.kind.registry') : l.kind === 'folder' ? t('uninstall.leftovers.kind.folder') : t('uninstall.leftovers.kind.file');
                const kindTone = l.kind === 'registry' ? 'warning' : 'neutral';
                return (
                  <li key={l.id} className={cx('flex items-start gap-3 px-3 py-2.5', checked ? 'bg-surface/60' : '')}>
                    <span className="mt-0.5"><Checkbox checked={checked} onChange={() => toggleLeftover(l.id)} label={l.path} /></span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge tone={kindTone as any}>{kindLabel}</Badge>
                        {l.kind !== 'registry' && <span className="text-caption text-fg-faint tabular">{formatBytes(l.size)}</span>}
                        {l.kind === 'registry' && <span className="text-caption text-warning">{t('uninstall.leftovers.registryPermanent')}</span>}
                      </div>
                      <p className="font-mono text-caption text-fg mt-1 break-all selectable" title={l.path}>{l.path}</p>
                      <p className="text-caption text-fg-muted mt-0.5">{l.reason}</p>
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="flex justify-end gap-2 px-5 py-4 mt-4 bg-subtle border-t border-line">
              <Button variant="secondary" onClick={() => { if (!leftoverBusy) { setLeftoverModalOpen(false); setLeftovers([]); setLeftoverSelected(new Set()); setLeftoversApp(null); } }} disabled={leftoverBusy}>{t('common.dismiss')}</Button>
              <Button variant="primary" onClick={confirmRemoveLeftovers} disabled={selectedLeftovers.length === 0} loading={leftoverBusy}>{t('uninstall.leftovers.clean').replace('{n}', String(selectedLeftovers.length))}</Button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
};
