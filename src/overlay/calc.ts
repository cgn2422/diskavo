// Komut Paleti hesap makinesi: güvenli özyinelemeli ayrıştırıcı (eval yok), birim ve tarih dönüşümleri.
// Türkçe ondalık virgülü ("1,5"), binlik ayırıcıları ("1.000,50"), yüzde ("%20", "500 + 10%", "20% of 500")
// ve "5 gb to mb", "bugün + 30 gün" gibi ifadeleri destekler.

export type CalcKind = 'math' | 'unit' | 'date';
export interface CalcResult {
  kind: CalcKind;
  /** Kullanıcıya gösterilen sonuç */
  display: string;
  /** Panoya kopyalanacak sade metin (ondalık noktası, binlik ayırıcısız) */
  copy: string;
}

// ------------------------------------------------------------ sayı biçimleme

function trimNumber(n: number, maxFrac = 10): string {
  if (!Number.isFinite(n)) return String(n);
  const abs = Math.abs(n);
  if (abs !== 0 && (abs >= 1e15 || abs < 1e-9)) return n.toExponential(6).replace(/\.?0+e/, 'e');
  let s = n.toFixed(maxFrac);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

function displayNumber(n: number, locale: string): string {
  if (!Number.isFinite(n)) return String(n);
  const abs = Math.abs(n);
  if (abs !== 0 && (abs >= 1e15 || abs < 1e-9)) return n.toExponential(4);
  const frac = abs >= 1000 ? 4 : abs >= 1 ? 6 : 8;
  return new Intl.NumberFormat(locale, { maximumFractionDigits: frac }).format(n);
}

// ------------------------------------------------------------ ön işleme

/** "1.234,5" → "1234.5", "1,5" → "1.5", "1,000,000" → "1000000" */
function normalizeDecimals(src: string): string {
  // İşlev çağrısı varsa virgül bağımsız değişken ayırıcıdır (max(3,9,4)); ondalık için nokta kullanılır.
  const commaIsSeparator = /[a-zçğıöşü_]\w*\s*\(/.test(src);
  return src.replace(/\d[\d.,]*\d|\d/g, (m) => {
    const hasDot = m.includes('.');
    const hasComma = m.includes(',');
    if (hasDot && hasComma) {
      const lastDot = m.lastIndexOf('.');
      const lastComma = m.lastIndexOf(',');
      return lastComma > lastDot ? m.replace(/\./g, '').replace(',', '.') : m.replace(/,/g, '');
    }
    if (hasComma && commaIsSeparator) return m;
    if (hasComma) {
      const parts = m.split(',');
      // 1,000 / 1,000,000 → binlik; 1,5 → ondalık
      if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3 && parts[0].length <= 3 && /^\d+$/.test(parts[0]) && parts[0] !== '0')) {
        return parts.length > 2 ? parts.join('') : m.replace(',', '.');
      }
      return m.replace(',', '.');
    }
    if (hasDot) {
      const parts = m.split('.');
      if (parts.length > 2) return parts.join(''); // 1.000.000 → binlik
    }
    return m;
  });
}

function prepare(raw: string): string {
  let s = raw.trim().toLowerCase();
  // Çarpma işaretleri: × ve · her zaman; "x" yalnızca sayı/parantez arasındaysa ("3 x 4", "(2)x(3)"), "max(" gibi adlara dokunma
  s = s.replace(/[×·]/g, '*').replace(/(\d|\))\s*x\s*(?=[\d(.])/g, '$1*');
  s = s.replace(/÷/g, '/').replace(/−/g, '-').replace(/\*\*/g, '^').replace(/mod/g, ' mod ');
  return normalizeDecimals(s);
}

// ------------------------------------------------------------ ayrıştırıcı

type Tok = { t: 'num'; v: number } | { t: 'op'; v: string } | { t: 'id'; v: string } | { t: 'pct' };

function tokenize(s: string): Tok[] | null {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/.exec(s.slice(i));
      if (!m) return null;
      out.push({ t: 'num', v: parseFloat(m[0]) });
      i += m[0].length;
      continue;
    }
    if (/[a-zçğıöşü_]/.test(c)) {
      const m = /^[a-zçğıöşü_][a-zçğıöşü_0-9]*/.exec(s.slice(i))!;
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
      continue;
    }
    if (c === '%') { out.push({ t: 'pct' }); i++; continue; }
    if ('+-*/^(),'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    return null;
  }
  return out;
}

const FUNCS: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt, karekok: Math.sqrt, abs: Math.abs, sin: Math.sin, cos: Math.cos, tan: Math.tan,
  ln: Math.log, log: Math.log10, log10: Math.log10, log2: Math.log2, exp: Math.exp,
  round: Math.round, floor: Math.floor, ceil: Math.ceil, min: Math.min, max: Math.max, pow: Math.pow,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

class Parser {
  private i = 0;
  hadOperation = false;
  constructor(private toks: Tok[]) {}
  private peek(): Tok | undefined { return this.toks[this.i]; }
  private isOp(v: string): boolean { const p = this.peek(); return !!p && p.t === 'op' && p.v === v; }
  done(): boolean { return this.i >= this.toks.length; }

  /** ifade := terim (('+'|'-') terim)*  — "A + B%" ve "A - B%" A'nın yüzdesi olarak yorumlanır */
  parseExpr(): number {
    let left = this.parseTerm();
    for (;;) {
      if (this.isOp('+') || this.isOp('-')) {
        const op = (this.toks[this.i++] as { v: string }).v;
        const start = this.i;
        const right = this.parseTerm();
        const pctAfter = this.toks[this.i - 1]?.t === 'pct' && this.i - 1 > start - 1;
        this.hadOperation = true;
        const rv = pctAfter ? left * right : right; // right zaten "x/100" olarak döner
        left = op === '+' ? left + rv : left - rv;
      } else break;
    }
    return left;
  }

  private parseTerm(): number {
    let left = this.parseUnary();
    for (;;) {
      const p = this.peek();
      if (p && p.t === 'op' && (p.v === '*' || p.v === '/')) {
        this.i++;
        const right = this.parseUnary();
        this.hadOperation = true;
        if (p.v === '/') {
          if (right === 0) throw new Error('0\'a bölme');
          left /= right;
        } else left *= right;
      } else if (p && p.t === 'pct') {
        this.i++;
        const right = this.parseUnary();
        this.hadOperation = true;
        if (right === 0) throw new Error('0 ile mod');
        left %= right;
      } else if (p && p.t === 'id' && p.v === 'mod') {
        this.i++;
        const right = this.parseUnary();
        this.hadOperation = true;
        if (right === 0) throw new Error('0 ile mod');
        left %= right;
      } else if (p && p.t === 'id' && (p.v === 'of' || p.v === 'nin' || p.v === 'nın')) {
        // "20% of 500" → 0.2 * 500
        this.i++;
        const right = this.parseUnary();
        this.hadOperation = true;
        left *= right;
      } else break;
    }
    return left;
  }

  /** Üs, tekli eksiden güçlüdür: -2^2 = -4; üs sağdan bağlıdır ve negatif üs alabilir: 2^-1 */
  private parsePow(): number {
    const base = this.parsePostfix();
    if (this.isOp('^')) {
      this.i++;
      const exp = this.parseUnary();
      this.hadOperation = true;
      return Math.pow(base, exp);
    }
    return base;
  }

  private parseUnary(): number {
    if (this.isOp('-')) { this.i++; return -this.parseUnary(); }
    if (this.isOp('+')) { this.i++; return this.parseUnary(); }
    return this.parsePow();
  }

  private parsePostfix(): number {
    const v = this.parsePrimary();
    const p = this.peek();
    if (p && p.t === 'pct') {
      // "7 % 2" (arkasından sayı/parantez gelirse) mod işlemidir; aksi hâlde yüzde ("50%", "20% of 500")
      const n = this.toks[this.i + 1];
      if (n && (n.t === 'num' || (n.t === 'op' && n.v === '('))) return v;
      this.i++;
      this.hadOperation = true;
      return v / 100;
    }
    return v;
  }

  private parsePrimary(): number {
    const p = this.toks[this.i++];
    if (!p) throw new Error('eksik ifade');
    if (p.t === 'num') return p.v;
    if (p.t === 'op' && p.v === '(') {
      const v = this.parseExpr();
      if (!this.isOp(')')) throw new Error('parantez kapanmadı');
      this.i++;
      return v;
    }
    if (p.t === 'pct') {
      // "%20" biçimi (önek yüzde)
      const n = this.toks[this.i++];
      if (!n || n.t !== 'num') throw new Error('yüzde sayısı yok');
      this.hadOperation = true;
      return n.v / 100;
    }
    if (p.t === 'id') {
      if (p.v in CONSTS) { return CONSTS[p.v]; }
      const fn = FUNCS[p.v];
      if (!fn) throw new Error('bilinmeyen: ' + p.v);
      if (!this.isOp('(')) throw new Error('( bekleniyor');
      this.i++;
      const args: number[] = [];
      if (!this.isOp(')')) {
        args.push(this.parseExpr());
        while (this.isOp(',')) { this.i++; args.push(this.parseExpr()); }
      }
      if (!this.isOp(')')) throw new Error('parantez kapanmadı');
      this.i++;
      this.hadOperation = true;
      return fn(...args);
    }
    throw new Error('beklenmeyen simge');
  }
}

function evalMath(src: string): { value: number; hadOperation: boolean } | null {
  const toks = tokenize(src);
  if (!toks || toks.length === 0) return null;
  const p = new Parser(toks);
  try {
    const value = p.parseExpr();
    if (!p.done() || !Number.isFinite(value)) return null;
    return { value, hadOperation: p.hadOperation };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ birimler

interface UnitDef { f: number; cat: string }
const U: Record<string, UnitDef> = {};
const def = (cat: string, names: string[], f: number) => names.forEach((n) => { U[n] = { f, cat }; });

// uzunluk (m)
def('len', ['mm', 'milimetre'], 0.001); def('len', ['cm', 'santimetre', 'santim'], 0.01); def('len', ['m', 'metre'], 1);
def('len', ['km', 'kilometre'], 1000); def('len', ['in', 'inch', 'inc', 'insan'], 0.0254); def('len', ['ft', 'feet', 'foot', 'fit'], 0.3048);
def('len', ['yd', 'yard'], 0.9144); def('len', ['mi', 'mile', 'mil'], 1609.344);
// kütle (g)
def('mass', ['mg', 'miligram'], 0.001); def('mass', ['g', 'gr', 'gram'], 1); def('mass', ['kg', 'kilo', 'kilogram'], 1000);
def('mass', ['ton'], 1_000_000); def('mass', ['lb', 'lbs', 'pound', 'libre'], 453.59237); def('mass', ['oz', 'ons', 'ounce'], 28.349523125);
// veri (bayt, ikili: Windows'taki gibi 1024)
def('data', ['b', 'bayt', 'byte'], 1); def('data', ['kb', 'kib', 'kilobayt', 'kilobyte'], 1024); def('data', ['mb', 'mib', 'megabayt', 'megabyte'], 1024 ** 2);
def('data', ['gb', 'gib', 'gigabayt', 'gigabyte'], 1024 ** 3); def('data', ['tb', 'tib', 'terabayt', 'terabyte'], 1024 ** 4); def('data', ['pb', 'petabayt', 'petabyte'], 1024 ** 5);
def('data', ['bit'], 1 / 8); def('data', ['kbit', 'kilobit'], 128); def('data', ['mbit', 'megabit'], 131072);
// zaman (s)
def('time', ['ms', 'milisaniye'], 0.001); def('time', ['s', 'sn', 'saniye', 'sec', 'second', 'seconds'], 1);
def('time', ['dk', 'dakika', 'min', 'minute', 'minutes'], 60); def('time', ['sa', 'saat', 'h', 'hr', 'hour', 'hours'], 3600);
def('time', ['gun', 'gün', 'day', 'days'], 86400); def('time', ['hafta', 'week', 'weeks'], 604800); def('time', ['ay', 'month', 'months'], 2_629_800);
def('time', ['yil', 'yıl', 'year', 'years'], 31_557_600);
// hız (m/s)
def('speed', ['km/h', 'kmh', 'kmsa', 'km/sa'], 1 / 3.6); def('speed', ['mph'], 0.44704); def('speed', ['m/s', 'ms-1'], 1); def('speed', ['knot', 'knots', 'dugum', 'düğüm'], 0.514444);
// hacim (l)
def('vol', ['ml', 'mililitre'], 0.001); def('vol', ['l', 'lt', 'litre', 'liter'], 1); def('vol', ['gal', 'galon', 'gallon'], 3.785411784); def('vol', ['cup', 'bardak'], 0.2365882365);
// alan (m²)
def('area', ['m2', 'm²', 'metrekare'], 1); def('area', ['km2', 'km²'], 1_000_000); def('area', ['ha', 'hektar', 'hectare'], 10_000); def('area', ['donum', 'dönüm'], 1000); def('area', ['ft2', 'ft²'], 0.09290304);
// sıcaklık özel
const TEMP = new Set(['c', 'celsius', 'f', 'fahrenheit', 'k', 'kelvin', '°c', '°f']);
const tempToC = (v: number, u: string) => (u === 'f' || u === 'fahrenheit' || u === '°f' ? (v - 32) * 5 / 9 : u === 'k' || u === 'kelvin' ? v - 273.15 : v);
const cToTemp = (c: number, u: string) => (u === 'f' || u === 'fahrenheit' || u === '°f' ? c * 9 / 5 + 32 : u === 'k' || u === 'kelvin' ? c + 273.15 : c);

const UNIT_LABEL: Record<string, string> = {
  c: '°C', celsius: '°C', '°c': '°C', f: '°F', fahrenheit: '°F', '°f': '°F', k: 'K', kelvin: 'K',
};

const CONVERT_RE = /^(.+?)\s*([a-zçğıöşü°²/0-9]+)\s+(?:to|in|into|->|→|=|=>|ye|ya|e|a|den|dan)\s+([a-zçğıöşü°²/0-9]+)$/i;

function convertUnits(raw: string, locale: string): CalcResult | null {
  const m = CONVERT_RE.exec(raw.trim().replace(/\s+/g, ' '));
  if (!m) return null;
  const [, numPart, fromU, toU] = m;
  const from = fromU.toLowerCase(), to = toU.toLowerCase();
  const num = evalMath(prepare(numPart));
  if (!num) return null;
  let out: number;
  let label: string;
  if (TEMP.has(from) && TEMP.has(to)) {
    out = cToTemp(tempToC(num.value, from), to);
    label = UNIT_LABEL[to] ?? to;
    const src = `${displayNumber(num.value, locale)} ${UNIT_LABEL[from] ?? from}`;
    return { kind: 'unit', display: `${src} = ${displayNumber(out, locale)} ${label}`, copy: trimNumber(out, 6) };
  }
  const a = U[from], b = U[to];
  if (!a || !b || a.cat !== b.cat) return null;
  out = (num.value * a.f) / b.f;
  return {
    kind: 'unit',
    display: `${displayNumber(num.value, locale)} ${fromU} = ${displayNumber(out, locale)} ${toU}`,
    copy: trimNumber(out, 6),
  };
}

// ------------------------------------------------------------ tarih

const DATE_UNITS: Record<string, 'd' | 'w' | 'm' | 'y'> = {
  gun: 'd', 'gün': 'd', day: 'd', days: 'd', hafta: 'w', week: 'w', weeks: 'w', ay: 'm', month: 'm', months: 'm', yil: 'y', 'yıl': 'y', year: 'y', years: 'y',
};

function addToDate(base: Date, n: number, u: 'd' | 'w' | 'm' | 'y'): Date {
  const d = new Date(base.getTime());
  if (u === 'd') d.setDate(d.getDate() + n);
  else if (u === 'w') d.setDate(d.getDate() + 7 * n);
  else if (u === 'm') d.setMonth(d.getMonth() + n);
  else d.setFullYear(d.getFullYear() + n);
  return d;
}

function dateCalc(raw: string, locale: string, now: Date): CalcResult | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  const fmt = (d: Date) => new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (['bugün', 'bugun', 'today', 'tarih'].includes(s)) return { kind: 'date', display: fmt(today), copy: iso(today) };
  if (['yarın', 'yarin', 'tomorrow'].includes(s)) { const d = addToDate(today, 1, 'd'); return { kind: 'date', display: fmt(d), copy: iso(d) }; }
  if (['dün', 'dun', 'yesterday'].includes(s)) { const d = addToDate(today, -1, 'd'); return { kind: 'date', display: fmt(d), copy: iso(d) }; }
  // "bugün + 30 gün", "today - 2 weeks"
  let m = /^(?:bugün|bugun|today|yarın|yarin|tomorrow)?\s*([+-])\s*(\d+(?:[.,]\d+)?)\s*([a-zçğıöşü]+)$/.exec(s);
  if (m && DATE_UNITS[m[3]]) {
    const baseWord = /^(yarın|yarin|tomorrow)/.test(s) ? 1 : 0;
    const n = parseFloat(m[2].replace(',', '.')) * (m[1] === '-' ? -1 : 1);
    const d = addToDate(addToDate(today, baseWord, 'd'), n, DATE_UNITS[m[3]]);
    return { kind: 'date', display: fmt(d), copy: iso(d) };
  }
  // "30 gün sonra", "2 hafta önce", "in 3 days", "3 days ago"
  m = /^(?:in\s+)?(\d+(?:[.,]\d+)?)\s*([a-zçğıöşü]+)\s*(sonra|önce|once|ago|later)?$/.exec(s);
  if (m && DATE_UNITS[m[2]] && m[3]) {
    const sign = ['önce', 'once', 'ago'].includes(m[3]) ? -1 : 1;
    const d = addToDate(today, 0, 'd');
    const r = addToDate(d, sign * parseFloat(m[1].replace(',', '.')), DATE_UNITS[m[2]]);
    return { kind: 'date', display: fmt(r), copy: iso(r) };
  }
  return null;
}

// ------------------------------------------------------------ dış API

/** İfade bir hesaplama değilse `null` döner (yalnızca bir sayı, düz metin vb.). */
export function calculate(raw: string, locale = 'tr-TR', now: Date = new Date()): CalcResult | null {
  const input = raw.trim().replace(/^=\s*/, '');
  if (!input || input.length > 200) return null;
  const date = dateCalc(input, locale, now);
  if (date) return date;
  const unit = convertUnits(input, locale);
  if (unit) return unit;
  const prepared = prepare(input);
  // En az bir işlem/işlev/yüzde olmalı; yalnız "42" ya da düz kelime hesap sayılmaz
  const r = evalMath(prepared);
  if (!r || !r.hadOperation) return null;
  return { kind: 'math', display: displayNumber(r.value, locale), copy: trimNumber(r.value, 10) };
}
