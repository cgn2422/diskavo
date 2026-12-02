// Depolama Dedektifi anlama testleri: yazım hataları, birleşik/eksik harfli kelimeler, İngilizce, bağlam.
// esbuild ile storageDetective.ts derlenir, Node'da çalıştırılır; uygulama/WebView gerekmez.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { build } from 'esbuild';

const HERE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const SRC = path.resolve(HERE, '..', '..', 'src');
const out = path.join(os.tmpdir(), `detective-unit-${Date.now()}`);
fs.mkdirSync(out, { recursive: true });
const file = path.join(out, 'detective.mjs');
await build({ entryPoints: [path.join(SRC, 'storageDetective.ts')], bundle: true, format: 'esm', platform: 'node', outfile: file, logLevel: 'silent' });
const { askDetective } = await import('file:///' + file.replace(/\\/g, '/'));

const ctx = { scan: null, cleanup: null, duplicates: null, quarantine: [], drives: [], history: [], growth: null, startup: null };
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
const ask = (q, lang = 'tr', prev = null) => askDetective(q, ctx, lang, prev);
// Beklenen niyet bir ya da birden çok değerden biri olabilir ("a|b")
const expectIntent = (q, expected, lang = 'tr') => {
  let a;
  try { a = ask(q, lang); } catch (e) { check(`"${q}"`, false, 'ÇÖKTÜ ' + e); return; }
  check(`"${q}" → ${expected}`, expected.split('|').includes(a.intent), `çıktı=${a.intent}`);
};

// --- Yazım hataları (Türkçe)
const TR = [
  ['kopya dosyalri göster', 'duplicates'], ['kopyalr', 'duplicates'], ['kpya dosyalar', 'duplicates'], ['cift dosyalr', 'duplicates'],
  ['aynı dosyalrdan kaç tane var', 'duplicates'], ['kopyaları goster', 'duplicates'], ['dublicate', 'duplicates'],
  ['gereksiz dosylar', 'cleanup'], ['geçici dosyaları temizle', 'cleanup'], ['gecici dosyalri temizle', 'cleanup'], ['önbelek temizle', 'cleanup'], ['cache temzile', 'cleanup'],
  ['neler silebilirm', 'cleanup'], ['temizlik adaylri', 'cleanup'],
  ['disk ne zman dolar', 'forecast'], ['disk ne zaman dolcak', 'forecast'], ['diskim ne zmn dolacak', 'forecast'],
  ['bana 10 gb yer aç', 'target'], ['10gb yr ac', 'target'], ['bana 20 gb alan ac', 'target'], ['5 gb kazanmak istiyorum', 'target'],
  ['bilgisayarım çok yavaş açılıyor', 'startup'], ['baslangıçta ne var', 'startup'], ['başlangıc programları', 'startup'], ['baslangic progamlari', 'startup'],
  ['karantnadaki dosyalar', 'quarantine'], ['karatina', 'quarantine'], ['karantinadakiler', 'quarantine'],
  ['ne degişti', 'growth'], ['nler değişti', 'growth'], ['neler degisti son taramada', 'growth'], ['ne kadar buyudu', 'growth'],
  ['en büyük dosylar', 'top'], ['en byk dosyalar', 'top'], ['buyukdosyalar', 'top'], ['en çok yer kaplyan klasör', 'top'], ['en cok yer yiyen', 'top'],
  ['sürücü durmu', 'drives'], ['bos alan kaç gb', 'drives'], ['c surucusu ne durumda', 'drives'], ['disk durumu', 'drives'],
  ['uygulamalrı göster', 'apps'], ['kurulu progamlar', 'apps'],
  ['eski dosyalri göster', 'old_files|old|old_category'], ['uzun süredir açmadığım dosylar', 'old_files|old|old_category'], ['gecen sene acmadigim videolar', 'old_files|old|old_category'],
  ['teşekkürler', 'thanks'], ['tsekkurler', 'thanks'], ['sagol', 'thanks'], ['eyvalah', 'thanks'],
  ['merhba', 'help'], ['selamm', 'help'], ['yardım edermisin', 'help'], ['ne yapabilirsn', 'help'], ['nasil kulanirim', 'help'],
  ['pdf i word e çevir', 'convert'], ['dosya cevir', 'convert'], ['formatı degistir', 'convert'],
  ['sağlık kontrlu', 'health_check'], ['sistem saglıgı', 'health_check'], ['zaman makinsi', 'timemachine'], ['ilk taramam', 'timemachine'],
  ['silmek güvenlimi', 'safety'], ['silinir mi', 'safety'], ['geri alınabilir mi', 'safety|restore'],
  ['bos klasorler', 'empty_folders'], ['bos klsörler', 'empty_folders'], ['çöp kutusu', 'recycle'], ['geri dönüşüm kutusu', 'recycle'],
  ['son taramam ne zaman', 'last_scan'], ['kaç dosya var', 'file_stats'], ['kac dosya var', 'file_stats'], ['son degisen dosylar', 'recent'],
  ['benzer fotograflar', 'similar'], ['benzr resimler', 'similar'], ['sıkıştır', 'compress'], ['sikistirma', 'compress'],
  ['node_modules', 'dev_caches'], ['hiberfil', 'system_files'],
  ['dosyalarımın yaş dağılımı', 'age'], ['dosyalarimin yas dagilimi', 'age'],
  ['en çok yer tutan tür', 'largest_category'], ['raporu pdf olarak kaydet', 'report'], ['oto pilot', 'autopilot'], ['en cok yer tutan tur', 'largest_category'],
];
for (const [q, e] of TR) expectIntent(q, e);

// --- İngilizce yazım hataları
const EN = [
  ['duplicte files', 'duplicates'], ['dupicates', 'duplicates'], ['biggest fils', 'top'], ['whn will disk fill up', 'forecast'], ['when will my disk get ful', 'forecast'], ['when disk full', 'forecast'],
  ['free 5 gb', 'target'], ['make room 20gb', 'target'], ['recent modifed files', 'recent'], ['how many fils', 'file_stats'],
  ['cleanup suggestins', 'cleanup'], ['clen up junk', 'cleanup'], ['startap programs', 'startup'], ['quarantne', 'quarantine'],
  ['what chnged', 'growth'], ['thx', 'thanks'], ['thnaks', 'thanks'], ['helo', 'help'], ['old fils', 'old_files|old|old_category'], ['dsik status', 'drives|status'],
  ['is it sfe to delete', 'safety'], ['health chek', 'health_check'], ['time machin', 'timemachine'],
];
for (const [q, e] of EN) expectIntent(q, e, 'en');

// --- Birleşik sorular
const c1 = ask('kopya dosyalar ve gereksiz dosyalar');
check('birleşik soru: kopya + temizlik tek yanıtta', /Kopya|kopya/.test(c1.title) && /·/.test(c1.title), c1.title);
const c2 = ask('kopyalr ve gereksiz dosylar ne kadar yer kaplyor');
check('birleşik soru: yazım hatalı da birleşir', /·/.test(c2.title), c2.title);
const c3 = ask('kopya dosyalar');
check('tek konulu soru birleşmez', !/·/.test(c3.title), c3.title);

// --- Düzeltme bilgisi ve güvenli davranış
const a1 = ask('kpya dosylar');
check('düzeltme notu: yazım düzeltilince "Anladığım" notu gelir', /kopya|dosya/i.test(a1.paragraphs.join(' ')) && /düzelt|anla|demek/i.test(a1.paragraphs.join(' ')), a1.paragraphs[0]?.slice(0, 100));
const a2 = ask('kopya dosyalar');
check('doğru yazılmış soruda düzeltme notu yok', !/düzelt|demek istedin/i.test(a2.paragraphs.join(' ')), a2.paragraphs[0]?.slice(0, 100));
const s1 = ask('ara tezimfinal.pdf');
check('arama: dosya adı bozulmaz', s1.intent === 'search' || s1.intent === 'extension', `çıktı=${s1.intent} ${s1._ctx?.token ?? ''}`);
const s2 = ask('photoshop bul');
check('arama: bilinmeyen kelime sözlük kelimesine çevrilmez', s2.intent === 'search' && (s2._ctx?.token ?? '') === 'photoshop', `çıktı=${s2.intent} token=${s2._ctx?.token}`);

// --- Çökme ve sınırlar
for (const q of ['', '   ', '???', 'a', 'x'.repeat(5000), 'dosya '.repeat(400), '😀😀😀', '10 gb', '.pdf', 'ççççç']) {
  try { ask(q); check(`dayanıklılık: ${JSON.stringify(q.slice(0, 20))}`, true); } catch (e) { check(`dayanıklılık: ${JSON.stringify(q.slice(0, 20))}`, false, String(e)); }
}
const t0 = performance.now();
for (let i = 0; i < 200; i++) ask('kopya dosyalri ve gereksiz dosylar ne kadar yer kaplyor');
const per = (performance.now() - t0) / 200;
check('hız: bir soru < 8 ms', per < 8, `${per.toFixed(2)} ms`);

fs.rmSync(out, { recursive: true, force: true });
console.log(`\nTOPLAM ${pass + fail}  GEÇTİ ${pass}  KALDI ${fail}`);
process.exit(fail ? 1 : 0);
