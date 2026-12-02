import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, Lock, Unlock, Eye, EyeOff, Copy, Pencil, Trash2, ShieldCheck, X, Wand2 } from 'lucide-react';
import { Card, Page, PageHeader, Button, IconButton, TextField, EmptyState, cx } from '../components/ui';
import { useI18n } from '../i18n';
import { vaultStatus, vaultUnlock, vaultLock, vaultAdd, vaultUpdate, vaultRemove, vaultGenerate, vaultSetMaster, vaultList, type VaultEntry, type VaultStatus } from '../api';

const emptyEntry = (): VaultEntry => ({ id: crypto.randomUUID(), title: '', username: '', password: '', url: '', notes: '' });

export const VaultPage: React.FC = () => {
  const { t } = useI18n();
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const [masterInput, setMasterInput] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<VaultEntry | null>(null);
  const [showMasterSetup, setShowMasterSetup] = useState(false);
  const [newMaster, setNewMaster] = useState('');
  const [currentMaster, setCurrentMaster] = useState('');
  const [masterMsg, setMasterMsg] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const s = await vaultStatus();
      setStatus(s);
      if (s.unlocked) setEntries(await vaultList());
    } catch {
      setStatus({ unlocked: false, file_exists: false, has_master: false });
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const unlock = async () => {
    setBusy(true);
    setUnlockError('');
    try {
      const list = await vaultUnlock(status?.file_exists ? masterInput : null);
      setEntries(list);
      setStatus({ unlocked: true, file_exists: true, has_master: status?.has_master ?? false });
      setMasterInput('');
    } catch (e: any) {
      setUnlockError(String(e?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const lock = async () => {
    await vaultLock();
    setEntries([]);
    setStatus((s) => (s ? { ...s, unlocked: false } : s));
  };

  const save = async () => {
    if (!editing) return;
    const list = editing.title ? (entries.some((e) => e.id === editing.id) ? await vaultUpdate(editing) : await vaultAdd(editing)) : entries;
    setEntries(list);
    setEditing(null);
  };

  const remove = async (id: string) => {
    if (!confirm(t('vault.deleteConfirm'))) return;
    setEntries(await vaultRemove(id));
  };

  const generate = async () => {
    if (!editing) return;
    const pwd = await vaultGenerate(20);
    setEditing({ ...editing, password: pwd });
  };

  const copyWithClear = async (id: string, value: string) => {
    try {
      await navigator.clipboard?.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => {
        void navigator.clipboard?.writeText('');
        setCopiedId((v) => (v === id ? null : v));
      }, 10000);
    } catch { /* ignore */ }
  };

  const filtered = entries.filter((e) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [e.title, e.username, e.url, e.notes].join(' ').toLowerCase().includes(q);
  });

  const masterForm = showMasterSetup && (
    <div className="space-y-2 border border-line rounded-md p-3 bg-subtle/40">
      <p className="text-small font-medium text-fg">{t('vault.setMaster')}</p>
      <p className="text-caption text-fg-faint">{t('vault.masterHint')}</p>
      {status?.file_exists && (
        <TextField value={currentMaster} onChange={(e) => setCurrentMaster(e.target.value)} placeholder={t('vault.masterPlaceholder')} type="password" autoComplete="off" />
      )}
      <TextField value={newMaster} onChange={(e) => setNewMaster(e.target.value)} placeholder={t('vault.masterPlaceholder')} type="password" autoComplete="new-password" />
      <div className="flex gap-2">
        <Button size="sm" variant="primary" onClick={async () => {
          setMasterMsg('');
          try {
            await vaultSetMaster(newMaster || null, status?.file_exists ? currentMaster : null);
            setMasterMsg(t('vault.master') === 'Ana parola' ? 'Kaydedildi' : 'Saved');
            setNewMaster(''); setCurrentMaster(''); setShowMasterSetup(false);
            void refresh();
          } catch (e: any) {
            setMasterMsg(String(e?.message ?? e));
          }
        }}>{t('vault.save')}</Button>
        {status?.file_exists && status?.has_master && (
          <Button size="sm" variant="danger-soft" onClick={async () => { await vaultSetMaster(null, currentMaster); setMasterMsg(t('vault.removeMaster')); void refresh(); }}>{t('vault.removeMaster')}</Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setShowMasterSetup(false)}>{t('common.dismiss')}</Button>
      </div>
      {masterMsg && <p className="text-caption text-fg-faint">{masterMsg}</p>}
    </div>
  );

  if (status?.unlocked) {
    return (
      <Page>
        <PageHeader
          title={t('vault.title')}
          description={t('vault.desc')}
          actions={
            <div className="flex items-center gap-2">
              <span className="text-caption text-fg-muted tabular">{t('vault.entries').replace('{n}', String(entries.length))}</span>
              <Button size="sm" variant="secondary" icon={Lock} onClick={lock}>{t('vault.lock')}</Button>
            </div>
          }
        />
        <div className="flex flex-wrap items-center gap-2">
          <TextField value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('clipboard.search')} className="max-w-xs" />
          <Button size="sm" variant="primary" icon={Plus} onClick={() => setEditing(emptyEntry())}>{t('vault.add')}</Button>
          <Button size="sm" variant="secondary" icon={ShieldCheck} onClick={() => setShowMasterSetup((v) => !v)}>{t('vault.setMaster')}</Button>
        </div>
        {masterForm}

        {editing && (
          <Card title={t('vault.add')} actions={<IconButton icon={X} label={t('common.close')} onClick={() => setEditing(null)} />}>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <TextField value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} placeholder={t('vault.titlePlaceholder')} aria-label={t('vault.title_field')} autoFocus />
              <TextField value={editing.username} onChange={(e) => setEditing({ ...editing, username: e.target.value })} placeholder={t('vault.username')} aria-label={t('vault.username')} autoComplete="off" />
              <div className="flex gap-2 md:col-span-2">
                <TextField className="flex-1" value={editing.password} onChange={(e) => setEditing({ ...editing, password: e.target.value })} placeholder={t('vault.password')} aria-label={t('vault.password')} autoComplete="off" />
                <Button size="md" variant="secondary" icon={Wand2} onClick={generate} title={t('vault.generate')}>{t('vault.generate')}</Button>
              </div>
              <TextField value={editing.url} onChange={(e) => setEditing({ ...editing, url: e.target.value })} placeholder={t('vault.url')} aria-label={t('vault.url')} autoComplete="off" className="md:col-span-2" />
              <textarea
                value={editing.notes}
                onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                placeholder={t('vault.notesPlaceholder')}
                aria-label={t('vault.notes')}
                rows={3}
                className="md:col-span-2 bg-canvas border border-line rounded-md px-3 py-2 text-small text-fg placeholder:text-fg-faint focus:border-line-strong outline-none focus:ring-2 focus:ring-accent/20"
              />
            </div>
            <div className="mt-3 flex gap-2">
              <Button variant="primary" onClick={save} disabled={!editing.title.trim()}>{t('vault.save')}</Button>
              <Button variant="ghost" onClick={() => setEditing(null)}>{t('common.dismiss')}</Button>
            </div>
          </Card>
        )}

        {filtered.length === 0 ? (
          <Card>
            <EmptyState icon={KeyRound} title={t('vault.empty.title')} description={t('vault.empty.desc')} />
          </Card>
        ) : (
          <div className="space-y-2">
            {filtered.map((e) => (
              <Card key={e.id} padded={false}>
                <div className="px-4 py-3 flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-small font-medium text-fg truncate" title={e.title}>{e.title}</p>
                    <p className="text-caption text-fg-faint truncate" title={e.username}>{e.username}</p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button onClick={() => setRevealed((s) => { const n = new Set(s); n.has(e.id) ? n.delete(e.id) : n.add(e.id); return n; })} className="w-8 h-8 inline-flex items-center justify-center rounded-md text-fg-faint hover:text-fg hover:bg-hover" title={revealed.has(e.id) ? t('vault.hide') : t('vault.reveal')} aria-label={revealed.has(e.id) ? t('vault.hide') : t('vault.reveal')}>
                      {revealed.has(e.id) ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                    <button onClick={() => copyWithClear(e.id, e.password)} className={cx('w-8 h-8 inline-flex items-center justify-center rounded-md transition-colors', copiedId === e.id ? 'text-success bg-success-soft' : 'text-fg-faint hover:text-fg hover:bg-hover')} title={t('vault.copy')} aria-label={t('vault.copy')}>
                      <Copy className="w-4 h-4" />
                    </button>
                    <button onClick={() => setEditing(e)} className="w-8 h-8 inline-flex items-center justify-center rounded-md text-fg-faint hover:text-fg hover:bg-hover" title={t('vault.edit')} aria-label={t('vault.edit')}>
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button onClick={() => remove(e.id)} className="w-8 h-8 inline-flex items-center justify-center rounded-md text-fg-faint hover:text-danger hover:bg-danger-soft" title={t('vault.delete')} aria-label={t('vault.delete')}>
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                {revealed.has(e.id) && (
                  <div className="px-4 pb-3 -mt-1">
                    <code className="block text-caption font-mono text-fg bg-subtle rounded-md px-3 py-2 break-all selectable">{e.password}</code>
                    {e.url && <p className="mt-1 text-caption text-accent truncate">{e.url}</p>}
                    {e.notes && <p className="mt-1 text-caption text-fg-muted whitespace-pre-wrap">{e.notes}</p>}
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader title={t('vault.title')} description={t('vault.desc')} />
      <Card>
        <div className="max-w-md mx-auto text-center py-8">
          <KeyRound className="w-10 h-10 text-fg-faint mx-auto" />
          <h2 className="mt-3 text-heading font-semibold text-fg">{t('vault.locked')}</h2>
          <p className="mt-1 text-small text-fg-muted">{t('vault.lockedDesc')}</p>
          {status?.file_exists && (
            <div className="mt-4 space-y-2">
              <TextField type="password" value={masterInput} onChange={(e) => setMasterInput(e.target.value)} placeholder={t('vault.masterPlaceholder')} autoFocus aria-label={t('vault.master')} onKeyDown={(e) => { if (e.key === 'Enter') void unlock(); }} />
              {unlockError && <p className="text-caption text-danger">{unlockError}</p>}
              <Button variant="primary" icon={Unlock} onClick={unlock} loading={busy} disabled={!masterInput} className="w-full">{t('vault.unlock')}</Button>
            </div>
          )}
          {!status?.file_exists && (
            <div className="mt-4 space-y-2">
              <p className="text-small text-fg-muted">{t('vault.desc')}</p>
              <Button variant="primary" icon={Unlock} onClick={unlock} loading={busy} className="w-full">{t('vault.unlock')}</Button>
            </div>
          )}
        </div>
      </Card>
    </Page>
  );
};
