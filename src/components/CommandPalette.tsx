import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderTree,
  Search,
  LayoutDashboard,
  HardDrive,
  Files,
  Copy,
  FolderX,
  Map as MapIcon,
  Images,
  Bot,
  History,
  Code2,
  Package,
  ArrowRightLeft,
  HeartPulse,
  Sparkles,
  Power,
  PackageMinus,
  Activity,
  FolderSync,
  ListChecks,
  Archive,
  FileText,
  Settings,
  TrendingUp,
  RefreshCw,
  Wand2,
  KeyRound,
  Wifi,
  ClipboardList,
  LucideIcon,
} from 'lucide-react';
import type { NavTab } from './Sidebar';
import { cx } from './ui';
import { useI18n } from '../i18n';

export interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  run: () => void;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onNavigate: (tab: NavTab) => void;
  onScan?: () => void;
  onRefresh?: () => void;
  onResetOnboarding?: () => void;
}

const navIcons: Record<NavTab, LucideIcon> = {
  overview: LayoutDashboard,
  scan: HardDrive,
  large_files: Files,
  duplicates: Copy,
  empty_folders: FolderX,
  storage_map: MapIcon,
  media_analysis: Images,
  time_machine: History,
  project_artifacts: Code2,
  app_library: Package,
  storage_planner: ArrowRightLeft,
  assistant: Bot,
  organizer: FolderTree,
  cleanup: Sparkles,
  startup: Power,
  maintenance: Activity,
  lifecycle: FolderSync,
  uninstall: PackageMinus,
  health_check: HeartPulse,
  converter: Wand2,
  speed_test: Wifi,
  rules: ListChecks,
  quarantine: Archive,
  reports: FileText,
  settings: Settings,
  growth: TrendingUp,
  vault: KeyRound,
  clipboard: ClipboardList,
};

const navOrder: NavTab[] = [
  'overview',
  'scan',
  'growth',
  'large_files',
  'duplicates',
  'empty_folders',
  'storage_map',
  'media_analysis',
  'assistant',
  'organizer',
  'time_machine',
  'project_artifacts',
  'app_library',
  'storage_planner',
  'health_check',
  'cleanup',
  'startup',
  'uninstall',
  'maintenance',
  'lifecycle',
  'rules',
  'converter',
  'speed_test',
  'quarantine',
  'reports',
  'vault',
  'clipboard',
  'settings',
];

/**
 * Ctrl+K komut paleti: sayfalar ve hızlı eylemler arasında tek yerden geçiş.
 * Yalnızca arayüz içinde gezinir; hiçbir dosya işlemi buradan yapılmaz.
 */
export const CommandPalette: React.FC<Props> = ({ open, onClose, onNavigate, onScan, onRefresh, onResetOnboarding }) => {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const items = useMemo<PaletteAction[]>(() => {
    const pages: PaletteAction[] = navOrder.map((id) => ({
      id: `nav:${id}`,
      label: t(`nav.${id}`),
      icon: navIcons[id],
      hint: t('palette.page'),
      run: () => onNavigate(id),
    }));

    const actions: PaletteAction[] = [];
    if (onScan) actions.push({ id: 'action:scan', label: t('palette.scan'), hint: t('palette.action'), icon: HardDrive, run: onScan });
    if (onRefresh) actions.push({ id: 'action:refresh', label: t('palette.refresh'), hint: t('palette.action'), icon: RefreshCw, run: onRefresh });
    if (onResetOnboarding)
      actions.push({ id: 'action:onboarding', label: t('palette.onboarding'), hint: t('palette.action'), icon: Wand2, run: onResetOnboarding });

    return [...actions, ...pages];
  }, [t, onNavigate, onScan, onRefresh, onResetOnboarding]);

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('tr');
    if (!q) return items;
    return items.filter((i) => i.label.toLocaleLowerCase('tr').includes(q) || i.id.toLocaleLowerCase('tr').includes(q));
  }, [items, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setIndex(0);
    const id = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-idx="${index}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [index, open]);

  if (!open) return null;

  const run = (item: PaletteAction) => {
    item.run();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/35 backdrop-blur-[2px] flex items-start justify-center pt-[12vh] px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t('palette.placeholder')} className="w-full max-w-[620px] bg-surface border border-line rounded-xl shadow-overlay overflow-hidden animate-pop-in">
        <div className="flex items-center gap-3 px-4 h-12 border-b border-line">
          <Search className="w-4 h-4 text-fg-faint shrink-0" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => Math.min(i + 1, filtered.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const item = filtered[index];
                if (item) run(item);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder={t('palette.placeholder')}
            aria-label={t('palette.placeholder')}
            className="flex-1 bg-transparent outline-none text-body text-fg placeholder:text-fg-faint"
          />
          <kbd className="text-caption px-1.5 py-0.5 rounded border border-line text-fg-faint">Esc</kbd>
        </div>

        {filtered.length === 0 ? (
          <p className="px-4 py-8 text-center text-small text-fg-muted">{t('palette.noResults')}</p>
        ) : (
          <ul ref={listRef} className="max-h-[52vh] overflow-y-auto py-1.5" role="listbox">
            {filtered.map((item, i) => {
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  <button
                    data-idx={i}
                    role="option"
                    aria-selected={i === index}
                    onMouseEnter={() => setIndex(i)}
                    onClick={() => run(item)}
                    className={cx(
                      'w-full flex items-center gap-3 px-3 py-2 text-left transition-colors',
                      i === index ? 'bg-accent-soft text-fg' : 'text-fg-muted hover:bg-subtle'
                    )}
                  >
                    <Icon className={cx('w-4 h-4 shrink-0', i === index ? 'text-accent' : 'text-fg-faint')} aria-hidden />
                    <span className="flex-1 truncate text-small">{item.label}</span>
                    {item.hint && <span className="text-caption text-fg-faint">{item.hint}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex items-center gap-3 px-4 h-9 border-t border-line bg-subtle/40 text-caption text-fg-faint">
          <span>↑↓ {t('palette.hint.move')}</span>
          <span>⏎ {t('palette.hint.open')}</span>
          <span className="ml-auto">Ctrl+K</span>
        </div>
      </div>
    </div>
  );
};
