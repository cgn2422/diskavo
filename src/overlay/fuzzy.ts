// Komut Paleti bulanık eşleşme: Türkçe duyarsız, çok jetonlu, kısaltma ("gc" → Google Chrome) ve alt dizi destekli.

/** Karakter karakter (uzunluk korunarak) küçük harfe + ASCII'ye indirger: "Özgeçmiş" → "ozgecmis". */
export function fold(s: string): string {
  let out = '';
  for (const c of s) {
    switch (c) {
      case 'İ': case 'I': case 'ı': case 'i': out += 'i'; break;
      case 'Ş': case 'ş': out += 's'; break;
      case 'Ğ': case 'ğ': out += 'g'; break;
      case 'Ü': case 'ü': out += 'u'; break;
      case 'Ö': case 'ö': out += 'o'; break;
      case 'Ç': case 'ç': out += 'c'; break;
      default: {
        const l = c.toLowerCase();
        out += l.length === c.length ? l : c; // uzunluğu değiştiren dönüşümlerden kaçın (indeksler hizalı kalsın)
      }
    }
  }
  return out;
}

export interface Match {
  score: number;
  /** Eşleşen karakter aralıkları [başlangıç, bitiş) — özgün metindeki indeksler */
  ranges: Array<[number, number]>;
}

const isWordChar = (c: string | undefined) => !!c && /[a-z0-9]/.test(c);

function mergeRanges(idx: number[]): Array<[number, number]> {
  const sorted = Array.from(new Set(idx)).sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && last[1] === i) last[1] = i + 1;
    else out.push([i, i + 1]);
  }
  return out;
}

/** Tek jetonun metne en iyi eşleşmesi; yoksa null. */
function matchToken(token: string, hay: string): { score: number; idx: number[] } | null {
  // 1) alt dizgi (sözcük başı tercih edilir)
  let best: { score: number; idx: number[] } | null = null;
  let from = 0;
  for (;;) {
    const p = hay.indexOf(token, from);
    if (p < 0) break;
    const wordStart = p === 0 || !isWordChar(hay[p - 1]);
    let score = wordStart ? 100 : 55;
    if (hay === token) score = 140;
    else if (p === 0) score += 20;
    if (!best || score > best.score) best = { score, idx: Array.from({ length: token.length }, (_, k) => p + k) };
    from = p + 1;
  }
  if (best) return best;
  if (token.length < 2) return null;
  // 2) kısaltma: sözcük baş harfleri ("gc" → Google Chrome)
  const initials: number[] = [];
  for (let i = 0; i < hay.length; i++) if (isWordChar(hay[i]) && (i === 0 || !isWordChar(hay[i - 1]))) initials.push(i);
  const initStr = initials.map((i) => hay[i]).join('');
  const ip = initStr.indexOf(token);
  if (ip >= 0 && token.length >= 2) return { score: 80, idx: initials.slice(ip, ip + token.length) };
  // 3) alt dizi (sırayla, boşluklu) — jeton ≥3 karakter ve metin makul uzunlukta
  if (token.length >= 3) {
    const idx: number[] = [];
    let h = 0;
    let gaps = 0;
    let lastPos = -2;
    for (const ch of token) {
      const p = hay.indexOf(ch, h);
      if (p < 0) return null;
      if (lastPos >= 0 && p !== lastPos + 1) gaps++;
      idx.push(p);
      lastPos = p;
      h = p + 1;
    }
    if (gaps > 3) return null;
    return { score: Math.max(8, 38 - gaps * 8), idx };
  }
  return null;
}

/**
 * Sorguyu metne karşı puanlar. Tüm jetonlar eşleşmeli. Kısa metinler ve ad başı eşleşmeleri ödüllendirilir.
 * `null` = eşleşmedi.
 */
export function matchText(query: string, text: string): Match | null {
  const tokens = fold(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  const hay = fold(text);
  let score = 0;
  const all: number[] = [];
  for (const tk of tokens) {
    const m = matchToken(tk, hay);
    if (!m) return null;
    score += m.score;
    all.push(...m.idx);
  }
  score += 30 / (1 + hay.length / 18); // kısa adlar öne
  if (all.length && Math.min(...all) === 0) score += 12;
  return { score, ranges: mergeRanges(all) };
}

/** Metni eşleşen aralıklara göre [parça, vurgulu mu] dizisine böler (arayüzde <mark> için). */
export function highlight(text: string, ranges: Array<[number, number]>): Array<[string, boolean]> {
  if (!ranges.length) return [[text, false]];
  const out: Array<[string, boolean]> = [];
  let pos = 0;
  for (const [a, b] of ranges) {
    if (a > pos) out.push([text.slice(pos, a), false]);
    out.push([text.slice(a, b), true]);
    pos = b;
  }
  if (pos < text.length) out.push([text.slice(pos), false]);
  return out;
}

// ------------------------------------------------------------ kullanım sıklığı (frecency)

const KEY = 'dc.palette.usage.v1';
interface Usage { n: number; last: number }

function loadUsage(): Record<string, Usage> {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; }
}

export function recordUse(id: string): void {
  try {
    const u = loadUsage();
    const cur = u[id] ?? { n: 0, last: 0 };
    u[id] = { n: cur.n + 1, last: Date.now() };
    // Sınırlı büyüme: en çok 300 kayıt tut (en eski kullanılanları at)
    const keys = Object.keys(u);
    if (keys.length > 300) {
      keys.sort((a, b) => u[a].last - u[b].last).slice(0, keys.length - 300).forEach((k) => delete u[k]);
    }
    localStorage.setItem(KEY, JSON.stringify(u));
  } catch { /* depolama kapalı olabilir */ }
}

/** Sık ve yakın zamanda kullanılan öğelere puan ekler (en çok ≈ +45). */
export function frecencyBoost(id: string, now = Date.now()): number {
  const u = loadUsage()[id];
  if (!u) return 0;
  const ageDays = (now - u.last) / 86_400_000;
  return Math.min(45, Math.log2(1 + u.n) * 14) * (1 / (1 + ageDays / 10));
}

export function recentIds(limit: number): string[] {
  const u = loadUsage();
  return Object.keys(u).sort((a, b) => frecencyBoost(b) - frecencyBoost(a)).slice(0, limit);
}
