import React, { useMemo } from 'react';
import { Code2, Folder, Info } from 'lucide-react';
import { ScanResult } from '../types';
import { formatBytes } from '../api';
import { Badge, Banner, Card, EmptyState, Page, PageHeader } from '../components/ui';
import { useI18n } from '../i18n';

const markers = [
  { key: 'node_modules', labelKey: 'artifacts.m.deps', regenKey: 'artifacts.m.depsRegen', tone: 'warning' as const },
  { key: 'target', labelKey: 'artifacts.m.rust', regenKey: 'artifacts.m.rustRegen', tone: 'success' as const },
  { key: 'dist', labelKey: 'artifacts.m.dist', regenKey: 'artifacts.m.distRegen', tone: 'success' as const },
  { key: 'build', labelKey: 'artifacts.m.build', regenKey: 'artifacts.m.buildRegen', tone: 'success' as const },
  { key: '.next', labelKey: 'artifacts.m.next', regenKey: 'artifacts.m.nextRegen', tone: 'success' as const },
  { key: '__pycache__', labelKey: 'artifacts.m.pycache', regenKey: 'artifacts.m.pycacheRegen', tone: 'success' as const },
  { key: '.venv', labelKey: 'artifacts.m.venv', regenKey: 'artifacts.m.venvRegen', tone: 'warning' as const },
  { key: 'venv', labelKey: 'artifacts.m.venv', regenKey: 'artifacts.m.venvRegen', tone: 'warning' as const },
  { key: 'bin', labelKey: 'artifacts.m.bin', regenKey: 'artifacts.m.binRegen', tone: 'neutral' as const },
  { key: 'obj', labelKey: 'artifacts.m.obj', regenKey: 'artifacts.m.objRegen', tone: 'success' as const },
];

export const ProjectArtifactsPage: React.FC<{ scan: ScanResult | null }> = ({ scan }) => {
  const { t } = useI18n();
  const hits = useMemo(() => {
    if (!scan) return [];
    return scan.top_folders.map(f => {
      const name = f.name.toLowerCase();
      const m = markers.find(x => name === x.key || f.path.toLowerCase().includes('\\'+x.key+'\\') || f.path.toLowerCase().endsWith('\\'+x.key));
      return m ? { folder: f, marker: m } : null;
    }).filter(Boolean) as { folder: any; marker: typeof markers[number] }[];
  }, [scan]);
  const total = hits.reduce((s,h)=>s+h.folder.size,0);
  return (
    <Page>
      <PageHeader title={t('artifacts.title')} description={t('artifacts.desc')} />
      <Banner tone="neutral" icon={Info} title={t('artifacts.regen.title')}>{t('artifacts.regen.desc')}</Banner>
      {!scan ? <Card><EmptyState icon={Code2} title={t('artifacts.needScan.title')} description={t('artifacts.needScan.desc')} /></Card> : hits.length===0 ? <Card><EmptyState icon={Code2} title={t('artifacts.none.title')} description={t('artifacts.none.desc')} /></Card> : (
        <>
          <Card title={t('artifacts.head').replace('{n}', String(hits.length))} description={t('artifacts.total').replace('{size}', formatBytes(total))}>
            <ul className="space-y-3">
              {hits.map((h, i) => (
                <li key={i} className="flex items-start gap-3 p-3 rounded-md border border-line">
                  <Folder className="w-4 h-4 text-accent mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap"><p className="text-small font-medium truncate" title={h.folder.path}>{h.folder.path}</p><Badge tone={h.marker.tone}>{t(h.marker.labelKey)}</Badge></div>
                    <p className="mt-1 text-caption text-fg-muted">{t(h.marker.regenKey)}</p>
                    <p className="mt-1 text-caption text-fg-faint tabular">{formatBytes(h.folder.size)} · {h.folder.file_count.toLocaleString('tr-TR')} {t('artifacts.files')}</p>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </Page>
  );
};
