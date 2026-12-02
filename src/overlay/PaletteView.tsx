import React, { useEffect, useRef } from 'react';
import {
  Activity, AppWindow, Calculator, ClipboardList, Command as CommandIcon, FileText, Folder, Gamepad2, Gauge, Globe, LayoutDashboard,
  Loader2, Lock, Music2, Rocket, Search, Settings as SettingsIcon, SlidersHorizontal, Volume2, X,
} from 'lucide-react';
import { cx } from '../components/ui';
import { highlight, matchText } from './fuzzy';
import { AppIcon, useAppIcons } from './AppIcon';
import type { IconKey, PaletteHost } from './paletteEngine';
import type { UsePalette } from './usePalette';

const ICONS: Record<IconKey, React.ComponentType<{ className?: string }>> = {
  calc: Calculator, window: AppWindow, app: Rocket, command: CommandIcon, file: FileText, folder: Folder, clip: ClipboardList,
  settings: SettingsIcon, web: Globe, page: LayoutDashboard, media: Music2, volume: Volume2, power: Activity, hud: Activity,
  system: Gauge, mixer: SlidersHorizontal, game: Gamepad2, lock: Lock,
};

const TONE: Record<string, string> = {
  calc: 'bg-accent text-accent-on', web: 'bg-subtle text-fg-muted', windows: 'bg-accent-soft text-accent', apps: 'bg-accent-soft text-accent',
  files: 'bg-subtle text-fg-muted', clips: 'bg-warning-soft text-warning', commands: 'bg-success-soft text-success', settings: 'bg-subtle text-fg-muted', recent: 'bg-accent-soft text-accent',
};

function Highlighted({ text, query }: { text: string; query: string }) {
  const m = query ? matchText(query, text) : null;
  if (!m) return <>{text}</>;
  return (
    <>
      {highlight(text, m.ranges).map(([part, on], i) => on
        ? <mark key={i} className="bg-transparent text-accent font-semibold">{part}</mark>
        : <React.Fragment key={i}>{part}</React.Fragment>)}
    </>
  );
}

interface InputProps {
  palette: UsePalette;
  host: PaletteHost;
  inputRef: React.RefObject<HTMLInputElement>;
  onFocusChange: (focused: boolean) => void;
  onEscapeEmpty: () => void;
  activeDescendant?: string;
}

/** Arama kutusu: ↑/↓ gezinme, Enter çalıştırma, Ctrl+Enter ikincil eylem, Alt+1…9 hızlı seçim, Esc. */
export const PaletteInput: React.FC<InputProps> = ({ palette, host, inputRef, onFocusChange, onEscapeEmpty, activeDescendant }) => {
  const { query, setQuery, items, selected, moveSelection, run } = palette;
  const tr = host.lang !== 'en';
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); moveSelection(1); break;
      case 'ArrowUp': e.preventDefault(); moveSelection(-1); break;
      case 'PageDown': e.preventDefault(); moveSelection(5); break;
      case 'PageUp': e.preventDefault(); moveSelection(-5); break;
      case 'Enter': e.preventDefault(); void run(items[selected], e.ctrlKey || e.metaKey); break;
      case 'Tab': {
        // Tab: seçili öğenin başlığını sorguya yaz (hızlı tamamlama)
        if (items[selected] && !e.shiftKey && query) { e.preventDefault(); setQuery(items[selected].title.replace(/^(Aç|Open): /, '')); }
        break;
      }
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        if (query) setQuery(''); else onEscapeEmpty();
        break;
      default:
        if (e.altKey && /^[1-9]$/.test(e.key)) { e.preventDefault(); void run(items[parseInt(e.key, 10) - 1]); }
    }
  };
  return (
    <div className="relative">
      <Search className="w-4 h-4 text-fg-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => onFocusChange(true)}
        onBlur={() => onFocusChange(false)}
        role="combobox"
        aria-expanded
        aria-controls="palette-list"
        aria-activedescendant={activeDescendant}
        aria-label={tr ? 'Ara veya komut yaz' : 'Search or type a command'}
        placeholder={tr ? 'Ara' : 'Search'}
        autoComplete="off"
        spellCheck={false}
        className="w-full h-10 pl-10 pr-9 rounded-md bg-surface border border-line text-body text-fg placeholder:text-fg-faint focus:outline-none focus:border-accent transition-colors"
      />
      {query && (
        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { setQuery(''); inputRef.current?.focus(); }}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-fg-faint hover:text-fg hover:bg-hover cursor-pointer" aria-label={tr ? 'Temizle' : 'Clear'}>
          <X className="w-3.5 h-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
};

const GROUP_TITLE: Record<string, [string, string]> = {
  recent: ['Son kullanılanlar', 'Recent'], windows: ['Açık pencereler', 'Open windows'], commands: ['Hızlı eylemler', 'Quick actions'],
};

interface ResultsProps {
  palette: UsePalette;
  host: PaletteHost;
  flash: string | null;
}

/** Sonuç listesi + alt ipucu çubuğu. */
export const PaletteResults: React.FC<ResultsProps> = ({ palette, host, flash }) => {
  const { items, selected, setSelected, run, query, isSuggestions, indexing, searchingFiles, mode } = palette;
  const tr = host.lang !== 'en';
  const listRef = useRef<HTMLDivElement>(null);
  const sel = items[selected];
  const icons = useAppIcons(items.map((i) => i.exe ?? ''));

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${selected}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selected, items]);

  let lastGroup = '';
  const queryText = query.replace(/^\s*[>/=?#@]\s*/, '');

  return (
    <div className="flex flex-col h-full min-h-0 bg-canvas">
      <div ref={listRef} id="palette-list" role="listbox" aria-label={tr ? 'Sonuçlar' : 'Results'} className="flex-1 min-h-0 overflow-y-auto px-2 py-2">
        {items.length === 0 && (
          <div className="px-4 py-10 text-center text-small text-fg-muted">
            {mode === 'calc' ? (tr ? 'Bu bir hesap gibi görünmüyor. Örn: 12*7, 5 gb to mb, bugün + 30 gün' : 'That does not look like a calculation. Try 12*7, 5 gb to mb, today + 30 days')
              : (tr ? 'Sonuç yok.' : 'No results.')}
          </div>
        )}
        {items.map((it, idx) => {
          const showHeader = isSuggestions && GROUP_TITLE[it.group] && it.group !== lastGroup;
          if (isSuggestions) lastGroup = it.group;
          const Icon = ICONS[it.icon] ?? CommandIcon;
          const active = idx === selected;
          return (
            <React.Fragment key={it.id + idx}>
              {showHeader && (
                <div className="px-3 pt-3 pb-1 text-overline uppercase text-fg-faint tracking-wide">{GROUP_TITLE[it.group][tr ? 0 : 1]}</div>
              )}
              <div
                id={`palette-opt-${idx}`} data-idx={idx} role="option" aria-selected={active}
                onMouseMove={() => { if (!active) setSelected(idx); }}
                onClick={() => void run(it)}
                className={cx('group relative flex items-center gap-3 pl-3 pr-3 py-2 rounded-lg cursor-pointer select-none', active ? 'bg-accent-soft' : 'hover:bg-hover/50')}
              >
                {active && <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-full bg-accent" aria-hidden />}
                {it.exe && icons[it.exe] ? (
                  <span className="w-8 h-8 flex items-center justify-center shrink-0"><AppIcon src={icons[it.exe]} name={it.title} className="w-7 h-7" /></span>
                ) : (
                  <span className={cx('w-8 h-8 rounded-lg flex items-center justify-center shrink-0', TONE[it.group] ?? 'bg-subtle text-fg-muted')}>
                    <Icon className="w-4 h-4" />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className={cx('block truncate leading-snug', it.group === 'calc' ? 'text-title font-semibold tabular-nums' : 'text-body font-medium text-fg')} title={it.title}>
                    {it.group === 'calc' || it.group === 'web' ? it.title : <Highlighted text={it.title} query={queryText} />}
                  </span>
                  {it.subtitle && <span className="block truncate text-caption text-fg-muted leading-tight" title={it.subtitle}>{it.subtitle}</span>}
                </span>
                {it.hint && <span className="shrink-0 text-caption text-fg-faint px-1.5 py-0.5 rounded-md border border-line/70 bg-surface">{it.hint}</span>}
                {idx < 9 && <kbd className="shrink-0 hidden sm:inline-block text-caption text-fg-faint font-mono tabular-nums">Alt+{idx + 1}</kbd>}
              </div>
            </React.Fragment>
          );
        })}
        {(indexing || searchingFiles) && mode !== 'calc' && queryText.length >= 2 && (
          <div className="flex items-center gap-2 px-3 py-2 text-caption text-fg-faint">
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
            {indexing ? (tr ? 'Dosyalar ilk kez indeksleniyor…' : 'Indexing files for the first time…') : (tr ? 'Dosyalar aranıyor…' : 'Searching files…')}
          </div>
        )}
      </div>
      <div className="shrink-0 border-t border-line bg-surface px-3 py-2 text-caption text-fg-muted flex items-center gap-3 min-h-[36px]">
        {flash ? (
          <span className="text-accent font-medium truncate" role="status">{flash}</span>
        ) : isSuggestions ? (
          <span className="truncate">{tr ? 'İpucu:' : 'Tip:'} <code className="font-mono">&gt;</code> {tr ? 'komut' : 'commands'} · <code className="font-mono">/</code> {tr ? 'dosya' : 'files'} · <code className="font-mono">=</code> {tr ? 'hesap' : 'calc'} · <code className="font-mono">?</code> web · <code className="font-mono">#</code> {tr ? 'pano' : 'clipboard'} · <code className="font-mono">@</code> {tr ? 'pencere' : 'windows'}</span>
        ) : (
          <>
            <span className="shrink-0"><kbd className="font-mono">↑↓</kbd> {tr ? 'gez' : 'move'}</span>
            <span className="shrink-0"><kbd className="font-mono">↵</kbd> {sel?.hint ?? (tr ? 'çalıştır' : 'run')}</span>
            {sel?.alt && <span className="shrink-0 truncate"><kbd className="font-mono">Ctrl+↵</kbd> {sel.alt.label}</span>}
            <span className="ml-auto shrink-0"><kbd className="font-mono">Esc</kbd> {tr ? 'temizle' : 'clear'}</span>
          </>
        )}
      </div>
    </div>
  );
};
