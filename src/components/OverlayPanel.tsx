import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  Copy, FileText, Image as ImageIcon,
  Pin, PinOff, Search, Trash2, X, Music2, Play, Pause, SkipBack, SkipForward, Volume2, VolumeX, Volume1, } from 'lucide-react';
import {
  AppWindowInfo, HudConfig, HudMonitorInfo, ClipItem, OverlayConfig, MediaState,
  cbClear, cbCopy, cbEnabled, cbGetRetention, cbHistory, cbRemove, cbSetEnabled, cbSetRetention, cbTogglePin,
  hudGetConfig, hudSetConfig, hudListMonitors, hudFpsNeedsPermission, grantFpsPermission, relaunchElevated,
  installPresentmon, overlayEndTask, overlayHide, overlayListApps, presentmonAvailable,
  overlayGetConfig, overlaySetConfig, overlayOpenTaskManager, overlayOpenFileLocation,
  mediaGetState, mediaControl, mediaSeek, mediaSetVolume, mediaSetMute,
  onOverlayVisibility, paletteFocusWindow, paletteLaunchApp, paletteOpenPath, paletteReveal, paletteSystem, paletteWebSearch, paletteOpenMain, palettePaste,
  formatBytes,
} from '../api';
import { useI18n } from '../i18n';
import { Switch, Select, cx } from './ui';
import { usePalette } from '../overlay/usePalette';
import { GameStatus, MixerTab, useGameMode } from '../overlay/SystemMixerTabs';
import { PaletteInput, PaletteResults } from '../overlay/PaletteView';
import { AppIcon, useAppIcons } from '../overlay/AppIcon';
import type { OverlayTabId, PaletteHost } from '../overlay/paletteEngine';

type Tab = OverlayTabId;
type ClipFilter = 'all' | 'text' | 'files' | 'image';
type AppSort = 'memoryDesc' | 'memoryAsc' | 'nameAsc' | 'nameDesc' | 'cpuDesc';

const KIND_ICON = { text: FileText, files: FileText, image: ImageIcon } as const;

function fmtBytes(n: number): string {
  try { return formatBytes(n); } catch { return `${n} B`; }
}

function friendlySource(source: string): string {
  if (!source) return '';
  const parts = source.replace(/\\/g, '/').split('/');
  const last = parts[parts.length - 1] || source;
  return last.replace(/\.exe$/i, '').replace(/_/g, ' ');
}

function fmtTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = s.toString().padStart(2, '0');
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

function VolumeIcon({ volume, muted, className }: { volume: number; muted: boolean; className?: string }) {
  if (muted || volume === 0) return <VolumeX className={className} aria-hidden />;
  if (volume < 50) return <Volume1 className={className} aria-hidden />;
  return <Volume2 className={className} aria-hidden />;
}

export const OverlayPanel: React.FC = () => {
  const { t, lang } = useI18n();
  const [tab, setTab] = useState<Tab>('hud');
  // Panel gerçekten görünür mü? (Rust olayı; WebView2'nin visibilityState'i gizliyken de 'visible' kalır)
  const [shown, setShown] = useState(true);
  useEffect(() => {
    let un: (() => void) | undefined;
    let disposed = false;
    void onOverlayVisibility((v) => setShown(v)).then((fn) => { if (disposed) fn(); else un = fn; }).catch(() => {});
    return () => { disposed = true; un?.(); };
  }, []);

  const [hud, setHud] = useState<HudConfig | null>(null);
  const [hudMonitors, setHudMonitors] = useState<HudMonitorInfo[]>([]);
  const [pmAvail, setPmAvail] = useState<boolean | null>(null);
  const [pmInstalling, setPmInstalling] = useState(false);
  const [fpsNeedsPerm, setFpsNeedsPerm] = useState(false);
  const [grantingPerm, setGrantingPerm] = useState(false);
  const [permMsg, setPermMsg] = useState('');

  useEffect(() => {
    hudFpsNeedsPermission().then(setFpsNeedsPerm).catch(() => {});
    let un: (() => void) | undefined;
    let disposed = false;
    void listen<{ fps_needs_permission?: boolean }>('hud-stats', (e) => {
      if (typeof e.payload?.fps_needs_permission === 'boolean') {
        setFpsNeedsPerm(e.payload.fps_needs_permission);
      }
    }).then((fn) => { if (disposed) fn(); else un = fn; }).catch(() => {});
    return () => { disposed = true; un?.(); };
  }, []);

  const [clipItems, setClipItems] = useState<ClipItem[]>([]);
  const [clipEnabled, setClipEnabled] = useState(true);
  const [clipQuery, setClipQuery] = useState('');
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [retention, setRetention] = useState('7d');
  const [clipFilter, setClipFilter] = useState<ClipFilter>('all');
  const [pinnedOnly, setPinnedOnly] = useState(false);

  const [apps, setApps] = useState<AppWindowInfo[]>([]);
  const [appsLoading, setAppsLoading] = useState(false);
  const [endingKey, setEndingKey] = useState<string | null>(null);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [appQuery, setAppQuery] = useState('');
  const [appSort, setAppSort] = useState<AppSort>('memoryDesc');
  const [endFeedback, setEndFeedback] = useState<string | null>(null);

  const [panelCfg, setPanelCfg] = useState<OverlayConfig>({ side: 'left', width: 460, hotkey: 'Alt+Q' });
  const [panelMsg, setPanelMsg] = useState<string | null>(null);

  // Media (persistent)
  const [media, setMedia] = useState<MediaState | null>(null);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const volDragRef = useRef(false);
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const seekDragRef = useRef(false);
  const [displayPos, setDisplayPos] = useState(0);

  // Komut paleti
  const inputRef = useRef<HTMLInputElement>(null);
  const [paletteFocused, setPaletteFocused] = useState(false);
  const [flashMsg, setFlashMsg] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.classList.add('overlay-mode');
    return () => { document.documentElement.classList.remove('overlay-mode'); };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); void overlayHide(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [cfg, pm, ocfg, mons] = await Promise.all([
          hudGetConfig(),
          presentmonAvailable().catch(() => false),
          overlayGetConfig().catch(() => ({ side: 'left' as const, width: 460, hotkey: 'Alt+Q' })),
          hudListMonitors().catch(() => [] as HudMonitorInfo[]),
        ]);
        setHud(cfg);
        setPmAvail(pm);
        setPanelCfg(ocfg);
        setHudMonitors(mons);
      } catch { /* ignore */ }
    })();
  }, []);

  const saveHud = async (next: HudConfig) => {
    setHud(next);
    try { await hudSetConfig(next); } catch { /* ignore */ }
  };

  const applyHudProfile = async (profile: 'game' | 'desktop') => {
    if (!hud) return;
    const base: HudConfig = profile === 'game'
      ? { ...hud, enabled: true, corner: 'tr', cpu: true, ram: true, disk: false, gpu: true, fps: true, opacity: 80 }
      : { ...hud, enabled: true, corner: 'tl', cpu: true, ram: true, disk: true, gpu: false, fps: false, opacity: 90 };
    await saveHud(base);
  };

  const loadClipboard = useCallback(async () => {
    try {
      const [list, on] = await Promise.all([cbHistory(), cbEnabled()]);
      setClipItems(list);
      setClipEnabled(on);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (tab !== 'clipboard') return;
    let timer: number | null = null;
    const tick = () => { void loadClipboard(); };
    const start = () => {
      if (timer != null) return;
      tick();
      void cbGetRetention().then(setRetention).catch(() => {});
      timer = window.setInterval(tick, 2000);
    };
    const stop = () => { if (timer != null) { window.clearInterval(timer); timer = null; } };
    const onVis = () => { (document.visibilityState === 'visible' && shown) ? start() : stop(); };
    onVis();
    document.addEventListener('visibilitychange', onVis);
    return () => { stop(); document.removeEventListener('visibilitychange', onVis); };
  }, [tab, loadClipboard, shown]);

  const loadApps = useCallback(async () => {
    setAppsLoading(true);
    setAppsError(null);
    try {
      const list = await overlayListApps();
      setApps(list);
    } catch (e) {
      setAppsError(e instanceof Error ? e.message : String(e));
    } finally {
      setAppsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'apps') return;
    let timer: number | null = null;
    const tick = () => { void loadApps(); };
    const start = () => { if (timer != null) return; tick(); timer = window.setInterval(tick, 5000); };
    const stop = () => { if (timer != null) { window.clearInterval(timer); timer = null; } };
    const onVis = () => { (document.visibilityState === 'visible' && shown) ? start() : stop(); };
    onVis();
    document.addEventListener('visibilitychange', onVis);
    return () => { stop(); document.removeEventListener('visibilitychange', onVis); };
  }, [tab, loadApps, shown]);

  const thumbRef = useRef<{ key: string; data: string | null }>({ key: '', data: null });
  const loadMedia = useCallback(async () => {
    try {
      const st = await mediaGetState(thumbRef.current.key);
      // Kapak değişmediyse Rust görseli yollamaz; önceki görseli koru.
      if (st.thumbnail_base64 != null) thumbRef.current = { key: st.thumb_key, data: st.thumbnail_base64 };
      else if (st.thumb_key !== thumbRef.current.key) thumbRef.current = { key: st.thumb_key, data: null };
      st.thumbnail_base64 = thumbRef.current.data;
      setMedia((prev) => {
        // Gereksiz yeniden render'ı önle: konum dışında hiçbir şey değişmediyse aynı nesneyi koru.
        if (prev && prev.thumbnail_base64 === st.thumbnail_base64 && prev.title === st.title && prev.artist === st.artist
          && prev.status === st.status && prev.volume === st.volume && prev.muted === st.muted
          && prev.has_session === st.has_session && prev.duration_ms === st.duration_ms
          && prev.can_seek === st.can_seek && prev.can_next === st.can_next && prev.can_prev === st.can_prev
          && prev.can_play_pause === st.can_play_pause && prev.position_ms === st.position_ms) return prev;
        return st;
      });
      if (!volDragRef.current) setVolumeDraft(null);
      if (!seekDragRef.current) {
        setSeekDraft(null);
        setDisplayPos(st.position_ms ?? 0);
      }
    } catch { /* ignore */ }
  }, []);

  // Poll while overlay window is visible (paused when hidden to avoid background CPU use).
  useEffect(() => {
    let timer: number | null = null;
    const tick = () => { void loadMedia(); };
    const start = () => { if (timer != null) return; tick(); timer = window.setInterval(tick, 1000); };
    const stop = () => { if (timer != null) { window.clearInterval(timer); timer = null; } };
    const onVis = () => { (document.visibilityState === 'visible' && shown) ? start() : stop(); };
    onVis();
    document.addEventListener('visibilitychange', onVis);
    return () => { stop(); document.removeEventListener('visibilitychange', onVis); };
  }, [loadMedia, shown]);

  // Smooth local progress between polls while playing.
  useEffect(() => {
    const playing = media?.status === 'playing';
    const duration = Math.max(0, media?.duration_ms ?? 0);
    if (!playing || duration <= 0 || !shown) return;
    let last = Date.now();
    const id = window.setInterval(() => {
      if (seekDragRef.current) { last = Date.now(); return; }
      const now = Date.now();
      const dt = now - last;
      last = now;
      if (dt > 0 && dt < 5000) {
        setDisplayPos((p) => Math.min(p + dt, duration));
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [media?.status, media?.duration_ms, shown]);

  const filteredClips = useMemo(() => {
    const q = clipQuery.trim().toLowerCase();
    let list = clipItems;
    if (pinnedOnly) list = list.filter((i) => i.pinned);
    if (clipFilter !== 'all') list = list.filter((i) => i.kind === clipFilter);
    if (q) list = list.filter((i) => (i.preview || i.text || '').toLowerCase().includes(q));
    return list;
  }, [clipItems, clipQuery, clipFilter, pinnedOnly]);

  const filteredApps = useMemo(() => {
    const q = appQuery.trim().toLowerCase();
    let list = apps.filter((a) => !q || `${a.title} ${a.process_name} ${a.pid}`.toLowerCase().includes(q));
    list = [...list].sort((a, b) => {
      switch (appSort) {
        case 'memoryAsc': return a.memory_bytes - b.memory_bytes;
        case 'nameAsc': return (a.title || a.process_name).localeCompare(b.title || b.process_name);
        case 'nameDesc': return (b.title || b.process_name).localeCompare(a.title || a.process_name);
        case 'cpuDesc': return (b.cpu_percent || 0) - (a.cpu_percent || 0);
        case 'memoryDesc':
        default: return b.memory_bytes - a.memory_bytes;
      }
    });
    return list;
  }, [apps, appQuery, appSort]);
  const appIconMap = useAppIcons(filteredApps.map((a) => a.exe_path));

  const onCopyClip = async (item: ClipItem) => {
    try {
      await cbCopy(item.id);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((v) => (v === item.id ? null : v)), 1200);
    } catch { /* ignore */ }
  };

  const onEndTask = async (app: AppWindowInfo) => {
    const name = app.title || app.process_name;
    let force = false;
    if (app.is_critical) {
      const ok = window.confirm(t('overlay.apps.critical'));
      if (!ok) return;
      force = true;
    } else {
      const ok = window.confirm(t('overlay.apps.confirm').replace('{name}', name));
      if (!ok) return;
    }
    const key = `${app.pid}-${app.hwnd}`;
    setEndingKey(key);
    setEndFeedback(null);
    try {
      const res = await overlayEndTask(app.hwnd, app.pid, force);
      setEndFeedback(res === 'closed' ? (lang === 'en' ? 'Closed' : 'Kapatıldı') : (lang === 'en' ? 'Terminated' : 'Sonlandırıldı'));
      window.setTimeout(() => { void loadApps(); }, 500);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('CRITICAL_PROCESS') && !force) {
        const ok = window.confirm(t('overlay.apps.critical'));
        if (ok) {
          try {
            const res2 = await overlayEndTask(app.hwnd, app.pid, true);
            setEndFeedback(res2 === 'closed' ? (lang === 'en' ? 'Closed' : 'Kapatıldı') : (lang === 'en' ? 'Terminated' : 'Sonlandırıldı'));
            window.setTimeout(() => { void loadApps(); }, 500);
          } catch (e2) { setAppsError(e2 instanceof Error ? e2.message : String(e2)); }
        }
      } else {
        setAppsError(msg);
      }
    } finally {
      window.setTimeout(() => { setEndingKey(null); setEndFeedback(null); }, 1800);
    }
  };

  const savePanelCfg = async (next: OverlayConfig) => {
    setPanelCfg(next);
    try {
      const saved = await overlaySetConfig(next);
      setPanelCfg(saved);
      setPanelMsg(t('overlay.panel.applied'));
      window.setTimeout(() => setPanelMsg(null), 1200);
    } catch { /* ignore */ }
  };

  const doMediaControl = async (action: 'play_pause' | 'next' | 'prev') => {
    setMediaBusy(true);
    try { await mediaControl(action); } catch { /* ignore */ }
    finally { setMediaBusy(false); window.setTimeout(() => { void loadMedia(); }, 200); }
  };

  const onVolumeChange = async (v: number) => {
    setVolumeDraft(v);
    setMedia((m) => m ? { ...m, volume: v, muted: v === 0 ? m.muted : false } : m);
    try { await mediaSetVolume(v); } catch { /* ignore */ }
  };

  const onToggleMute = async () => {
    try {
      const nextMuted = !(media?.muted ?? false);
      await mediaSetMute(nextMuted);
      setMedia((m) => m ? { ...m, muted: nextMuted } : m);
    } catch { /* ignore */ }
  };

  const commitSeek = async (ms: number) => {
    const clamped = Math.max(0, Math.min(ms, media?.duration_ms ?? 0));
    setSeekDraft(clamped);
    setDisplayPos(clamped);
    try { await mediaSeek(clamped); } catch { /* ignore */ }
    finally { window.setTimeout(() => { seekDragRef.current = false; setSeekDraft(null); void loadMedia(); }, 200); }
  };

  const flash = useCallback((message: string) => {
    setFlashMsg(message);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashMsg(null), 2400);
  }, []);
  const [mixerOpen, setMixerOpen] = useState(false);
  const [openApp, setOpenApp] = useState<string | null>(null);
  const game = useGameMode(lang === 'en' ? 'en' : 'tr', flash);

  const paletteHost: PaletteHost = useMemo(() => ({
    lang: (lang === 'en' ? 'en' : 'tr') as 'tr' | 'en',
    t,
    hud,
    gameModeOn: game.on,
    setTab: (next) => { if (next === 'mixer') { setMixerOpen(true); setTab('hud'); } else setTab(next === 'system' ? 'apps' : next); inputRef.current?.blur(); },
    hide: () => overlayHide(),
    flash,
    copyText: async (text: string) => {
      try { await navigator.clipboard.writeText(text); } catch {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      }
    },
    setHud: async (cfg) => { setHud(cfg); try { await hudSetConfig(cfg); } catch { /* ignore */ } },
    media: {
      control: async (a) => { try { await mediaControl(a); } catch { /* ignore */ } window.setTimeout(() => { void loadMedia(); }, 250); },
      setVolume: async (v) => { await onVolumeChange(v); },
      toggleMute: async () => { await onToggleMute(); },
      volume: media?.volume ?? 0,
    },
    gameMode: { toggle: game.toggle },
    clipboard: {
      clear: async () => { await cbClear(); },
      copy: async (id) => { await cbCopy(id); },
      paste: async (id) => { await cbCopy(id); void palettePaste(350); },
    },
    openMain: async (tab) => { await paletteOpenMain(tab); },
    system: async (action) => { await paletteSystem(action); },
    focusWindow: async (w) => { await paletteFocusWindow(w.hwnd); },
    closeWindow: async (w) => {
      const name = w.title || w.process_name;
      if (!window.confirm(t('overlay.apps.confirm').replace('{name}', name))) return;
      try {
        await overlayEndTask(w.hwnd, w.pid, false);
        flash(lang === 'en' ? `Closed: ${name}` : `Kapatıldı: ${name}`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes('CRITICAL_PROCESS') && window.confirm(t('overlay.apps.critical'))) { await overlayEndTask(w.hwnd, w.pid, true); } else { flash(msg); }
      }
    },
    launchApp: async (a) => { await paletteLaunchApp(a.id); },
    openPath: async (pth) => { await paletteOpenPath(pth); },
    reveal: async (pth) => { await paletteReveal(pth); },
    webSearch: async (q) => { await paletteWebSearch(q); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [lang, t, hud, game.on, game.toggle, media?.volume, flash]);

  const palette = usePalette(paletteHost, shown);
  const paletteActive = paletteFocused || palette.query.length > 0;

  // Panel görünür olunca arama kutusuna odaklan; kutu dışında yazılan harfler de kutuya gider
  useEffect(() => {
    if (!shown) return;
    // Pencere henüz işletim sisteminde odakta değilse onFocus olayı gelmeyebilir; durumu elle de işaretle
    const t = window.setTimeout(() => { inputRef.current?.focus(); setPaletteFocused(true); }, 40);
    return () => window.clearTimeout(t);
  }, [shown]);
  useEffect(() => {
    const onType = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onType, true);
    return () => window.removeEventListener('keydown', onType, true);
  }, []);

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'hud', label: 'HUD' },
    { id: 'clipboard', label: lang === 'en' ? 'Clipboard' : 'Pano' },
    { id: 'apps', label: lang === 'en' ? 'Apps' : 'Uygulamalar' },
    { id: 'view', label: lang === 'en' ? 'Settings' : 'Ayarlar' },
  ];

  // Kayan sekme çizgisi: seçili sekmenin ölçüsünü okur
  const tabEls = useRef<Record<string, HTMLButtonElement | null>>({});
  const [bar, setBar] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = tabEls.current[tab];
    if (el) setBar({ left: el.offsetLeft, width: el.offsetWidth });
  }, [tab, lang, paletteActive]);

  // Panel açılırken tek seferlik giriş hareketi
  const [entering, setEntering] = useState(false);
  useEffect(() => {
    if (!shown) return;
    setEntering(true);
    const id = window.setTimeout(() => setEntering(false), 320);
    return () => window.clearTimeout(id);
  }, [shown]);

  const isPlaying = media?.status === 'playing';
  const volValue = volumeDraft ?? media?.volume ?? 0;
  const hasMedia = !!(media && (media.has_session || media.title));
  const dur = Math.max(0, media?.duration_ms ?? 0);
  const pos = Math.max(0, Math.min(seekDraft ?? displayPos ?? media?.position_ms ?? 0, dur || Number.MAX_SAFE_INTEGER));

  return (
    <div className={cx('panel-night h-screen w-screen flex flex-col bg-canvas text-fg overflow-hidden', entering && (panelCfg.side === 'right' ? 'panel-enter-right' : 'panel-enter-left'))}>
      <div className="flex items-center gap-2 px-4 pt-4 pb-3 shrink-0">
        <div className="flex-1 min-w-0">
          <PaletteInput palette={palette} host={paletteHost} inputRef={inputRef} onFocusChange={setPaletteFocused} onEscapeEmpty={() => void overlayHide()}
            activeDescendant={palette.items.length ? `palette-opt-${palette.selected}` : undefined} />
        </div>
        <button type="button" onClick={() => void overlayHide()} className="h-8 w-8 inline-flex items-center justify-center rounded-md text-fg-faint hover:text-fg hover:bg-hover transition-colors shrink-0 cursor-pointer" aria-label={t('overlay.close')} title={`${t('overlay.close')} (Esc)`}>
          <X className="w-4 h-4" aria-hidden />
        </button>
      </div>

      {(
        <div role="tablist" aria-label={t('overlay.title')} className="relative flex gap-5 px-4 border-b border-line shrink-0">
          {tabs.map(({ id, label }) => (
            <button key={id} ref={(el) => { tabEls.current[id] = el; }} role="tab" aria-selected={tab === id} aria-label={label}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { setTab(id); palette.setQuery(''); inputRef.current?.blur(); setPaletteFocused(false); }}
              className={cx('py-2.5 text-small transition-colors cursor-pointer', tab === id ? 'hl-text font-medium' : 'text-fg-faint hover:text-fg-muted')}>
              {label}
            </button>
          ))}
          {bar && <span aria-hidden className="tab-bar absolute -bottom-px h-0.5 rounded-sm" style={{ left: bar.left, width: bar.width }} />}
        </div>
      )}

      {paletteActive && (
        <div className="flex-1 min-h-0 overflow-hidden" onMouseDown={(e) => e.preventDefault()}>
          <PaletteResults palette={palette} host={paletteHost} flash={flashMsg} />
        </div>
      )}
      <div className={cx('flex-1 min-h-0 overflow-auto bg-canvas', paletteActive && 'hidden')}>
        {tab === 'hud' && (
          <div className="px-4 py-4 space-y-4">
            {!hud ? <div className="text-small text-fg-muted">...</div> : (<>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-body font-medium">{t('settings.hud.title')}</div>
                  <div className="text-small text-fg-muted mt-0.5">{t('settings.hud.desc')}</div>
                </div>
                <Switch checked={hud.enabled} onChange={() => void saveHud({ ...hud, enabled: !hud.enabled })} label={t('settings.hud.enable')} />
              </div>
              <div className="flex gap-3 text-small">
                <button className="text-fg-muted hover:text-fg hover:underline underline-offset-2 cursor-pointer" onClick={() => void applyHudProfile('game')}>{t('overlay.hud.profile.game')}</button>
                <button className="text-fg-muted hover:text-fg hover:underline underline-offset-2 cursor-pointer" onClick={() => void applyHudProfile('desktop')}>{t('overlay.hud.profile.desktop')}</button>
              </div>

              <hr className="border-line" />

              {hudMonitors.length > 1 && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-small text-fg">{t('settings.hud.monitor')}</span>
                  <Select
                    value={hud.monitor ?? ''}
                    onChange={(e) => void saveHud({ ...hud, monitor: e.target.value || null })}
                    className="w-52"
                    options={[
                      { value: '', label: t('settings.hud.monitor.primary') },
                      ...hudMonitors.map((m) => ({ value: m.id, label: m.label })),
                    ]}
                  />
                </div>
              )}

              <div className="flex items-center justify-between gap-3">
                <span className="text-small text-fg">{t('settings.hud.corner')}</span>
                <Select value={hud.corner} onChange={(e) => void saveHud({ ...hud, corner: e.target.value })} className="w-40"
                  options={[
                    { value: 'tl', label: t('settings.hud.corner.tl') },
                    { value: 'tr', label: t('settings.hud.corner.tr') },
                    { value: 'bl', label: t('settings.hud.corner.bl') },
                    { value: 'br', label: t('settings.hud.corner.br') },
                  ]} />
              </div>

              <div>
                <div className="text-small text-fg mb-1.5">{t('settings.hud.metrics')}</div>
                <div className="flex flex-wrap gap-x-5 gap-y-1.5">
                  {(['cpu', 'ram', 'disk', 'gpu', 'fps'] as const).map((k) => (
                    <label key={k} className="inline-flex items-center gap-2 text-small text-fg-muted cursor-pointer select-none">
                      <input type="checkbox" checked={(hud as any)[k]} onChange={(e) => void saveHud({ ...hud, [k]: e.target.checked } as HudConfig)} className="w-4 h-4 accent-[rgb(var(--accent))]" />
                      {t(`settings.hud.metric.${k}` as any)}
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-3">
                <span className="text-small text-fg shrink-0">{t('settings.hud.opacity')}</span>
                <input type="range" min={20} max={100} value={hud.opacity} onChange={(e) => void saveHud({ ...hud, opacity: Number(e.target.value) })} className="flex-1 accent-[rgb(var(--accent))]" />
                <span className="text-caption text-fg-faint tabular-nums w-9 text-right">{hud.opacity}%</span>
              </div>

              <hr className="border-line" />
              <div className="text-caption text-fg-faint leading-relaxed">
                {t('settings.hud.fpsNote')}{' '}
                {pmAvail ? <span className="text-success">{t('settings.hud.pmInstalled')}</span> : (
                  <button className="text-accent hover:underline cursor-pointer" disabled={pmInstalling} onClick={async () => {
                    setPmInstalling(true);
                    try { await installPresentmon(); setPmAvail(await presentmonAvailable().catch(() => false)); } finally { setPmInstalling(false); }
                  }}>{pmInstalling ? '…' : t('settings.hud.installPm')}</button>
                )}
              </div>
              {hud.fps && pmAvail && fpsNeedsPerm && (
                <div className="rounded-md border border-warning/40 bg-warning/10 p-2.5 space-y-2">
                  <p className="text-caption text-fg">{t('settings.hud.fpsPermWarn')}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={grantingPerm}
                      onClick={async () => {
                        setGrantingPerm(true); setPermMsg('');
                        try { await grantFpsPermission(); setPermMsg(t('settings.hud.fpsPermGranted')); }
                        catch (e: any) { setPermMsg(String(e?.message ?? e)); }
                        finally { setGrantingPerm(false); }
                      }}
                      className="px-2.5 py-1 rounded border border-line bg-surface text-caption text-fg hover:bg-hover cursor-pointer disabled:opacity-50"
                    >{t('settings.hud.grantFpsPerm')}</button>
                    <button
                      type="button"
                      onClick={async () => {
                        setPermMsg('');
                        try { await relaunchElevated(); }
                        catch (e: any) { setPermMsg(String(e?.message ?? e)); }
                      }}
                      className="px-2.5 py-1 rounded bg-accent text-white text-caption hover:opacity-90 cursor-pointer"
                    >{t('settings.hud.restartAdmin')}</button>
                  </div>
                  {permMsg && <p className="text-caption text-fg-muted">{permMsg}</p>}
                </div>
              )}
            </>)}
          </div>
        )}

        {tab === 'clipboard' && (
          <div className="px-4 py-3">
            <div className="flex items-center gap-3">
              <span className="text-small text-fg flex-1">{t('clipboard.enable')}</span>
              <Switch checked={clipEnabled} label={t('clipboard.enable')} onChange={async () => { const v = !clipEnabled; setClipEnabled(v); try { await cbSetEnabled(v); } catch {} }} />
            </div>

            <div className="mt-3 flex items-center gap-2 h-9 px-3 rounded-md border border-line focus-within:border-accent">
              <Search className="w-4 h-4 text-fg-faint shrink-0" aria-hidden />
              <input value={clipQuery} onChange={(e) => setClipQuery(e.target.value)} placeholder={t('clipboard.search')} className="flex-1 min-w-0 bg-transparent outline-none text-small text-fg placeholder:text-fg-faint" />
            </div>

            <div className="mt-2 flex items-center gap-3 text-caption text-fg-faint flex-wrap">
              <select value={clipFilter} onChange={(e) => setClipFilter(e.target.value as ClipFilter)} className="bg-transparent text-fg-muted outline-none cursor-pointer" aria-label={t('overlay.clipboard.filter.all')}>
                <option value="all">{t('overlay.clipboard.filter.all')}</option>
                <option value="text">{t('overlay.clipboard.filter.text')}</option>
                <option value="files">{t('overlay.clipboard.filter.files')}</option>
                <option value="image">{t('overlay.clipboard.filter.image')}</option>
              </select>
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input type="checkbox" checked={pinnedOnly} onChange={(e) => setPinnedOnly(e.target.checked)} className="w-3.5 h-3.5 accent-[rgb(var(--accent))]" />
                {t('overlay.clipboard.filter.pinned')}
              </label>
              <select value={retention} onChange={async (e) => { const v = e.target.value; setRetention(v); try { await cbSetRetention(v); setClipItems(await cbHistory()); } catch {} }}
                className="bg-transparent text-fg-muted outline-none cursor-pointer max-w-[9rem]" aria-label={t('clipboard.retention.label')} title={t('clipboard.retention.label')}>
                <option value="off">{t('clipboard.retention.off')}</option>
                <option value="pinned">{t('clipboard.retention.pinned')}</option>
                <option value="7d">{t('clipboard.retention.7d')}</option>
                <option value="30d">{t('clipboard.retention.30d')}</option>
                <option value="forever">{t('clipboard.retention.forever')}</option>
              </select>
              <span className="ml-auto flex items-center gap-1">
                <button onClick={async () => { try { await cbClear(); await loadClipboard(); } catch {} }} className="hover:text-fg cursor-pointer" aria-label={t('clipboard.clear')}>{t('clipboard.clear')}</button>
              </span>
            </div>

            {filteredClips.length === 0 ? (
              <div className="text-center text-small text-fg-muted py-10">{t('clipboard.empty.title')}</div>
            ) : (
              <ul className="mt-2 divide-y divide-line/70">
                {filteredClips.map((item) => {
                  const Icon = KIND_ICON[item.kind] || FileText;
                  return (
                    <li key={item.id} className="group py-2.5">
                      <div className="flex items-start gap-2.5">
                        {item.kind === 'image' && item.image_thumb_png_b64 ? (
                          <img src={`data:image/png;base64,${item.image_thumb_png_b64}`} alt="" className="w-12 h-12 object-cover rounded-md shrink-0 bg-subtle" />
                        ) : (
                          <Icon className="w-4 h-4 mt-0.5 text-fg-faint shrink-0" aria-hidden />
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="text-small text-fg break-words line-clamp-3 whitespace-pre-wrap">{item.preview || '—'}</div>
                          <div className="mt-0.5 text-caption text-fg-faint">
                            {new Date(item.copied_at).toLocaleString()}{item.pinned ? ` · ${t('clipboard.pinned')}` : ''}
                            {copiedId === item.id && <span className="text-success"> · {t('clipboard.copied')}</span>}
                          </div>
                        </div>
                        <div className="flex items-center shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                          <button onClick={() => void onCopyClip(item)} className="p-1.5 rounded-md hover:bg-hover text-fg-muted hover:text-fg cursor-pointer" title={t('clipboard.copy')} aria-label={t('clipboard.copy')}><Copy className="w-4 h-4" /></button>
                          <button onClick={async () => { try { await cbTogglePin(item.id); await loadClipboard(); } catch {} }} className={cx('p-1.5 rounded-md hover:bg-hover cursor-pointer', item.pinned ? 'text-accent' : 'text-fg-muted hover:text-fg')} title={item.pinned ? t('clipboard.unpin') : t('clipboard.pin')} aria-label={item.pinned ? t('clipboard.unpin') : t('clipboard.pin')}>{item.pinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}</button>
                          <button onClick={async () => { try { await cbRemove(item.id); await loadClipboard(); } catch {} }} className="p-1.5 rounded-md hover:bg-danger-soft text-fg-muted hover:text-danger cursor-pointer" title={t('clipboard.delete')} aria-label={t('clipboard.delete')}><Trash2 className="w-4 h-4" /></button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {tab === 'apps' && (
          <div className="px-4 py-3">
            <GameStatus lang={lang === 'en' ? 'en' : 'tr'} active={shown} game={game} />

            <hr className="my-3 border-line" />

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 h-9 px-3 rounded-md border border-line focus-within:border-accent flex-1 min-w-0">
                <Search className="w-4 h-4 text-fg-faint shrink-0" aria-hidden />
                <input value={appQuery} onChange={(e) => setAppQuery(e.target.value)} placeholder={t('overlay.apps.search')} className="flex-1 min-w-0 bg-transparent outline-none text-small text-fg placeholder:text-fg-faint" />
              </div>
              <select value={appSort} onChange={(e) => setAppSort(e.target.value as AppSort)} aria-label={t('overlay.apps.sort.memoryDesc')} className="bg-transparent text-caption text-fg-muted outline-none cursor-pointer max-w-[7.5rem]">
                <option value="memoryDesc">{t('overlay.apps.sort.memoryDesc')}</option>
                <option value="memoryAsc">{t('overlay.apps.sort.memoryAsc')}</option>
                <option value="cpuDesc">{t('overlay.apps.sort.cpuDesc')}</option>
                <option value="nameAsc">{t('overlay.apps.sort.nameAsc')}</option>
                <option value="nameDesc">{t('overlay.apps.sort.nameDesc')}</option>
              </select>
            </div>

            {appsError && <p className="mt-2 text-small text-danger">{appsError}</p>}
            {endFeedback && <p className="mt-2 text-small text-success">{endFeedback}</p>}

            {filteredApps.length === 0 && !appsLoading ? (
              <p className="text-center text-small text-fg-muted py-10">{t('overlay.apps.empty')}</p>
            ) : (
              <ul className="mt-1 divide-y divide-line/70">
                {filteredApps.map((app) => {
                  const key = `${app.pid}-${app.hwnd}`;
                  const ending = endingKey === key;
                  const open = openApp === key;
                  const name = app.title || app.process_name;
                  return (
                    <li key={key} className="py-2">
                      <button onClick={() => setOpenApp(open ? null : key)} aria-expanded={open} className="w-full flex items-center gap-2.5 text-left cursor-pointer">
                        <AppIcon src={appIconMap[app.exe_path]} name={name} className="w-6 h-6" />
                        <span className="flex-1 min-w-0">
                          <span className="block text-small text-fg truncate" title={name}>{name}</span>
                          {name !== app.process_name && <span className="block text-caption text-fg-faint truncate">{app.process_name}</span>}
                        </span>
                        <span className="text-caption tabular-nums text-fg-faint">{(app.cpu_percent || 0).toFixed(0)}%</span>
                        <span className="text-caption tabular-nums text-fg-faint w-16 text-right">{fmtBytes(app.memory_bytes)}</span>
                      </button>
                      {open && (app.is_critical ? (
                        <p className="mt-1 text-caption text-fg-faint">{lang === 'en' ? 'Windows needs this one, leaving it alone.' : 'Windows için gerekli, dokunulmuyor.'}</p>
                      ) : (
                        <p className="mt-1.5 flex gap-3 text-small">
                          {app.exe_path && <button onClick={() => void overlayOpenFileLocation(app.exe_path)} className="text-fg-muted hover:text-fg hover:underline underline-offset-2 cursor-pointer">{lang === 'en' ? 'Show in folder' : 'Klasörde göster'}</button>}
                          <button onClick={() => void onEndTask(app)} disabled={ending} className="text-danger hover:underline underline-offset-2 cursor-pointer">{ending ? t('overlay.apps.ending') : t('overlay.apps.end')}</button>
                        </p>
                      ))}
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="mt-3 text-caption text-fg-faint">
              {t('overlay.apps.count').replace('{shown}', String(filteredApps.length)).replace('{total}', String(apps.length))} ·{' '}
              <button onClick={() => void overlayOpenTaskManager()} className="hover:text-fg hover:underline underline-offset-2 cursor-pointer">{t('overlay.apps.taskManager')}</button>
            </p>
          </div>
        )}

        {tab === 'view' && (
          <div className="px-4 py-4 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-small text-fg">{t('overlay.panel.side')}</span>
              <Select value={panelCfg.side} onChange={(e) => void savePanelCfg({ ...panelCfg, side: e.target.value as 'left' | 'right' })} className="w-40"
                options={[{ value: 'left', label: t('overlay.panel.side.left') }, { value: 'right', label: t('overlay.panel.side.right') }]} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-small text-fg">{t('overlay.panel.width')}</span>
              <Select value={String(panelCfg.width)} onChange={(e) => void savePanelCfg({ ...panelCfg, width: Number(e.target.value) })} className="w-40"
                options={[{ value: '420', label: '420 px' }, { value: '460', label: '460 px' }, { value: '520', label: '520 px' }, { value: '560', label: '560 px' }]} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-small text-fg">{t('overlay.panel.hotkey')}</span>
              <Select value={panelCfg.hotkey} onChange={(e) => void savePanelCfg({ ...panelCfg, hotkey: e.target.value })} className="w-40"
                options={[
                  { value: 'Alt+Q', label: 'Alt+Q' }, { value: 'Alt+W', label: 'Alt+W' }, { value: 'Alt+Z', label: 'Alt+Z' },
                  { value: 'Ctrl+Shift+Space', label: 'Ctrl+Shift+Space' }, { value: 'Ctrl+Alt+Q', label: 'Ctrl+Alt+Q' },
                ]} />
            </div>
            {panelMsg && <p className="text-small text-success">{panelMsg}</p>}
            <p className="text-caption text-fg-faint leading-relaxed">
              {lang === 'en' ? 'Fullscreen games: borderless or windowed shows the panel best.' : 'Tam ekran oyunlarda panel en iyi pencereli ya da çerçevesiz modda görünür.'}
            </p>
          </div>
        )}
      </div>

      {/* Alt çubuk: çalan parça + ses */}
      <div className="relative shrink-0 border-t border-line bg-surface px-4 pt-3 pb-3">
        {mixerOpen && (
          <div className="mixer-pop absolute bottom-full left-3 right-3 mb-2 rounded-lg border border-line-strong bg-surface p-3 shadow-lg shadow-black/30" role="dialog" aria-label={lang === 'en' ? 'Volume' : 'Ses'}>
            <div className="flex items-center gap-2">
              <button onClick={() => void onToggleMute()} disabled={!media?.volume_available} aria-label={media?.muted ? t('overlay.media.unmute') : t('overlay.media.mute')}
                className="h-8 w-8 inline-flex items-center justify-center rounded-md text-fg-muted hover:text-fg hover:bg-hover cursor-pointer shrink-0 disabled:opacity-40">
                <VolumeIcon volume={volValue} muted={!!media?.muted} className="w-4 h-4" />
              </button>
              <input type="range" min={0} max={100} value={volValue} disabled={!media?.volume_available}
                onPointerDown={() => { volDragRef.current = true; }} onPointerUp={() => { volDragRef.current = false; }}
                onChange={(e) => void onVolumeChange(Number(e.target.value))}
                className="flex-1 h-4 accent-accent" aria-label={t('overlay.media.volume')} />
              <span className="text-caption text-fg-muted tabular-nums w-7 text-right">{volValue}</span>
            </div>
            <div className="mt-2 pt-2 border-t border-line/70 text-caption text-fg-faint">{lang === 'en' ? 'Per app' : 'Uygulama başına'}</div>
            <MixerTab lang={lang === 'en' ? 'en' : 'tr'} active={shown && mixerOpen} flash={flash} />
          </div>
        )}

        <div className="flex items-center gap-3">
          {hasMedia && media?.thumbnail_base64 ? (
            <img src={media.thumbnail_base64} alt="" className="w-11 h-11 rounded object-cover bg-subtle shrink-0" />
          ) : (
            <div className="w-11 h-11 rounded bg-subtle flex items-center justify-center text-fg-faint shrink-0"><Music2 className="w-5 h-5" aria-hidden /></div>
          )}
          <div className="min-w-0 flex-1">
            {hasMedia ? (
              <>
                <div className="text-small font-medium text-fg truncate" title={media?.title || undefined}>{media?.title || (lang === 'en' ? 'Unknown title' : 'Bilinmeyen başlık')}</div>
                <div className="text-caption text-fg-muted truncate">
                  {media?.artist || (lang === 'en' ? 'Unknown artist' : 'Bilinmeyen sanatçı')}
                  {media?.source ? <span className="text-fg-faint"> · {friendlySource(media.source)}</span> : null}
                </div>
              </>
            ) : (
              <div className="text-small text-fg-muted">{lang === 'en' ? 'Nothing playing' : 'Şu an bir şey çalmıyor'}</div>
            )}
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <button onClick={() => void doMediaControl('prev')} disabled={mediaBusy || !media?.can_prev} aria-label={t('overlay.media.prev')} title={t('overlay.media.prev')}
              className="h-8 w-8 inline-flex items-center justify-center rounded-md text-fg-muted hover:text-fg hover:bg-hover transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent"><SkipBack className="w-4 h-4" aria-hidden /></button>
            <button onClick={() => void doMediaControl('play_pause')} disabled={mediaBusy || !media?.can_play_pause} aria-label={isPlaying ? t('overlay.media.pause') : t('overlay.media.play')} title={isPlaying ? t('overlay.media.pause') : t('overlay.media.play')}
              className="h-9 w-9 inline-flex items-center justify-center rounded-full hl-fill transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed">
              {isPlaying ? <Pause className="w-4 h-4" aria-hidden /> : <Play className="w-4 h-4 ml-0.5" aria-hidden />}
            </button>
            <button onClick={() => void doMediaControl('next')} disabled={mediaBusy || !media?.can_next} aria-label={t('overlay.media.next')} title={t('overlay.media.next')}
              className="h-8 w-8 inline-flex items-center justify-center rounded-md text-fg-muted hover:text-fg hover:bg-hover transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent"><SkipForward className="w-4 h-4" aria-hidden /></button>
            <button onClick={() => setMixerOpen((v) => !v)} aria-expanded={mixerOpen} aria-label={lang === 'en' ? 'Volume' : 'Ses'} title={lang === 'en' ? 'Volume' : 'Ses'}
              className={cx('ml-1 h-8 w-8 inline-flex items-center justify-center rounded-md transition-colors cursor-pointer', mixerOpen ? 'bg-accent-soft text-accent' : 'text-fg-muted hover:text-fg hover:bg-hover')}>
              <VolumeIcon volume={volValue} muted={!!media?.muted} className="w-4 h-4" />
            </button>
          </div>
        </div>

        {hasMedia && (
          <div className="mt-2.5 flex items-center gap-2 text-caption text-fg-faint tabular-nums">
            <span className="w-9">{dur > 0 ? fmtTime(pos) : '--:--'}</span>
            <input type="range" min={0} max={Math.max(dur, 1)} value={dur > 0 ? pos : 0}
              disabled={!media?.can_seek || dur <= 0}
              onPointerDown={() => { seekDragRef.current = true; }}
              onPointerUp={(e) => { const v = Number((e.target as HTMLInputElement).value); void commitSeek(v); }}
              onPointerCancel={() => { seekDragRef.current = false; setSeekDraft(null); }}
              onChange={(e) => { const v = Number(e.target.value); setSeekDraft(v); }}
              className={cx('flex-1 h-3 hl-range', (!media?.can_seek || dur <= 0) && 'opacity-40')}
              aria-label={lang === 'en' ? 'Seek' : 'Zaman çizgisi'} />
            <span className="w-9 text-right">{dur > 0 ? fmtTime(dur) : '--:--'}</span>
          </div>
        )}
      </div>
    </div>
  );
};
