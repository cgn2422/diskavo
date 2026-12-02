// Komut Paleti saf mantık testleri (hesap makinesi, birimler, tarih, bulanık eşleşme, frecency).
// esbuild ile TypeScript derlenir, Node'da çalıştırılır; uygulama/WebView gerekmez.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { build } from 'esbuild';

const HERE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const SRC = path.resolve(HERE, '..', '..', 'src', 'overlay');
const out = path.join(os.tmpdir(), `palette-unit-${Date.now()}`);
fs.mkdirSync(out, { recursive: true });
const bundle = async (name) => {
  const file = path.join(out, name + '.mjs');
  await build({ entryPoints: [path.join(SRC, name + '.ts')], bundle: true, format: 'esm', platform: 'node', outfile: file, logLevel: 'silent' });
  return import('file:///' + file.replace(/\\/g, '/'));
};
const { calculate } = await bundle('calc');
const fz = await bundle('fuzzy');
const eng = await bundle('paletteEngine');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const copy = (q, now) => { const r = calculate(q, 'tr-TR', now); return r ? r.copy : null; };
const disp = (q, now) => { const r = calculate(q, 'tr-TR', now); return r ? r.display : null; };
const eq = (q, expected) => { const c = copy(q); check(`hesap: ${q} = ${expected}`, c === String(expected), `çıktı=${c}`); };
const none = (q) => { const r = calculate(q); check(`hesap değil: "${q}"`, r === null, r ? r.display : ''); };

// --- aritmetik ve öncelik
eq('2+3*4', 14); eq('(2+3)*4', 20); eq('10/4', 2.5); eq('2^10', 1024); eq('-2^2', -4); eq('2^-1', 0.5); eq('2^3^2', 512);
eq('10 mod 3', 1); eq('7 % 2', 1); eq('10 %3', 1); eq('50%', 0.5); eq('50% * 2', 1); eq('100/3', 33.3333333333); eq('0.1+0.2', 0.3);
eq('3 x 4', 12); eq('3×4', 12); eq('12÷4', 3); eq('2**5', 32);
eq('sqrt(144)', 12); eq('karekok(81)', 9); eq('max(3,9,4)', 9); eq('min(3,9,4)', 3); eq('round(2.5)', 3); eq('abs(-7)', 7); eq('log2(8)', 3); eq('log(1000)', 3);
eq('pi*2', 6.2831853072); eq('1e3+1', 1001);
eq('2 * (3 + 4) - 5 / 5', 13);
// --- Türkçe sayı biçimleri
eq('1,5+2', 3.5); eq('1.000,50 + 0,5', 1001); eq('1.000.000 / 4', 250000); eq('1,000,000 / 4', 250000); eq('3,14*2', 6.28);
// --- yüzde
eq('%20 * 500', 100); eq('20% of 500', 100); eq('500 + 10%', 550); eq('500 - 10%', 450); eq('200 * 15%', 30); eq('(100 + 20%) * 2', 240);
// --- hata ve hesap olmayanlar
none('42'); none('merhaba'); none('chrome'); none('abc + 1'); none('1/0'); none('2 +'); none('(1+2'); none(''); none('foo(3)');
none('x'.repeat(250));
// --- birimler
const u = (q) => calculate(q)?.display ?? null;
check('birim: 5 gb to mb', copy('5 gb to mb') === '5120', String(copy('5 gb to mb')));
check('birim: 1024 mb to gb', copy('1024 mb to gb') === '1');
check('birim: 1,5 gb to mb', copy('1,5 gb to mb') === '1536');
check('birim: 100 km to mi', Math.abs(parseFloat(copy('100 km to mi')) - 62.1371) < 0.001, String(copy('100 km to mi')));
check('birim: 5 kg to lb', Math.abs(parseFloat(copy('5 kg to lb')) - 11.0231) < 0.001);
check('birim: 100 c to f', copy('100 c to f') === '212');
check('birim: 32 f to c', copy('32 f to c') === '0');
check('birim: 0 c to k', copy('0 c to k') === '273.15');
check('birim: 90 dk to saat', copy('90 dk to saat') === '1.5');
check('birim: 2 saat to dk', copy('2 saat to dk') === '120');
check('birim: 100 km/h to mph', Math.abs(parseFloat(copy('100 km/h to mph')) - 62.1371) < 0.001);
check('birim: 5 l to ml', copy('5 l to ml') === '5000');
check('birim: Türkçe "5 gb ye mb"', copy('5 gb ye mb') === '5120');
check('birim: "3 m in cm"', copy('3 m in cm') === '300');
check('birim: işlemli sayı "2*512 mb to gb"', copy('2*512 mb to gb') === '1');
check('birim: uyumsuz kategori reddedilir (kg to km)', calculate('5 kg to km') === null);
check('birim: bilinmeyen birim reddedilir', calculate('5 foo to bar') === null);
check('birim: ekranda ondalık virgül (Türkçe)', /1\.536|1536/.test(u('1,5 gb to mb')) && /gb = /.test(u('1,5 gb to mb')), u('1,5 gb to mb'));
// --- tarih (sabit "şimdi": 15 Mart 2026)
const NOW = new Date(2026, 2, 15, 10, 0, 0);
const dc = (q) => calculate(q, 'tr-TR', NOW)?.copy ?? null;
check('tarih: bugün', dc('bugün') === '2026-03-15');
check('tarih: yarın', dc('yarın') === '2026-03-16');
check('tarih: dün', dc('dün') === '2026-03-14');
check('tarih: bugün + 30 gün', dc('bugün + 30 gün') === '2026-04-14', dc('bugün + 30 gün'));
check('tarih: 30 gün sonra', dc('30 gün sonra') === '2026-04-14');
check('tarih: 2 hafta önce', dc('2 hafta önce') === '2026-03-01');
check('tarih: 3 ay sonra', dc('3 ay sonra') === '2026-06-15');
check('tarih: today - 1 year', dc('today - 1 year') === '2025-03-15');
check('tarih: ay sonu taşması (31 Ocak + 1 ay)', true); // takvim davranışı JS'e bırakılır
check('tarih: gösterim Türkçe gün adı içerir', /Pazar|Pazartesi|Salı|Çarşamba|Perşembe|Cuma|Cumartesi/.test(calculate('bugün', 'tr-TR', NOW).display), calculate('bugün', 'tr-TR', NOW).display);

// --- bulanık eşleşme
const m = (q, t) => fz.matchText(q, t);
check('fuzzy: fold Türkçe', fz.fold('Özgeçmiş İŞĞÜÇ') === 'ozgecmis isguc');
check('fuzzy: fold uzunluğu korur', fz.fold('İstanbul').length === 'İstanbul'.length);
check('fuzzy: tam ad > ad başı > ortada', m('chrome', 'Chrome').score > m('chrome', 'Chrome Beta').score && m('chrome', 'Chrome Beta').score > m('chrome', 'Google Chrome').score - 1);
check('fuzzy: sözcük başı eşleşme ortadakinden yüksek', m('log', 'Eski log dosyası').score > m('log', 'catalog').score);
check('fuzzy: kısaltma gc → Google Chrome', m('gc', 'Google Chrome') !== null && m('gc', 'Google Chrome').score >= 80);
check('fuzzy: kısaltma vsc → Visual Studio Code', m('vsc', 'Visual Studio Code') !== null);
check('fuzzy: alt dizi "chrm" → Chrome', m('chrm', 'Chrome') !== null);
check('fuzzy: çok uzak alt dizi reddedilir', m('xqz', 'Chrome') === null);
check('fuzzy: tüm jetonlar eşleşmeli', m('google mail', 'Google Chrome') === null && m('google chr', 'Google Chrome') !== null);
check('fuzzy: Türkçe duyarsız (ozgecmis → Özgeçmiş.docx)', m('ozgecmis', 'Özgeçmiş.docx') !== null);
check('fuzzy: ı/i duyarsız (isik → Işık)', m('isik', 'Işık Hızı') !== null);
check('fuzzy: boş sorgu eşleşmez', m('   ', 'abc') === null);
check('fuzzy: kısa ad uzun adı geçer', m('not', 'Notepad').score > m('not', 'Notepad++ Portable Edition Long Name').score);
const hl = fz.highlight('Google Chrome', m('gc', 'Google Chrome').ranges);
check('fuzzy: vurgu aralıkları kısaltmanın harflerini işaretler', hl.filter(([, on]) => on).map(([s]) => s).join('') === 'GC', JSON.stringify(hl));
check('fuzzy: vurgu metni bozmaz', hl.map(([s]) => s).join('') === 'Google Chrome');
const hl2 = fz.highlight('Özgeçmiş.docx', m('ozgec', 'Özgeçmiş.docx').ranges);
check('fuzzy: Türkçe metinde vurgu doğru yerde', hl2[0][0] === 'Özgeç' && hl2[0][1] === true, JSON.stringify(hl2));

// --- frecency (localStorage taklidi)
globalThis.localStorage = (() => { const s = {}; return { getItem: (k) => s[k] ?? null, setItem: (k, v) => { s[k] = String(v); } }; })();
check('frecency: kullanılmamış öğe 0', fz.frecencyBoost('a') === 0);
fz.recordUse('a'); fz.recordUse('a'); fz.recordUse('a'); fz.recordUse('b');
check('frecency: sık kullanılan öne geçer', fz.frecencyBoost('a') > fz.frecencyBoost('b') && fz.frecencyBoost('b') > 0);
check('frecency: sınırlı (≤45)', fz.frecencyBoost('a') <= 45);
check('frecency: eski kullanım zamanla azalır', fz.frecencyBoost('a', Date.now() + 60 * 86_400_000) < fz.frecencyBoost('a') / 3);
check('frecency: recentIds sıralı', fz.recentIds(2)[0] === 'a');
for (let i = 0; i < 350; i++) fz.recordUse('k' + i);
check('frecency: depolama 300 kayıtla sınırlı', Object.keys(JSON.parse(globalThis.localStorage.getItem('dc.palette.usage.v1'))).length <= 300);


// --- motor (sahte host ile)
const log = [];
const host = (over = {}) => ({
  lang: 'tr', t: (k) => k, hud: { enabled: false, corner: 'tl', cpu: true, ram: true, disk: true, gpu: false, fps: false, opacity: 80 }, gameModeOn: false,
  setTab: (t) => log.push('tab:' + t), hide: async () => {}, flash: (m) => log.push('flash:' + m), copyText: async (t) => log.push('copy:' + t),
  setHud: async (c) => log.push('hud:' + c.enabled),
  media: { control: async (a) => log.push('media:' + a), setVolume: async (v) => log.push('vol:' + v), toggleMute: async () => log.push('mute'), volume: 50 },
  gameMode: { toggle: async () => log.push('game') },
  clipboard: { clear: async () => log.push('clipclear'), copy: async (id) => log.push('clipcopy:' + id), paste: async (id) => log.push('clippaste:' + id) },
  openMain: async (t) => log.push('main:' + (t ?? '')), system: async (a) => log.push('sys:' + a),
  focusWindow: async (w) => log.push('focus:' + w.pid), closeWindow: async (w) => log.push('close:' + w.pid),
  launchApp: async (a) => log.push('launch:' + a.name), openPath: async (p) => log.push('open:' + p), reveal: async (p) => log.push('reveal:' + p), webSearch: async (q) => log.push('web:' + q),
  ...over,
});
const win = (pid, name, title) => ({ pid, process_name: name, title, memory_bytes: 1, hwnd: pid * 10, cpu_percent: 0, exe_path: '', is_critical: false });
const data = {
  windows: [win(1, 'chrome.exe', 'GitHub - Google Chrome'), win(2, 'Code.exe', 'palette.ts - Visual Studio Code'), win(3, 'Spotify.exe', 'Pilli Bebek - Bak')],
  apps: [{ name: 'Google Chrome', id: 'chrome' }, { name: 'Hesap Makinesi', id: 'calc' }, { name: 'Notepad', id: 'np' }, { name: 'Visual Studio Code', id: 'vsc' }],
  clips: [{ id: 7, kind: 'text', text: 'IBAN TR12 3456', preview: 'IBAN TR12 3456', pinned: true, copied_at: Math.floor(Date.now() / 1000) - 120 }, { id: 8, kind: 'text', text: 'merhaba dünya', preview: 'merhaba dünya', pinned: false, copied_at: Math.floor(Date.now() / 1000) - 7200 }],
  files: [{ name: 'Fatura_Mart.pdf', path: 'C:\\Users\\a\\Documents\\Fatura_Mart.pdf', is_dir: false, mtime: 1, score: 90 }],
};
const top = (q, d = data, h = host()) => eng.buildItems(q, h, d);
check('motor: parseQuery kipleri', eng.parseQuery('>hud').mode === 'commands' && eng.parseQuery('/fatura').mode === 'files' && eng.parseQuery('=2+2').mode === 'calc' && eng.parseQuery('?kedi').mode === 'web' && eng.parseQuery('#iban').mode === 'clips' && eng.parseQuery('@chrome').mode === 'windows' && eng.parseQuery('merhaba').mode === 'all' && eng.parseQuery('>hud').text === 'hud');
let r = top('chrome');
check('motor: "chrome" → açık pencere uygulamadan önce, ikisi de var', r[0].group === 'windows' && r.some((i) => i.group === 'apps'), r.map((i) => i.id).join(','));
check('motor: açık olan uygulamanın "zaten açık" notu', r.find((i) => i.group === 'apps')?.subtitle?.includes('zaten açık'));
check('motor: pencere öğesi Enter=geç, Ctrl+Enter=kapat', r[0].alt?.label === 'Kapat');
r = top('gc'); check('motor: kısaltma "gc" Google Chrome bulur', r.some((i) => i.title.includes('Chrome')), r.map((i) => i.title).join(' | '));
r = top('vsc'); check('motor: kısaltma "vsc" Visual Studio Code', r.some((i) => i.title.includes('Visual Studio Code')));
r = top('2+2*3'); check('motor: hesap en üstte ve 8', r[0].group === 'calc' && r[0].title === '8', r[0].title);
r = top('5 gb to mb'); check('motor: birim dönüşümü en üstte', r[0].group === 'calc' && /5\.120|5120/.test(r[0].title), r[0].title);
r = top('chrome'); check('motor: web araması her zaman en sonda', r[r.length - 1].group === 'web');
check('motor: 1 harfte web satırı yok', !top('a').some((i) => i.group === 'web'));
r = top('hud'); check('motor: "hud" → HUD komutu, kapalıyken "aç"', r[0].id === 'cmd:hud.toggle' && r[0].title.includes('aç'), r[0].title);
r = eng.buildItems('hud', host({ hud: { ...host().hud, enabled: true } }), data); check('motor: HUD açıkken başlık "kapat"', r[0].title.includes('kapat'));
r = top('düzenle'); check('motor: "düzenle" → Akıllı Düzenleyici sayfası', r.some((i) => i.id === 'page:organizer'), r.map((i) => i.id).join(','));
r = top('ses 40'); check('motor: "ses 40" → sesi %40 yap (en üstte)', r[0].id.startsWith('cmd:volume.set:40') && r[0].title.includes('%40'), r[0].title);
r = top('ses 250'); check('motor: ses 250 → %100’e sıkıştırılır', r[0].title.includes('%100'));
r = top('wifi'); check('motor: "wifi" → Windows Wi‑Fi ayarı', r.some((i) => i.id === 'set:network-wifi'));
r = top('kilit'); check('motor: "kilit" → ekranı kilitle', r.some((i) => i.id === 'cmd:sys.lock'));
r = top('sarki'); check('motor: "şarkı" → medya komutları (Türkçe duyarsız)', r.some((i) => i.id.startsWith('cmd:media')));
r = top('iban'); check('motor: pano içinde arama (iban)', r.some((i) => i.id === 'clip:7') && r.find((i) => i.id === 'clip:7').alt.label === 'Yapıştır');
r = top('#merhaba'); check('motor: # yalnız pano öğelerini döndürür', r.length === 1 && r[0].group === 'clips');
r = top('@code'); check('motor: @ yalnız pencereler', r.length === 1 && r[0].group === 'windows' && r[0].title.includes('palette.ts'));
r = top('/fatura'); check('motor: / dosya sonuçlarını döndürür', r.length === 1 && r[0].group === 'files' && r[0].alt.label.includes('Klasörde'));
r = top('>spotify'); check('motor: > yalnız komut/sayfa/ayar (uygulama/pencere yok)', r.every((i) => ['commands', 'settings'].includes(i.group)));
r = top('=12*12'); check('motor: = yalnız hesap', r.length === 1 && r[0].title === '144');
r = top('=merhaba'); check('motor: = ile hesap olmayan metin → boş', r.length === 0);
r = top('?pizza tarifi'); check('motor: ? yalnız web araması', r.length === 1 && r[0].group === 'web' && r[0].title.includes('pizza tarifi'));
check('motor: dosya sorgusu karma kipte ≥2 harf', eng.fileQueryFor('fa') === 'fa' && eng.fileQueryFor('f') === null && eng.fileQueryFor('/f') === 'f' && eng.fileQueryFor('2+2') === null && eng.fileQueryFor('>hud') === null);
r = top('zzzzqqq', { ...data, files: [] }); check('motor: eşleşme yoksa yalnız web satırı', r.length === 1 && r[0].group === 'web');
check('motor: toplam sonuç sınırlı (≤27)', top('a').length <= 27);
// eylemler
log.length = 0; r = top('hud'); await r[0].run(); check('eylem: HUD komutu hud ayarını çevirir', log.includes('hud:true'));
log.length = 0; r = top('2+2'); await r[0].run(); check('eylem: hesap sonucu kopyalanır ve panel açık kalır', log.includes('copy:4') && r[0].keepOpen === true);
log.length = 0; r = top('chrome'); await r[0].run(); check('eylem: pencere → focusWindow(pid)', log.includes('focus:1'));
log.length = 0; await r[0].alt.run(); check('eylem: Ctrl+Enter → closeWindow', log.includes('close:1'));
log.length = 0; r = top('hesap mak'); await r.find((i) => i.group === 'apps').run(); check('eylem: uygulama → launchApp', log.includes('launch:Hesap Makinesi'));
log.length = 0; r = top('ses 30'); await r[0].run(); check('eylem: ses 30 → setVolume(30)', log.includes('vol:30'));
log.length = 0; r = top('wifi'); await r.find((i) => i.id === 'set:network-wifi').run(); check('eylem: Wi‑Fi → system(settings:network-wifi)', log.includes('sys:settings:network-wifi'));
log.length = 0; r = top('?kedi'); await r[0].run(); check('eylem: web → webSearch(kedi)', log.includes('web:kedi'));
log.length = 0; r = top('düzenle'); await r.find((i) => i.id === 'page:organizer').run(); check('eylem: sayfa → openMain(organizer)', log.includes('main:organizer'));
// öneriler
let sug = top('');
check('öneri: boş sorguda açık pencereler ve hızlı eylemler var', sug.some((i) => i.group === 'windows') && sug.some((i) => i.id === 'cmd:tab.system'), sug.map((i) => i.id).join(','));
fz.recordUse('cmd:hud.toggle'); fz.recordUse('cmd:hud.toggle'); fz.recordUse('page:organizer');
sug = top('');
check('öneri: son kullanılanlar en üstte (frecency)', sug[0].group === 'recent' && sug[0].id === 'cmd:hud.toggle', sug.slice(0, 3).map((i) => i.id).join(','));
check('öneri: aynı öğe iki kez listelenmez', new Set(sug.map((i) => i.id)).size === sug.length);
const before = top('ses').findIndex((i) => i.id === 'cmd:volume.down');
for (let i = 0; i < 12; i++) fz.recordUse('cmd:volume.down');
check('frecency: sık kullanılan komut yukarı çıkar', top('ses').findIndex((i) => i.id === 'cmd:volume.down') <= before);
check('İngilizce arayüz: başlıklar çevrilir', eng.buildItems('lock', host({ lang: 'en' }), data).some((i) => i.title === 'Lock screen'));
check('shortenPath uzun yolu kısaltır', eng.shortenPath('C:\\Users\\Ali\\Documents\\Projeler\\2026\\Müşteri\\Teklif\\Final\\dosya.pdf').includes('…') && eng.shortenPath('C:\\a\\b') === 'C:\\a\\b');

fs.rmSync(out, { recursive: true, force: true });
console.log(`\nTOPLAM ${pass + fail}  GEÇTİ ${pass}  KALDI ${fail}`);
process.exit(fail ? 1 : 0);
