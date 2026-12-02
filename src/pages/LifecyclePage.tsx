import React, { useEffect, useState } from 'react';
import { FolderSync, Archive, MoveRight, Snowflake, Undo2, Plus, Trash2, Info, FolderOpen } from 'lucide-react';
import { Card, Page, PageHeader, Button, Banner, EmptyState, Badge } from '../components/ui';
import { pickFolder, pickSavePath, getLifecycleOperations, lifecycleArchive, lifecycleMove, lifecycleFreeze, lifecycleUndo, formatBytes } from '../api';
import type { LifecycleOperation } from '../types';
import { useI18n } from '../i18n';

export const LifecyclePage: React.FC = () => {
  const { t } = useI18n();
  const [sources, setSources] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [ops, setOps] = useState<LifecycleOperation[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{t:string; err?:boolean}|null>(null);

  const load = async () => { try { setOps(await getLifecycleOperations()); } catch {} };
  useEffect(() => { load(); }, []);

  const addInput = () => { const v = input.trim(); if (!v) return; setSources(s => Array.from(new Set([...s, v]))); setInput(''); };
  const addFolder = async () => { try { const f = await pickFolder(); if (f) setSources(s => Array.from(new Set([...s, f]))); } catch {} };
  const remove = (p: string) => setSources(s => s.filter(x=>x!==p));

  const run = async (fn: () => Promise<any>, successLabel: string) => {
    if (sources.length===0) { setMsg({t:t('lifecycle.needSource'), err:true}); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fn();
      setMsg({t: res.message || successLabel, err: !res.success});
      if (res.success) setSources([]);
      await load();
    } catch(e:any) { setMsg({t:String(e), err:true}); }
    finally { setBusy(false); }
  };

  const doArchive = () => run(async () => {
    const dest = await pickSavePath('lifecycle-archive.zip', 'zip');
    if (!dest) return { success:false, message:t('lifecycle.cancelled'), errors:[] };
    return lifecycleArchive(sources, dest.endsWith('.zip') ? dest : dest + '.zip');
  }, t('lifecycle.msg.archived'));

  const doMove = () => run(async () => {
    const dest = await pickFolder();
    if (!dest) return { success:false, message:t('lifecycle.cancelled'), errors:[] };
    return lifecycleMove(sources, dest);
  }, t('lifecycle.msg.moved'));

  const doFreeze = () => run(async () => lifecycleFreeze(sources), t('lifecycle.msg.frozen'));

  const undo = async (id: number) => {
    setBusy(true); setMsg(null);
    try { const res = await lifecycleUndo(id); setMsg({t:res.message, err:!res.success}); await load(); }
    catch(e:any){ setMsg({t:String(e), err:true}); } finally { setBusy(false); }
  };

  return (
    <Page>
      <PageHeader title={t('lifecycle.title')} description={t('lifecycle.desc')} />

      <Banner tone="neutral" icon={Info} title={t('lifecycle.security.title')}>{t('lifecycle.security.desc')}</Banner>
      {msg && <Banner tone={msg.err?'warning':'success'} icon={Info} title={msg.err?t('lifecycle.result'):t('lifecycle.done')}>{msg.t}</Banner>}

      <Card title={t('lifecycle.sources.title')} description={t('lifecycle.sources.desc')}>
        <div className="flex gap-2 mb-2">
          <input className="flex-1 bg-canvas border border-line rounded px-3 py-2 text-small" placeholder={t('lifecycle.placeholder')} value={input} onChange={e=>setInput(e.target.value)} onKeyDown={e=>{ if(e.key==='Enter') addInput(); }} />
          <Button onClick={addInput} icon={Plus} variant="secondary">{t('lifecycle.add')}</Button>
          <Button onClick={addFolder} icon={FolderOpen} variant="ghost">{t('lifecycle.pickFolder')}</Button>
        </div>
        {sources.length===0 ? <p className="text-small text-fg-faint">{t('lifecycle.noSources')}</p> : (
          <ul className="space-y-1 max-h-48 overflow-auto">
            {sources.map(s=> (
              <li key={s} className="flex items-center justify-between gap-2 text-small border border-line/60 rounded px-2 py-1 bg-subtle/30"><span className="font-mono text-caption truncate" title={s}>{s}</span><button onClick={()=>remove(s)} className="text-fg-faint hover:text-danger"><Trash2 className="w-4 h-4"/></button></li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={doArchive} loading={busy} icon={Archive}>{t('lifecycle.archive')}</Button>
          <Button onClick={doMove} loading={busy} icon={MoveRight} variant="secondary">{t('lifecycle.move')}</Button>
          <Button onClick={doFreeze} loading={busy} icon={Snowflake} variant="secondary">{t('lifecycle.freeze')}</Button>
        </div>
        <p className="mt-2 text-caption text-fg-faint">{t('lifecycle.help')}</p>
      </Card>

      <Card title={t('lifecycle.history.title')} description={t('lifecycle.history.desc')}>
        {ops.length===0 ? <EmptyState icon={FolderSync} title={t('lifecycle.noOps')} /> : (
          <div className="space-y-2">
            {ops.map(o=> (
              <div key={o.id} className="border border-line rounded-md p-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap"><Badge tone={o.status==='completed'?'success':o.status==='undone'?'neutral':'warning'}>{t(`lifecycle.status.${o.status}`)}</Badge><Badge tone="neutral">{t(`lifecycle.op.${o.op_type}`)}</Badge><span className="text-small text-fg font-medium">{t('lifecycle.items').replace('{n}', String(o.source_count)).replace('{size}', formatBytes(o.total_bytes))}</span></div>
                  <p className="text-caption text-fg-muted mt-1 font-mono break-all">{o.destination}</p>
                  <p className="text-caption text-fg-faint mt-1">{o.created_at}{o.note?` · ${o.note}`:''}</p>
                </div>
                <div className="shrink-0">{o.can_undo ? <Button size="sm" variant="secondary" icon={Undo2} onClick={()=>undo(o.id)} loading={busy}>{t('lifecycle.undo')}</Button> : <span className="text-caption text-fg-faint">—</span>}</div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </Page>
  );
};
