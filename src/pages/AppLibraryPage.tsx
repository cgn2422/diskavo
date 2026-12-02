import React, { useEffect, useState } from 'react';
import { Package, Gamepad2, RefreshCw, FolderOpen, Info } from 'lucide-react';
import { detectAppLibraries, AppLibrary, openInExplorer } from '../api';
import { Badge, Banner, Button, Card, EmptyState, Page, PageHeader } from '../components/ui';
import { InstalledAppsTable } from '../components/InstalledAppsTable';
import { useI18n } from '../i18n';

export const AppLibraryPage: React.FC = () => {
  const { t } = useI18n();
  const [libs, setLibs] = useState<AppLibrary[]>([]);
  const [loading, setLoading] = useState(false);
  const load = async () => { setLoading(true); try { setLibs(await detectAppLibraries()); } finally { setLoading(false); } };
  useEffect(() => { load(); }, []);
  return (
    <Page>
      <PageHeader title={t('applib.title')} description={t('applib.desc')} actions={<Button icon={RefreshCw} onClick={load} loading={loading}>{t('applib.refresh')}</Button>} />
      <Banner tone="neutral" icon={Info} title={t('applib.safe.title')}>{t('applib.safe.desc')}</Banner>
      {libs.length === 0 ? <Card><EmptyState icon={Package} title={t('applib.none')} /></Card> : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {libs.map((l) => (
            <Card key={l.path} title={<span className="flex items-center gap-2">{(l.category === 'Oyun' || l.category === 'Game') ? <Gamepad2 className="w-4 h-4 text-accent"/> : <Package className="w-4 h-4 text-accent"/>}{l.name}</span>} actions={<Button size="sm" variant="ghost" icon={FolderOpen} onClick={() => { if (l.exists) void openInExplorer(l.path).catch((e)=>console.warn(e)); }} disabled={!l.exists}>{t('applib.open')}</Button>}>
              <p className="font-mono text-caption text-fg-faint break-all selectable">{l.path}</p>
              <p className="mt-2 text-small text-fg-muted">{l.note}</p>
              <div className="mt-3 flex items-center gap-2"><Badge tone={l.exists?'success':'neutral'}>{l.exists?t('applib.found'):t('applib.missing')}</Badge><Badge tone="neutral">{(l.category === 'Oyun' || l.category === 'Game') ? t('applib.cat.game') : (l.category === 'Geliştirici' || l.category === 'Developer') ? t('applib.cat.dev') : t('applib.cat.app')}</Badge></div>
              {l.exists && <p className="mt-2 text-caption text-fg-faint">{t('applib.tip')}</p>}
            </Card>
          ))}
        </div>
      )}
      <InstalledAppsTable title={t('applib.apps.title')} description={t('applib.apps.desc')} />
      <Card title={t('applib.actions.title')}>
        <ul className="space-y-2 text-small text-fg-muted list-disc pl-5">
          <li>{t('applib.actions.1')}</li>
          <li>{t('applib.actions.2')}</li>
          <li>{t('applib.actions.3')}</li>
        </ul>
      </Card>
    </Page>
  );
};

