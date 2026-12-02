/**
 * Depolama Dedektifi yazım düzeltici (tamamen yerel, sözlük tabanlı).
 *
 * Sorudaki bilinmeyen kelimeleri, dedektifin tanıdığı kelime dağarcığındaki en yakın kelimeye çevirir:
 *  - Damerau/OSA uzaklığı: eksik, fazla, yanlış harf ve yer değiştirmiş harfler ("kopyalr", "dosyalra", "karatina").
 *  - Klavye yakınlığı: Türkçe Q düzeninde yan yana tuşların karışması ucuzdur ("dosyz" → "dosya").
 *  - Ünsüz iskeleti: sesli harfleri atan kısa yazım ("kpya", "byk dsylr").
 *  - Birleşik yazım: "buyukdosyalar" → "buyuk dosyalar".
 *  - Çekim ekleri korunur: "dosyalarımı" gibi geçerli ekli biçimler düzeltilmeye çalışılmaz.
 * Sayı/uzantı içeren ("tez.pdf", "10gb") ve çok kısa kelimelere dokunulmaz.
 */

export interface SpellChange { from: string; to: string }
export interface SpellResult {
  /** Düzeltilmiş (katlanmış) soru metni */
  text: string;
  changes: SpellChange[];
  /** Tanınmayan ve düzeltilemeyen kelimeler */
  unknown: string[];
}

// Türkçe Q klavye düzeni (ASCII'ye katlanmış): satır, sütun
const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const POS: Record<string, [number, number]> = {};
ROWS.forEach((row, r) => [...row].forEach((ch, c) => { POS[ch] = [r, c + r * 0.4]; }));
// Katlanan Türkçe harfler kendi ASCII karşılığının yanındaki tuşlarda durur
const KEY_NEIGHBOR_EXTRA: Record<string, string> = { i: 'ı', g: 'ğ', u: 'ü', s: 'ş', o: 'ö', c: 'ç' };
void KEY_NEIGHBOR_EXTRA;

const adjacent = (a: string, b: string) => {
  const pa = POS[a], pb = POS[b];
  if (!pa || !pb) return false;
  return Math.abs(pa[0] - pb[0]) <= 1 && Math.abs(pa[1] - pb[1]) <= 1.2;
};

/** Ağırlıklı OSA (Damerau) uzaklığı: ekleme/silme 1, yan tuş değişimi 0.6, diğer değişim 1, bitişik harf yer değiştirme 0.8. */
export function weightedDistance(a: string, b: string, max = 3): number {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > max) return max + 1;
  let prev2: number[] = [];
  let prev: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const same = a[i - 1] === b[j - 1];
      const sub = same ? 0 : adjacent(a[i - 1], b[j - 1]) ? 0.6 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + sub);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 0.8);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[n];
}

const VOWELS = /[aeiou]/g;
const skeleton = (w: string) => w.replace(VOWELS, '');
const vowelRatio = (w: string) => ((w.match(VOWELS) || []).length) / w.length;

// Türkçe/İngilizce çekim ekleri: "dosya" + "larimi" geçerli bir biçimdir, hata değildir
const SUFFIX = /^(d[ae]ki|t[ae]ki|[aeiu]r([iu]m|[iu]z|s[iu]n)?|[iu]yor(um|uz|sun)?|[ae]c[ae]k|l[ae]r|l[ae]r[iu]|l[ae]r[iu]n|l[ae]r[iu]n[iu]|l[ae]rd[ae]n|l[ae]rd[ae]|l[ae]ri|d[ae]n|t[ae]n|d[ae]|t[ae]|[iuae]|[iu]n|n[iu]n|s[iu]|y[iu]|y[ae]|[iu]m|[iu]m[iu]|m[iu]z|[iu]z|s|es|ed|ing|er|ers)+$/;

const STEM_SUFFIXES = ['dakiler', 'lerdeki', 'lardaki', 'larimi', 'lerimi', 'daki', 'deki', 'taki', 'teki', 'lari', 'leri', 'lar', 'ler', 'dan', 'den', 'tan', 'ten', 'yi', 'da', 'de', 'ta', 'te', 'i', 'u', 'a', 'e'];

export interface Speller {
  correct(foldedQuery: string): SpellResult;
  isKnown(token: string): boolean;
  /** Sözlükte birebir var mı (çekimsiz) */
  hasExact(token: string): boolean;
}

/** "dosya" + "larimi" gibi, bir kelimenin üstüne gelebilecek geçerli çekim/çoğul eki mi? */
export function isInflection(rest: string): boolean {
  return inflection(rest);
}
const inflection = (rest: string): boolean => rest.length === 0 || rest.length <= 1 || SUFFIX.test(rest);

export function buildSpeller(words: Iterable<string>, aliases: Record<string, string> = {}): Speller {
  const weight = new Map<string, number>();
  for (const w of words) {
    if (w.length < 3 || !/^[a-z]+$/.test(w)) continue;
    weight.set(w, (weight.get(w) ?? 0) + 1);
  }
  const vocab = [...weight.keys()];
  const targets = vocab.filter((w) => w.length >= 4);
  const bySkeleton = new Map<string, string[]>();
  for (const w of targets) {
    const k = skeleton(w);
    if (k.length < 3) continue;
    const list = bySkeleton.get(k);
    if (list) list.push(w); else bySkeleton.set(k, [w]);
  }
  const better = (a: string, b: string) => (weight.get(a)! - weight.get(b)!) || (b.length - a.length);

  const isKnown = (t: string): boolean => {
    if (weight.has(t)) return true;
    for (const w of vocab) {
      if (w.length >= 3 && t.length > w.length && t.startsWith(w) && SUFFIX.test(t.slice(w.length))) return true;
    }
    return false;
  };

  const candidate = (t: string): string | null => {
    const maxD = t.length <= 4 ? 1.0 : t.length <= 6 ? 1.0 : t.length <= 8 ? 1.7 : 2.2;
    let best: string | null = null;
    let bestD = Infinity;
    for (const w of targets) {
      if (Math.abs(w.length - t.length) > 2 && !(t.length > w.length)) continue;
      let d = weightedDistance(t, w, maxD);
      // Ekli yazım ("kopyalrimi", "karantnadaki"): kelimenin başı sözlük kelimesine yakınsa küçük bir ceza ile kabul et
      if (t.length > w.length + 1) {
        for (let len = w.length - 1; len <= w.length + 1; len++) {
          // Kelimenin yalnızca küçük bir başı eşleşmesin; kalan kısım da geçerli bir çekim eki olsun ("photo"+"shop" değil)
          if (len < 4 || len >= t.length || len < t.length * 0.5 || !isInflection(t.slice(len))) continue;
          d = Math.min(d, weightedDistance(t.slice(0, len), w, maxD) + 0.35);
        }
      }
      if (d > maxD) continue;
      if (d < bestD - 1e-9 || (Math.abs(d - bestD) < 1e-9 && best && better(w, best) > 0)) { best = w; bestD = d; }
    }
    return best;
  };

  const segment = (t: string): [string, string] | null => {
    if (t.length < 8) return null;
    for (let i = 3; i <= t.length - 3; i++) {
      const l = t.slice(0, i), r = t.slice(i);
      if (isKnown(l) && isKnown(r) && (weight.has(l) || weight.has(r))) return [l, r];
    }
    return null;
  };

  const fixToken = (t: string): string | null => {
    const alias = aliases[t];
    if (alias) return alias;
    if (t.length === 3 && vowelRatio(t) === 0) {
      // "byk", "dsy": sesli harfsiz üç harf yalnızca tek bir sözlük kelimesinin iskeletiyse düzeltilir
      const only = bySkeleton.get(t);
      return only && only.length === 1 ? only[0] : null;
    }
    if (t.length < 4 || /\d|\./.test(t) || isKnown(t)) return null;
    // Soru eki bitişik yazılmış: "guvenlimi" → "guvenli mi", "edermisin" → "eder misin"
    const q = /^(.{4,}?)(mi|mu|misin|musun|miyim|miyiz)$/.exec(t);
    if (q && (weight.has(q[1]) || isKnown(q[1]))) return `${q[1]} ${q[2]}`;
    const seg = segment(t);
    if (seg) return `${seg[0]} ${seg[1]}`;
    // Sesli harfleri atılmış yazım: önce iskelet eşleşmesi
    if (vowelRatio(t) <= 0.34) {
      const k = skeleton(t);
      if (k.length >= 3) {
        const exact = bySkeleton.get(k);
        if (exact && exact.length) return [...exact].sort((a, b) => -better(a, b))[0];
      }
    }
    const c = candidate(t);
    if (c) return c;
    // Çekim eki + yazım hatası ("tsekkurler", "dosylarimi"): eki atıp gövdeyi düzeltmeyi dene
    for (const suf of STEM_SUFFIXES) {
      if (t.length - suf.length < 4 || !t.endsWith(suf)) continue;
      const stem = t.slice(0, -suf.length);
      if (isKnown(stem)) return null;
      const sc = candidate(stem);
      if (sc) return sc;
      if (vowelRatio(stem) <= 0.34) {
        const ex = bySkeleton.get(skeleton(stem));
        if (ex && ex.length) return [...ex].sort((a, b) => -better(a, b))[0];
      }
    }
    if (vowelRatio(t) <= 0.4) {
      const k = skeleton(t);
      if (k.length >= 4) {
        for (const [sk, list] of bySkeleton) if (Math.abs(sk.length - k.length) <= 1 && weightedDistance(k, sk, 1) <= 1) return [...list].sort((a, b) => -better(a, b))[0];
      }
    }
    return null;
  };

  return {
    isKnown,
    hasExact: (t: string) => weight.has(t),
    correct(q: string): SpellResult {
      const changes: SpellChange[] = [];
      const unknown: string[] = [];
      const text = q.replace(/[a-z0-9._]+/g, (tok) => {
        const fixed = fixToken(tok);
        if (fixed && fixed !== tok) { changes.push({ from: tok, to: fixed }); return fixed; }
        if (tok.length >= 5 && !/\d|\./.test(tok) && !isKnown(tok) && !unknown.includes(tok)) unknown.push(tok);
        return tok;
      });
      return { text, changes, unknown };
    },
  };
}
