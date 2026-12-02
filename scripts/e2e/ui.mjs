// Diskavo arayüz E2E: gerçek tıklamalarla her sayfayı gezer, akışları dener ve
// açık/koyu temada ekran görüntüsü alır. e2e.mjs'nin bıraktığı sandbox'ı kullanır.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const EXE = process.env.DC_EXE || path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..', '..', 'src-tauri', 'target', 'release', 'diskavo.exe');
const HERE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const SB = path.join(HERE, 'sandbox');
const SHOTS = path.join(HERE, 'shots');
const LAD = path.join(SB, 'LocalAppData');
const TEMP = path.join(LAD, 'Temp');
const UI_DIR = path.join(SB, 'UIArsiv');
const PORT = 9700 + Math.floor(Math.random() * 200);
const DAY = 86400;

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- fixtures
fs.rmSync(SHOTS, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(UI_DIR, { recursive: true, force: true });
const put = (p, buf, ageDays = 0) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, buf);
  if (ageDays) {
    const t = Math.floor(Date.now() / 1000) - ageDays * DAY;
    fs.utimesSync(p, t, t);
  }
};
const dup = Buffer.alloc(1300 * 1024, 9);
put(path.join(UI_DIR, 'Tatil 2025', 'deniz.jpg'), dup, 20);
put(path.join(UI_DIR, 'Yedek', 'deniz.jpg'), dup, 10);
put(path.join(UI_DIR, 'Yedek', 'deniz_kopya.jpg'), dup, 2);
put(path.join(UI_DIR, 'Projeler', 'sunum_final.pptx'), Buffer.alloc(2600 * 1024, 3), 40);
put(path.join(UI_DIR, 'Projeler', 'kurulum.iso'), Buffer.alloc(5200 * 1024, 4), 90);
put(path.join(UI_DIR, 'Müzik', 'albüm.flac'), Buffer.alloc(3100 * 1024, 5), 120);
put(path.join(UI_DIR, 'Belgeler', 'özgeçmiş.pdf'), Buffer.alloc(420 * 1024, 6), 15);
put(path.join(TEMP, 'ui_eski_kalinti.tmp'), Buffer.alloc(700 * 1024, 7), 5);
put(path.join(LAD, 'CrashDumps', 'ui_app.dmp'), Buffer.alloc(900 * 1024, 8));

const env = {
  ...process.env,
  LOCALAPPDATA: LAD,
  APPDATA: path.join(SB, 'RoamingAppData'),
  TEMP,
  TMP: TEMP,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  WEBVIEW2_USER_DATA_FOLDER: path.join(SB, 'WebView2'),
};
const app = spawn(EXE, [], { env, stdio: 'ignore' });

let ws;
try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    try {
      page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((x) => x.type === 'page');
    } catch {}
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('WebView2 sayfası bulunamadı');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  const exceptions = [];
  const consoleErrors = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === 'Runtime.exceptionThrown') {
      exceptions.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const i = ++id;
      pending.set(i, resolve);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval error');
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  for (let i = 0; i < 40; i++) {
    if ((await ev(`document.readyState === 'complete' && !!document.querySelector('nav')`)) === true) break;
    await sleep(250);
  }
  await sleep(800);

  const shot = async (name) => {
    await sleep(350);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
  };
  const theme = (t) => ev(`(document.documentElement.setAttribute('data-theme', ${JSON.stringify(t)}), true)`);
  // Görünür metni tam eşleşen ilk düğmeye tıklar
  const click = (text, scope = 'document') =>
    ev(`(() => {
      const els = [...${scope}.querySelectorAll('button, [role=tab], [role=radio], [role=checkbox], [role=switch]')];
      const el = els.find(b => b.textContent.trim() === ${JSON.stringify(text)} && !b.disabled);
      if (!el) return false; el.click(); return true; })()`);
  // Kenar çubuğu düğmeleri rozet içerebilir ("Karantina9"): önek eşleşmesi
  const nav = (label) =>
    ev(`(() => { const b = [...document.querySelector('aside').querySelectorAll('button')].find(x => x.textContent.trim().startsWith(${JSON.stringify(label)})); if (!b) return false; b.click(); return true; })()`);
  const typeInto = (ariaLabel, value) =>
    ev(`(() => {
      const el = document.querySelector('input[aria-label=${JSON.stringify(ariaLabel)}]');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true; })()`);
  const text = () => ev(`document.querySelector('main').innerText`);
  const waitFor = async (pred, ms = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await ev(pred)) return true;
      await sleep(200);
    }
    return false;
  };
  const toastSel = `document.querySelector('[role=status].fixed, [role=alert].fixed')`;
  // Belirli metni içeren bildirimi bekler (önceki bildirimlerle karışmaz)
  const toast = async (expect) => {
    await waitFor(`(${toastSel}||{innerText:''}).innerText.includes(${JSON.stringify(expect)})`, 30000);
    return ev(`(${toastSel}||{}).innerText || ''`);
  };
  const closeToast = () => ev(`(document.querySelector('button[aria-label="Bildirimi kapat"]')||{click(){}}).click()`);

  // ------------------------------------------------------------ Genel Bakış
  await theme('light');
  check('Genel Bakış açılır, sürücüler listelenir', await waitFor(`document.querySelector('main').innerText.includes('Sürücüler') && document.querySelectorAll('main li').length > 0`));
  const font = await ev(`getComputedStyle(document.body).fontFamily`);
  check('Gömülü Plus Jakarta Sans fontu yüklü', (await ev(`document.fonts.check('14px "Plus Jakarta Sans"')`)) && font.includes('Plus Jakarta Sans'), font);
  const commaFmt = await text();
  check('Bayt biçimi Türkçe (ondalık virgül)', !/\d\.\d+ (KB|MB|GB)/.test(commaFmt));
  await shot('01-genel-bakis-acik');
  await theme('dark');
  await shot('02-genel-bakis-koyu');
  const darkBg = await ev(`getComputedStyle(document.body).backgroundColor`);
  check('Koyu tema arka planı uygulanır', darkBg === 'rgb(10, 10, 11)', darkBg);
  await theme('light');

  // ------------------------------------------------------------ Disk Analizi
  await nav('Disk Analizi');
  await typeInto('Taranacak konum', UI_DIR);
  await click('Analiz et');
  check('Disk analizi sonuçları görünür', await waitFor(`document.querySelector('main').innerText.includes('En büyük 10 dosya')`));
  const scanText = await text();
  check('Türkçe kategori adları (Arşiv ve imaj)', scanText.includes('Arşiv ve imaj'));
  check('Unicode dosya adı listelenir (albüm.flac)', scanText.includes('albüm.flac'));
  await closeToast();
  await shot('03-disk-analizi-acik');
  await theme('dark');
  await shot('04-disk-analizi-koyu');
  await theme('light');

  // ------------------------------------------------------------ Büyük Dosyalar
  await nav('Büyük Dosyalar');
  check('Büyük dosyalar tablosu dolu', await waitFor(`document.querySelectorAll('main tbody tr').length >= 6`));
  await ev(`document.querySelector('main tbody tr').click()`);
  check('Satır seçilince işlem çubuğu çıkar', await waitFor(`document.body.innerText.includes('Karantinaya taşı')`, 3000));
  await shot('05-buyuk-dosyalar-secim');
  await click('Karantinaya taşı');
  check('Onay penceresi açılır', await waitFor(`!!document.querySelector('[role=dialog]')`, 3000));
  check('Modal karartması tüm pencereyi kaplar', await ev(`document.querySelector('[role=dialog]').parentElement.getBoundingClientRect().top === 0`));
  await shot('06-onay-penceresi');
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  check('Esc onay penceresini kapatır', await waitFor(`!document.querySelector('[role=dialog]')`, 2000));
  await click('Karantinaya taşı');
  await waitFor(`!!document.querySelector('[role=dialog]')`, 2000);
  await click('Karantinaya taşı', "document.querySelector('[role=dialog]')");
  const qToast = await toast('karantinaya taşındı');
  check('Büyük dosya karantinaya taşınır (toast)', qToast.includes('karantinaya taşındı'), qToast);
  check('Bildirimde Türkçe ondalık (virgül)', /\d,\d+ MB/.test(qToast), qToast);
  await closeToast();

  // ------------------------------------------------------------ Yinelenenler
  await nav('Yinelenenler');
  await typeInto('Aranacak klasör', UI_DIR);
  await click('Yinelenenleri bul');
  check('Yinelenen grup bulunur', await waitFor(`document.querySelector('main').innerText.includes('Grup 1')`));
  await closeToast();
  await click('En yeniyi koru');
  const tasinacak = await ev(`[...document.querySelectorAll('main span.rounded-md')].filter(s => s.textContent.trim()==='Taşınacak').length`);
  const korunacak = await ev(`[...document.querySelectorAll('main span.rounded-md')].filter(s => s.textContent.trim()==='Korunacak').length`);
  check('"En yeniyi koru" 2 kopyayı seçer, 1 korur', tasinacak === 2 && korunacak === 1, `${tasinacak}/${korunacak}`);
  const lastLocked = await ev(`[...document.querySelectorAll('main [role=checkbox]')].filter(c => c.disabled).length`);
  check('Son korunan kopya seçilemez (kilitli)', lastLocked === 1, String(lastLocked));
  await shot('07-yinelenenler-acik');
  await theme('dark');
  await shot('08-yinelenenler-koyu');
  await theme('light');

  // ------------------------------------------------------------ Temizlik
  await nav('Temizlik');
  await click('Yeniden değerlendir');
  check('Temizlik adayları listelenir', await waitFor(`document.querySelector('main').innerText.includes('Kullanıcı Geçici Dosyaları')`));
  await toast('güncellendi');
  await closeToast();
  await shot('09-temizlik-acik');
  const dl = await ev(`document.querySelector('main').innerText.includes('İndirilenler')`);
  if (dl) {
    // Gerçek İndirilenler klasörü seçili DEĞİLDİR; seçimi bozma
    check('İndirilenler varsayılan seçili değil', await ev(`(() => { const li = [...document.querySelectorAll('main li')].find(l => l.innerText.includes('İndirilenler')); return li && li.querySelector('[role=checkbox]').getAttribute('aria-checked') === 'false'; })()`));
  }
  // Yalnız sandbox kategorilerini temizle: seçili olanlar Temp/CrashDumps/D3D (varsayılan güvenli seçim)
  const selectedNames = await ev(`[...document.querySelectorAll('main li')].filter(l => l.querySelector('[role=checkbox][aria-checked=true]')).map(l => l.querySelector('p').innerText)`);
  const safe = selectedNames.every((n) => /Geçici|Çökme|Shader/.test(n));
  check('Varsayılan seçim yalnız düşük riskli kategoriler', safe, selectedNames.join(', '));
  if (safe) {
    await click('Karantinaya taşı');
    await waitFor(`!!document.querySelector('[role=dialog]')`, 2000);
    await shot('10-temizlik-onay');
    await click('Karantinaya taşı', "document.querySelector('[role=dialog]')");
    const cToast = await toast('karantinaya taşındı');
    check('Temizlik çalışır ve sonuç bildirilir', cToast.includes('karantinaya taşındı'), cToast);
    check('Eski temp dosyası taşındı', !fs.existsSync(path.join(TEMP, 'ui_eski_kalinti.tmp')));
    await closeToast();
  }

  // ------------------------------------------------------------ Karantina
  await nav('Karantina');
  check('Karantina listesi dolu', await waitFor(`document.querySelectorAll('main tbody tr').length > 0`));
  await shot('11-karantina-acik');
  await ev(`document.querySelector('main thead [role=checkbox]').click()`);
  check('Tümünü seç toplu işlem çubuğunu açar', await waitFor(`document.body.innerText.includes('Kalıcı sil')`, 3000));
  await click('Geri yükle', "document.querySelector('.fixed.bottom-16')");
  await waitFor(`!!document.querySelector('[role=dialog]')`, 2000);
  await shot('12-karantina-toplu-geri-yukle');
  await click('Geri yükle', "document.querySelector('[role=dialog]')");
  const rToast = await toast('geri yüklen');
  check('Toplu geri yükleme sonucu özetlenir', /geri yüklendi/.test(rToast), rToast);
  check('Temp dosyası geri yüklendi', fs.existsSync(path.join(TEMP, 'ui_eski_kalinti.tmp')));
  await closeToast();
  await click('Geri yüklendi');
  await theme('dark');
  await shot('13-karantina-koyu');
  await theme('light');

  // ------------------------------------------------------------ Başlangıç / Raporlar / Ayarlar
  await nav('Başlangıç');
  check('Başlangıç listesi yüklenir', await waitFor(`document.querySelectorAll('main tbody tr').length > 0`));
  await shot('14-baslangic-acik');
  await nav('Raporlar');
  const rep = await text();
  check('Raporlar: 4 rapor türü ve veri durumu', ['Disk analizi', 'Yinelenen dosyalar', 'Temizlik önerileri', 'Karantina geçmişi'].every((t) => rep.includes(t)) && rep.includes('Veri hazır'));
  await shot('15-raporlar-acik');
  await nav('Ayarlar');
  await click('Koyu');
  check('Ayarlar: Koyu tema seçimi uygulanır', (await ev(`document.documentElement.getAttribute('data-theme')`)) === 'dark');
  await shot('16-ayarlar-koyu');
  await click('Sistem');
  check('Ayarlar: Sistem teması data-theme kaldırır', (await ev(`document.documentElement.getAttribute('data-theme')`)) === null);
  check('Tema tercihi kalıcı (localStorage)', (await ev(`localStorage.getItem('deepclean.theme')`)) === 'system');

  check('Arayüzde yakalanmamış istisna yok', exceptions.length === 0, exceptions.slice(0, 2).join(' | '));
  check('Konsolda hata yok', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));
} catch (e) {
  check('düzenek', false, String(e?.stack || e));
} finally {
  try { ws?.close(); } catch {}
  try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nTOPLAM ${results.length}  GEÇTİ ${results.length - failed}  KALDI ${failed}`);
  process.exit(failed ? 1 : 0);
}
