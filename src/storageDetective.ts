//! Storage Detective — local, advanced natural-language question-answering engine.
//!
//! No internet, no AI service. Questions are normalized TR/EN,
//! mapped with typo/suffix tolerance; intent + entities (size, time, type,
//! extension, drive, location) are extracted together, and a concrete,
//! actionable answer is produced from the scan/cleanup/duplicate/quarantine data.

import { buildSpeller, isInflection, weightedDistance, type Speller } from './detectiveSpell';
import { formatBytes } from './api';
import type {
  ScanResult,
  CleanupSummary,
  DuplicateResult,
  QuarantineRecord,
  DriveInfo,
  ScanHistoryRecord,
  GrowthReport,
  StartupOverview,
  FileCategory,
  FileInfo,
} from './types';

export type DetectiveLang = 'tr' | 'en';

export interface DetectiveAction {
  label: string;
  tab: string;
}

export interface DetectiveFact {
  label: string;
  value: string;
}

export interface DetectiveAnswer {
  intent: string;
  title: string;
  paragraphs: string[];
  facts: DetectiveFact[];
  actions: DetectiveAction[];
  suggestions?: string[];
  _ctx?: {
    intent: string;
    category?: FileCategory;
    ext?: string;
    pathHint?: string;
    year?: number;
    relDays?: number;
    threshold?: number;
    count?: number;
    drive?: string;
    token?: string;
    target?: number;
  };
}

export interface DetectiveContext {
  scan: ScanResult | null;
  cleanup: CleanupSummary | null;
  duplicates: DuplicateResult | null;
  quarantine: QuarantineRecord[];
  drives: DriveInfo[];
  history: ScanHistoryRecord[];
  growth: GrowthReport | null;
  startup: StartupOverview | null;
}

// ---------------------------------------------------------------------------
// Normalization and matching
// ---------------------------------------------------------------------------

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');
}

/**
 * Simple Levenshtein distance (typo tolerance).
 * Early exit: if the length difference exceeds maxEdit, no computation happens.
 */
function levenshtein(a: string, b: string, maxEdit = 2): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > maxEdit) return maxEdit + 1;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    let rowMin = dp[0];
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? prev : Math.min(prev, dp[j], dp[j - 1]) + 1;
      prev = tmp;
      if (dp[j] < rowMin) rowMin = dp[j];
    }
    if (rowMin > maxEdit) return maxEdit + 1; // satır minimumunu aştıysa erken çık
  }
  return dp[n];
}

function tokensOf(q: string): string[] {
  return norm(q).split(/[^a-z0-9.]+/).filter(Boolean);
}

function stem(w: string): string {
  let t = w;
  if (t.length > 6) t = t.replace(/(lar|ler|lari|leri)$/i, '');
  if (t.length > 5) t = t.replace(/(dan|den|tan|ten|nin|nun|dir|tir|dur|tur)$/i, '');
  if (t.length > 4) t = t.replace(/(de|da|te|ta|yi|ya|yu|si|mi|mu|im|um|in|un)$/i, '');
  if (t.length > 4) t = t.replace(/(m|n|k|i|u)$/i, '');
  return t.length >= 3 ? t : w;
}

/** Bigram Dice coefficient: tolerant similarity for long words (0-1). */
function bigrams(s: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}
function diceCoeff(a: string, b: string): number {
  const A = bigrams(a), B = bigrams(b);
  let common = 0;
  for (const g of A) if (B.has(g)) common++;
  return (2 * common) / (A.size + B.size || 1);
}

function tokenMatch(q: string, toks: string[], kw: string): number {
  const nkw = norm(kw);
  if (nkw.includes(' ')) {
    if (q.includes(nkw)) return 3;
    return phraseFuzzy(toks, nkw);
  }
  // Raw substring search on short keywords produces false positives
  // ('sil' → 'nasil', 'ara' → 'karantinada'); only use it for 5+ characters.
  if (nkw.length >= 5 && wordIncludes(q, nkw)) return 2;
  const skw = stem(nkw);
  for (const t of toks) {
    if (t === nkw || t === skw) return 2;
    // Ek almış biçim ("kopya" → "kopyalarim") eşleşir; ama "photo" → "photoshop" gibi başka bir kelime eşleşmez
    if (t.length >= 4 && nkw.length >= 4 && t.startsWith(nkw) && isInflection(t.slice(nkw.length))) return 1.3;
    // Yarım yazılmış kelime ("kopy" → "kopya")
    if (t.length >= 4 && nkw.length >= 4 && nkw.startsWith(t) && t.length >= nkw.length * 0.7) return 1.3;
    if (t.length >= 4 && nkw.length >= 4 && skw.length >= 4 && t.startsWith(skw) && isInflection(t.slice(skw.length))) return 1.3;
    // Başka bir niyetin birebir kelimesi olan token, bu niyetin anahtarına bulanık eşleştirilmez
    // ('kurulu' (uygulamalar) → 'kural' (kurallar) gibi yanlış eşleşmeleri önler)
    if (getSpeller().hasExact(t)) continue;
    // Typo tolerance: 1 edit at 4+ letters, 2 edits at 7+ letters
    if (t.length >= 4 && nkw.length >= 4 && Math.abs(t.length - nkw.length) <= 2) {
      const edits = levenshtein(t, nkw, t.length >= 7 ? 2 : 1);
      if (edits === 1) return 1.6;
      if (edits === 2 && t.length >= 7 && nkw.length >= 7) return 1.6;
      // Yer değiştirmiş harfler ve yan tuş karışması ("durmu" → "durum", "dosyz" → "dosya")
      if (weightedDistance(t, nkw, 1) <= 0.85) return 1.6;
    }
    // Stem-level fuzzy: 'kopiyalari' → stem 'kopiya' ≈ 'kopya' (1 edit).
    // Short stems are noisy: fuzzy only at 4+, dice at 5+ characters.
    if (t.length >= 4 && skw.length >= 3) {
      const st = stem(t);
      if (st === skw) return 1.6;
      if (st.length >= 4 && skw.length >= 4 && levenshtein(st, skw, 1) === 1) return 1.2;
      // Bigram similarity: tolerant of transposition/spelling mistakes
      if (st.length >= 5 && skw.length >= 5 && diceCoeff(st, skw) >= 0.72) return 1.0;
    }
  }
  return 0;
}

/** Anahtar kelime sorunun içinde bir kelimenin başında ve geçerli bir ekle geçiyor mu? ("photo" ⊄ "photoshop", "kopya" ⊂ "kopyalarim") */
function wordIncludes(q: string, kw: string): boolean {
  let i = q.indexOf(kw);
  while (i >= 0) {
    const before = i === 0 || !/[a-z0-9]/.test(q[i - 1]);
    let k = i + kw.length;
    while (k < q.length && /[a-z]/.test(q[k])) k++;
    if (before && isInflection(q.slice(i + kw.length, k))) return true;
    i = q.indexOf(kw, i + 1);
  }
  return false;
}

/** Çok kelimeli anahtar ("is it safe", "nasil kullan") için kaymalı pencere bulanık eşleşmesi. */
function phraseFuzzy(toks: string[], phrase: string): number {
  const n = phrase.split(' ').length;
  if (toks.length < n || phrase.length < 8) return 0;
  const max = phrase.length < 12 ? 1 : phrase.length < 20 ? 1.7 : 2.2;
  for (let i = 0; i + n <= toks.length; i++) {
    const w = toks.slice(i, i + n).join(' ');
    if (Math.abs(w.length - phrase.length) > 2 || w[0] !== phrase[0]) continue;
    const d = weightedDistance(w, phrase, max);
    if (d <= max) return d <= 1 ? 2.6 : 2.2;
  }
  return 0;
}

const INTENT_WORDS: Record<string, string[]> = {
  help: ['nasil kullanilir', 'yardim', 'neler yapabilirsin', 'ne yapabilirsin', 'nasil kullan', 'ne sorabilirim', 'komut', 'ornek', 'help', 'what can you do', 'how to use', 'capabilities', 'nasil calis'],
  greeting: ['merhaba', 'selam', 'hey', 'gunaydin', 'iyi gunler', 'iyi aksam', 'hello', 'hi '],
  thanks: ['tesekkur', 'sagol', 'eyvallah', 'thanks', 'thank you'],
  status: ['durum', 'ozet', 'genel', 'saglik', 'rapor', 'health', 'summary', 'overview', 'status', 'ne durumda', 'ne yapmaliyim', 'ne onerirsin', 'tavsiye', 'oneri', 'acil', 'once ne', 'nereden basla', 'disk dol', 'yer kalmadi', 'yer yok', 'doldu', 'neden dolu', 'neler var', 'analiz', 'incele'],
  target: ['yer ac', 'alan ac', 'yer kazan', 'bosalt', 'bos yer', 'yer lazim', 'yer yap', 'kurtar', 'yer istiyor', 'free up', 'free space', 'need space', 'make room', 'release', 'clear space', 'give me'],
  forecast: ['when disk full', 'disk full', 'ne zaman dolar', 'dolacak', 'doluyor', 'dolma', 'kac gun', 'kac hafta', 'kac ay', 'tahmin', 'run out', 'get full', 'fill up', 'when will', 'full in'],
  old: ['acmad', 'acilmayan', 'kullanmad', 'kullanmiyor', 'dokunmad', 'eski', 'bayat', 'uzun suredir', 'uzun zamandir', 'unused', 'never open', 'never used', 'old files', 'stale', 'not opened', 'not used', 'arsiv', 'archive', 'gecen sene', 'gecen yil'],
  duplicates: ['kopya', 'kopyalar', 'cift', 'ayni dosya', 'tekrar', 'mukerrer', 'duplicate', 'dupe', 'same file', 'birden fazla'],
  cleanup: ['onbellek', 'cache', 'temp', 'gecici', 'kalinti', 'artik', 'cop', 'gereksiz', 'temizle', 'temizlik', 'junk', 'leftover', 'clean', 'cleanup', 'optimize', 'silinebilir', 'ne silebilirim', 'neler silinebilir'],
  growth: ['buyudu', 'buyume', 'artti', 'kuculdu', 'azaldi', 'degisti', 'degisim', 'fark', 'ne degisti', 'neler degisti', 'karsilastir', 'grew', 'changed', 'delta', 'compare', 'growth', 'difference', 'what changed'],
  top: ['en buyuk', 'en cok', 'en fazla', 'yer kaplayan', 'yer yiyen', 'nereye gitmis', 'biggest', 'largest', 'what takes', 'top folder', 'top file', 'hog', 'en agir', 'buyuk dosya', 'buyuk dosyalar', 'buyuk dosylari', 'buyuk dosy'],
  quarantine: ['karantina', 'quarantine', 'karantinada'],
  drives: ['surucu', 'disk', 'bolum', 'c surucu', 'd surucu', 'bos alan', 'disk durumu', 'free space', 'how much free', 'space left', 'capacity', 'yuzde', 'percent', 'doluluk', 'kac gb bos', 'surucu durum', 'disk durum'],
  startup: ['baslangic', 'startup', 'boot', 'acilis', 'yavas acil', 'slow boot', 'otomatik acilan', 'acilista', 'bilgisayar yavas'],
  search: ['ara', 'arama', 'bul', 'search', 'find', 'locate', 'dosyayi bul', 'nerede dosya', 'hangi dosya'],
  recycle: ['geri donusum', 'recycle', 'cop kutusu', 'trash'],
  last_scan: ['son tarama', 'en son tarama', 'ne zaman tarad', 'last scan', 'when did i scan'],
  empty_folders: ['bos klasor', 'empty folder', 'bos dizin'],
  delete_action: ['sil', 'sileyim', 'silebilir', 'nasil sil', 'delete', 'remove', 'kaldir'],
  apps: ['uygulama', 'program', 'kurulu', 'installed app', 'application', 'kaldir program', 'yuklu'],
  media: ['medya', 'foto ve video', 'media analysis'],
  age: ['yas', 'yasinda', 'yas dagilim', 'dosya yasi', 'dosyalarin yasi', 'ne kadar eski', 'en eski dosya', 'file age', 'age distribution', 'how old', 'oldest files'],
  dev_caches: ['node_modules', 'gelistirici onbellek', 'developer cache', 'npm cache', 'yarn cache', 'pnpm', 'derleme ciktisi', 'build cache', 'proje onbellegi', 'target klasor'],
  system_files: ['hiberfil', 'pagefile', 'swapfile', 'windows.old', 'sistem dosya', 'system file', 'geri yukleme nokta', 'restore point', 'sayfa dosyasi'],
  report: ['pdf olarak kaydet', 'pdf olarak indir', 'csv olarak', 'json olarak', 'disa aktar', 'raporu kaydet', 'raporu indir', 'rapor olustur', 'pdf rapor', 'csv rapor', 'json rapor', 'export report', 'report pdf'],
  convert: ['cevir', 'donustur', 'converter', 'convert file', 'formati degistir', 'pdf e cevir', 'word e cevir', 'excel e cevir'],
  autopilot: ['oto pilot', 'otopilot', 'otomatik pilot', 'autopilot', 'otomatik temizlik', 'zamanlanmis temizlik', 'zamanlanmis tarama', 'scheduled scan'],
  safety: ['guvenli mi', 'silmek guvenli', 'silmek tehlikeli', 'silmek sorun', 'silinir mi', 'geri alinabilir', 'tehlikeli mi', 'veri kaybi', 'is it safe', 'safe to delete', 'yanlis silme'],
  similar: ['benzer fotograf', 'benzer resim', 'benzer medya', 'similar photo', 'similar image', 'near duplicate', 'yakin kopya'],
  timemachine: ['zaman makinesi', 'time machine', 'ilk tarama', 'ilk taramam', 'onceki tarama', 'eski tarama', 'en bastaki tarama', 'ilk taramadan', 'tarama gecmisi', 'tarama tarihce', 'history'],
  lifecycle: ['yasam dongusu', 'lifecycle', 'dondur', 'freeze', 'dondurma', 'yasam'],
  rules: ['kural', 'rules', 'kural motoru', 'rule engine', 'kural ekle', 'yeni kural'],
  maintenance: ['bakim', 'bakim merkezi', 'maintenance', 'haftalik analiz', 'bakim politikasi'],
  storage_planner: ['planlayici', 'depolama planlayici', 'storage planner', 'kapasite plani'],
  project_artifacts: ['proje artefakti', 'proje artefakt', 'project artifact', 'artifact', 'derleme artefakti', 'build artifact', 'proje ciktilari', 'proje ciktilarim'],
  recent: ['recent files', 'recent file', 'modified files', 'son dosyalar', 'son degise', 'son degisen', 'en son degise', 'en son degisen', 'degisen dosya', 'son dokun', 'yeni dosya', 'recently modified', 'last modified', 'en yeni dosya', 'son degistirilen', 'son dokunulan'],
  file_stats: ['kac dosya', 'dosya sayisi', 'how many files', 'total files', 'ortalama dosya', 'average file size', 'kac tane dosya'],
  largest_category: ['en buyuk tur', 'en cok yer tutan tur', 'en cok yer tutuyor', 'yer tutuyor', 'hangi tur', 'hangi dosya turu', 'biggest category', 'largest type', 'en dolu tur'],
  restore: ['geri yukle', 'geri al', 'restore', 'nasil geri', 'restore et', 'karantinadan geri', 'geri alinir'],
  health_check: ['saglik kontrol', 'health check', 'sistem sagligi', 'disk sagligi', 'saglikli mi', 'sorun var mi', 'disk health'],
  compress: ['sikistir', 'sikistirma', 'compress', 'zip yap', 'arsivle'],
};

const CATEGORY_WORDS: Array<[string[], FileCategory]> = [
  [['video', 'videolar', 'film', 'movie', 'mp4', 'mkv', 'avi', 'mov'], 'Video'],
  [['muzik', 'ses', 'audio', 'music', 'sarki', 'mp3', 'wav', 'flac'], 'Audio'],
  [['fotograf', 'foto', 'resim', 'gorsel', 'image', 'photo', 'picture', 'png', 'jpg', 'jpeg', 'heic'], 'Image'],
  [['arsiv', 'zip', 'rar', '7z', 'archive', 'sikistir'], 'Archive'],
  [['belge', 'dokuman', 'document', 'word', 'excel', 'pdf', 'rapor', 'ofis', 'docx', 'xlsx', 'ppt'], 'Document'],
  [['program', 'uygulama', 'kurulum', 'installer', 'setup', 'exe', 'msi', 'oyun', 'game', 'yazilim'], 'Executable'],
  [['kod', 'kaynak', 'proje', 'source', 'code', 'repo'], 'Code'],
];

const PATH_HINTS: Array<[string[], string]> = [
  [['indirilen', 'download'], 'downloads'],
  [['masaustu', 'desktop'], 'desktop'],
  [['belge', 'document', 'dokuman'], 'documents'],
  [['resim', 'picture', 'fotograf'], 'pictures'],
  [['video'], 'videos'],
  [['muzik', 'music'], 'music'],
];

const FOLLOW_UP = ['peki', 'ya ', 'onlar', 'onlari', 'bunu', 'onu', 'bunlar', 'daha fazla', 'daha cok', 'baska', 'ayni', 'detay', 'acikla', 'neden', 'devam', 'listele', 'goster', 'what about', 'and ', 'show', 'more', 'others', 'them', 'adim adim', 'adimlar', 'adim', 'walkthrough', 'step by step'];

// Yazım düzeltici: dedektifin tanıdığı tüm kelimelerden sözlük kurar (ilk kullanımda, bir kez)
const EXTRA_VOCAB = ['bugun', 'dun', 'hafta', 'haftalik', 'aylik', 'yillik', 'gunluk', 'bilgisayar', 'bilgisayarim', 'dosyalarim', 'klasorler', 'klasor', 'sonuc', 'goster', 'listele', 'getir', 'oner', 'kadar', 'buyuk', 'kucuk', 'dosya', 'dosyalar', 'yavas', 'hizli', 'sorun', 'tehlikeli', 'guvenli', 'program', 'programlar', 'uygulamalar', 'oyun', 'sistem', 'tarama', 'tarih', 'tamam', 'neden', 'nerede', 'hangi', 'nasil', 'zaman', 'sene', 'yil', 'ay', 'gun', 'resimler', 'fotograflar', 'videolar', 'belgeler', 'muzikler', 'sorular', 'yardim'];
const SPELL_ALIASES: Record<string, string> = { thx: 'thanks', tnx: 'thanks', tsk: 'tesekkur', slm: 'selam', mrb: 'merhaba', tmm: 'tamam', nbr: 'merhaba', plz: 'please' };
let speller: Speller | null = null;
function getSpeller(): Speller {
  if (speller) return speller;
  const words: string[] = [];
  const addPhrase = (p: string) => { for (const w of norm(p).split(/[^a-z]+/)) if (w) words.push(w); };
  for (const kws of Object.values(INTENT_WORDS)) kws.forEach(addPhrase);
  for (const [ws] of CATEGORY_WORDS) ws.forEach(addPhrase);
  for (const [ws] of PATH_HINTS) ws.forEach(addPhrase);
  EXTRA_VOCAB.forEach(addPhrase);
  speller = buildSpeller(words, SPELL_ALIASES);
  return speller;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const has = (q: string, ...words: string[]) => words.some((w) => q.includes(w));

function parseTarget(q: string): number | null {
  const m = q.match(/(\d+[\d.,]*)\s*(t\b|tb|gb|g\b|mb|m\b|gigabayt|megabayt|terabayt)/i);
  if (!m) return null;
  const num = parseFloat(m[1].replace(',', '.'));
  if (!isFinite(num) || num <= 0) return null;
  const unit = m[2].toLowerCase();
  if (unit.startsWith('t')) return num * 1024 ** 4;
  if (unit.startsWith('g')) return num * 1024 ** 3;
  return num * 1024 ** 2;
}

function parseSizeThreshold(q: string): number | null {
  if (!/(ustu|uzeri|ustunde|ustun|buyuk|daha buyuk|fazla|over|above|larger than|bigger than|>)\b/.test(q)) return null;
  return parseTarget(q);
}

function parseCount(q: string): number | null {
  const m = q.match(/\b(?:en buyuk|ilk|top|first)\s*(\d{1,3})\b|\b(\d{1,3})\s*(?:tane|adet|dosya|klasor)\b/);
  if (!m) return null;
  const n = parseInt(m[1] || m[2], 10);
  return n > 0 && n <= 50 ? n : null;
}

function parseYear(q: string): number | null {
  const m = q.match(/(^|[^0-9])(20[0-2]\d)($|[^0-9])/);
  return m ? parseInt(m[2], 10) : null;
}

function parseRelativeDays(q: string): number | null {
  if (has(q, 'gecen sene', 'gecen yil', 'last year')) return 365;
  if (has(q, 'bu yil', 'this year')) return 365;
  if (has(q, 'gecen ay', 'last month')) return 30;
  if (has(q, 'bu hafta', 'this week', 'bu hafta icinde')) return 7;
  if (has(q, 'gecen hafta', 'last week', 'gectigimiz hafta')) return 7;
  if (has(q, 'dun', 'yesterday')) return 1;
  const m = q.match(/son\s+(\d+)\s*(yil|ay|hafta|gun|year|month|week|day)|last\s+(\d+)\s*(years?|months?|weeks?|days?)|(\d+)\s*(yil|ay|hafta|gun)(?:dir|dur|dan|den|tir|tur)?\s*(?:beri|once|onceden)?/);
  if (!m) return null;
  const n = parseInt(m[1] || m[3] || m[5], 10);
  const unit = (m[2] || m[4] || m[6] || '').toLowerCase();
  if (!isFinite(n) || n <= 0) return null;
  if (unit.startsWith('y') || unit.startsWith('year')) return n * 365;
  if (unit.startsWith('ay') || unit.startsWith('month')) return n * 30;
  if (unit.startsWith('hafta') || unit.startsWith('week')) return n * 7;
  return n;
}

function dayDifference(a: string, b: string): number {
  const ta = new Date(a.replace(' ', 'T')).getTime();
  const tb = new Date(b.replace(' ', 'T')).getTime();
  if (!isFinite(ta) || !isFinite(tb)) return 0;
  return Math.max((tb - ta) / 86_400_000, 0);
}

function pct(part: number, whole: number): string {
  if (!whole) return '0%';
  return `${Math.round((part / whole) * 100)}%`;
}

function bar(part: number, whole: number): string {
  const r = whole ? Math.max(0, Math.min(1, part / whole)) : 0;
  const filled = Math.round(r * 10);
  return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)} ${Math.round(r * 100)}%`;
}

function scoreIntent(q: string, toks: string[], kws: string[]): number {
  let score = 0;
  for (const kw of kws) score += tokenMatch(q, toks, kw);
  return score;
}

function matchCategory(q: string, toks: string[]): FileCategory | null {
  for (const [words, category] of CATEGORY_WORDS) {
    for (const w of words) if (tokenMatch(q, toks, w) >= 1.1) return category;
  }
  return null;
}

function matchPathHint(q: string, toks: string[]): string | null {
  for (const [words, hint] of PATH_HINTS) {
    for (const w of words) if (tokenMatch(q, toks, w) >= 1.1) return hint;
  }
  return null;
}

function matchExtension(q: string): string | null {
  const m = q.match(/\.([a-z0-9]{1,6})\b/i);
  if (m) return m[1].toLowerCase();
  const m2 = q.match(/\b(uzanti|extension|format)\s+["']?([a-z0-9]{1,6})/i);
  if (m2) return m2[2].toLowerCase();
  return null;
}

function extractSearchToken(q: string, lang: DetectiveLang): string | null {
  const tr = lang === 'tr';
  const stop = new Set(tr
    ? ['ara', 'arama', 'bul', 'bana', 'dosya', 'dosyayi', 'dosyalari', 'var', 'mi', 'lutfen', 'nerede', 'nerde', 'kac', 'goster', 'hangi', 'icinde', 'olan', 'adi', 'ismini', 'named']
    : ['search', 'find', 'locate', 'show', 'me', 'file', 'files', 'the', 'for', 'where', 'is', 'my', 'named', 'called', 'with']);
  const toks = tokensOf(q);
  for (const t of toks) {
    if (stop.has(t) || stop.has(stem(t))) continue;
    if (t.length >= 3 && !/^\d+$/.test(t)) return t;
  }
  return null;
}

function isFollowUp(q: string): boolean {
  if (q.split(/\s+/).length <= 3 && FOLLOW_UP.some((w) => q.includes(w))) return true;
  if (q.length < 22 && FOLLOW_UP.some((w) => q.includes(w))) return true;
  return false;
}

function oldFiles(scan: ScanResult | null, cutoffMs: number, category?: FileCategory | null, minSize = 0): FileInfo[] {
  if (!scan) return [];
  return scan.top_files
    .filter((f) => f.modified_timestamp > 0 && f.modified_timestamp * 1000 < cutoffMs)
    .filter((f) => !category || f.category === category)
    .filter((f) => f.size >= minSize)
    .sort((a, b) => b.size - a.size);
}

function byPathHint(files: FileInfo[], hint: string): FileInfo[] {
  const h = hint.toLowerCase();
  return files.filter((f) => norm(f.path).includes(h));
}

function catLabel(category: FileCategory, tr: boolean): string {
  const m: Record<FileCategory, [string, string]> = {
    Video: ['Video', 'Video'], Audio: ['Müzik', 'Music'], Image: ['Fotoğraf/Resim', 'Photos/Images'],
    Archive: ['Arşiv', 'Archives'], Document: ['Belge', 'Documents'], Executable: ['Program/Kurulum', 'Programs'],
    Code: ['Kod/Proje', 'Code/Projects'], System: ['Sistem', 'System'], Other: ['Diğer', 'Other'],
  };
  return tr ? m[category][0] : m[category][1];
}

function parseDrive(q: string): string | null {
  const m = q.match(/\b([a-z])\s*[:]\s*(surucu|surucusu|disk|drive|bolum)?\b/i) || q.match(/\b([a-z])\s+(surucu|surucusu|disk|drive|bolum)\b/i);
  if (!m) return null;
  const d = m[1].toUpperCase();
  if (d >= 'A' && d <= 'Z') return `${d}:`;
  return null;
}

function totalRecoverable(ctx: DetectiveContext): number {
  let t = 0;
  if (ctx.cleanup) t += ctx.cleanup.low_risk_bytes + ctx.cleanup.medium_risk_bytes;
  if (ctx.duplicates) t += ctx.duplicates.total_wasted_bytes;
  t += ctx.quarantine.filter((r) => r.status === 'Quarantined').reduce((s, r) => s + r.size, 0);
  return t;
}

function understoodNote(e: { category?: FileCategory | null; ext?: string | null; pathHint?: string | null; threshold?: number | null; drive?: string | null; year?: number | null; relDays?: number | null; target?: number | null }, tr: boolean): string | null {
  const parts: string[] = [];
  if (e.target) parts.push(tr ? `hedef=${formatBytes(e.target)}` : `target=${formatBytes(e.target)}`);
  if (e.category) parts.push(tr ? `tür=${catLabel(e.category, true)}` : `type=${catLabel(e.category, false)}`);
  if (e.ext) parts.push(`.${e.ext}`);
  if (e.pathHint) parts.push(tr ? `konum=${e.pathHint}` : `location=${e.pathHint}`);
  if (e.threshold) parts.push(tr ? `>${formatBytes(e.threshold)}` : `>${formatBytes(e.threshold)}`);
  if (e.drive) parts.push(e.drive);
  if (e.year) parts.push(String(e.year));
  if (e.relDays) parts.push(tr ? `son ${e.relDays} gün` : `last ${e.relDays} days`);
  if (parts.length === 0) return null;
  return tr ? `Anladığım: ${parts.join(', ')}` : `Understood: ${parts.join(', ')}`;
}

function answer(intent: string, title: string, paragraphs: string[], facts: DetectiveFact[], actions: DetectiveAction[], suggestions: string[], ctxMeta?: DetectiveAnswer['_ctx']): DetectiveAnswer {
  return { intent, title, paragraphs: paragraphs.filter(Boolean), facts, actions, suggestions, _ctx: ctxMeta ?? { intent } };
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

// Türkçe görünümler (düzeltme notunda katlanmış "kopya"yı "kopya", "buyuk"u "büyük" göstermek için)
const DISPLAY_TR: Record<string, string> = {
  buyuk: 'büyük', kucuk: 'küçük', dosyalar: 'dosyalar', cift: 'çift', ayni: 'aynı', yer: 'yer', ac: 'aç', gecici: 'geçici', onbellek: 'önbellek',
  surucu: 'sürücü', baslangic: 'başlangıç', fotograf: 'fotoğraf', muzik: 'müzik', gorsel: 'görsel', klasor: 'klasör', klasorler: 'klasörler',
  saglik: 'sağlık', guvenli: 'güvenli', tesekkur: 'teşekkür', tesekkurler: 'teşekkürler', cevir: 'çevir', donustur: 'dönüştür', degisti: 'değişti',
  degisen: 'değişen', yardim: 'yardım', sikistir: 'sıkıştır', uygulama: 'uygulama', gereksiz: 'gereksiz', yavas: 'yavaş', dolar: 'dolar',
  acmadigim: 'açmadığım', kullanmadigim: 'kullanmadığım', geri: 'geri', donusum: 'dönüşüm', cop: 'çöp', kutusu: 'kutusu', son: 'son', yasam: 'yaşam',
  dongusu: 'döngüsü', kapliyor: 'kaplıyor', bosalt: 'boşalt', bos: 'boş', arsiv: 'arşiv', sene: 'sene', masaustu: 'masaüstü', indirilen: 'indirilen',
  belge: 'belge', resim: 'resim', ses: 'ses', kopya: 'kopya', temizle: 'temizle', temizlik: 'temizlik', sil: 'sil', surum: 'sürüm',
};
const showWord = (w: string, tr: boolean) => (tr ? DISPLAY_TR[w] ?? w : w);

/** Soruyu anlar: önce yazım düzeltilir, düzeltme işe yaramazsa özgün haliyle yeniden denenir. */
export function askDetective(
  rawQuery: string,
  ctx: DetectiveContext,
  lang: DetectiveLang,
  previous?: DetectiveAnswer | null,
): DetectiveAnswer {
  const tr = lang === 'tr';
  const qRaw = norm(rawQuery.trim());
  if (!qRaw) return overviewAnswer(ctx, lang);
  const spell = getSpeller().correct(qRaw);
  let res = askCore(rawQuery, qRaw, spell.text, ctx, lang, previous);
  if (spell.changes.length > 0) {
    // Düzeltilmiş soru anlaşılmadıysa özgün soruyu da dene; ikisinden daha iyisini seç
    if (res.intent === 'unclear') {
      const alt = askCore(rawQuery, qRaw, qRaw, ctx, lang, previous);
      if (alt.intent !== 'unclear') return alt;
    }
    if (res.intent !== 'unclear' && res.intent !== 'help' && res.intent !== 'thanks') {
      const fixes = spell.changes.map((c) => `“${c.from}” → “${c.to.split(' ').map((w) => showWord(w, tr)).join(' ')}”`).join(', ');
      res = { ...res, paragraphs: [tr ? `Yazımı düzelttim: ${fixes}.` : `I fixed the spelling: ${fixes}.`, ...res.paragraphs] };
    }
  } else if (res.intent === 'unclear' && spell.unknown.length > 0) {
    const w = spell.unknown.slice(0, 2).map((x) => `“${x}”`).join(', ');
    res = { ...res, paragraphs: [tr ? `${w} kelimesini tanıyamadım.` : `I do not recognise ${w}.`, ...res.paragraphs] };
  }
  return res;
}

function askCore(
  rawQuery: string,
  qRaw: string,
  q: string,
  ctx: DetectiveContext,
  lang: DetectiveLang,
  previous?: DetectiveAnswer | null,
): DetectiveAnswer {
  const tr = lang === 'tr';

  const toks = tokensOf(q);
  const scores: Record<string, number> = {};
  for (const [id, kws] of Object.entries(INTENT_WORDS)) scores[id] = scoreIntent(q, toks, kws);
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const best = ranked[0];
  const second = ranked[1];
  const strong = best && best[1] >= 1.5;
  const topOf = (id: string) => scores[id] >= (best ? best[1] : 0) - 0.01;
  const clearLead = best && best[1] >= 2 && (!second || best[1] - second[1] >= 0.8);

  let target = parseTarget(q);
  let threshold = parseSizeThreshold(q);
  let count = parseCount(q) ?? undefined;
  let year = parseYear(q) ?? undefined;
  let relDays = parseRelativeDays(q) ?? undefined;
  let ext = matchExtension(qRaw) ?? undefined;
  let category = matchCategory(q, toks) ?? undefined;
  let pathHint = matchPathHint(q, toks) ?? undefined;
  let drive = parseDrive(q) ?? undefined;
  const unitMatch = /\d+[\d.,]*\s*(gb|mb|tb|g\b|m\b|t\b)/i.test(rawQuery);
  const follow = isFollowUp(q);

  const meta = () => ({ target: target ?? undefined, threshold: threshold ?? undefined, category, ext, pathHint, drive, year, relDays, count });

  if (follow && previous?._ctx) {
    const pc = previous._ctx;
    if (!category) category = pc.category;
    if (!ext) ext = pc.ext;
    if (!pathHint) pathHint = pc.pathHint;
    if (year == null) year = pc.year;
    if (relDays == null) relDays = pc.relDays;
    if (threshold == null) threshold = pc.threshold ?? null;
    if (count == null) count = pc.count;
    if (!drive) drive = pc.drive;
    const followIntent = clearLead ? best![0] : pc.intent;

    if (target || (unitMatch && (followIntent === 'target' || scores.target >= 1))) return withUnderstood(targetPlan(target ?? 5 * 1024 ** 3, ctx, lang), meta(), tr);
    if (scores.delete_action >= 1.2) return deleteGuidanceAnswer(ctx, lang);
    if (scores.cleanup >= 1.2) return cleanupAnswer(ctx, lang);
    if (scores.duplicates >= 1.2) return duplicatesAnswer(ctx, lang);
    if (scores.quarantine >= 1.2) return quarantineAnswer(ctx, lang);
    if (scores.forecast >= 1.2) return forecast(ctx, lang);
    // In the context of a previous target plan: "step by step" / "show" → return the plan itself
    if (followIntent === 'target' && !clearLead && (scores.target >= 0.5 || /adim|goster|listele|devam|show|details/.test(q))) {
      const t2 = pc.target ?? target ?? 5 * 1024 ** 3;
      return withUnderstood(targetPlan(t2, ctx, lang), { ...meta(), target: t2 }, tr);
    }
    if (scores.drives >= 1.2) return drivesAnswer(ctx, lang, drive);
    if (scores.recent >= 1.2 && topOf('recent')) return recentAnswer(ctx, lang, count);
    if (scores.file_stats >= 1.2 && topOf('file_stats')) return fileStatsAnswer(ctx, lang);
    if (scores.largest_category >= 1.2 && topOf('largest_category')) return largestCategoryAnswer(ctx, lang);
    if (scores.restore >= 1.2 && topOf('restore')) return restoreAnswer(ctx, lang);
    if (scores.health_check >= 1.2 && topOf('health_check')) return healthCheckAnswer(ctx, lang);
    if (scores.compress >= 1.2 && topOf('compress')) return compressAnswer(ctx, lang);
    if (scores.timemachine >= 1.2 && topOf('timemachine')) return timeMachineAnswer(ctx, lang);
    if (scores.lifecycle >= 1.2 && topOf('lifecycle')) return lifecycleAnswer(ctx, lang);
    if (scores.rules >= 1.2 && topOf('rules')) return rulesAnswer(ctx, lang);
    if (scores.maintenance >= 1.2 && topOf('maintenance')) return maintenanceAnswer(ctx, lang);
    if (scores.storage_planner >= 1.2 && topOf('storage_planner')) return storagePlannerAnswer(ctx, lang);
    if (scores.project_artifacts >= 1.2 && topOf('project_artifacts')) return projectArtifactsAnswer(ctx, lang);
    if (category && (followIntent === 'old' || followIntent === 'old_category' || scores.old >= 1)) return withUnderstood(categoryOldAnswer(category, rawQuery, ctx, lang, { year, relDays }), { ...meta(), category, year, relDays }, tr);
    if (category) return withUnderstood(categoryAnswer(category, ctx, lang, count, { threshold, pathHint, drive }), { ...meta(), category, threshold, pathHint, drive, count }, tr);
    if (ext) return extensionAnswer(ext, ctx, lang);
    if (pathHint) return pathHintAnswer(pathHint, rawQuery, ctx, lang, count, { category, threshold, ext });
    if (threshold) return withUnderstood(largeThresholdAnswer(threshold, ctx, lang, category, { pathHint, drive }), { ...meta(), threshold, category, pathHint, drive }, tr);
    if (followIntent === 'top' || followIntent === 'status') return topConsumersAnswer(ctx, lang, count);
    if (followIntent === 'forecast') return forecast(ctx, lang);
    if (followIntent === 'growth') return growthAnswer(ctx, lang);
    if (followIntent === 'search' && pc.token) return searchAnswer(pc.token, ctx, lang);
  }

  // Birleşik soru ("kopyalar ve gereksiz dosyalar"): iki konu da güçlüyse ikisini tek yanıtta ver
  if (/(^|\s)(ve|and|ile|with)(\s|$)|,|\+/.test(q) && !target) {
    const COMBO: Record<string, () => DetectiveAnswer> = {
      duplicates: () => duplicatesAnswer(ctx, lang), cleanup: () => cleanupAnswer(ctx, lang), quarantine: () => quarantineAnswer(ctx, lang),
      startup: () => startupAnswer(ctx, lang), recycle: () => recycleAnswer(ctx, lang), growth: () => growthAnswer(ctx, lang), forecast: () => forecast(ctx, lang),
    };
    const picks = ranked.filter(([id, v]) => COMBO[id] && v >= 2).slice(0, 2);
    if (picks.length === 2 && picks[1][1] >= picks[0][1] - 2.5) return combineAnswers(COMBO[picks[0][0]](), COMBO[picks[1][0]](), tr);
  }

  // Threshold ("files over 500 MB") is not a target: skip the target branch if a threshold was parsed
  if (target && !threshold && (scores.target > 0 || unitMatch || !clearLead)) {
    return withUnderstood(targetPlan(target, ctx, lang), { ...meta(), target }, tr);
  }

  // Routing to newer app pages: must come before category matching
  if (scores.project_artifacts >= 1.2) return projectArtifactsAnswer(ctx, lang);
  if (scores.rules >= 1.2) return rulesAnswer(ctx, lang);
  if (scores.timemachine >= 1.2) return timeMachineAnswer(ctx, lang);
  if (scores.lifecycle >= 1.2) return lifecycleAnswer(ctx, lang);
  if (scores.maintenance >= 1.2) return maintenanceAnswer(ctx, lang);
  if (scores.storage_planner >= 1.2) return storagePlannerAnswer(ctx, lang);
  if (scores.recent >= 1.2) return recentAnswer(ctx, lang, count);
  if (scores.file_stats >= 1.2) return fileStatsAnswer(ctx, lang);
  if (scores.largest_category >= 1.2) return largestCategoryAnswer(ctx, lang);
  if (scores.restore >= 1.2) return restoreAnswer(ctx, lang);
  if (scores.health_check >= 1.2) return healthCheckAnswer(ctx, lang);
  if (scores.compress >= 1.2) return compressAnswer(ctx, lang);

  // Konusu belli sayfa/özellik soruları ("başlangıç programları", "benzer fotoğraflar"): tür/konum sözcükleri (program, fotoğraf) yanıltmasın
  const TOPIC: Record<string, () => DetectiveAnswer> = {
    startup: () => startupAnswer(ctx, lang), quarantine: () => quarantineAnswer(ctx, lang), recycle: () => recycleAnswer(ctx, lang),
    last_scan: () => lastScanAnswer(ctx, lang), empty_folders: () => emptyFoldersAnswer(lang), apps: () => appsAnswer(ctx, lang),
    similar: () => similarMediaAnswer(ctx, lang), convert: () => convertAnswer(ctx, lang), safety: () => safetyAnswer(ctx, lang),
    dev_caches: () => devCachesAnswer(ctx, lang), system_files: () => systemFilesAnswer(ctx, lang), report: () => reportAnswer(ctx, lang),
    autopilot: () => autopilotAnswer(ctx, lang), age: () => ageProfileAnswer(ctx, lang), media: () => mediaAnswer(ctx, lang),
  };
  if (best && best[1] >= 2 && !target) {
    // Liderler arasında konu niyeti varsa ve yakınında konu dışı güçlü bir niyet yoksa yanıtla (genel "uygulama" sözü özel konuyu ezmesin)
    const leaders = ranked.filter(([id, v]) => TOPIC[id] && v >= 2 && v >= best[1] - 0.01).sort((a, b) => (a[0] === 'apps' ? 1 : 0) - (b[0] === 'apps' ? 1 : 0));
    const rival = ranked.some(([id, v]) => !TOPIC[id] && v >= best[1] - 0.3);
    if (leaders.length > 0 && !rival) return TOPIC[leaders[0][0]]();
  }

  if (drive && category) return withUnderstood(categoryAnswer(category, ctx, lang, count, { threshold, pathHint, drive }), { ...meta(), drive, category, threshold, pathHint }, tr);

  if (category && (scores.old >= 1.1 || year != null || relDays != null)) {
    return withUnderstood(categoryOldAnswer(category, rawQuery, ctx, lang, { year, relDays }), { category, year, relDays, pathHint, drive }, tr);
  }
  if (category && (scores.top >= 1 || scores.search >= 1 || scores.media >= 1 || scores.apps >= 1 || threshold || has(q, 'boyut', 'ne kadar', 'size', 'how much', 'how big', 'nerede', 'where', 'bul', 'ara', 'find', 'hangi', 'kac', 'listele', 'goster', 'kapliyor', 'tutuyor'))) {
    return withUnderstood(categoryAnswer(category, ctx, lang, count, { threshold, pathHint, drive }), { category, threshold, pathHint, drive, count }, tr);
  }

  if (pathHint && (scores.top >= 1 || scores.search >= 1 || scores.cleanup >= 1 || !strong || scores.status < 2)) {
    return withUnderstood(pathHintAnswer(pathHint, rawQuery, ctx, lang, count, { category, threshold, ext }), { ...meta(), pathHint, category, threshold, ext }, tr);
  }

  if (drive && (scores.drives >= 1 || scores.status >= 1 || scores.top >= 1 || scores.forecast >= 1 || !strong)) {
    return drivesAnswer(ctx, lang, drive);
  }

  if (ext) return extensionAnswer(ext, ctx, lang);

  if (threshold) return withUnderstood(largeThresholdAnswer(threshold, ctx, lang, category, { pathHint, drive }), { threshold, category, pathHint, drive }, tr);

  if ((scores.search >= 1.5 && (!clearLead || best[0] === 'search')) || (best && best[0] === 'search' && best[1] >= 1)) {
    const token = extractSearchToken(qRaw, lang);
    if (token) return searchAnswer(token, ctx, lang);
  }

  if ((scores.cleanup >= 1 || scores.delete_action >= 1) && has(q, 'neler', 'ne ', 'what can', 'what should', 'hangi', 'oner')) {
    return cleanupAnswer(ctx, lang);
  }

  if (scores.delete_action >= 1.5 && scores.cleanup < 2 && scores.duplicates < 2) return deleteGuidanceAnswer(ctx, lang);

  if (!strong) {
    if (category) return withUnderstood(categoryAnswer(category, ctx, lang, count), { category }, tr);
    if (drive) return drivesAnswer(ctx, lang, drive);
    if (relDays != null || year != null) return withUnderstood(oldFilesAnswer(rawQuery, ctx, lang, category, { year, relDays }), { year, relDays, category }, tr);
    return unclearAnswer(ctx, lang, ranked);
  }

  switch (best[0]) {
    case 'help':
    case 'greeting':
      return helpAnswer(ctx, lang);
    case 'thanks':
      return thanksAnswer(ctx, lang);
    case 'status':
      return statusAnswer(ctx, lang);
    case 'forecast':
      return forecast(ctx, lang);
    case 'old':
      return withUnderstood(oldFilesAnswer(rawQuery, ctx, lang, category, { year, relDays }), { year, relDays, category }, tr);
    case 'duplicates':
      return duplicatesAnswer(ctx, lang);
    case 'cleanup':
      return cleanupAnswer(ctx, lang);
    case 'growth':
      return growthAnswer(ctx, lang);
    case 'top':
      return topConsumersAnswer(ctx, lang, count);
    case 'quarantine':
      return quarantineAnswer(ctx, lang);
    case 'drives':
      return drivesAnswer(ctx, lang, drive);
    case 'startup':
      return startupAnswer(ctx, lang);
    case 'recycle':
      return recycleAnswer(ctx, lang);
    case 'last_scan':
      return lastScanAnswer(ctx, lang);
    case 'empty_folders':
      return emptyFoldersAnswer(lang);
    case 'delete_action':
      return deleteGuidanceAnswer(ctx, lang);
    case 'apps':
      return appsAnswer(ctx, lang);
    case 'media':
      return mediaAnswer(ctx, lang);
    case 'age':
      return ageProfileAnswer(ctx, lang);
    case 'dev_caches':
      return devCachesAnswer(ctx, lang);
    case 'system_files':
      return systemFilesAnswer(ctx, lang);
    case 'report':
      return reportAnswer(ctx, lang);
    case 'convert':
      return convertAnswer(ctx, lang);
    case 'autopilot':
      return autopilotAnswer(ctx, lang);
    case 'safety':
      return safetyAnswer(ctx, lang);
    case 'similar':
      return similarMediaAnswer(ctx, lang);
    case 'timemachine':
      return timeMachineAnswer(ctx, lang);
    case 'lifecycle':
      return lifecycleAnswer(ctx, lang);
    case 'rules':
      return rulesAnswer(ctx, lang);
    case 'maintenance':
      return maintenanceAnswer(ctx, lang);
    case 'storage_planner':
      return storagePlannerAnswer(ctx, lang);
    case 'project_artifacts':
      return projectArtifactsAnswer(ctx, lang);
    case 'recent':
      return recentAnswer(ctx, lang, count);
    case 'file_stats':
      return fileStatsAnswer(ctx, lang);
    case 'largest_category':
      return largestCategoryAnswer(ctx, lang);
    case 'restore':
      return restoreAnswer(ctx, lang);
    case 'health_check':
      return healthCheckAnswer(ctx, lang);
    case 'compress':
      return compressAnswer(ctx, lang);
    case 'target':
      return withUnderstood(targetPlan(target ?? 5 * 1024 ** 3, ctx, lang), { target: target ?? 5 * 1024 ** 3 }, tr);
    default:
      return statusAnswer(ctx, lang);
  }
}

/** İki konunun yanıtını tek yanıtta birleştirir (başlıklar, ilk paragraflar, olgular ve eylemler tekrarsız). */
function combineAnswers(a: DetectiveAnswer, b: DetectiveAnswer, tr: boolean): DetectiveAnswer {
  const facts = [...a.facts, ...b.facts].filter((f, i, arr) => arr.findIndex((x) => x.label === f.label && x.value === f.value) === i);
  const actions = [...a.actions, ...b.actions].filter((x, i, arr) => arr.findIndex((y) => y.tab === x.tab) === i);
  return {
    intent: a.intent,
    title: `${a.title} · ${b.title}`,
    paragraphs: [tr ? 'İki konuyu birlikte ele aldım:' : 'I covered both topics together:', `— ${a.title}`, ...a.paragraphs.slice(0, 2), `— ${b.title}`, ...b.paragraphs.slice(0, 2)],
    facts,
    actions,
    suggestions: [...(a.suggestions ?? []), ...(b.suggestions ?? [])].slice(0, 4),
    _ctx: { intent: a.intent },
  };
}

function withUnderstood(a: DetectiveAnswer, e: { target?: number | null; threshold?: number | null; category?: FileCategory | null; ext?: string | null; pathHint?: string | null; drive?: string | null; year?: number | null; relDays?: number | null; count?: number }, tr: boolean): DetectiveAnswer {
  const note = understoodNote(e, tr);
  if (!note) return a;
  return { ...a, paragraphs: [note, ...a.paragraphs] };
}

// ---------------------------------------------------------------------------
// Cevaplar
// ---------------------------------------------------------------------------

function helpAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const sugg = tr
    ? ['Durum özeti ver', 'Bana 10 GB aç', 'Disk ne zaman dolacak?', 'Videolarım ne kadar?']
    : ['Give me a status summary', 'Free 10 GB for me', 'When will my disk fill up?', 'How big are my videos?'];
  return answer('help', tr ? 'Ben Depolama Dedektifi — sana nasıl yardımcı olabilirim?' : 'I\'m the Storage Detective — how can I help?', [
    tr ? 'Doğal dilde sor; tarama, temizlik, kopya, karantina ve başlangıç verilerinden yerel olarak cevaplarım. Örnekler:' : 'Ask in plain language; I answer locally from your scans, cleanup, duplicates, quarantine and startup data. Examples:',
    tr ? '• "Bana 10 GB aç" — hedefe odaklı güvenli plan' : '• "Free 10 GB for me" — safe target-oriented plan',
    tr ? '• "Disk ne zaman dolacak?" — büyüme hızından tahmin' : '• "When will my disk fill up?" — growth-rate forecast',
    tr ? '• "2022\'den beri açmadığım videolar" — tür + zaman filtresi' : '• "Videos unused since 2022" — type + time filter',
    tr ? '• "Videolarım ne kadar?", ".mp4 dosyaları", "indirilenler" — tür/uzantı/klasör' : '• "How big are my videos?", ".mp4 files", "downloads" — type/extension/folder',
    tr ? '• "Kopyalar", "başlangıçta ne var?", "yüzde kaç dolu?", "boş klasörler", "durum özeti"' : '• "Duplicates", "what\'s on startup?", "percent used?", "empty folders", "status summary"',
    tr ? '• "Dosyalarımın yaş dağılımı", "geliştirici önbellekleri", "sistem dosyaları", "proje artefaktları"' : '• "File age profile", "developer caches", "system files", "project artifacts"',
    tr ? '• "Zaman makinesi", "kural motoru nedir?", "bakım merkezi", "depolama planlayıcı", "yaşam döngüsü" — uygulama sayfalarına yönlendiririm' : '• "Time machine", "what is the rule engine?", "maintenance center", "storage planner", "lifecycle" — I can take you to those pages',
    tr ? '• "Son değişen dosyalar", "kaç dosya var?", "en çok yer tutan tür", "karantinadan geri yükle", "sağlık kontrolü", "sıkıştırma"' : '• "Recently modified files", "how many files?", "biggest type", "restore from quarantine", "health check", "compression"',
    tr ? '• "Raporu PDF kaydet", "PDF\'i Word\'e çevir", "otomatik pilot nedir?", "silme güvenli mi?"' : '• "Save the report as PDF", "Convert PDF to Word", "What is auto pilot?", "Is deleting safe?"',
  ], ctx.scan ? [{ label: tr ? 'Son tarama' : 'Last scan', value: `${formatBytes(ctx.scan.total_bytes)} / ${ctx.scan.total_files}` }] : [],
  ctx.scan ? [] : [{ label: tr ? 'Önce tarama yap' : 'Run a scan first', tab: 'scan' }], sugg, { intent: 'help' });
}

function thanksAnswer(_ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  return answer('thanks', tr ? 'Rica ederim!' : 'You\'re welcome!', [tr ? 'Başka bir şey sorabilirsin.' : 'Feel free to ask anything else.'], [], [], tr ? ['Durum özeti ver', 'Bana 5 GB aç'] : ['Status summary', 'Free 5 GB'], { intent: 'thanks' });
}

function statusAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const facts: DetectiveFact[] = [];
  const actions: DetectiveAction[] = [];
  const paragraphs: string[] = [];
  const recs: string[] = [];

  if (ctx.scan) {
    facts.push({ label: tr ? 'Son tarama' : 'Last scan', value: `${formatBytes(ctx.scan.total_bytes)} (${ctx.scan.total_files} ${tr ? 'dosya' : 'files'})` });
    const topCat = ctx.scan.category_stats.slice().sort((a, b) => b.total_size - a.total_size)[0];
    if (topCat) facts.push({ label: tr ? 'En çok yer tutan tür' : 'Largest type', value: `${catLabel(topCat.category, tr)} — ${formatBytes(topCat.total_size)} (${pct(topCat.total_size, ctx.scan.total_bytes)})` });
  } else {
    paragraphs.push(tr ? 'Henüz tarama yok; tam analiz için bir tarama yap.' : 'No scan yet; run one for a full analysis.');
    actions.push({ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' });
  }

  const tight = ctx.drives.filter((d) => d.total_bytes > 0).sort((a, b) => (a.available_bytes / a.total_bytes) - (b.available_bytes / b.total_bytes))[0];
  if (tight) {
    facts.push({ label: tr ? 'En dolu sürücü' : 'Tightest drive', value: `${tight.mount_point} ${bar(tight.used_bytes, tight.total_bytes)} (${formatBytes(tight.available_bytes)} ${tr ? 'boş' : 'free'})` });
    if (tight.available_bytes / tight.total_bytes < 0.15) recs.push(tr ? `⚠ ${tight.mount_point} sürücüsünde boş alan kritik düzeyde — önce yer aç.` : `⚠ Low space on ${tight.mount_point} — free space first.`);
  }

  const rec = totalRecoverable(ctx);
  if (rec > 0) facts.push({ label: tr ? 'Toplam geri kazanılabilir (tahmini)' : 'Total recoverable (est.)', value: formatBytes(rec) });

  const tightDrive = ctx.drives.filter((d) => d.total_bytes > 0).sort((a, b) => (a.available_bytes / a.total_bytes) - (b.available_bytes / b.total_bytes))[0];
  if (ctx.scan || rec > 0 || tightDrive) {
    const parts: string[] = [];
    if (tightDrive) parts.push(tr ? `en dolu sürücü ${tightDrive.mount_point} (%${Math.round((tightDrive.used_bytes / tightDrive.total_bytes) * 100)} dolu, ${formatBytes(tightDrive.available_bytes)} boş)` : `tightest drive ${tightDrive.mount_point} (${Math.round((tightDrive.used_bytes / tightDrive.total_bytes) * 100)}% used, ${formatBytes(tightDrive.available_bytes)} free)`);
    if (rec > 0) parts.push(tr ? `tahmini geri kazanılabilir alan ${formatBytes(rec)}` : `estimated recoverable ${formatBytes(rec)}`);
    paragraphs.push(tr ? `Net durum: ${parts.join(' · ')}.` : `Bottom line: ${parts.join(' · ')}.`);
  }

  if (ctx.cleanup && ctx.cleanup.estimated_reclaimable_bytes > 0) {
    facts.push({ label: tr ? 'Güvenle temizlenebilir' : 'Safely cleanable', value: formatBytes(ctx.cleanup.estimated_reclaimable_bytes) });
    actions.push({ label: tr ? 'Temizlik' : 'Cleanup', tab: 'cleanup' });
    recs.push(tr ? `1) Hızlı ve güvenli adım: temizlikten ${formatBytes(ctx.cleanup.low_risk_bytes || ctx.cleanup.estimated_reclaimable_bytes)} alan aç (düşük risk, karantinaya alınır).` : `1) Quick, safe step: free ${formatBytes(ctx.cleanup.low_risk_bytes || ctx.cleanup.estimated_reclaimable_bytes)} via cleanup (low risk, quarantined).`);
  }
  if (ctx.duplicates && ctx.duplicates.total_wasted_bytes > 0) {
    facts.push({ label: tr ? 'Kopya israfı' : 'Duplicate waste', value: formatBytes(ctx.duplicates.total_wasted_bytes) });
    actions.push({ label: tr ? 'Kopyalar' : 'Duplicates', tab: 'duplicates' });
    recs.push(tr ? `2) Kopyaları tekilleştir: ${formatBytes(ctx.duplicates.total_wasted_bytes)} kesin kazanım.` : `2) Deduplicate: ${formatBytes(ctx.duplicates.total_wasted_bytes)} definite gain.`);
  }
  const activeQ = ctx.quarantine.filter((r) => r.status === 'Quarantined');
  const qBytes = activeQ.reduce((s, r) => s + r.size, 0);
  if (activeQ.length > 0) {
    facts.push({ label: tr ? 'Karantina' : 'Quarantine', value: `${activeQ.length} ${tr ? 'dosya' : 'files'} (${formatBytes(qBytes)})` });
    if (qBytes > 500 * 1024 * 1024) recs.push(tr ? `3) Karantinayı kontrol edip kalıcı boşalt: ${formatBytes(qBytes)} ek alan.` : `3) Review and empty quarantine: ${formatBytes(qBytes)} more.`);
  }

  if (recs.length === 0 && ctx.scan) recs.push(tr ? 'Belirgin acil temizlik adayı görünmüyor; mevcut durum stabil.' : 'No obvious urgent cleanup candidates; current state looks stable.');
  paragraphs.push(...recs);

  const suggSet = new Set<string>();
  if (tr) {
    if (ctx.cleanup && ctx.cleanup.estimated_reclaimable_bytes > 0) suggSet.add('Temizlik adayları');
    if (ctx.duplicates && ctx.duplicates.total_wasted_bytes > 0) suggSet.add('Kopyaları göster');
    if (ctx.quarantine.some((r) => r.status === 'Quarantined')) suggSet.add('Karantinayı göster');
    if (ctx.history.length >= 2) suggSet.add('Disk ne zaman dolacak?');
    suggSet.add('En çok yer yiyen nedir?');
    suggSet.add('Bana 10 GB aç');
  } else {
    if (ctx.cleanup && ctx.cleanup.estimated_reclaimable_bytes > 0) suggSet.add('Cleanup candidates');
    if (ctx.duplicates && ctx.duplicates.total_wasted_bytes > 0) suggSet.add('Where are duplicates?');
    if (ctx.quarantine.some((r) => r.status === 'Quarantined')) suggSet.add('Quarantine');
    if (ctx.history.length >= 2) suggSet.add('When will disk fill up?');
    suggSet.add('What takes the most space?');
    suggSet.add('Free 10 GB for me');
  }
  const sugg = [...suggSet].slice(0, 4);
  return answer('status', tr ? 'Depolama durum özeti ve öneriler' : 'Storage status & recommendations', paragraphs, facts, actions, sugg, { intent: 'status' });
}

function targetPlan(targetBytes: number, ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const steps: DetectiveFact[] = [];
  const actions: DetectiveAction[] = [];
  const lines: string[] = [];
  let total = 0;
  let idx = 0;

  const push = (label: string, bytes: number, note: string, action?: DetectiveAction) => {
    if (bytes <= 0) return;
    const remaining = targetBytes - total;
    if (remaining <= 0) return;
    const taken = Math.min(bytes, remaining);
    total += taken;
    idx += 1;
    steps.push({ label: `${idx}. ${label}`, value: `${formatBytes(taken)} (${pct(taken, targetBytes)} ${tr ? 'hedef' : 'of target'})` });
    lines.push(`${idx}) ${label}: ${formatBytes(taken)} — ${note}`);
    if (action) actions.push(action);
  };

  if (ctx.cleanup) {
    push(tr ? 'Düşük riskli önbellek/kalıntı' : 'Low-risk cache/leftovers', ctx.cleanup.low_risk_bytes, tr ? 'güvenli, geri alınabilir' : 'safe, reversible', { label: tr ? 'Temizlik' : 'Cleanup', tab: 'cleanup' });
    push(tr ? 'Orta riskli temizlik (onaylı)' : 'Medium-risk cleanup (reviewed)', ctx.cleanup.medium_risk_bytes, tr ? 'gözden geçirerek uygula' : 'apply after review', { label: tr ? 'Temizlik' : 'Cleanup', tab: 'cleanup' });
  }
  const activeQ = ctx.quarantine.filter((r) => r.status === 'Quarantined');
  const qBytes = activeQ.reduce((s, r) => s + r.size, 0);
  if (qBytes > 0) push(tr ? 'Karantinayı kalıcı boşalt' : 'Permanently empty quarantine', qBytes, tr ? 'önce geri yükleme gerekip gerekmediğini kontrol et' : 'verify nothing needs restoring', { label: tr ? 'Karantina' : 'Quarantine', tab: 'quarantine' });
  if (ctx.duplicates) push(tr ? 'Kopyalardan kazanç' : 'Gain from duplicates', ctx.duplicates.total_wasted_bytes, tr ? 'her grupta 1 kopya kalır' : '1 copy per group kept', { label: tr ? 'Kopyalar' : 'Duplicates', tab: 'duplicates' });
  const cutoff = Date.now() - 365 * 86_400_000;
  const olds = oldFiles(ctx.scan, cutoff, null, 100 * 1024 * 1024);
  if (olds.length > 0) push(tr ? '1+ yıl dokunulmamış büyük dosyalar' : 'Large files untouched 1+ year', olds.reduce((s, f) => s + f.size, 0), tr ? 'önce karantinaya al, sonra karar ver' : 'quarantine first, decide later', { label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' });

  const ok = total >= targetBytes;
  const uniqActions = actions.filter((a, i, arr) => arr.findIndex((x) => x.tab === a.tab) === i);
  const progress = `${bar(Math.min(total, targetBytes), targetBytes)} (${formatBytes(total)} / ${formatBytes(targetBytes)})`;
  const sugg = ok ? (tr ? ['Planın ilk adımını aç', 'Durum özeti ver'] : ['Open first step', 'Status summary']) : (tr ? ['Daha geniş klasör tara', 'Hedefi 2 GB yap', 'Sadece temizlikle ne kadar?'] : ['Scan a wider folder', 'Set target to 2 GB', 'How much from cleanup only?']);
  return answer('target',
    ok ? (tr ? `Plan hazır: ${formatBytes(targetBytes)} ulaşılabilir ✓` : `Plan ready: ${formatBytes(targetBytes)} is reachable ✓`) : (tr ? `Bu verilerle en fazla ${formatBytes(total)} açılabilir` : `At most ${formatBytes(total)} can be freed with current data`),
    [
      progress,
      ok ? (tr ? 'Adımları sırayla uygula. Hiçbiri kalıcı silme değil; karantina ve geri alma mümkün.' : 'Apply steps in order. None are permanent deletes; quarantine and restore are possible.')
         : (tr ? 'Güvenli seçenekler hedefe yetmiyor. Daha geniş klasör tara veya hedefi küçült.' : 'Safe options are not enough. Scan a wider folder or lower the target.'),
      ...lines,
    ],
    [{ label: tr ? 'Hedef' : 'Target', value: formatBytes(targetBytes) }, { label: tr ? 'Plandaki toplam' : 'Plan total', value: `${formatBytes(total)} (${pct(total, targetBytes)})` }, ...steps],
    uniqActions, sugg, { intent: 'target', target: targetBytes });
}

function forecast(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  if (ctx.history.length < 2) {
    return answer('forecast', tr ? 'Tahmin için en az iki tarama gerekli' : 'At least two scans needed', [tr ? 'Büyüme hızını ölçmek için bir tarama yap, birkaç gün sonra tekrar tara; aradaki fark hızı verir.' : 'Run a scan now and again in a few days; the difference gives the growth rate.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], tr ? ['Durum özeti ver'] : ['Status summary'], { intent: 'forecast' });
  }
  const sorted = [...ctx.history].sort((a, b) => new Date(a.scanned_at.replace(' ', 'T')).getTime() - new Date(b.scanned_at.replace(' ', 'T')).getTime());
  const first = sorted[0], last = sorted[sorted.length - 1];
  const days = dayDifference(first.scanned_at, last.scanned_at);
  const facts: DetectiveFact[] = [];
  const paragraphs: string[] = [];
  const actions: DetectiveAction[] = [];
  let any = false;
  if (days >= 1) {
    const rate = (last.total_bytes - first.total_bytes) / days;
    for (const d of ctx.drives.filter((x) => !x.is_removable && x.total_bytes > 0)) {
      if (rate <= 0) break;
      const daysLeft = d.available_bytes / rate;
      if (daysLeft > 3650) continue;
      any = true;
      facts.push({ label: `${d.mount_point}`, value: daysLeft < 1 ? (tr ? '< 1 gün' : '< 1 day') : `~${Math.round(daysLeft)} ${tr ? 'gün' : 'days'}` });
      if (daysLeft < 45) actions.push({ label: tr ? `${d.mount_point} için yer aç` : `Free space on ${d.mount_point}`, tab: 'cleanup' });
    }
    paragraphs.push(tr ? `Büyüme hızı: ${formatBytes(Math.max(rate, 0))}/gün (son ${Math.round(days)} gün).` : `Growth rate: ${formatBytes(Math.max(rate, 0))}/day (last ${Math.round(days)} days).`);
    if (rate <= 0) paragraphs.push(tr ? 'Bu aralıkta disk küçülmüş; yakın vadede dolma riski yok.' : 'Disk shrank in this period; no near-term risk.');
    if (!any) paragraphs.push(tr ? 'İyi haber: bu hızla 1 yıl içinde dolma riski görünmüyor.' : 'Good news: no fill risk within a year at this rate.');
  } else {
    paragraphs.push(tr ? 'Taramalar arası süre 1 günden kısa; hız ölçülemedi.' : 'Scans < 1 day apart; rate not measurable.');
  }
  return answer('forecast', tr ? 'Doluluk tahmini' : 'Fill forecast', paragraphs, facts, actions, tr ? ['Bana 10 GB aç', 'Durum özeti'] : ['Free 10 GB', 'Status summary'], { intent: 'forecast' });
}

function oldFilesAnswer(rawQuery: string, ctx: DetectiveContext, lang: DetectiveLang, category?: FileCategory | null, opts?: { year?: number; relDays?: number }): DetectiveAnswer {
  const tr = lang === 'tr';
  if (!ctx.scan) return answer('old_files', tr ? 'Önce bir tarama yapalım' : 'Run a scan first', [tr ? 'Eski dosyaları bulmak için tarama gerekiyor.' : 'A scan is needed to find old files.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], tr ? ['Yardım'] : ['Help'], { intent: 'old' });
  const q = norm(rawQuery);
  const year = opts?.year ?? parseYear(q) ?? undefined;
  const relDays = opts?.relDays ?? parseRelativeDays(q) ?? undefined;
  const days = year ? (Date.now() - new Date(Date.UTC(year, 0, 1)).getTime()) / 86_400_000 : relDays ?? 180;
  const cutoffMs = Date.now() - days * 86_400_000;
  const olds = oldFiles(ctx.scan, cutoffMs, category);
  const total = olds.reduce((s, f) => s + f.size, 0);
  const label = year ? String(year) : relDays ? (tr ? `son ${Math.round(days)} gün` : `last ${Math.round(days)} days`) : (tr ? '6 aydan' : '6 months');
  const cname = category ? ` ${catLabel(category, tr).toLowerCase()}` : '';
  return answer('old_files', tr ? `${label} eski${cname} ${olds.length} büyük dosya` : `${olds.length} large${cname} files older than ${label}`,
    [tr ? `Toplam ${formatBytes(total)}. Uzun süredir değişmemiş; arşiv veya karantina adayı.` : `Total ${formatBytes(total)}. Unchanged for a long time; candidates for archive or quarantine.`,
      ...olds.slice(0, 8).map((f) => `${f.name} — ${formatBytes(f.size)}`)],
    [{ label: tr ? 'Toplam' : 'Total', value: formatBytes(total) }, { label: tr ? 'Dosya' : 'Files', value: String(olds.length) }],
    [{ label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }, { label: tr ? 'Yaşam döngüsü' : 'Lifecycle', tab: 'lifecycle' }],
    tr ? ['Bana 5 GB aç', 'Kopyaları göster'] : ['Free 5 GB', 'Show duplicates'], { intent: 'old', category: category ?? undefined, year, relDays });
}

function categoryOldAnswer(category: FileCategory, rawQuery: string, ctx: DetectiveContext, lang: DetectiveLang, opts?: { year?: number; relDays?: number }): DetectiveAnswer {
  const a = oldFilesAnswer(rawQuery, ctx, lang, category, opts);
  return { ...a, intent: 'old_category', _ctx: { ...(a._ctx ?? {}), intent: 'old_category', category, year: opts?.year ?? a._ctx?.year, relDays: opts?.relDays ?? a._ctx?.relDays } };
}

function duplicatesAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const d = ctx.duplicates;
  if (!d || d.total_wasted_bytes === 0) return answer('duplicates', tr ? 'Kopya taraması yok veya kopya bulunmadı' : 'No duplicate scan or no duplicates', [tr ? 'Kopya taraması aynı içerikli dosyaları bulur ve tek kopyaya indirger.' : 'Duplicate scan finds identical files and reduces them to one copy.'], [], [{ label: tr ? 'Kopya taraması' : 'Run duplicate scan', tab: 'duplicates' }], tr ? ['Bana 5 GB aç'] : ['Free 5 GB'], { intent: 'duplicates' });
  return answer('duplicates', tr ? `${d.total_duplicate_groups} grupta ${formatBytes(d.total_wasted_bytes)} boşa gidiyor` : `${formatBytes(d.total_wasted_bytes)} wasted in ${d.total_duplicate_groups} groups`,
    [tr ? `Her gruptan bir kopya tutulursa ${formatBytes(d.total_wasted_bytes)} açılır.` : `Keeping one copy per group frees ${formatBytes(d.total_wasted_bytes)}.`,
      ...d.groups.slice().sort((a, b) => b.wasted_bytes - a.wasted_bytes).slice(0, 5).map((g) => `${g.files[0]?.name ?? '—'} — ${formatBytes(g.wasted_bytes)} (${g.files.length})`)],
    [{ label: tr ? 'Grup' : 'Groups', value: String(d.total_duplicate_groups) }, { label: tr ? 'Boşa harcanan' : 'Wasted', value: formatBytes(d.total_wasted_bytes) }],
    [{ label: tr ? 'Kopyaları temizle' : 'Clean duplicates', tab: 'duplicates' }],
    tr ? ['Bana 10 GB aç', 'Temizlik adayları'] : ['Free 10 GB', 'Cleanup candidates'], { intent: 'duplicates' });
}

function cleanupAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const c = ctx.cleanup;
  if (!c || c.total_candidates === 0) return answer('cleanup', tr ? 'Temizlik analizi yapılmadı' : 'Cleanup analysis not run', [tr ? 'Analiz önbellek, kalıntı ve günlük dosyalarını risk düzeyiyle listeler.' : 'Analysis lists caches, leftovers and logs by risk level.'], [], [{ label: tr ? 'Temizlik analizi' : 'Cleanup analysis', tab: 'cleanup' }], tr ? ['Durum özeti'] : ['Status summary'], { intent: 'cleanup' });
  const recycle = c.candidates.find((x) => /recycle|geri donusum|cop kutusu/i.test(norm(x.name + x.path)));
  const top = c.candidates.slice().sort((a, b) => b.size - a.size).slice(0, 4);
  return answer('cleanup', tr ? `${formatBytes(c.estimated_reclaimable_bytes)} güvenli temizlik alanı` : `${formatBytes(c.estimated_reclaimable_bytes)} safe cleanup space`,
    [tr ? `Düşük risk: ${formatBytes(c.low_risk_bytes)} · Orta: ${formatBytes(c.medium_risk_bytes)} · Yüksek (önerilmez): ${formatBytes(c.high_risk_bytes)}.` : `Low: ${formatBytes(c.low_risk_bytes)} · Medium: ${formatBytes(c.medium_risk_bytes)} · High (not recommended): ${formatBytes(c.high_risk_bytes)}.`,
      recycle ? (tr ? `Geri Dönüşüm Kutusu: ${formatBytes(recycle.size)}.` : `Recycle Bin: ${formatBytes(recycle.size)}.`) : '',
      ...top.map((x) => `${x.name} — ${formatBytes(x.size)} (${x.risk_level})`),
      tr ? 'Düşük/orta riskli temizlik karantina sayesinde geri alınabilir.' : 'Low/medium cleanup is reversible via quarantine.'],
    [{ label: tr ? 'Düşük risk' : 'Low risk', value: formatBytes(c.low_risk_bytes) }, { label: tr ? 'Toplam aday' : 'Candidates', value: String(c.total_candidates) }],
    [{ label: tr ? 'Temizlik sayfası' : 'Go to cleanup', tab: 'cleanup' }],
    (() => { const qBytes = ctx.quarantine.filter((r) => r.status === 'Quarantined').reduce((s, r) => s + r.size, 0); return qBytes > 500 * 1024 * 1024 ? (tr ? ['Karantinayı gözden geçir', 'Bana 10 GB aç'] : ['Review quarantine', 'Free 10 GB']) : (tr ? ['Bana 10 GB aç', 'Kopyalar nerede?'] : ['Free 10 GB', 'Where are duplicates?']); })(), { intent: 'cleanup' });
}

function growthAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const g = ctx.growth;
  if (!g) return answer('growth', tr ? 'Değişim için en az iki tarama gerekli' : 'At least two scans needed', [tr ? 'Klasör bazlı farklar için bir tarama daha yap.' : 'Run one more scan for folder-level diffs.'], [], [{ label: tr ? 'Büyüme raporu' : 'Growth report', tab: 'growth' }], tr ? ['Durum özeti'] : ['Status summary'], { intent: 'growth' });
  const top = g.entries.slice().sort((a, b) => Math.abs(b.delta_bytes) - Math.abs(a.delta_bytes)).slice(0, 6);
  return answer('growth', tr ? `Net ${g.total_delta_bytes >= 0 ? 'büyüme' : 'küçülme'}: ${formatBytes(Math.abs(g.total_delta_bytes))}` : `Net ${g.total_delta_bytes >= 0 ? 'growth' : 'shrink'}: ${formatBytes(Math.abs(g.total_delta_bytes))}`,
    [`${g.previous.scanned_at} → ${g.latest.scanned_at}`, tr ? 'En çok değişenler:' : 'Most changed:', ...top.map((e) => `${e.path} — ${e.delta_bytes >= 0 ? '+' : '−'}${formatBytes(Math.abs(e.delta_bytes))}`)],
    [{ label: tr ? 'Büyüyen' : 'Grew', value: formatBytes(g.grew_bytes) }, { label: tr ? 'Küçülen' : 'Shrank', value: formatBytes(g.shrank_bytes) }],
    [{ label: tr ? 'Büyüme raporu' : 'Growth report', tab: 'growth' }],
    tr ? ['Disk ne zaman dolacak?', 'En çok yer yiyen nedir?'] : ['When will disk fill up?', 'What takes most space?'], { intent: 'growth' });
}

function topConsumersAnswer(ctx: DetectiveContext, lang: DetectiveLang, count?: number): DetectiveAnswer {
  const tr = lang === 'tr';
  const n = count && count > 0 ? count : 6;
  if (!ctx.scan) return answer('top', tr ? 'Önce bir tarama yapalım' : 'Run a scan first', [tr ? 'En çok yer yiyenleri görmek için tarama gerekiyor.' : 'A scan is needed to find biggest consumers.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], [], { intent: 'top' });
  const folders = ctx.scan.top_folders.slice(0, n);
  const files = ctx.scan.top_files.slice(0, n);
  return answer('top', tr ? `Yer yiyenlerin başında: ${folders[0]?.name ?? '—'} (${formatBytes(folders[0]?.size ?? 0)})` : `Top consumer: ${folders[0]?.name ?? '—'} (${formatBytes(folders[0]?.size ?? 0)})`,
    [tr ? 'Klasörler:' : 'Folders:', ...folders.map((f) => `${f.name} — ${formatBytes(f.size)} (${f.file_count})`), tr ? 'Dosyalar:' : 'Files:', ...files.map((f) => `${f.name} — ${formatBytes(f.size)}`)],
    [{ label: tr ? 'Taranan toplam' : 'Scanned total', value: formatBytes(ctx.scan.total_bytes) }, { label: tr ? 'Dosya sayısı' : 'File count', value: String(ctx.scan.total_files) }],
    [{ label: tr ? 'Depolama haritası' : 'Storage map', tab: 'storage_map' }, { label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }],
    tr ? ['Bana 10 GB aç', 'Videolarım ne kadar?'] : ['Free 10 GB', 'How big are my videos?'], { intent: 'top' });
}

function quarantineAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const active = ctx.quarantine.filter((r) => r.status === 'Quarantined');
  const bytes = active.reduce((s, r) => s + r.size, 0);
  return answer('quarantine', tr ? `Karantinada ${active.length} dosya (${formatBytes(bytes)})` : `${active.length} files in quarantine (${formatBytes(bytes)})`,
    [active.length > 0 ? (tr ? `Silinmedi; geri yükleyebilir veya kalıcı silebilirsin. Kalıcı silme ${formatBytes(bytes)} açar.` : `Not deleted; restore or delete permanently. Permanent deletion frees ${formatBytes(bytes)}.`) : (tr ? 'Karantina boş. Temizlik ve kopyalar buraya güvenle taşınır.' : 'Quarantine is empty. Cleanup and duplicates land here safely.')],
    [{ label: tr ? 'Aktif' : 'Active', value: String(active.length) }, { label: tr ? 'Boyut' : 'Size', value: formatBytes(bytes) }],
    [{ label: tr ? 'Karantina' : 'Quarantine', tab: 'quarantine' }],
    tr ? ['Temizlik adayları', 'Bana 5 GB aç'] : ['Cleanup candidates', 'Free 5 GB'], { intent: 'quarantine' });
}


function startupAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const o = ctx.startup;
  if (!o || o.items.length === 0) return answer('startup', tr ? 'Başlangıç bilgisi yüklenmedi' : 'Startup info not loaded', [tr ? 'Başlangıç sayfasını açınca liste yüklenir.' : 'Open the startup page to load the list.'], [], [{ label: tr ? 'Başlangıç' : 'Startup', tab: 'startup' }], [], { intent: 'startup' });
  const heavy = o.items.filter((i) => i.is_enabled && (i.impact === 'High' || i.impact === 'Medium')).slice(0, 6);
  return answer('startup', tr ? `Başlangıçta ${o.enabled_count} etkin öğe` : `${o.enabled_count} enabled startup items`,
    [tr ? 'Açılışı yavaşlatabilecek adaylar:' : 'Items that may slow boot:', ...heavy.map((i) => `${i.name} — ${i.publisher || i.source_label} (${i.impact})`)],
    [{ label: tr ? 'Etkin' : 'Enabled', value: String(o.enabled_count) }, { label: tr ? 'Devre dışı' : 'Disabled', value: String(o.disabled_count) }, { label: tr ? 'Korumalı' : 'Protected', value: String(o.protected_count) }],
    [{ label: tr ? 'Başlangıç yönetimi' : 'Startup manager', tab: 'startup' }],
    tr ? ['Durum özeti'] : ['Status summary'], { intent: 'startup' });
}

function recycleAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const recycle = ctx.cleanup?.candidates.find((x) => /recycle|geri donusum|cop kutusu/i.test(norm(x.name + x.path)));
  return answer('recycle', tr ? 'Geri Dönüşüm Kutusu' : 'Recycle Bin',
    [recycle ? (tr ? `Temizlik adaylarına göre ${formatBytes(recycle.size)} var.` : `Holds ${formatBytes(recycle.size)} per cleanup candidates.`) : (tr ? 'Boyutunu ve boşaltmayı temizlik sayfasından yapabilirsin.' : 'See size and empty it from the cleanup page.')],
    recycle ? [{ label: tr ? 'Boyut' : 'Size', value: formatBytes(recycle.size) }] : [],
    [{ label: tr ? 'Temizlik' : 'Cleanup', tab: 'cleanup' }],
    tr ? ['Bana 5 GB aç'] : ['Free 5 GB'], { intent: 'recycle' });
}

function lastScanAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  if (ctx.history.length === 0 && !ctx.scan) return answer('last_scan', tr ? 'Henüz tarama yapılmadı' : 'No scans yet', [tr ? 'Tarama başlatırsan sonuçlar burada özetlenir.' : 'Run a scan and I\'ll summarize it.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], [], { intent: 'last_scan' });
  const latest = ctx.history[0];
  const facts: DetectiveFact[] = latest ? [{ label: tr ? 'Tarih' : 'Date', value: latest.scanned_at }, { label: tr ? 'Klasör' : 'Folder', value: latest.root_path }, { label: tr ? 'Toplam' : 'Total', value: formatBytes(latest.total_bytes) }] : ctx.scan ? [{ label: tr ? 'Klasör' : 'Folder', value: ctx.scan.root_path }, { label: tr ? 'Toplam' : 'Total', value: formatBytes(ctx.scan.total_bytes) }] : [];
  return answer('last_scan', tr ? 'Son tarama bilgisi' : 'Last scan info', [tr ? `Toplam ${ctx.history.length} tarama kaydı var.` : `${ctx.history.length} scan records.`], facts, [{ label: tr ? 'Tarama geçmişi' : 'Scan history', tab: 'growth' }], tr ? ['Durum özeti', 'Ne değişti?'] : ['Status summary', 'What changed?'], { intent: 'last_scan' });
}

function emptyFoldersAnswer(lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  return answer('empty_folders', tr ? 'Boş klasörler' : 'Empty folders', [tr ? 'Boş klasörleri tarayıp güvenle kaldırmak için ilgili sayfayı kullan.' : 'Scan and safely remove empty folders from the dedicated page.'], [], [{ label: tr ? 'Boş klasörler' : 'Empty folders', tab: 'empty_folders' }], tr ? ['Bana 2 GB aç'] : ['Free 2 GB'], { intent: 'empty_folders' });
}

function deleteGuidanceAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const parts: string[] = [];
  if (ctx.cleanup && ctx.cleanup.estimated_reclaimable_bytes > 0) parts.push(tr ? `temizlik (${formatBytes(ctx.cleanup.estimated_reclaimable_bytes)})` : `cleanup (${formatBytes(ctx.cleanup.estimated_reclaimable_bytes)})`);
  if (ctx.duplicates && ctx.duplicates.total_wasted_bytes > 0) parts.push(tr ? `kopyalar (${formatBytes(ctx.duplicates.total_wasted_bytes)})` : `duplicates (${formatBytes(ctx.duplicates.total_wasted_bytes)})`);
  return answer('delete_guidance', tr ? 'Silme işlemini güvenli yapalım' : 'Let’s delete safely',
    [tr ? 'Dosyaları kendim silmem; güvenli ve geri alınabilir yolları gösteririm:' : 'I don\'t delete files myself; I show safe, reversible options:',
      tr ? '• Temizlik: önbellek/kalıntılar karantinaya alınır (geri yüklenebilir).' : '• Cleanup: caches/leftovers go to quarantine (restorable).',
      tr ? '• Kopyalar: her gruptan 1 kopya tutulur, fazlası karantinaya gider.' : '• Duplicates: 1 copy per group kept, extras quarantined.',
      tr ? '• Büyük/eski dosyalar: önce karantina, emin olunca kalıcı sil.' : '• Large/old files: quarantine first, delete permanently when sure.',
      parts.length ? (tr ? `Şu an adaylar: ${parts.join(', ')}.` : `Current candidates: ${parts.join(', ')}.`) : ''],
    [], [{ label: tr ? 'Temizlik' : 'Cleanup', tab: 'cleanup' }, { label: tr ? 'Kopyalar' : 'Duplicates', tab: 'duplicates' }, { label: tr ? 'Karantina' : 'Quarantine', tab: 'quarantine' }],
    tr ? ['Bana 10 GB aç', 'Kopyaları göster'] : ['Free 10 GB', 'Show duplicates'], { intent: 'delete_guidance' });
}

function appsAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const stat = ctx.scan?.category_stats.find((s) => s.category === 'Executable');
  const facts: DetectiveFact[] = stat ? [{ label: tr ? 'Program/kurulum boyutu' : 'Programs/installers size', value: `${formatBytes(stat.total_size)} (${pct(stat.total_size, ctx.scan!.total_bytes)})` }, { label: tr ? 'Dosya' : 'Files', value: String(stat.count) }] : [];
  return answer('apps', tr ? 'Uygulamalar ve programlar' : 'Apps and programs',
    [tr ? 'Kurulu uygulamaları görmek ve kaldırmak için Uygulama Kütüphanesi/Kaldırma sayfalarını kullanabilirsin.' : 'Use App Library/Uninstall pages to view and remove installed apps.',
      stat ? (tr ? `Taramada program/kurulum dosyaları toplam ${formatBytes(stat.total_size)} tutuyor.` : `Program/installer files in scan total ${formatBytes(stat.total_size)}.`) : ''],
    facts, [{ label: tr ? 'Uygulama Kütüphanesi' : 'App Library', tab: 'app_library' }, { label: tr ? 'Kaldırma' : 'Uninstall', tab: 'uninstall' }],
    tr ? ['Bana 5 GB aç'] : ['Free 5 GB'], { intent: 'apps' });
}

function mediaAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const cats: FileCategory[] = ['Video', 'Audio', 'Image'];
  const facts = cats.map((c) => {
    const s = ctx.scan?.category_stats.find((x) => x.category === c);
    return s ? { label: catLabel(c, tr), value: `${formatBytes(s.total_size)} (${s.count})` } : null;
  }).filter(Boolean) as DetectiveFact[];
  return answer('media', tr ? 'Medya analizi' : 'Media analysis',
    [tr ? 'Video, müzik ve fotoğrafların dağılımını medya analizi sayfasında detaylı görebilirsin.' : 'See detailed breakdown of video, music and photos in Media Analysis.'],
    facts, [{ label: tr ? 'Medya analizi' : 'Media analysis', tab: 'media_analysis' }],
    tr ? ['Videolarım ne kadar?', 'Fotoğraflarım ne kadar?'] : ['How big are my videos?', 'How big are my photos?'], { intent: 'media' });
}

// ---------------------------------------------------------------------------
// Extended topics: age profile, developer caches, system
// files, report, converter, auto pilot, safety, similar media
// ---------------------------------------------------------------------------

function timeMachineAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  if (ctx.history.length === 0) {
    return answer('timemachine', tr ? 'Henüz tarama geçmişi yok' : 'No scan history yet',
      [tr ? 'Zaman Makinesi, iki veya daha fazla taramanın arasındaki farkı gösterir: hangi klasör ne kadar büyüdü, silinenler, yeniler. Önce birkaç tarama yap.' : 'Time Machine shows the difference between two or more scans: which folder grew by how much, what was deleted, what is new. Run a few scans first.'],
      [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], tr ? ['Durum özeti ver'] : ['Status summary'], { intent: 'timemachine' });
  }
  const sorted = [...ctx.history].sort((a, b) => new Date(a.scanned_at.replace(' ', 'T')).getTime() - new Date(b.scanned_at.replace(' ', 'T')).getTime());
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const days = dayDifference(first.scanned_at, last.scanned_at);
  const delta = last.total_bytes - first.total_bytes;
  const sign = delta >= 0 ? '+' : '−';
  const paragraphs: string[] = [
    tr
      ? `İlk taraman ${first.scanned_at} tarihinde ${formatBytes(first.total_bytes)} (${first.total_files} dosya) idi. Son taraman ${last.scanned_at}: ${formatBytes(last.total_bytes)} (${last.total_files} dosya).`
      : `Your first scan was on ${first.scanned_at} at ${formatBytes(first.total_bytes)} (${first.total_files} files). Latest: ${last.scanned_at} at ${formatBytes(last.total_bytes)} (${last.total_files} files).`,
    tr
      ? `Toplam değişim: ${sign}${formatBytes(Math.abs(delta))}${days >= 1 ? ` (${Math.round(days)} günde, ortalama ${formatBytes(Math.abs(delta) / days)}/gün)` : ''}.`
      : `Total change: ${sign}${formatBytes(Math.abs(delta))}${days >= 1 ? ` (over ${Math.round(days)} days, ${formatBytes(Math.abs(delta) / days)}/day)` : ''}.`,
  ];
  if (ctx.growth) {
    const top = ctx.growth.entries.slice().sort((a, b) => Math.abs(b.delta_bytes) - Math.abs(a.delta_bytes)).slice(0, 5);
    paragraphs.push(tr ? 'Son iki tarama arasında en çok değişen klasörler:' : 'Most changed folders between the last two scans:');
    paragraphs.push(...top.map((e) => `${e.path} — ${e.delta_bytes >= 0 ? '+' : '−'}${formatBytes(Math.abs(e.delta_bytes))}`));
  }
  return answer('timemachine', tr ? 'Tarama geçmişi ve değişim' : 'Scan history & change', paragraphs,
    [{ label: tr ? 'İlk tarama' : 'First scan', value: `${first.scanned_at} · ${formatBytes(first.total_bytes)}` }, { label: tr ? 'Son tarama' : 'Latest scan', value: `${last.scanned_at} · ${formatBytes(last.total_bytes)}` }, { label: tr ? 'Değişim' : 'Change', value: `${sign}${formatBytes(Math.abs(delta))}` }],
    [{ label: tr ? 'Zaman Makinesi' : 'Time Machine', tab: 'time_machine' }, { label: tr ? 'Büyüme Dedektifi' : 'Growth Detective', tab: 'growth' }],
    tr ? ['Disk ne zaman dolacak?', 'Bana 10 GB aç', 'Ne değişti?'] : ['When will disk fill up?', 'Free 10 GB', 'What changed?'], { intent: 'timemachine' });
}

function lifecycleAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const paragraphs: string[] = [
    tr
      ? 'Yaşam Döngüsü: arşivle, taşı, dondur. Değerli ama nadiren kullanılan büyük dosyaları (eski projeler, medya arşivleri, yedekler) diskten kaldırmadan sıkıştırır/taşır; hiçbir şey silmez, istediğinde geri alırsın.'
      : 'Lifecycle: archive, move, freeze. Rarely used large files (old projects, media archives, backups) are compressed or relocated without being deleted; restore them whenever you want.',
  ];
  const facts: DetectiveFact[] = [];
  if (ctx.scan) {
    const cutoff = Date.now() - 365 * 86_400_000;
    const olds = oldFiles(ctx.scan, cutoff, null, 100 * 1024 * 1024);
    const oldTotal = olds.reduce((s, f) => s + f.size, 0);
    if (olds.length > 0) {
      facts.push({ label: tr ? '1+ yıl eski, 100 MB+ dosya' : '1+ year old, 100 MB+ files', value: `${olds.length} · ${formatBytes(oldTotal)}` });
      paragraphs.push(tr ? `Yaşam döngüsüne en uygun adaylar: 1 yıldan eski ${olds.length} büyük dosya (${formatBytes(oldTotal)}). En eskileri:` : `Best lifecycle candidates: ${olds.length} large files older than a year (${formatBytes(oldTotal)}). Oldest:`);
      paragraphs.push(...olds.slice(0, 5).map((f) => `${f.name} — ${formatBytes(f.size)}`));
    } else {
      paragraphs.push(tr ? 'Tarama özetinde 1 yıldan eski 100 MB+ dosya görünmüyor.' : 'No 1+ year old 100 MB+ files in the scan summary.');
    }
  } else {
    paragraphs.push(tr ? 'Adayları görmek için önce bir tarama yap.' : 'Run a scan first to see candidates.');
  }
  return answer('lifecycle', tr ? 'Dosya yaşam döngüsü' : 'File lifecycle', paragraphs, facts,
    [{ label: tr ? 'Yaşam Döngüsü' : 'Lifecycle', tab: 'lifecycle' }, { label: tr ? 'Büyük Dosyalar' : 'Large files', tab: 'large_files' }],
    tr ? ['Eski dosyaları göster', 'Bana 5 GB aç'] : ['Show old files', 'Free 5 GB'], { intent: 'lifecycle' });
}

function rulesAnswer(_ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  return answer('rules', tr ? 'Kural Motoru nasıl çalışır?' : 'How the Rule Engine works',
    [tr ? 'Kural Motoru; yol, uzantı ve minimum boyut kurallarına göre tarama sonucundan aday listesi üretir. Sonuç her zaman önizlemedir: otomatik silme, taşıma veya karantinaya alma yapmaz.' : 'The Rule Engine builds a candidate list from scan results based on path, extension and minimum size rules. The result is always a preview: it never deletes, moves or quarantines automatically.',
       tr ? 'Adayları listede görüp temizlik/karantinaya alma adımını ayrıca sen onaylarsın; hiçbiri kalıcı işlem değildir.' : 'You review the candidates and approve cleanup/quarantine separately; none of it is permanent.'],
    [], [{ label: tr ? 'Kurallar' : 'Rules', tab: 'rules' }],
    tr ? ['Temizlik adayları', 'Durum özeti ver'] : ['Cleanup candidates', 'Status summary'], { intent: 'rules' });
}

function maintenanceAnswer(_ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  return answer('maintenance', tr ? 'Bakım Merkezi' : 'Maintenance Center',
    [tr ? 'Bakım Merkezi, disk doluluğunu ve karantina yaşını senin belirlediğin eşiklere göre izler: uyarı eşiğini (ör. %80) ve kritik eşiği (ör. %90) aşınca bildirim üretir. Hiçbir işlem otomatik yapılmaz; yalnızca ne zaman bakım yapman gerektiğini hatırlatır.' : 'The Maintenance Center monitors disk usage and quarantine age against your thresholds: it raises a notice when usage passes the warn (e.g. 80%) or critical (e.g. 90%) line. Nothing runs automatically; it only reminds you when maintenance is due.',
       tr ? 'Haftalık analiz de yalnızca okuma yapar ve sonucu bu ekranda özetler; karantina/temizlik adımını sen başlatırsın.' : 'The weekly analysis is read-only too and its result is summarized on this screen; you start any quarantine/cleanup step yourself.'],
    [], [{ label: tr ? 'Bakım Merkezi' : 'Maintenance', tab: 'maintenance' }, { label: tr ? 'Ayarlar' : 'Settings', tab: 'settings' }],
    tr ? ['Disk ne zaman dolacak?', 'Durum özeti ver'] : ['When will disk fill up?', 'Status summary'], { intent: 'maintenance' });
}

function storagePlannerAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const facts: DetectiveFact[] = ctx.drives
    .filter((d) => d.total_bytes > 0)
    .map((d) => ({ label: `${d.mount_point}`, value: `${formatBytes(d.available_bytes)} / ${formatBytes(d.total_bytes)} (${pct(d.available_bytes, d.total_bytes)} ${tr ? 'boş' : 'free'})` }));
  const paragraphs: string[] = [
    tr ? 'Depolama Planlayıcı, hedef/kapasite projeksiyonu kurar: her sürücünün doluluk oranını, kalan gün tahminini ve en acil adımı tek bakışta gösterir.' : 'The Storage Planner builds a capacity projection: fill rate of every drive, days remaining estimate and the most urgent next step, all in one view.',
  ];
  const tight = ctx.drives.filter((d) => d.total_bytes > 0).slice().sort((a, b) => (a.available_bytes / a.total_bytes) - (b.available_bytes / b.total_bytes))[0];
  if (tight) {
    const freePct = Math.round((tight.available_bytes / tight.total_bytes) * 100);
    paragraphs.push(tr ? `En kritik sürücü ${tight.mount_point}: sadece %${freePct} boş (${formatBytes(tight.available_bytes)}). Planlayıcı sana hedef bazlı bir alan açma yol haritası çıkarır.` : `Most critical drive ${tight.mount_point}: only ${freePct}% free (${formatBytes(tight.available_bytes)}). The planner turns this into a goal-based space roadmap.`);
  }
  if (ctx.history.length >= 2) {
    paragraphs.push(tr ? 'İki veya daha fazla tarama olduğu için dolum hızı da hesaplanabilir; "Disk ne zaman dolacak?" diye sorabilirsin.' : 'With two or more scans the fill rate is measurable; you can ask "When will my disk fill up?".');
  }
  return answer('storage_planner', tr ? 'Depolama planlayıcı' : 'Storage planner', paragraphs, facts,
    [{ label: tr ? 'Depolama Planlayıcı' : 'Storage Planner', tab: 'storage_planner' }],
    tr ? ['Disk ne zaman dolacak?', 'Sürücü durumu', 'Bana 10 GB aç'] : ['When will disk fill up?', 'Drive status', 'Free 10 GB'], { intent: 'storage_planner' });
}

function projectArtifactsAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const hits: Array<{ path: string; name: string; size: number }> = [];
  const seen = new Set<string>();
  const add = (path: string, name: string, size: number) => {
    if (!path || seen.has(path.toLowerCase())) return;
    if (!DEV_PATTERN.test(path)) return;
    seen.add(path.toLowerCase());
    hits.push({ path, name, size });
  };
  for (const f of ctx.scan?.top_folders ?? []) add(f.path, f.name, f.size);
  for (const f of ctx.scan?.top_files ?? []) add(f.path, f.name, f.size);
  hits.sort((a, b) => b.size - a.size);
  const total = hits.reduce((s, h) => s + h.size, 0);
  const paragraphs: string[] = [
    tr ? 'node_modules, dist, build, target gibi derleme ve paket çıktıları veri kaybetmeden silinebilir; bir sonraki kurulumda yeniden oluşurlar. Projeleri bozmaz, sadece derleme süresi uzar.' : 'node_modules, dist, build, target and similar build/package outputs can be removed without losing data; they are recreated on the next install. Projects are not broken, only the next build gets slower.',
  ];
  if (hits.length > 0) {
    paragraphs.push(tr ? 'Taramada bulunan proje çıktıları:' : 'Project outputs found in the scan:');
    paragraphs.push(...hits.slice(0, 6).map((h) => `${h.name} — ${formatBytes(h.size)}`));
  } else {
    paragraphs.push(tr ? 'Taramada belirgin proje artefaktı görünmüyor; proje klasörünü içeren bir tarama yapabilirsin.' : 'No obvious project artifacts in the scan; try scanning a folder that includes your projects.');
  }
  return answer('project_artifacts', tr ? `Proje artefaktları${hits.length > 0 ? ` · ${formatBytes(total)}` : ''}` : `Project artifacts${hits.length > 0 ? ` · ${formatBytes(total)}` : ''}`, paragraphs,
    hits.length > 0 ? [{ label: tr ? 'Bulunan' : 'Found', value: `${hits.length} · ${formatBytes(total)}` }] : [],
    [{ label: tr ? 'Proje artefaktları' : 'Project artifacts', tab: 'project_artifacts' }, { label: tr ? 'Temizlik' : 'Cleanup', tab: 'cleanup' }],
    tr ? ['Geliştirici önbellekleri', 'Bana 5 GB aç'] : ['Developer caches', 'Free 5 GB'], { intent: 'project_artifacts' });
}


function recentAnswer(ctx: DetectiveContext, lang: DetectiveLang, count?: number): DetectiveAnswer {
  const tr = lang === 'tr';
  const n = count && count > 0 ? count : 6;
  if (!ctx.scan) return answer('recent', tr ? 'Önce bir tarama yapalım' : 'Run a scan first', [tr ? 'Son değişen dosyaları görmek için tarama gerekiyor.' : 'A scan is needed to see recently modified files.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], tr ? ['Durum özeti ver'] : ['Status summary'], { intent: 'recent' });
  const now = Date.now() / 1000;
  const daysAgo = (ts: number) => Math.max(0, Math.floor((now - ts) / 86400));
  const recent = ctx.scan.top_files
    .filter((f) => f.modified_timestamp > 0)
    .sort((a, b) => b.modified_timestamp - a.modified_timestamp)
    .slice(0, n);
  if (recent.length === 0) return answer('recent', tr ? 'Değişiklik bilgisi yok' : 'No change info', [tr ? 'Tarama büyük dosyaları kapsar; küçük ve yeni dosyalar listede olmayabilir.' : 'The scan covers large files; smaller and newer files may be missing.'], [], [{ label: tr ? 'Büyük Dosyalar' : 'Large Files', tab: 'large_files' }], [], { intent: 'recent' });
  const total = recent.reduce((s, f) => s + f.size, 0);
  const last30 = ctx.scan.top_files.filter((f) => f.modified_timestamp > 0 && now - f.modified_timestamp < 30 * 86400);
  return answer('recent', tr ? `Son değişenler: ${recent[0]?.name ?? '—'}` : `Recently changed: ${recent[0]?.name ?? '—'}`,
    [tr ? `Büyük dosyalar arasında son değişenler (yeniden eskiye):` : `Recently modified among the largest files (newest first):`,
      ...recent.map((f) => `${f.name} — ${formatBytes(f.size)} · ${tr ? `${daysAgo(f.modified_timestamp)} gün önce` : `${daysAgo(f.modified_timestamp)} days ago`}`)],
    [{ label: tr ? 'Son 30 günde (büyükler)' : 'Last 30 days (large)', value: String(last30.length) }, { label: tr ? 'Listelenen' : 'Listed', value: `${recent.length} (${formatBytes(total)})` }],
    [{ label: tr ? 'Büyük Dosyalar' : 'Large Files', tab: 'large_files' }, { label: tr ? 'Tarama' : 'Scan', tab: 'scan' }],
    tr ? ['Büyük dosyaları göster', 'Bana 5 GB aç'] : ['Show large files', 'Free 5 GB'], { intent: 'recent' });
}

function fileStatsAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  if (!ctx.scan) return answer('file_stats', tr ? 'Önce bir tarama yapalım' : 'Run a scan first', [tr ? 'Dosya istatistikleri için tarama gerekiyor.' : 'A scan is needed for file statistics.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], [], { intent: 'file_stats' });
  const avg = ctx.scan.total_files > 0 ? ctx.scan.total_bytes / ctx.scan.total_files : 0;
  const topByCount = ctx.scan.category_stats.slice().sort((a, b) => b.count - a.count)[0];
  const facts: DetectiveFact[] = [
    { label: tr ? 'Toplam dosya' : 'Total files', value: ctx.scan.total_files.toLocaleString(tr ? 'tr-TR' : 'en-GB') },
    { label: tr ? 'Ortalama boyut' : 'Average size', value: formatBytes(avg) },
  ];
  if (topByCount) facts.push({ label: tr ? 'En kalabalık tür' : 'Largest type by count', value: `${catLabel(topByCount.category, tr)} · ${topByCount.count.toLocaleString(tr ? 'tr-TR' : 'en-GB')} (${pct(topByCount.count, ctx.scan.total_files)})` });
  return answer('file_stats', tr ? `${ctx.scan.total_files.toLocaleString('tr-TR')} dosya · ${formatBytes(ctx.scan.total_bytes)}` : `${ctx.scan.total_files.toLocaleString('en-GB')} files · ${formatBytes(ctx.scan.total_bytes)}`,
    [tr ? `Taramada toplam ${ctx.scan.total_files.toLocaleString('tr-TR')} dosya, ${formatBytes(ctx.scan.total_bytes)} veri var. Ortalama dosya boyutu ${formatBytes(avg)}.` : `The scan found ${ctx.scan.total_files.toLocaleString('en-GB')} files totalling ${formatBytes(ctx.scan.total_bytes)}. Average file size: ${formatBytes(avg)}.`],
    facts,
    [{ label: tr ? 'Raporlar' : 'Reports', tab: 'reports' }, { label: tr ? 'Depolama Haritası' : 'Storage Map', tab: 'storage_map' }],
    tr ? ['En çok yer yiyen nedir?', 'Videolarım ne kadar?'] : ['What takes the most space?', 'How big are my videos?'], { intent: 'file_stats' });
}

function largestCategoryAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  if (!ctx.scan || ctx.scan.category_stats.length === 0) return answer('largest_category', tr ? 'Önce bir tarama yapalım' : 'Run a scan first', [tr ? 'Tür dağılımı için tarama gerekiyor.' : 'A scan is needed for the type breakdown.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], [], { intent: 'largest_category' });
  const sorted = ctx.scan.category_stats.slice().sort((a, b) => b.total_size - a.total_size);
  const top = sorted[0];
  const facts: DetectiveFact[] = sorted.slice(0, 4).map((s) => ({ label: catLabel(s.category, tr), value: `${formatBytes(s.total_size)} (${s.count} · ${pct(s.total_size, ctx.scan!.total_bytes)})` }));
  return answer('largest_category', tr ? `En çok yer tutan tür: ${catLabel(top.category, tr)}` : `Biggest type: ${catLabel(top.category, tr)}`,
    [tr ? 'Türlere göre dağılım:' : 'Distribution by type:', ...sorted.slice(0, 5).map((s) => `${bar(s.total_size, ctx.scan!.total_bytes)}  ${catLabel(s.category, tr)} — ${formatBytes(s.total_size)}`)],
    facts,
    [{ label: tr ? 'Medya analizi' : 'Media analysis', tab: 'media_analysis' }, { label: tr ? 'Depolama Haritası' : 'Storage Map', tab: 'storage_map' }],
    tr ? ['Videolarım ne kadar?', 'Bana 5 GB aç'] : ['How big are my videos?', 'Free 5 GB'], { intent: 'largest_category' });
}

function fileName(path: string): string {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return i >= 0 ? path.slice(i + 1) : path;
}

function restoreAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const active = ctx.quarantine.filter((r) => r.status === 'Quarantined');
  if (active.length === 0) return answer('restore', tr ? 'Karantina boş' : 'Quarantine is empty', [tr ? 'Geri yüklenecek öğe yok. Temizlik/kopya işlemleri sonrası karantinaya alınanlar burada listelenir.' : 'Nothing to restore. Items quarantined by cleanup/duplicates are listed here.'], [], [{ label: tr ? 'Karantina' : 'Quarantine', tab: 'quarantine' }], tr ? ['Temizlik adayları'] : ['Cleanup candidates'], { intent: 'restore' });
  const bytes = active.reduce((s, r) => s + r.size, 0);
  return answer('restore', tr ? `Karantinadan ${active.length} öğe geri yüklenebilir` : `${active.length} quarantined items can be restored`,
    [tr ? 'Karantina sayfasında her öğenin yanında tek tık "Geri yükle" düğmesi var; eski konumuna birebir döner. En büyükleri:' : 'Each item on the Quarantine page has a one-click "Restore" button; it returns to its exact original location. Largest:',
      ...active.slice().sort((a, b) => b.size - a.size).slice(0, 6).map((r) => `${fileName(r.original_path)} — ${formatBytes(r.size)}`)],
    [{ label: tr ? 'Karantinada' : 'In quarantine', value: String(active.length) }, { label: tr ? 'Boyut' : 'Size', value: formatBytes(bytes) }],
    [{ label: tr ? 'Karantina' : 'Quarantine', tab: 'quarantine' }],
    tr ? ['Karantinayı göster', 'Bana 5 GB aç'] : ['Quarantine', 'Free 5 GB'], { intent: 'restore' });
}

function healthCheckAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const paragraphs: string[] = [
    tr ? 'Sağlık Kontrolü; temizlik adayları, karantina yaşı ve sürücü doluluğunu tek bakışta puanlar ve size gerektiğinde "1, 2, 3" adımlarından oluşan güvenli bir eylem planı sunar. Hiçbir uygulamayı kendiliğinden değiştirmez; planı onaylamanız gerekir.' : 'Health Check scores cleanup candidates, quarantine age and drive usage in one view and gives a safe 1-2-3 action plan when needed. It never changes anything by itself; you approve the plan.',
  ];
  const facts: DetectiveFact[] = [];
  const tight = ctx.drives.filter((d) => d.total_bytes > 0).slice().sort((a, b) => (a.available_bytes / a.total_bytes) - (b.available_bytes / b.total_bytes))[0];
  if (tight) {
    const freePct = Math.round((tight.available_bytes / tight.total_bytes) * 100);
    facts.push({ label: tr ? 'En dolu sürücü' : 'Tightest drive', value: `${tight.mount_point} · ${freePct}% ${tr ? 'boş' : 'free'}` });
    if (freePct < 15) paragraphs.push(tr ? `⚠ ${tight.mount_point} sürücüsünde boş alan kritik (%${freePct}).` : `⚠ Critical free space on ${tight.mount_point} (${freePct}%).`);
  }
  const rec = totalRecoverable(ctx);
  if (rec > 0) {
    facts.push({ label: tr ? 'Güvenle geri kazanılabilir' : 'Safely recoverable', value: formatBytes(rec) });
    paragraphs.push(tr ? `Yaklaşık ${formatBytes(rec)} güvenli adımlarla geri kazanılabilir.` : `About ${formatBytes(rec)} can be recovered with safe steps.`);
  }
  const activeQ = ctx.quarantine.filter((r) => r.status === 'Quarantined');
  if (activeQ.length > 0) facts.push({ label: tr ? 'Karantinada' : 'Quarantine', value: `${activeQ.length} (${formatBytes(activeQ.reduce((s, r) => s + r.size, 0))})` });
  return answer('health_check', tr ? 'Sistem sağlığı' : 'System health', paragraphs, facts,
    [{ label: tr ? 'Sağlık Kontrolü' : 'Health Check', tab: 'health_check' }, { label: tr ? 'Bakım Merkezi' : 'Maintenance', tab: 'maintenance' }],
    tr ? ['Durum özeti ver', 'Bana 10 GB aç'] : ['Status summary', 'Free 10 GB'], { intent: 'health_check' });
}

function compressAnswer(_ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  return answer('compress', tr ? 'Sıkıştırma ve arşivleme' : 'Compression & archiving',
    [tr ? 'Bu araç dosyaları kendi içinde sıkıştırmaz; sizi doğru yola yönlendirir:' : 'This app does not compress files itself; it points you to the right tool:',
      tr ? '• Büyük/eski yedekler → Yaşam Döngüsü: arşivle, taşı, dondur (veri kaybı yok, dilediğinizde geri alınır)' : '• Large/old backups → Lifecycle: archive, move, freeze (no data loss, restorable anytime)',
      tr ? '• Format çevrimi (PDF, görsel, Excel) → Hızlı Dönüştürücü' : '• Format conversion (PDF, images, Excel) → Quick Converter',
      tr ? '• Proje çıktıları (node_modules, dist) → silmek en iyi "sıkıştırmadır"; kurulunca yeniden oluşur' : '• Project outputs (node_modules, dist) → deleting is the best "compression"; they rebuild on install'],
    [], [{ label: tr ? 'Yaşam Döngüsü' : 'Lifecycle', tab: 'lifecycle' }, { label: tr ? 'Dönüştürücü' : 'Converter', tab: 'converter' }, { label: tr ? 'Proje artefaktları' : 'Project artifacts', tab: 'project_artifacts' }],
    tr ? ['Proje artefaktları nerede?', 'Yaşam döngüsü nedir?'] : ['Where are project artifacts?', 'What is lifecycle?'], { intent: 'compress' });
}

/** Short examples to suggest on unclear questions. */
const INTENT_CHIPS: Record<string, [string, string]> = {
  status: ['Durum özeti ver', 'Status summary'],
  target: ['Bana 10 GB aç', 'Free 10 GB for me'],
  old: ['Eski dosyaları göster', 'Show old files'],
  age: ['Dosyalarımın yaş dağılımı', 'File age profile'],
  duplicates: ['Kopyaları göster', 'Show duplicates'],
  cleanup: ['Temizlik adayları', 'Cleanup candidates'],
  growth: ['Ne değişti?', 'What changed?'],
  top: ['En çok yer yiyen nedir?', 'What takes the most space?'],
  forecast: ['Disk ne zaman dolacak?', 'When will the disk fill up?'],
  drives: ['Sürücü durumu', 'Drive status'],
  startup: ['Başlangıçta ne var?', 'What is on startup?'],
  dev_caches: ['Geliştirici önbellekleri', 'Developer caches'],
  system_files: ['Sistem dosyaları', 'System files'],
  report: ['Raporu PDF kaydet', 'Save the report as PDF'],
  convert: ['PDF’i Word’e çevir', 'Convert PDF to Word'],
  autopilot: ['Otomatik pilot nedir?', 'What is auto pilot?'],
  safety: ['Silme güvenli mi?', 'Is deleting safe?'],
  similar: ['Benzer fotoğraflar', 'Similar photos'],
  timemachine: ['Zaman makinesi', 'Time machine'],
  lifecycle: ['Yaşam döngüsü', 'Lifecycle'],
  rules: ['Kural motoru', 'Rule engine'],
  maintenance: ['Bakım merkezi', 'Maintenance center'],
  storage_planner: ['Depolama planlayıcı', 'Storage planner'],
  project_artifacts: ['Proje artefaktları', 'Project artifacts'],
  recent: ['Son değişen dosyalar', 'Recently modified'],
  file_stats: ['Kaç dosya var?', 'How many files?'],
  largest_category: ['En çok yer tutan tür', 'Biggest type'],
  restore: ['Karantinadan geri yükle', 'Restore from quarantine'],
  health_check: ['Sağlık kontrolü', 'Health check'],
  compress: ['Sıkıştırma', 'Compression'],
  quarantine: ['Karantina', 'Quarantine'],
  recycle: ['Geri dönüşüm kutusu', 'Recycle bin'],
  empty_folders: ['Boş klasörler', 'Empty folders'],
  last_scan: ['Son tarama', 'Last scan'],
  apps: ['Uygulamalar', 'Apps'],
  media: ['Medya analizi', 'Media analysis'],
};

/** Developer/build outputs: usually safe to delete; kept out of scans. */
const DEV_PATTERN = /node_modules|npm-cache|yarn|pnpm|__pycache__|gradle|maven|nuget|pip[\\/]cache|[\\/]target[\\/]|[\\/]\.(next|nuxt|cache|venv|cargo|m2)[\\/]|[\\/]venv[\\/]|[\\/](dist|build)[\\/]/i;

/** Windows own big system files and folders. */
const SYSTEM_PATTERN = /hiberfil\.sys|pagefile\.sys|swapfile\.sys|windows\.old|\$recycle\.bin|system volume information/i;

function ageProfileAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const scan = ctx.scan;
  if (!scan || scan.top_files.length === 0) {
    return answer('age', tr ? 'Yaş dağılımı için tarama gerekli' : 'A scan is needed for the age profile',
      [tr ? 'Dosyaların yaş dağılımını çıkarmak için önce bir tarama yap.' : 'Run a scan first so I can group files by age.'],
      [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], tr ? ['Durum özeti ver'] : ['Status summary'], { intent: 'age' });
  }
  const now = Date.now();
  const defs: Array<[string, number, number]> = [
    [tr ? '0–30 gün' : '0–30 days', 0, 30],
    [tr ? '1–6 ay' : '1–6 months', 31, 182],
    [tr ? '6–12 ay' : '6–12 months', 183, 365],
    [tr ? '1–2 yıl' : '1–2 years', 366, 730],
    [tr ? '2+ yıl' : '2+ years', 731, 100000],
  ];
  const buckets = defs.map(([label, min, max]) => {
    const files = scan.top_files.filter((f) => {
      if (!f.modified_timestamp) return false;
      const days = (now - f.modified_timestamp * 1000) / 86_400_000;
      return days >= min && days <= max;
    });
    return { label, files, size: files.reduce((s, f) => s + f.size, 0) };
  });
  const total = buckets.reduce((s, b) => s + b.size, 0);
  const stale = buckets[3].size + buckets[4].size;
  const oldest = scan.top_files
    .filter((f) => f.modified_timestamp > 0)
    .sort((a, b) => a.modified_timestamp - b.modified_timestamp)[0];
  const facts: DetectiveFact[] = buckets.map((b) => ({
    label: b.label,
    value: `${b.files.length} ${tr ? 'dosya' : 'files'} · ${formatBytes(b.size)} (${pct(b.size, total)})`,
  }));
  const paragraphs: string[] = [
    ...buckets.filter((b) => b.size > 0).map((b) => `${bar(b.size, total)}  ${b.label} — ${formatBytes(b.size)}`),
    tr
      ? `Bir yıldan eski dosyalar ${formatBytes(stale)} (${pct(stale, total)}); arşiv veya karantina adayı.`
      : `Files older than a year: ${formatBytes(stale)} (${pct(stale, total)}); candidates for archive or quarantine.`,
  ];
  if (oldest) {
    paragraphs.push(tr ? `En eski dosya: ${oldest.name} (${formatBytes(oldest.size)}).` : `Oldest file: ${oldest.name} (${formatBytes(oldest.size)}).`);
  }
  if (tr) paragraphs.push('Not: Dağılım, taramanın öne çıkardığı büyük dosyalara göre hesaplanır.');
  return answer('age', tr ? 'Dosya yaş dağılımı' : 'File age profile', paragraphs, facts,
    [{ label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }, { label: tr ? 'Yaşam döngüsü' : 'Lifecycle', tab: 'lifecycle' }],
    tr ? ['2+ yıl eski dosyalar', 'Bana 10 GB aç', 'Kopyaları göster'] : ['Files older than 2 years', 'Free 10 GB', 'Show duplicates'],
    { intent: 'age' });
}

function devCachesAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  type Hit = { path: string; name: string; size: number };
  const seen = new Set<string>();
  const hits: Hit[] = [];
  const add = (path: string, name: string, size: number) => {
    if (!path || seen.has(path.toLowerCase())) return;
    if (!DEV_PATTERN.test(path)) return;
    seen.add(path.toLowerCase());
    hits.push({ path, name, size });
  };
  for (const c of ctx.cleanup?.candidates ?? []) add(c.path, c.name, c.size);
  for (const f of ctx.scan?.top_folders ?? []) add(f.path, f.name, f.size);
  for (const f of ctx.scan?.top_files ?? []) add(f.path, f.name, f.size);
  hits.sort((a, b) => b.size - a.size);
  const total = hits.reduce((s, h) => s + h.size, 0);

  if (hits.length === 0) {
    return answer('dev_caches', tr ? 'Geliştirici önbelleği bulunamadı' : 'No developer caches found',
      [tr ? 'node_modules, .next, target, pip/npm önbellekleri taramada görünmüyor. Proje klasörünü tarayıp tekrar sorabilirsin.' : 'node_modules, .next, target and pip/npm caches are not in the scan. Scan your project folder and ask again.',
        tr ? 'Bu klasörler proje yeniden kurulunca tekrar oluşur; silmek projeyi bozmaz ama derleme süresini uzatır.' : 'These folders are recreated on the next install; deleting them does not break the project but slows the next build.'],
      [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }, { label: tr ? 'Temizlik' : 'Cleanup', tab: 'cleanup' }],
      tr ? ['Durum özeti ver'] : ['Status summary'], { intent: 'dev_caches' });
  }
  return answer('dev_caches', tr ? `${hits.length} geliştirici önbelleği · ${formatBytes(total)}` : `${hits.length} developer caches · ${formatBytes(total)}`,
    [tr ? 'Bunlar derleme/paket önbellekleri; silmek veri kaybına yol açmaz, sonraki kurulumda yeniden oluşur.' : 'These are build/package caches; removing them loses no data and they are recreated on the next install.',
      ...hits.slice(0, 8).map((h) => `${h.name} — ${formatBytes(h.size)}`)],
    [{ label: tr ? 'Toplam' : 'Total', value: formatBytes(total) }, { label: tr ? 'Klasör' : 'Folders', value: String(hits.length) }],
    [{ label: tr ? 'Temizlik adayları' : 'Cleanup candidates', tab: 'cleanup' }, { label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }, { label: tr ? 'Proje artefaktları' : 'Project artifacts', tab: 'project_artifacts' }],
    tr ? ['Temizlik adayları', 'Bana 5 GB aç'] : ['Cleanup candidates', 'Free 5 GB'], { intent: 'dev_caches' });
}

function systemFilesAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  type Hit = { path: string; name: string; size: number };
  const seen = new Set<string>();
  const hits: Hit[] = [];
  const add = (path: string, name: string, size: number) => {
    if (!path || seen.has(path.toLowerCase())) return;
    if (!SYSTEM_PATTERN.test(path) && !SYSTEM_PATTERN.test(name)) return;
    seen.add(path.toLowerCase());
    hits.push({ path, name, size });
  };
  for (const c of ctx.cleanup?.candidates ?? []) add(c.path, c.name, c.size);
  for (const f of ctx.scan?.top_files ?? []) add(f.path, f.name, f.size);
  hits.sort((a, b) => b.size - a.size);
  const total = hits.reduce((s, h) => s + h.size, 0);
  const facts: DetectiveFact[] = hits.slice(0, 6).map((h) => ({ label: h.name, value: formatBytes(h.size) }));
  return answer('system_files', tr ? 'Windows sistem dosyaları' : 'Windows system files',
    [tr ? 'hiberfil.sys (hazırda bekletme), pagefile.sys (sanal bellek), Windows.old (önceki kurulum) ve Geri Dönüşüm Kutusu büyük yer tutabilir.' : 'hiberfil.sys (hibernation), pagefile.sys (virtual memory), Windows.old (previous install) and the Recycle Bin can take a lot of space.',
      tr ? 'Bunlar elle silinmez: hazırda bekletmeyi kapatmak, sanal belleği taşımak veya Disk Temizliği ile Windows.old kaldırmak gerekir. Bu araç yalnızca raporlar.' : 'Do not delete them by hand: disable hibernation, move the pagefile, or remove Windows.old via Disk Cleanup. This tool only reports.',
      hits.length > 0 ? (tr ? `Taramada bulunanlar toplam ${formatBytes(total)}.` : `Found in the scan: ${formatBytes(total)} total.`) : (tr ? 'Taramada bu dosyalar görünmüyor (genelde kök dizinde ve sistem korumalı).' : 'These files are not in the scan (usually in the drive root and protected).')],
    facts, [{ label: tr ? 'Bakım merkezi' : 'Maintenance', tab: 'maintenance' }, { label: tr ? 'Temizlik' : 'Cleanup', tab: 'cleanup' }],
    tr ? ['Windows bileşen deposu', 'Bana 5 GB aç'] : ['Windows component store', 'Free 5 GB'], { intent: 'system_files' });
}

function reportAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const available: string[] = [];
  if (ctx.scan) available.push(tr ? 'disk ve klasör analizi' : 'disk & folder analysis');
  if (ctx.duplicates) available.push(tr ? 'yinelenen dosyalar' : 'duplicate files');
  if (ctx.cleanup) available.push(tr ? 'temizlik önerileri' : 'cleanup suggestions');
  if (ctx.quarantine.length > 0) available.push(tr ? 'karantina geçmişi' : 'quarantine history');
  return answer('report', tr ? 'Rapor dışa aktarma' : 'Export reports',
    [tr ? 'Raporlar sayfasında CSV, JSON ve PDF dışa aktarma var; PDF, bu uygulamanın kendi yazı tipi motoruyla üretilir.' : 'The Reports page exports CSV, JSON and PDF; the PDF is generated by the app\'s own font engine.',
      available.length > 0
        ? (tr ? `Şu an hazır raporlar: ${available.join(', ')}.` : `Reports ready now: ${available.join(', ')}.`)
        : (tr ? 'Henüz rapor üretecek veri yok; önce tarama veya temizlik analizi yap.' : 'No data to report yet; run a scan or cleanup analysis first.')],
    [], [{ label: tr ? 'Raporlar' : 'Reports', tab: 'reports' }],
    tr ? ['Raporu PDF kaydet', 'Durum özeti ver'] : ['Save the report as PDF', 'Status summary'], { intent: 'report' });
}

function convertAnswer(_ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  return answer('convert', tr ? 'Hızlı Dönüştürücü' : 'Quick converter',
    [tr ? 'Dönüşümler tamamen yerelde yapılır: dosyalar hiçbir sunucuya gönderilmez.' : 'All conversions run locally: files are never uploaded.',
      tr ? '• PDF → Word, Metin, Markdown, HTML' : '• PDF → Word, Text, Markdown, HTML',
      tr ? '• Word → PDF, Metin, Markdown, HTML' : '• Word → PDF, Text, Markdown, HTML',
      tr ? '• Excel ↔ CSV / JSON · CSV/JSON/Excel → Markdown tablosu, PDF' : '• Excel ↔ CSV / JSON · CSV/JSON/Excel → Markdown table, PDF',
      tr ? '• Görsel ↔ görsel (PNG, JPG, WebP, BMP, GIF) ve görsel → PDF' : '• Image ↔ image (PNG, JPG, WebP, BMP, GIF) and image → PDF'],
    [], [{ label: tr ? 'Dönüştürücüyü aç' : 'Open converter', tab: 'converter' }],
    tr ? ['PDF’i Word’e çevir', 'CSV’yi Excel’e çevir', 'Görseli PDF yap'] : ['Convert PDF to Word', 'Convert CSV to Excel', 'Turn an image into PDF'], { intent: 'convert' });
}

function autopilotAnswer(_ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  return answer('autopilot', tr ? 'Otomatik pilot ve haftalık analiz' : 'Auto pilot and weekly analysis',
    [tr ? 'Otomatik pilot varsayılan olarak kapalıdır. Açsan bile yalnızca haftalık analizden sonra düşük riskli adayları karantinaya alır.' : 'Auto pilot is off by default. Even when enabled it only quarantines low-risk candidates after the weekly analysis.',
      tr ? 'Kalıcı silme yoktur: her öğe karantinadan geri yüklenebilir. Ayarlar sayfasından açıp kapatabilirsin.' : 'Nothing is deleted permanently: every item can be restored from quarantine. Toggle it on the Settings page.'],
    [], [{ label: tr ? 'Ayarlar' : 'Settings', tab: 'settings' }],
    tr ? ['Silme güvenli mi?', 'Durum özeti ver'] : ['Is deleting safe?', 'Status summary'], { intent: 'autopilot' });
}

function safetyAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const qBytes = ctx.quarantine.filter((r) => r.status === 'Quarantined').reduce((s, r) => s + r.size, 0);
  return answer('safety', tr ? 'Silme güvenli mi?' : 'Is deleting safe?',
    [tr ? 'Evet — çünkü bu araç dosyaları doğrudan silmez. Temizlik ve kopya işlemleri öğeleri karantinaya taşır.' : 'Yes — because this app does not delete files directly. Cleanup and duplicate actions move items to quarantine.',
      tr ? 'Karantinadaki bir öğeyi tek tıkla geri yükleyebilirsin; kalıcı silme yalnızca sen onayladığında yapılır.' : 'Any quarantined item can be restored in one click; permanent deletion happens only when you confirm it.',
      tr ? 'Elle seçtiğin büyük/eski dosyalarda da önce karantina önerilir: önce dene, sonra kalıcı sil.' : 'For large/old files you pick yourself, quarantine first: try, then delete permanently.'],
    qBytes > 0 ? [{ label: tr ? 'Karantinada' : 'In quarantine', value: formatBytes(qBytes) }] : [],
    [{ label: tr ? 'Karantina' : 'Quarantine', tab: 'quarantine' }, { label: tr ? 'Temizlik' : 'Cleanup', tab: 'cleanup' }],
    tr ? ['Karantina', 'Bana 10 GB aç'] : ['Quarantine', 'Free 10 GB'], { intent: 'safety' });
}

function similarMediaAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const img = ctx.scan?.category_stats.find((s) => s.category === 'Image');
  return answer('similar', tr ? 'Benzer fotoğraf ve görseller' : 'Similar photos and images',
    [tr ? 'Medya analizi sayfası benzer görselleri gruplar; her grupta en iyisi korunur, diğerleri seçilebilir.' : 'The Media Analysis page groups visually similar images; the best one in each group is kept and the rest can be selected.',
      img ? (tr ? `Taramada ${img.count} görsel, toplam ${formatBytes(img.total_size)}.` : `${img.count} images in the scan, ${formatBytes(img.total_size)} total.`) : (tr ? 'Görsel grubu görmek için bir tarama yap.' : 'Run a scan to see image groups.')],
    img ? [{ label: tr ? 'Görseller' : 'Images', value: `${img.count} · ${formatBytes(img.total_size)}` }] : [],
    [{ label: tr ? 'Medya analizi' : 'Media analysis', tab: 'media_analysis' }, { label: tr ? 'Kopyalar' : 'Duplicates', tab: 'duplicates' }],
    tr ? ['Kopyaları göster', 'Bana 5 GB aç'] : ['Show duplicates', 'Free 5 GB'], { intent: 'similar' });
}

/** Low intent confidence: shows what we understood and the closest topics. */
function unclearAnswer(ctx: DetectiveContext, lang: DetectiveLang, ranked: Array<[string, number]>): DetectiveAnswer {
  const tr = lang === 'tr';
  const chips = ranked
    .filter(([id, score]) => score > 0 && INTENT_CHIPS[id])
    .slice(0, 3)
    .map(([id]) => INTENT_CHIPS[id][tr ? 0 : 1]);
  const fallback = tr
    ? ['Durum özeti ver', 'Bana 10 GB aç', 'Kopyaları göster']
    : ['Status summary', 'Free 10 GB', 'Show duplicates'];
  const facts: DetectiveFact[] = ctx.scan
    ? [{ label: tr ? 'Son tarama' : 'Last scan', value: formatBytes(ctx.scan.total_bytes) }, { label: tr ? 'Dosya' : 'Files', value: String(ctx.scan.total_files) }]
    : [];
  return answer('unclear', tr ? 'Bunu tam çözemedim' : 'I could not fully parse that',
    [tr ? 'Soruyu biraz farklı kurmayı deneyebilirsin; örneğin bir tür (video, belge), bir süre (2022, son 6 ay) veya bir hedef (10 GB) belirt.' : 'Try phrasing it a little differently; mention a type (video, document), a period (2022, last 6 months) or a target (10 GB).',
      chips.length > 0 ? (tr ? `En yakın konular: ${chips.join(' · ')}` : `Closest topics: ${chips.join(' · ')}`) : (tr ? 'Örnek sorularla başlayabilirsin.' : 'You can start from the example questions.')],
    facts, [{ label: tr ? 'Yardım' : 'Help', tab: 'scan' }], chips.length > 0 ? chips : fallback, { intent: 'unclear' });
}

function categoryAnswer(category: FileCategory, ctx: DetectiveContext, lang: DetectiveLang, count?: number, opts?: { threshold?: number | null; pathHint?: string | null; drive?: string | null }): DetectiveAnswer {
  const tr = lang === 'tr';
  const n = count && count > 0 ? count : 6;
  if (!ctx.scan) return answer('category', tr ? 'Önce bir tarama yapalım' : 'Run a scan first', [tr ? 'Dosya türü dağılımı için tarama gerekiyor.' : 'A scan is needed for file type breakdown.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], [], { intent: 'category', category });
  const stat = ctx.scan.category_stats.find((s) => s.category === category);
  const label = catLabel(category, tr);
  if (!stat || stat.total_size === 0) return answer('category', tr ? `${label} tarama özetinde görünmüyor` : `${label} not found in scan summary`, [tr ? 'Daha geniş bir klasör taramak sonucu netleştirir.' : 'Scan a wider folder to be sure.'], [], [{ label: tr ? 'Medya analizi' : 'Media analysis', tab: 'media_analysis' }], [], { intent: 'category', category });
  let files = ctx.scan.top_files.filter((f) => f.category === category);
  if (opts?.threshold) files = files.filter((f) => f.size >= opts.threshold!);
  if (opts?.pathHint) files = byPathHint(files, opts.pathHint);
  if (opts?.drive) files = files.filter((f) => f.path.toLowerCase().startsWith(opts.drive!.toLowerCase()));
  files = files.slice().sort((a, b) => b.size - a.size).slice(0, n);
  const share = pct(stat.total_size, ctx.scan.total_bytes);
  const parts: string[] = [];
  if (opts?.threshold) parts.push(tr ? `>${formatBytes(opts.threshold)}` : `>${formatBytes(opts.threshold)}`);
  if (opts?.pathHint) parts.push(opts.pathHint);
  if (opts?.drive) parts.push(opts.drive);
  const suffix = parts.length ? ` (${parts.join(', ')})` : '';
  return answer('category', tr ? `${label}${suffix}: ${formatBytes(stat.total_size)} toplam (${share})` : `${label}${suffix}: ${formatBytes(stat.total_size)} total (${share})`,
    [tr ? 'En büyükleri:' : 'Largest:', ...files.map((f) => `${f.name} — ${formatBytes(f.size)}`)],
    [{ label: tr ? 'Toplam' : 'Total', value: formatBytes(stat.total_size) }, { label: tr ? 'Dosya' : 'Files', value: String(stat.count) }, { label: tr ? 'Pay' : 'Share', value: share }, ...(files.length ? [{ label: tr ? 'Listelenen' : 'Listed', value: `${files.length} (${formatBytes(files.reduce((s, f) => s + f.size, 0))})` }] : [])],
    [{ label: tr ? 'Medya analizi' : 'Media analysis', tab: 'media_analysis' }, { label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }],
    tr ? [`Eski ${label.toLowerCase()} dosyaları`, 'Bana 5 GB aç', '1 GB üzeri olanlar'] : [`Old ${label.toLowerCase()} files`, 'Free 5 GB', 'Over 1 GB'], { intent: 'category', category, threshold: opts?.threshold ?? undefined, pathHint: opts?.pathHint ?? undefined, drive: opts?.drive ?? undefined });
}

function extensionAnswer(ext: string, ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  if (!ctx.scan) return answer('extension', tr ? 'Önce bir tarama yapalım' : 'Run a scan first', [tr ? `.${ext} dosyaları için tarama gerekiyor.` : `A scan is needed for .${ext} files.`], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], [], { intent: 'extension', ext });
  const stat = ctx.scan.extension_stats.find((s) => s.extension.toLowerCase() === ext);
  const files = ctx.scan.top_files.filter((f) => f.extension.toLowerCase() === ext).slice(0, 8);
  if (!stat && files.length === 0) return answer('extension', tr ? `.${ext} tarama özetinde yok` : `.${ext} not in scan summary`, [tr ? 'Bu uzantıda dosya olmayabilir veya tarama kapsamıyor.' : 'No such files or scan did not cover this folder.'], [], [{ label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }], [], { intent: 'extension', ext });
  return answer('extension', tr ? `.${ext}: ${stat ? `${formatBytes(stat.total_size)} (${stat.count} dosya)` : `${files.length} dosya`}` : `.${ext}: ${stat ? `${formatBytes(stat.total_size)} (${stat.count} files)` : `${files.length} files`}`,
    files.length ? [tr ? 'En büyükleri:' : 'Largest:', ...files.map((f) => `${f.name} — ${formatBytes(f.size)}`)] : [],
    stat ? [{ label: tr ? 'Toplam' : 'Total', value: formatBytes(stat.total_size) }, { label: tr ? 'Dosya' : 'Files', value: String(stat.count) }] : [],
    [{ label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }],
    tr ? ['Bana 5 GB aç'] : ['Free 5 GB'], { intent: 'extension', ext });
}

function largeThresholdAnswer(threshold: number, ctx: DetectiveContext, lang: DetectiveLang, category?: FileCategory | null, opts?: { pathHint?: string | null; drive?: string | null }): DetectiveAnswer {
  const tr = lang === 'tr';
  if (!ctx.scan) return answer('large_threshold', tr ? 'Önce bir tarama yapalım' : 'Run a scan first', [tr ? 'Büyük dosyalar için tarama gerekiyor.' : 'A scan is needed.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], [], { intent: 'large_threshold' });
  let files = ctx.scan.top_files.filter((f) => f.size >= threshold);
  if (category) files = files.filter((f) => f.category === category);
  if (opts?.pathHint) files = byPathHint(files, opts.pathHint);
  if (opts?.drive) files = files.filter((f) => f.path.toLowerCase().startsWith(opts.drive!.toLowerCase()));
  files = files.slice(0, 10);
  const total = files.reduce((s, f) => s + f.size, 0);
  const cname = category ? ` ${catLabel(category, tr).toLowerCase()}` : '';
  return answer('large_threshold', tr ? `${formatBytes(threshold)} üzeri${cname}: ${files.length} dosya` : `${files.length}${cname} files over ${formatBytes(threshold)}`,
    [tr ? `Toplam ${formatBytes(total)}.` : `Total ${formatBytes(total)}.`, ...files.map((f) => `${f.name} — ${formatBytes(f.size)}`)],
    [{ label: tr ? 'Toplam' : 'Total', value: formatBytes(total) }, { label: tr ? 'Dosya' : 'Files', value: String(files.length) }],
    [{ label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }],
    tr ? ['Bana 10 GB aç', 'En eskileri göster'] : ['Free 10 GB', 'Show oldest'], { intent: 'large_threshold', category: category ?? undefined, threshold, pathHint: opts?.pathHint ?? undefined, drive: opts?.drive ?? undefined });
}

function pathHintAnswer(hint: string, _rawQuery: string, ctx: DetectiveContext, lang: DetectiveLang, count?: number, opts?: { category?: FileCategory | null; threshold?: number | null; ext?: string | null }): DetectiveAnswer {
  const tr = lang === 'tr';
  const n = count && count > 0 ? count : 8;
  const labels: Record<string, [string, string]> = { downloads: ['İndirilenler', 'Downloads'], desktop: ['Masaüstü', 'Desktop'], documents: ['Belgeler', 'Documents'], pictures: ['Resimler', 'Pictures'], videos: ['Videolar', 'Videos'], music: ['Müzik', 'Music'] };
  const label = tr ? labels[hint]?.[0] ?? hint : labels[hint]?.[1] ?? hint;
  if (!ctx.scan) return answer('path', tr ? 'Önce bir tarama yapalım' : 'Run a scan first', [tr ? `${label} içeriğini görmek için tarama gerekiyor.` : `A scan is needed to see ${label}.`], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], [], { intent: 'path', pathHint: hint });
  let hits = byPathHint(ctx.scan.top_files, hint);
  if (opts?.category) hits = hits.filter((f) => f.category === opts.category);
  if (opts?.threshold) hits = hits.filter((f) => f.size >= opts.threshold!);
  if (opts?.ext) hits = hits.filter((f) => f.extension.toLowerCase() === opts.ext!.toLowerCase());
  hits = hits.slice(0, n);
  const folderHits = ctx.scan.top_folders.filter((f) => norm(f.path).includes(hint.toLowerCase())).slice(0, n);
  if (hits.length === 0 && folderHits.length === 0) return answer('path', tr ? `${label} tarama özetinde görünmüyor` : `${label} not found in scan summary`, [tr ? 'Bu klasörü içeren bir tarama yapmayı dene.' : 'Try scanning a folder that includes this location.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], [], { intent: 'path', pathHint: hint });
  const paragraphs = [...folderHits.map((f) => `📁 ${f.name} — ${formatBytes(f.size)}`), ...hits.map((f) => `${f.name} — ${formatBytes(f.size)}`)];
  const total = folderHits.reduce((s, f) => s + f.size, 0) + hits.reduce((s, f) => s + f.size, 0);
  return answer('path', tr ? `${label}: bulunan öğeler` : `${label}: found items`, paragraphs,
    [{ label: tr ? 'Toplam (görünen)' : 'Total (shown)', value: formatBytes(total) }],
    [{ label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }, { label: tr ? 'Depolama haritası' : 'Storage map', tab: 'storage_map' }],
    tr ? ['Bana 5 GB aç', 'Eski dosyalar', '1 GB üzeri olanlar'] : ['Free 5 GB', 'Old files', 'Over 1 GB'], { intent: 'path', pathHint: hint, category: opts?.category ?? undefined, threshold: opts?.threshold ?? undefined, ext: opts?.ext ?? undefined });
}

function drivesAnswer(ctx: DetectiveContext, lang: DetectiveLang, drive?: string): DetectiveAnswer {
  const tr = lang === 'tr';
  let list = ctx.drives;
  if (drive) list = list.filter((d) => d.mount_point.toLowerCase().startsWith(drive.toLowerCase()));
  if (list.length === 0) return answer('drives', tr ? 'Sürücü bilgisi yok' : 'No drive info', [drive ? (tr ? `${drive} sürücüsü bulunamadı.` : `Drive ${drive} not found.`) : (tr ? 'Uygulamayı yeniden açmayı dene.' : 'Try restarting the app.')], [], [], [], { intent: 'drives', drive });
  const facts = list.map((d) => ({ label: `${d.mount_point} (${d.file_system || '?'})`, value: `${formatBytes(d.available_bytes)} ${tr ? 'boş' : 'free'} / ${formatBytes(d.total_bytes)} — ${bar(d.used_bytes, d.total_bytes)}` }));
  const tight = list.filter((d) => d.total_bytes > 0 && d.available_bytes / d.total_bytes < 0.15);
  const paras = tight.length > 0 ? [tr ? `⚠ ${tight.map((d) => d.mount_point).join(', ')} sürücüsünde boş alan azalıyor (${tight.map((d) => formatBytes(d.available_bytes) + ' boş').join(', ')}).` : `⚠ Low space on ${tight.map((d) => d.mount_point).join(', ')}.`] : [];
  if (drive && list.length === 1) {
    const d = list[0];
    paras.push(tr ? `${drive} kullanımı: ${formatBytes(d.used_bytes)} dolu, ${formatBytes(d.available_bytes)} boş.` : `${drive} usage: ${formatBytes(d.used_bytes)} used, ${formatBytes(d.available_bytes)} free.`);
  }
  return answer('drives', drive ? (tr ? `${drive} disk durumu` : `${drive} drive status`) : (tr ? 'Disk durumu' : 'Drive status'),
    paras, facts, [{ label: tr ? 'Depolama planlayıcı' : 'Storage planner', tab: 'storage_planner' }, ...(tight.length ? [{ label: tr ? 'Bana yer aç' : 'Free space', tab: 'cleanup' }] : [])],
    tr ? ['Bana 10 GB aç', 'Disk ne zaman dolacak?'] : ['Free 10 GB', 'When will disk fill up?'], { intent: 'drives', drive });
}

function searchAnswer(token: string, ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  if (!ctx.scan) return answer('search', tr ? 'Önce bir tarama yapalım' : 'Run a scan first', [tr ? 'Dosya aramak için tarama gerekiyor.' : 'A scan is needed to search files.'], [], [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], [], { intent: 'search', token });
  const needle = token.toLowerCase();
  const hits = ctx.scan.top_files.filter((f) => f.name.toLowerCase().includes(needle) || norm(f.path).includes(needle)).slice(0, 10);
  if (hits.length === 0) return answer('search', tr ? `"${token}" için eşleşme yok (tarama özetinde)` : `No match for "${token}" (in scan summary)`, [tr ? 'Tarama yalnızca en büyük dosyaları özetler; küçük dosyalar listede olmayabilir.' : 'Scan summarizes largest files; smaller files may be missing.'], [], [{ label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }], tr ? ['En çok yer yiyen nedir?', 'Durum özeti'] : ['What takes most space?', 'Status summary'], { intent: 'search', token });
  return answer('search', tr ? `"${token}" için ${hits.length} eşleşme` : `${hits.length} matches for "${token}"`,
    hits.map((f) => `${f.name} — ${formatBytes(f.size)} — ${f.path}`),
    [{ label: tr ? 'Toplam' : 'Total', value: formatBytes(hits.reduce((s, f) => s + f.size, 0)) }],
    [{ label: tr ? 'Büyük dosyalar' : 'Large files', tab: 'large_files' }],
    tr ? ['Bana 5 GB aç', 'Eski dosyaları göster'] : ['Free 5 GB', 'Show old files'], { intent: 'search', token });
}

function overviewAnswer(ctx: DetectiveContext, lang: DetectiveLang): DetectiveAnswer {
  const tr = lang === 'tr';
  const facts: DetectiveFact[] = [];
  if (ctx.scan) facts.push({ label: tr ? 'Son tarama' : 'Last scan', value: `${formatBytes(ctx.scan.total_bytes)} / ${ctx.scan.total_files} ${tr ? 'dosya' : 'files'}` });
  const rec = totalRecoverable(ctx);
  if (rec > 0) facts.push({ label: tr ? 'Tahmini geri kazanılabilir' : 'Estimated recoverable', value: formatBytes(rec) });
  if (ctx.cleanup && ctx.cleanup.estimated_reclaimable_bytes > 0) facts.push({ label: tr ? 'Temizlenebilir' : 'Cleanable', value: formatBytes(ctx.cleanup.estimated_reclaimable_bytes) });
  if (ctx.duplicates && ctx.duplicates.total_wasted_bytes > 0) facts.push({ label: tr ? 'Kopya israfı' : 'Duplicate waste', value: formatBytes(ctx.duplicates.total_wasted_bytes) });
  const activeQ = ctx.quarantine.filter((r) => r.status === 'Quarantined');
  if (activeQ.length > 0) facts.push({ label: tr ? 'Karantina' : 'Quarantine', value: `${activeQ.length} (${formatBytes(activeQ.reduce((s, r) => s + r.size, 0))})` });
  const sugg = tr ? ['Durum özeti ver', 'Bana 10 GB aç', 'Videolarım ne kadar?', 'Disk ne zaman dolacak?'] : ['Status summary', 'Free 10 GB', 'How big are my videos?', 'When will disk fill up?'];
  const lead = !ctx.scan
    ? (tr ? 'Henüz tarama verisi yok. Kesin sonuç için önce bir klasör/disk taraması yap.' : 'No scan data yet. Run a scan for concrete results.')
    : rec > 0
      ? (tr ? `Mevcut verilere göre tahmini ${formatBytes(rec)} alan geri kazanılabilir. Daha net adım için "durum özeti ver" veya "bana 10 GB aç" yaz.` : `Based on current data, about ${formatBytes(rec)} can be recovered. Ask for "status summary" or "free 10 GB" for concrete steps.`)
      : (tr ? 'Mevcut verilere göre belirgin geri kazanım adayı yok. Daha fazla bulgu için daha geniş bir alan tara.' : 'No obvious recoverable space in current data. Scan a wider area for more findings.');
  return answer('overview', tr ? 'Soruyu tam anlayamadım' : 'I did not fully understand',
    [lead, tr ? 'Örnek sorular: "bana 10 GB aç", "disk ne zaman dolacak?", "2022\'den beri açmadığım videolar", "videolarım ne kadar?", ".mp4 dosyaları", "indirilenler", "100 MB üzeri dosyalar", "kopyalar".' : 'Examples: "free 10 GB", "when will disk fill up?", "videos unused since 2022", "how big are my videos?", ".mp4 files", "downloads", "files over 100 MB", "duplicates".'],
    facts, ctx.scan ? [{ label: tr ? 'Tarama sonuçları' : 'Scan results', tab: 'scan' }, { label: tr ? 'Temizlik' : 'Cleanup', tab: 'cleanup' }] : [{ label: tr ? 'Tarama yap' : 'Run a scan', tab: 'scan' }], sugg, { intent: 'overview' });
}
