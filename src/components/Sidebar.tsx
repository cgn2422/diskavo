import logoMark from '../assets/diskavo-mark.svg';
import React from 'react';
import {
  LayoutDashboard,
  HardDrive,
  Files,
  Copy,
  Sparkles,
  Power,
  Archive,
  FileText,
  Settings,
  FolderX,
  History,
  HeartPulse,
  PackageMinus,
  TrendingUp,
  FileType2,
  Wifi,
  LucideIcon,
  KeyRound,
  ClipboardList,
  FolderTree,
} from 'lucide-react';
import { cx } from './ui';
import { useI18n } from '../i18n';

export type NavTab =
  | 'overview'
  | 'scan'
  | 'large_files'
  | 'duplicates'
  | 'empty_folders'
  | 'growth'
  | 'time_machine'
  | 'cleanup'
  | 'startup'
  | 'uninstall'
  | 'health_check'
  | 'converter'
  | 'speed_test'
  | 'quarantine'
  | 'reports'
  | 'settings'
  | 'vault'
  | 'clipboard'
  // gizli/eski sekmeler (gezinmede gösterilmez)
  | 'storage_map'
  | 'media_analysis'
  | 'project_artifacts'
  | 'app_library'
  | 'storage_planner'
  | 'assistant'
  | 'organizer'
  | 'maintenance'
  | 'lifecycle'
  | 'rules';

interface SidebarProps {
  activeTab: NavTab;
  setActiveTab: (tab: NavTab) => void;
  quarantineCount: number;
  isElevated: boolean;
}

interface NavItem {
  id: NavTab;
  label: string;
  icon: LucideIcon;
  badge?: number;
}

export const Sidebar: React.FC<SidebarProps> = ({ activeTab, setActiveTab, quarantineCount, isElevated }) => {
  const { t } = useI18n();
  const groups: Array<{ label: string; items: NavItem[] }> = [
    {
      label: t('group.analysis'),
      items: [
        { id: 'overview', label: t('nav.overview'), icon: LayoutDashboard },
        { id: 'scan', label: t('nav.scan'), icon: HardDrive },
        { id: 'large_files', label: t('nav.large'), icon: Files },
        { id: 'duplicates', label: t('nav.duplicates'), icon: Copy },
        { id: 'empty_folders', label: t('nav.empty'), icon: FolderX },
      ],
    },
    {
      label: t('group.insights'),
      items: [
        { id: 'growth', label: t('nav.growth'), icon: TrendingUp },
        { id: 'time_machine', label: t('nav.time_machine'), icon: History },
      ],
    },
    {
      label: t('group.maintenance'),
      items: [
        { id: 'assistant', label: t('nav.assistant'), icon: Sparkles },
        { id: 'organizer', label: t('nav.organizer'), icon: FolderTree },
        { id: 'health_check', label: t('nav.health_check'), icon: HeartPulse },
        { id: 'cleanup', label: t('nav.cleanup'), icon: Sparkles },
        { id: 'startup', label: t('nav.startup'), icon: Power },
        { id: 'uninstall', label: t('nav.uninstall'), icon: PackageMinus },
      ],
    },
    {
      label: t('group.tools'),
      items: [
        { id: 'converter', label: t('nav.converter'), icon: FileType2 },
        { id: 'speed_test', label: t('nav.speed_test'), icon: Wifi },
      ],
    },
    {
      label: t('group.extra'),
      items: [
        { id: 'vault', label: t('nav.vault'), icon: KeyRound },
        { id: 'clipboard', label: t('nav.clipboard'), icon: ClipboardList },
      ],
    },
    {
      label: t('group.records'),
      items: [
        { id: 'quarantine', label: t('nav.quarantine'), icon: Archive, badge: quarantineCount || undefined },
        { id: 'reports', label: t('nav.reports'), icon: FileText },
      ],
    },
  ];

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const active = activeTab === item.id;
    return (
      <li key={item.id}>
        <button
          onClick={() => setActiveTab(item.id)}
          aria-current={active ? 'page' : undefined}
          className={cx(
            'group w-full flex items-center gap-3 h-9 px-3 rounded-md text-[13px] transition-all duration-150',
            active ? 'bg-accent-soft/50 text-fg font-medium' : 'text-fg-muted hover:text-fg hover:bg-hover/60'
          )}
        >
          <Icon className={cx('w-4 h-4 shrink-0 transition-colors', active ? 'text-accent' : 'text-fg-faint group-hover:text-fg-muted')} aria-hidden />
          <span className="flex-1 text-left truncate">{item.label}</span>
          {item.badge !== undefined && (
            <span className={cx(
              'min-w-[18px] h-[18px] px-1.5 rounded-full text-[11px] font-medium tabular inline-flex items-center justify-center',
              active ? 'bg-accent/15 text-accent' : 'bg-line/70 text-fg-muted'
            )}>
              {item.badge}
            </span>
          )}
        </button>
      </li>
    );
  };

  return (
    <aside className="w-[236px] shrink-0 bg-surface border-r border-line flex flex-col select-none" aria-label={t('nav.aria')}>
      <div className="h-[68px] px-5 flex items-center gap-3 border-b border-line">
        <img src={logoMark} alt="" width={36} height={36} className="w-9 h-9 shrink-0" draggable={false} />
        <div className="leading-tight min-w-0">
          <p className="text-[18px] font-semibold text-fg tracking-tight">Diskavo</p>
          <p className="text-caption text-fg-muted mt-0.5">{t('app.tagline')}</p>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 pt-4 pb-4 space-y-5">
        {groups.map((g) => (
          <div key={g.label}>
            <p className="px-3 mb-1.5 text-overline uppercase text-fg-faint">{g.label}</p>
            <ul className="space-y-0.5">{g.items.map(renderItem)}</ul>
          </div>
        ))}
      </nav>

      <div className="px-3 pb-3 pt-2 border-t border-line space-y-1.5">
        <ul>{renderItem({ id: 'settings', label: t('nav.settings'), icon: Settings })}</ul>
        <div className="mx-2 px-2 py-1.5 text-[11px] text-fg-faint flex items-center gap-2">
          <span className={cx('w-1.5 h-1.5 rounded-full', isElevated ? 'bg-warning' : 'bg-success')} aria-hidden />
          <span>{isElevated ? t('status.admin') : t('status.local')}</span>
        </div>
      </div>
    </aside>
  );
};
