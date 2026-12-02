import React, { useState } from 'react';
import { Plus, Play, Trash2, Shield, Filter } from 'lucide-react';
import { ScanResult, FileInfo } from '../types';
import { formatBytes } from '../api';
import { Badge, Banner, Button, Card, EmptyState, Page, PageHeader, Select, TextField } from '../components/ui';
import { matchesTimeFilter, TimeFilter } from '../insights';
import { useI18n } from '../i18n';

interface Rule { id: string; name: string; pathIncludes: string; ext: string; minSizeMB: number; time: TimeFilter; }

const KEY = 'deepclean_rules';
function load(): Rule[] { try { return JSON.parse(localStorage.getItem(KEY)||'[]'); } catch { return []; } }
function save(r: Rule[]) { localStorage.setItem(KEY, JSON.stringify(r)); }

export const RulesPage: React.FC<{ scan: ScanResult | null }> = ({ scan }) => {
  const { t } = useI18n();
  const [rules, setRules] = useState<Rule[]>(load);
  const [draft, setDraft] = useState<Rule>({ id:'', name:'', pathIncludes:'', ext:'', minSizeMB:100, time:'untouched365' });
  const [results, setResults] = useState<{ rule: Rule; files: FileInfo[] } | null>(null);

  const add = () => { const r = { ...draft, name: draft.name.trim() || t('rules.newName'), id: String(Date.now()) }; const next=[r,...rules]; setRules(next); save(next); };
  const del = (id: string) => { const next=rules.filter(r=>r.id!==id); setRules(next); save(next); if(results?.rule.id===id) setResults(null); };
  const run = (rule: Rule) => {
    const files = (scan?.top_files||[]).filter(f => {
      if (rule.pathIncludes && !f.path.toLowerCase().includes(rule.pathIncludes.toLowerCase())) return false;
      if (rule.ext && !f.extension.toLowerCase().includes(rule.ext.toLowerCase().replace('.',''))) return false;
      if (f.size < rule.minSizeMB*1024*1024) return false;
      if (!matchesTimeFilter(f.modified_timestamp, rule.time)) return false;
      return true;
    });
    setResults({ rule, files });
  };

  return (
    <Page>
      <PageHeader title={t('rules.title')} description={t('rules.desc')} />
      <Banner tone="accent" icon={Shield} title={t('rules.banner.title')}>{t('rules.banner.desc')}</Banner>
      <Card title={t('rules.new')}>
        <div className="grid grid-cols-1 md:grid-cols-5 gap-2 items-end">
          <label className="md:col-span-2"><span className="text-caption text-fg-faint">{t('rules.name')}</span><TextField value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})} /></label>
          <label><span className="text-caption text-fg-faint">{t('rules.path')}</span><TextField value={draft.pathIncludes} onChange={e=>setDraft({...draft,pathIncludes:e.target.value})} placeholder={t('rules.pathPlaceholder')} /></label>
          <label><span className="text-caption text-fg-faint">{t('rules.ext')}</span><TextField value={draft.ext} onChange={e=>setDraft({...draft,ext:e.target.value})} placeholder={t('rules.extPlaceholder')} /></label>
          <label><span className="text-caption text-fg-faint">{t('rules.minSize')}</span><TextField value={String(draft.minSizeMB)} onChange={e=>setDraft({...draft,minSizeMB:Number(e.target.value)||0})} /></label>
        </div>
        <div className="mt-2 flex items-center gap-2"><Select value={draft.time} onChange={e=>setDraft({...draft,time:e.target.value as TimeFilter})} options={[{value:'all',label:t('large.time.all')},{value:'untouched365',label:t('large.time.365')},{value:'untouched180',label:t('large.time.180')},{value:'recent30',label:t('large.time.30')}]} /><Button icon={Plus} onClick={add}>{t('rules.add')}</Button></div>
      </Card>
      <Card title={t('rules.saved')} padded={false}>
        {rules.length===0 ? <EmptyState icon={Filter} title={t('rules.empty.title')} description={t('rules.empty.desc')} /> : (
          <ul className="divide-y divide-line">{rules.map(r=>(
            <li key={r.id} className="px-5 py-3 flex items-center gap-3"><div className="flex-1 min-w-0"><p className="text-small font-medium">{r.name}</p><p className="text-caption text-fg-muted">{t('rules.summary').replace('{path}', r.pathIncludes||'*').replace('{ext}', r.ext||'*').replace('{mb}', String(r.minSizeMB)).replace('{time}', r.time)}</p></div>
              <Badge tone="neutral">{t('rules.previewOnly')}</Badge>
              <Button size="sm" icon={Play} onClick={()=>run(r)} disabled={!scan}>{t('rules.run')}</Button>
              <Button size="sm" variant="ghost" icon={Trash2} onClick={()=>del(r.id)}>{t('common.delete')}</Button>
            </li>))}</ul>
        )}
      </Card>
      {results && (
        <Card title={t('rules.results.title').replace('{name}', results.rule.name)} description={t('rules.results.desc').replace('{n}', String(results.files.length)).replace('{size}', formatBytes(results.files.reduce((s,f)=>s+f.size,0)))} padded={false}>
          {results.files.length===0 ? <EmptyState icon={Filter} title={t('rules.noMatch.title')} description={!scan?t('rules.noMatch.scan'):t('rules.noMatch.desc')} /> : (
            <ul className="divide-y divide-line max-h-[360px] overflow-y-auto">{results.files.slice(0,50).map(f=>(<li key={f.path} className="px-5 py-2 flex items-center justify-between gap-3"><span className="text-small truncate" title={f.path}>{f.path}</span><span className="text-small tabular font-medium">{formatBytes(f.size)}</span></li>))}</ul>
          )}
        </Card>
      )}
    </Page>
  );
};
