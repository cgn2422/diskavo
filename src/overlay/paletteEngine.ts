// Alt+Q Komut Paleti motoru: komut kataloğu, kip önekleri, sıralama ve sonuç birleştirme.
// Saf mantık (React yok); eylemler `PaletteHost` üzerinden arayüze devredilir.
import type { AppWindowInfo, ClipItem, HudConfig, PaletteApp, PaletteFileHit } from '../api';
import { calculate } from './calc';
import { fold, frecencyBoost, matchText, recentIds } from './fuzzy';

export type PaletteGroup = 'calc' | 'windows' | 'apps' | 'commands' | 'files' | 'clips' | 'settings' | 'web' | 'recent';
export type IconKey =
  | 'calc' | 'window' | 'app' | 'command' | 'file' | 'folder' | 'clip' | 'settings' | 'web' | 'page' | 'media' | 'volume' | 'power' | 'hud' | 'system' | 'mixer' | 'game' | 'lock';

export interface PaletteItem {
  id: string;
  group: PaletteGroup;
  icon: IconKey;
  title: string;
  subtitle?: string;
  /** Sağdaki küçük etiket (tür / kısayol) */
  hint?: string;
  score: number;
  ranges?: Array<[number, number]>;
  run: () => Promise<void> | void;
  /** Ctrl+Enter ikincil eylemi */
  alt?: { label: string; run: () => Promise<void> | void; /** İkincil eylemden sonra panel açık kalsın */ keepOpen?: boolean };
  /** Çalıştırınca panel kapanmasın (ör. hesap sonucu kopyalama) */
  keepOpen?: boolean;
  /** Frecency kaydı tutulsun mu */
  track?: boolean;
  /** Gerçek simgesi gösterilecek kaynak: exe/dosya/klasör yolu ya da shell:AppsFolder\<AppID> */
  exe?: string;
}

export type OverlayTabId = 'hud' | 'clipboard' | 'apps' | 'view' | 'system' | 'mixer';

/** Arayüzün sağladığı eylemler ve durum. */
export interface PaletteHost {
  lang: 'tr' | 'en';
  t: (key: string) => string;
  hud: HudConfig | null;
  gameModeOn: boolean;
  setTab: (tab: OverlayTabId) => void;
  hide: () => Promise<void>;
  flash: (message: string) => void;
  copyText: (text: string) => Promise<void>;
  setHud: (cfg: HudConfig) => Promise<void>;
  media: {
    control: (a: 'play_pause' | 'next' | 'prev') => Promise<void>;
    setVolume: (v: number) => Promise<void>;
    toggleMute: () => Promise<void>;
    volume: number;
  };
  gameMode: { toggle: () => Promise<void> };
  clipboard: { clear: () => Promise<void>; copy: (id: number) => Promise<void>; paste: (id: number) => Promise<void> };
  openMain: (tab?: string) => Promise<void>;
  system: (action: string) => Promise<void>;
  focusWindow: (w: AppWindowInfo) => Promise<void>;
  closeWindow: (w: AppWindowInfo) => Promise<void>;
  launchApp: (a: PaletteApp) => Promise<void>;
  openPath: (p: string) => Promise<void>;
  reveal: (p: string) => Promise<void>;
  webSearch: (q: string) => Promise<void>;
}

export interface PaletteData {
  windows: AppWindowInfo[];
  apps: PaletteApp[];
  clips: ClipItem[];
  files: PaletteFileHit[];
}

// ------------------------------------------------------------ kipler

export type Mode = 'all' | 'commands' | 'files' | 'calc' | 'web' | 'clips' | 'windows';

export interface ParsedQuery {
  mode: Mode;
  /** Önek atılmış arama metni */
  text: string;
}

const PREFIXES: Array<[string, Mode]> = [['>', 'commands'], ['/', 'files'], ['=', 'calc'], ['?', 'web'], ['#', 'clips'], ['@', 'windows']];

export function parseQuery(raw: string): ParsedQuery {
  const q = raw.replace(/^\s+/, '');
  for (const [p, mode] of PREFIXES) {
    if (q.startsWith(p)) return { mode, text: q.slice(1).trim() };
  }
  return { mode: 'all', text: q.trim() };
}

// ------------------------------------------------------------ katalog

interface CmdDef {
  id: string;
  tr: string;
  en: string;
  /** TR+EN anahtar sözcükler (aranır, görünmez) */
  kw: string;
  icon: IconKey;
  group?: PaletteGroup;
  hint?: string;
  run: (h: PaletteHost) => Promise<void> | void;
  /** Dinamik başlık (duruma göre) */
  title?: (h: PaletteHost) => { tr: string; en: string };
  keepOpen?: boolean;
}

const PAGES: Array<[string, string, string, string]> = [
  // [tab, TR, EN, ek anahtar sözcükler]
  ['organizer', 'Akıllı Düzenleyici', 'Smart Organizer', 'duzenle dosya organize sirala klasor indirilenler masaustu'],
  ['large_files', 'Büyük Dosyalar', 'Large Files', 'buyuk dosya yer kaplayan disk'],
  ['duplicates', 'Yinelenen Dosyalar', 'Duplicate Files', 'yinelenen kopya ayni dosya duplicate'],
  ['empty_folders', 'Boş Klasörler', 'Empty Folders', 'bos klasor sil'],
  ['scan', 'Disk Analizi', 'Disk Analysis', 'disk tara analiz scan'],
  ['cleanup', 'Temizlik', 'Cleanup', 'temizle gecici cache onbellek temp'],
  ['assistant', 'Depolama Asistanı', 'Storage Assistant', 'asistan dedektif soru'],
  ['health_check', 'Sağlık Kontrolü', 'Health Check', 'saglik kontrol durum'],
  ['startup', 'Başlangıç Programları', 'Startup Programs', 'baslangic acilis startup'],
  ['uninstall', 'Uygulama Kaldır', 'Uninstall Apps', 'kaldir sil uygulama uninstall'],
  ['quarantine', 'Karantina', 'Quarantine', 'karantina geri yukle'],
  ['reports', 'Raporlar', 'Reports', 'rapor csv export'],
  ['growth', 'Büyüme Dedektifi', 'Growth Detective', 'buyume artis'],
  ['time_machine', 'Zaman Makinesi', 'Time Machine', 'gecmis zaman'],
  ['converter', 'Hızlı Dönüştürücü', 'Quick Converter', 'donustur cevir pdf word excel'],
  ['speedtest', 'Hız Testi', 'Speed Test', 'internet hiz speed test'],
  ['vault', 'Kasa', 'Vault', 'sifre kasa vault'],
  ['settings', 'Ayarlar', 'Settings', 'ayar tercih dil tema'],
];

const WIN_SETTINGS: Array<[string, string, string, string]> = [
  ['display', 'Ekran ayarları', 'Display settings', 'ekran cozunurluk parlaklik monitor'],
  ['sound', 'Ses ayarları', 'Sound settings', 'ses hoparlor mikrofon cikis'],
  ['bluetooth', 'Bluetooth', 'Bluetooth', 'bluetooth cihaz kulaklik'],
  ['network-wifi', 'Wi‑Fi ayarları', 'Wi‑Fi settings', 'wifi kablosuz internet ag'],
  ['network-status', 'Ağ durumu', 'Network status', 'ag baglanti internet'],
  ['powersleep', 'Güç ve uyku', 'Power & sleep', 'guc uyku pil enerji'],
  ['batterysaver', 'Pil tasarrufu', 'Battery saver', 'pil batarya tasarruf'],
  ['storagesense', 'Depolama', 'Storage', 'depolama disk alan storage sense'],
  ['windowsupdate', 'Windows Update', 'Windows Update', 'guncelleme update'],
  ['notifications', 'Bildirimler', 'Notifications', 'bildirim rahatsiz etmeyin odak'],
  ['appsfeatures', 'Uygulamalar ve özellikler', 'Apps & features', 'uygulama kaldir programlar'],
  ['startupapps', 'Başlangıç uygulamaları', 'Startup apps', 'baslangic acilis'],
  ['defaultapps', 'Varsayılan uygulamalar', 'Default apps', 'varsayilan uygulama tarayici'],
  ['personalization', 'Kişiselleştirme', 'Personalization', 'tema arkaplan renk kisisellestir'],
  ['nightlight', 'Gece ışığı', 'Night light', 'gece isigi mavi isik'],
  ['privacy', 'Gizlilik', 'Privacy', 'gizlilik konum kamera mikrofon izin'],
  ['mousetouchpad', 'Fare ve dokunmatik yüzey', 'Mouse & touchpad', 'fare mouse touchpad'],
  ['printers', 'Yazıcılar', 'Printers', 'yazici tarayici printer'],
  ['dateandtime', 'Tarih ve saat', 'Date & time', 'tarih saat zaman dilimi'],
  ['regionlanguage', 'Bölge ve dil', 'Region & language', 'dil bolge klavye'],
  ['about', 'Hakkında (bilgisayar bilgisi)', 'About (PC info)', 'hakkinda bilgisayar adi surum ozellikler'],
];

function commandDefs(): CmdDef[] {
  const cmds: CmdDef[] = [
    {
      id: 'hud.toggle', icon: 'hud', tr: 'HUD', en: 'HUD', kw: 'hud fps ekran gostergesi istatistik overlay ac kapat toggle',
      title: (h) => (h.hud?.enabled ? { tr: 'HUD’u kapat', en: 'Turn HUD off' } : { tr: 'HUD’u aç', en: 'Turn HUD on' }),
      run: async (h) => { if (h.hud) await h.setHud({ ...h.hud, enabled: !h.hud.enabled }); },
    },
    {
      id: 'hud.game', icon: 'hud', tr: 'HUD: oyun profili', en: 'HUD: game profile', kw: 'hud oyun profil fps gpu game',
      run: async (h) => { if (h.hud) await h.setHud({ ...h.hud, enabled: true, corner: 'tr', cpu: true, ram: true, disk: false, gpu: true, fps: true, opacity: 80 }); },
    },
    {
      id: 'hud.desktop', icon: 'hud', tr: 'HUD: masaüstü profili', en: 'HUD: desktop profile', kw: 'hud masaustu profil desktop',
      run: async (h) => { if (h.hud) await h.setHud({ ...h.hud, enabled: true, corner: 'tl', cpu: true, ram: true, disk: true, gpu: false, fps: false, opacity: 90 }); },
    },
    { id: 'media.playpause', icon: 'media', tr: 'Oynat / Duraklat', en: 'Play / Pause', kw: 'muzik sarki spotify oynat duraklat durdur play pause medya', hint: 'Medya', keepOpen: true, run: (h) => h.media.control('play_pause') },
    { id: 'media.next', icon: 'media', tr: 'Sonraki şarkı', en: 'Next track', kw: 'sonraki ileri atla next skip sarki muzik', hint: 'Medya', keepOpen: true, run: (h) => h.media.control('next') },
    { id: 'media.prev', icon: 'media', tr: 'Önceki şarkı', en: 'Previous track', kw: 'onceki geri previous back sarki muzik', hint: 'Medya', keepOpen: true, run: (h) => h.media.control('prev') },
    { id: 'media.mute', icon: 'volume', tr: 'Sesi kapat / aç', en: 'Mute / Unmute', kw: 'sessiz sesi kapat ac mute unmute', hint: 'Ses', keepOpen: true, run: (h) => h.media.toggleMute() },
    { id: 'volume.up', icon: 'volume', tr: 'Sesi artır (+10)', en: 'Volume up (+10)', kw: 'ses artir yukselt volume up', hint: 'Ses', keepOpen: true, run: (h) => h.media.setVolume(Math.min(100, h.media.volume + 10)) },
    { id: 'volume.down', icon: 'volume', tr: 'Sesi azalt (−10)', en: 'Volume down (−10)', kw: 'ses azalt kis volume down', hint: 'Ses', keepOpen: true, run: (h) => h.media.setVolume(Math.max(0, h.media.volume - 10)) },
    { id: 'tab.system', icon: 'system', tr: 'Oyun modu ve sistem durumu', en: 'Game mode and system status', kw: 'sistem merkezi yavas yavaslatan cpu ram disk islem process task gorev neden kasiyor', keepOpen: true, run: (h) => h.setTab('system') },
    { id: 'tab.mixer', icon: 'mixer', tr: 'Uygulama sesleri', en: 'Volume per app', kw: 'ses mikser uygulama spotify chrome discord cikis aygit kulaklik hoparlor mixer', keepOpen: true, run: (h) => h.setTab('mixer') },
    { id: 'tab.clipboard', icon: 'clip', tr: 'Pano geçmişi', en: 'Clipboard history', kw: 'pano gecmis kopyala yapistir clipboard', keepOpen: true, run: (h) => h.setTab('clipboard') },
    { id: 'tab.apps', icon: 'window', tr: 'Açık uygulamalar', en: 'Open apps', kw: 'acik uygulamalar pencereler gorev', keepOpen: true, run: (h) => h.setTab('apps') },
    { id: 'tab.view', icon: 'settings', tr: 'Panel ayarları', en: 'Panel settings', kw: 'panel ayar genislik konum kisayol', keepOpen: true, run: (h) => h.setTab('view') },
    {
      id: 'game.toggle', icon: 'game', tr: 'Oyun modu', en: 'Game mode', kw: 'oyun modu game mode performans fps arka plan',
      title: (h) => (h.gameModeOn ? { tr: 'Oyun modunu kapat', en: 'Turn game mode off' } : { tr: 'Oyun modunu aç', en: 'Turn game mode on' }),
      keepOpen: true, run: (h) => h.gameMode.toggle(),
    },
    { id: 'clip.clear', icon: 'clip', tr: 'Pano geçmişini temizle', en: 'Clear clipboard history', kw: 'pano temizle sil gecmis clear', run: async (h) => { if (window.confirm(h.lang === 'en' ? 'Clear the whole clipboard history?' : 'Tüm pano geçmişi silinsin mi?')) await h.clipboard.clear(); } },
    { id: 'sys.taskmgr', icon: 'system', tr: 'Görev Yöneticisi', en: 'Task Manager', kw: 'gorev yoneticisi task manager taskmgr', run: (h) => h.system('task_manager') },
    { id: 'sys.lock', icon: 'lock', tr: 'Ekranı kilitle', en: 'Lock screen', kw: 'kilitle ekran lock windows l', run: (h) => h.system('lock') },
    { id: 'app.main', icon: 'page', tr: 'Diskavo’yu aç', en: 'Open Diskavo', kw: 'diskavo deep clean ana pencere ac uygulama', run: (h) => h.openMain() },
  ];
  return cmds;
}

// ------------------------------------------------------------ yardımcılar

const L = (h: PaletteHost, tr: string, en: string) => (h.lang === 'en' ? en : tr);

/** Karşılaştırma için sadeleştirilmiş ad: küçük harf, Türkçesiz, .exe'siz. */
function matchStem(name: string): string {
  return fold(name.replace(/\.exe$/i, ''));
}

function friendlyProcess(name: string): string {
  return name.replace(/\.exe$/i, '').replace(/[_-]+/g, ' ');
}

function parentDir(p: string): string {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return i > 0 ? p.slice(0, i) : p;
}

/** Uzun yolu ortasından kısaltır: C:\Users\x\…\klasör */
export function shortenPath(p: string, max = 52): string {
  if (p.length <= max) return p;
  const parts = p.split(/[\\/]/);
  const head = parts.slice(0, 2).join('\\');
  const tail = parts.slice(-2).join('\\');
  const s = `${head}\\…\\${tail}`;
  return s.length < p.length ? s : p;
}

function ago(ts: number, lang: 'tr' | 'en', now = Date.now()): string {
  const s = Math.max(0, Math.floor(now / 1000 - ts));
  if (s < 60) return lang === 'en' ? 'just now' : 'az önce';
  const m = Math.floor(s / 60);
  if (m < 60) return lang === 'en' ? `${m} min ago` : `${m} dk önce`;
  const h = Math.floor(m / 60);
  if (h < 24) return lang === 'en' ? `${h} h ago` : `${h} sa önce`;
  const d = Math.floor(h / 24);
  return lang === 'en' ? `${d} d ago` : `${d} gün önce`;
}

// ------------------------------------------------------------ öğe üretimi

function commandItems(text: string, h: PaletteHost, mode: Mode): PaletteItem[] {
  const out: PaletteItem[] = [];
  const consider = (_id: string, title: string, kw: string, build: (score: number, ranges?: Array<[number, number]>) => PaletteItem, bonus = 0) => {
    if (!text) {
      out.push(build(bonus));
      return;
    }
    const mt = matchText(text, title);
    const mk = matchText(text, kw);
    const score = Math.max(mt ? mt.score + 12 : 0, mk ? mk.score - 14 : 0);
    if (score <= 0) return;
    out.push(build(score + bonus, mt?.ranges));
  };

  for (const c of commandDefs()) {
    const dyn = c.title ? c.title(h) : { tr: c.tr, en: c.en };
    const title = L(h, dyn.tr, dyn.en);
    consider(c.id, title, `${c.tr} ${c.en} ${c.kw}`, (score, ranges) => ({
      id: `cmd:${c.id}`, group: 'commands', icon: c.icon, title, hint: c.hint ?? L(h, 'Komut', 'Command'),
      score: score + frecencyBoost(`cmd:${c.id}`), ranges, keepOpen: c.keepOpen, track: true, run: () => c.run(h),
    }));
  }
  for (const [tab, tr, en, extra] of PAGES) {
    const title = L(h, `Aç: ${tr}`, `Open: ${en}`);
    consider(`page:${tab}`, title, `${tr} ${en} ${extra} ${tab}`, (score, ranges) => ({
      id: `page:${tab}`, group: 'commands', icon: 'page', title, subtitle: L(h, 'Diskavo sayfası', 'Diskavo page'), hint: L(h, 'Sayfa', 'Page'),
      score: score + frecencyBoost(`page:${tab}`), ranges, track: true, run: () => h.openMain(tab),
    }));
  }
  for (const [page, tr, en, extra] of WIN_SETTINGS) {
    const title = L(h, tr, en);
    consider(`set:${page}`, title, `${tr} ${en} ${extra} windows ayar ayarlari settings`, (score, ranges) => ({
      id: `set:${page}`, group: 'settings', icon: 'settings', title, subtitle: L(h, 'Windows ayarı', 'Windows setting'), hint: L(h, 'Ayar', 'Setting'),
      score: score - 6 + frecencyBoost(`set:${page}`), ranges, track: true, run: () => h.system(`settings:${page}`),
    }));
  }
  // "ses 40", "volume 40", "ses %40"
  const vol = /^(?:ses|volume|vol)\s*%?\s*(\d{1,3})\s*%?$/i.exec(text.trim());
  if (vol) {
    const v = Math.max(0, Math.min(100, parseInt(vol[1], 10)));
    out.unshift({
      id: `cmd:volume.set:${v}`, group: 'commands', icon: 'volume', title: L(h, `Sesi %${v} yap`, `Set volume to ${v}%`), hint: L(h, 'Ses', 'Volume'),
      score: 900, keepOpen: true, run: () => h.media.setVolume(v),
    });
  }
  if (mode === 'commands') return out;
  return out;
}

function windowItems(text: string, h: PaletteHost, data: PaletteData): PaletteItem[] {
  const out: PaletteItem[] = [];
  for (const w of data.windows) {
    const name = friendlyProcess(w.process_name);
    const label = w.title && w.title !== name ? `${w.title}` : name;
    let score = 0;
    let ranges: Array<[number, number]> | undefined;
    if (!text) score = 8;
    else {
      const a = matchText(text, label);
      const b = matchText(text, `${name} ${w.title}`);
      if (!a && !b) continue;
      score = Math.max(a ? a.score : 0, b ? b.score - 6 : 0);
      ranges = a?.ranges;
    }
    const id = `win:${w.process_name.toLowerCase()}`;
    out.push({
      id, group: 'windows', icon: 'window', title: label, subtitle: `${name} · ${L(h, 'açık pencere', 'open window')}`, hint: L(h, 'Geç', 'Switch'),
      score: score + 28 + frecencyBoost(id), ranges, track: true, exe: w.exe_path,
      run: () => h.focusWindow(w),
      alt: { label: L(h, 'Kapat', 'Close'), run: () => h.closeWindow(w), keepOpen: true },
    });
  }
  return out;
}

function appItems(text: string, h: PaletteHost, data: PaletteData): PaletteItem[] {
  if (!text) return [];
  // Uygulama zaten açık mı? İşlem adı (chrome) uygulama adının (Google Chrome) sözcüklerinden biriyse evet.
  const stems = data.windows.map((w) => matchStem(w.process_name));
  const isRunning = (appName: string) => {
    const full = matchStem(appName);
    const tokens = full.split(/[^a-z0-9]+/).filter(Boolean);
    return stems.some((st) => st.length >= 3 && (tokens.includes(st) || full === st));
  };
  const out: PaletteItem[] = [];
  for (const a of data.apps) {
    const m = matchText(text, a.name);
    if (!m) continue;
    const id = `app:${a.id}`;
    const running = isRunning(a.name);
    out.push({
      id, group: 'apps', icon: 'app', title: a.name, subtitle: running ? L(h, 'Uygulama · zaten açık', 'App · already running') : L(h, 'Uygulama', 'App'),
      hint: L(h, 'Aç', 'Launch'), score: m.score + 22 + frecencyBoost(id) - (running ? 18 : 0), ranges: m.ranges, track: true, exe: `shell:AppsFolder\\${a.id}`,
      run: () => h.launchApp(a),
    });
  }
  return out;
}

function fileItems(h: PaletteHost, data: PaletteData): PaletteItem[] {
  return data.files.map((f) => ({
    id: `file:${f.path}`, group: 'files', icon: (f.is_dir ? 'folder' : 'file') as IconKey, title: f.name, subtitle: shortenPath(parentDir(f.path)),
    hint: f.is_dir ? L(h, 'Klasör', 'Folder') : L(h, 'Dosya', 'File'), score: f.score - 10 + frecencyBoost(`file:${f.path}`), track: true, exe: f.path,
    run: () => h.openPath(f.path),
    alt: { label: L(h, 'Klasörde göster', 'Show in folder'), run: () => h.reveal(f.path) },
  }));
}

function clipItems(text: string, h: PaletteHost, data: PaletteData): PaletteItem[] {
  const out: PaletteItem[] = [];
  for (const c of data.clips) {
    if (c.kind === 'image') {
      if (text) continue;
    }
    const body = (c.preview || c.text || '').replace(/\s+/g, ' ').trim();
    if (!body) continue;
    let score = 4;
    let ranges: Array<[number, number]> | undefined;
    if (text) {
      const m = matchText(text, body.slice(0, 200));
      if (!m) continue;
      score = m.score;
      ranges = m.ranges;
    }
    out.push({
      id: `clip:${c.id}`, group: 'clips', icon: 'clip', title: body.length > 90 ? body.slice(0, 90) + '…' : body,
      subtitle: `${c.pinned ? '📌 ' : ''}${ago(c.copied_at, h.lang)}`, hint: L(h, 'Kopyala', 'Copy'),
      score: score - 18 + (c.pinned ? 6 : 0), ranges, keepOpen: false,
      run: () => h.clipboard.copy(c.id),
      alt: { label: L(h, 'Yapıştır', 'Paste'), run: () => h.clipboard.paste(c.id) },
    });
  }
  return out;
}

function calcItem(text: string, h: PaletteHost): PaletteItem | null {
  const r = calculate(text, h.lang === 'en' ? 'en-GB' : 'tr-TR');
  if (!r) return null;
  const kindLabel = r.kind === 'unit' ? L(h, 'Birim', 'Unit') : r.kind === 'date' ? L(h, 'Tarih', 'Date') : L(h, 'Hesap', 'Calc');
  return {
    id: 'calc', group: 'calc', icon: 'calc', title: r.display, subtitle: L(h, 'Enter: sonucu kopyala', 'Enter: copy result'), hint: kindLabel,
    score: 2000, keepOpen: true, run: async () => { await h.copyText(r.copy); h.flash(L(h, `Kopyalandı: ${r.copy}`, `Copied: ${r.copy}`)); },
  };
}

function webItem(text: string, h: PaletteHost): PaletteItem | null {
  if (text.length < 2) return null;
  return {
    id: 'web', group: 'web', icon: 'web', title: L(h, `Web’de ara: ${text}`, `Search the web: ${text}`), subtitle: L(h, 'Varsayılan tarayıcıda açılır', 'Opens in your default browser'),
    hint: L(h, 'Web', 'Web'), score: -100, run: () => h.webSearch(text),
  };
}

// ------------------------------------------------------------ ana API

const GROUP_CAP: Record<PaletteGroup, number> = { calc: 1, windows: 5, apps: 6, commands: 7, files: 8, clips: 4, settings: 3, web: 1, recent: 6 };
const TOTAL_CAP = 26;

/** Boş sorguda gösterilen öneriler: son kullanılanlar, açık pencereler, hızlı eylemler. */
function suggestions(h: PaletteHost, data: PaletteData): PaletteItem[] {
  const catalog = new Map<string, PaletteItem>();
  for (const it of [...commandItems('', h, 'all'), ...windowItems('', h, data)]) catalog.set(it.id, it);
  const out: PaletteItem[] = [];
  const used = new Set<string>();
  for (const id of recentIds(6)) {
    const it = catalog.get(id);
    if (it) { out.push({ ...it, group: 'recent', score: 1000 - out.length }); used.add(id); }
  }
  let s = 500;
  for (const w of windowItems('', h, data).slice(0, 5)) if (!used.has(w.id)) { out.push({ ...w, score: s-- }); used.add(w.id); }
  for (const id of ['tab.system', 'tab.mixer', 'game.toggle', 'page:organizer', 'media.playpause', 'hud.toggle']) {
    const it = catalog.get(`cmd:${id}`) ?? catalog.get(id);
    if (it && !used.has(it.id)) { out.push({ ...it, score: s-- }); used.add(it.id); }
  }
  return out;
}

export function buildItems(rawQuery: string, h: PaletteHost, data: PaletteData): PaletteItem[] {
  const { mode, text } = parseQuery(rawQuery);
  if (!rawQuery.trim()) return suggestions(h, data);

  let items: PaletteItem[] = [];
  if (mode === 'calc') {
    const c = calcItem(text, h);
    return c ? [c] : [];
  }
  if (mode === 'web') {
    const w = webItem(text, h);
    return w ? [{ ...w, score: 1 }] : [];
  }
  if (mode === 'commands') return commandItems(text, h, mode).sort((a, b) => b.score - a.score).slice(0, 30);
  if (mode === 'files') return fileItems(h, data).sort((a, b) => b.score - a.score).slice(0, 30);
  if (mode === 'clips') return clipItems(text, h, data).sort((a, b) => b.score - a.score).slice(0, 30);
  if (mode === 'windows') return windowItems(text, h, data).sort((a, b) => b.score - a.score).slice(0, 30);

  // Karma: her grup puanlanır, grup başına sınır uygulanır, hepsi tek listede sıralanır
  const win = windowItems(text, h, data);
  const groups: PaletteItem[][] = [commandItems(text, h, mode), win, appItems(text, h, data), fileItems(h, data), clipItems(text, h, data)];
  for (const g of groups) {
    const cap = g.length ? GROUP_CAP[g[0].group] : 0;
    items.push(...g.sort((a, b) => b.score - a.score).slice(0, cap));
  }
  const calc = calcItem(text, h);
  if (calc) items.push(calc);
  items.sort((a, b) => b.score - a.score);
  items = items.slice(0, TOTAL_CAP);
  const web = webItem(text, h);
  if (web) items.push(web);
  return items;
}

/** Dosya aramasına gidecek metin (karma kipte ≥2 harf, "/" kipinde ≥1). */
export function fileQueryFor(rawQuery: string): string | null {
  const { mode, text } = parseQuery(rawQuery);
  if (mode === 'files') return text.length >= 1 ? text : null;
  if (mode !== 'all') return null;
  if (calculate(text)) return null; // hesap ifadesi dosya aranmaz
  return text.length >= 2 ? text : null;
}
