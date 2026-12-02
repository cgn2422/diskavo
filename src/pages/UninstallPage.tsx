import React from 'react';
import { Info } from 'lucide-react';
import { Page, PageHeader, Banner } from '../components/ui';
import { InstalledAppsTable } from '../components/InstalledAppsTable';
import { useI18n } from '../i18n';

export const UninstallPage: React.FC = () => {
  const { t } = useI18n();
  return (
    <Page>
      <PageHeader title={t('uninstall.title')} description={t('uninstall.desc')} />
      <InstalledAppsTable />
      <Banner tone="neutral" icon={Info} title={t('uninstall.warning.title')}>{t('uninstall.warning.desc')}</Banner>
    </Page>
  );
};
