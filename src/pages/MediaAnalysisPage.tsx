import React, { useMemo, useState } from 'react';
import { Image as ImageIcon, Film, Sparkles, FolderSearch, Info } from 'lucide-react';
import { ScanResult } from '../types';
import { findSimilarImages, formatBytes, openInExplorer, SimilarGroup } from '../api';
import { Badge, Banner, Button, Card, EmptyState, Page, PageHeader, TextField } from '../components/ui';
import { useI18n } from '../i18n';

export const MediaAnalysisPage: React.FC<{ scan: ScanResult | null; selectedPath: string }> = ({ scan, selectedPath }) => {
  const { t } = useI18n();
  const [path, setPath] = useState(selectedPath || '');
  const [groups, setGroups] = useState<SimilarGroup[] | null>(null);
  const [loading, setLoading] = useState(false);
  React.useEffect(()=>{ if(selectedPath) setPath(selectedPath); },[selectedPath]);
  const media = useMemo(() => (scan?.top_files||[]).filter(f=>['Image','Video','Audio'].includes(f.category)), [scan]);
  const byCat = useMemo(() => ({
    Image: media.filter(f=>f.category==='Image'),
    Video: media.filter(f=>f.category==='Video'),
    Audio: media.filter(f=>f.category==='Audio'),
  }), [media]);
  const run = async () => { if(!path.trim()) return; setLoading(true); try { const [g]=await findSimilarImages(path); setGroups(g); } finally { setLoading(false); } };
  return (
    <Page>
      <PageHeader title={t('media.title')} description={t('media.desc')} />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card><p className="text-caption text-fg-faint uppercase">{t('media.images')}</p><p className="text-heading font-semibold mt-1">{byCat.Image.length} {t('media.files')}</p></Card>
        <Card><p className="text-caption text-fg-faint uppercase">{t('media.videos')}</p><p className="text-heading font-semibold mt-1">{byCat.Video.length} {t('media.files')}</p></Card>
        <Card><p className="text-caption text-fg-faint uppercase">{t('media.audio')}</p><p className="text-heading font-semibold mt-1">{byCat.Audio.length} {t('media.files')}</p></Card>
      </div>
      <Card title={t('media.clusters.title')} description={t('media.clusters.desc')} actions={<div className="flex gap-2"><TextField value={path} onChange={e=>setPath(e.target.value)} className="w-72" placeholder={t('media.folderPlaceholder')} /><Button icon={Sparkles} onClick={run} loading={loading} disabled={!path.trim()}>{t('common.analyze')}</Button></div>}>
        {groups===null ? <p className="text-small text-fg-muted">{t('media.runFirst')}</p> : groups.length===0 ? <p className="text-small text-fg-muted">{t('media.noClusters')}</p> : (
          <div className="space-y-3">{groups.slice(0,10).map((g,i)=>(<div key={i} className="rounded-md border border-line p-3"><div className="flex items-center gap-2 mb-2"><Badge tone="accent">{t('media.similar').replace('{n}', String(g.files.length))}</Badge><span className="text-caption text-fg-muted">{formatBytes(g.reclaimable_bytes)} {t('dup.reclaimable')}</span></div><ul className="space-y-1">{g.files.map(f=>(<li key={f.path} className="flex items-center justify-between gap-3 text-small"><div className="min-w-0 flex-1"><span className="font-mono text-caption truncate block selectable" title={f.path}>{f.path}</span><span className="text-caption text-fg-faint">{f.width}×{f.height} · {formatBytes(f.size)}{f.path===g.suggested_keep ? ' · ' + t('media.suggested') : ''}</span></div><Button size="sm" variant="ghost" icon={FolderSearch} onClick={()=>void openInExplorer(f.path).catch(()=>{})}>{t('common.show')}</Button></li>))}</ul></div>))}</div>
        )}
      </Card>
      <Card title={t('media.found.title')} description={t('media.found.desc')}>
        {!scan ? <EmptyState icon={ImageIcon} title={t('media.needScan')} /> : media.length===0 ? <p className="text-small text-fg-muted">{t('media.none')}</p> : (
          <ul className="divide-y divide-line max-h-[360px] overflow-y-auto">{media.slice(0,40).map(f=>(<li key={f.path} className="py-2 flex items-center gap-3"><span className="text-accent">{f.category==='Video'?<Film className="w-4 h-4"/>:<ImageIcon className="w-4 h-4"/>}</span><span className="flex-1 text-small truncate" title={f.path}>{f.path}</span><span className="text-small tabular">{formatBytes(f.size)}</span><Button size="sm" variant="ghost" onClick={()=>void openInExplorer(f.path).catch(()=>{})}>{t('common.show')}</Button></li>))}</ul>
        )}
      </Card>
      <Banner tone="neutral" icon={Info}>{t('media.note')}</Banner>
    </Page>
  );
};


