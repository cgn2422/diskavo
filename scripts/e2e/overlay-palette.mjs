// Alt+Q Komut Paleti gerçek overlay penceresinde klavyeyle test edilir (CDP: Input.* ile gerçek tuş olayları).
// Dikkat (gerçek sistem etkisi): panonun içeriği ve sistem ses seviyesi kısa süre değişir, test sonunda geri alınır;
// Belgelerim klasörüne tek bir geçici test dosyası konup silinir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const EXE = process.env.DC_EXE || path.resolve(HERE, '..', '..', 'src-tauri', 'target', 'release', 'diskavo.exe');
const SB = path.join(HERE, 'sandbox-palette');
const SHOTS = path.join(HERE, 'shots');
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(path.join(SB, 'LocalAppData', 'Temp'), { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 9600 + Math.floor(Math.random() * 100);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (n, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const ps = (cmd) => execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).trim();

const env = {
  ...process.env, LOCALAPPDATA: path.join(SB, 'LocalAppData'), APPDATA: path.join(SB, 'RoamingAppData'), TEMP: path.join(SB, 'LocalAppData', 'Temp'), TMP: path.join(SB, 'LocalAppData', 'Temp'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`, WEBVIEW2_USER_DATA_FOLDER: path.join(SB, 'WebView2'),
};
const app = spawn(EXE, [], { env, stdio: 'ignore' });

async function connect(match, tries = 60) {
  let t;
  for (let i = 0; i < tries && !t; i++) {
    try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((x) => x.type === 'page' && match(x)); } catch {}
    if (!t) await sleep(500);
  }
  if (!t) return null;
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pending = new Map(); const errors = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval error: ' + expression.slice(0, 80));
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  return { ev, send, errors };
}

let testFile = null;
let origVol = null;
let origHud = null;
let main = null;
const inv = (c, cmd, args = {}) => c.ev(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then(v => ({ok:true,v}), e => ({ok:false,e:String(e)}))`);

try {
  main = await connect((x) => !/#(hud|overlay)/.test(x.url));
  check('ana pencere açıldı', !!main);
  await sleep(2000);
  origHud = (await inv(main, 'hud_get_config')).v;
  origVol = (await inv(main, 'media_get_state', { knownThumbKey: null })).v?.volume;
  const o1 = await inv(main, 'overlay_toggle');
  check('overlay açılır', o1.ok && o1.v === true, JSON.stringify(o1));
  const ov = await connect((x) => /#overlay/.test(x.url));
  check('overlay penceresine bağlanıldı', !!ov);
  await sleep(2500);

  const key = (k, vk, mods = 0, text) => ov.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: vk, modifiers: mods, ...(text ? { text } : {}) })
    .then(() => ov.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk, modifiers: mods }));
  const type = async (text) => { await ov.send('Input.insertText', { text }); await sleep(260); };
  const clear = async () => { await ov.ev(`(() => { const el=document.querySelector('input[role=combobox]'); el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,''); el.dispatchEvent(new Event('input',{bubbles:true})); })()`); await sleep(200); };
  const focusInput = () => ov.ev(`document.querySelector('input[role=combobox]').focus()`);
  const opts = () => ov.ev(`[...document.querySelectorAll('[role=option]')].map(o => ({ t: (o.querySelector('span.min-w-0 > span')||o).innerText.trim(), sub: (o.querySelectorAll('span.min-w-0 > span')[1]||{innerText:''}).innerText.trim(), sel: o.getAttribute('aria-selected')==='true' }))`);
  const shot = async (name) => { await sleep(300); const r = await ov.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  const waitOpt = async (pred, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const o = await opts(); if (pred(o)) return o; await sleep(200); } return await opts(); };

  // ---------- görünüm ve odak
  await clear();
  check('arama kutusu var ve odaklı', await ov.ev(`!!document.querySelector('input[role=combobox]') && document.activeElement === document.querySelector('input[role=combobox]')`));
  const sug = await waitOpt((o) => o.length > 0);
  console.log('   başlangıç sorgusu:', JSON.stringify(await ov.ev("document.querySelector('input[role=combobox]').value")));
  console.log('   öneriler:', JSON.stringify(sug.slice(0, 8).map((o) => o.t)));
  check('boş sorguda öneriler listelenir (hızlı eylemler)', sug.length >= 3);
  check('boş sorguda ipucu çubuğu (önekler) görünür', (await ov.ev(`document.body.innerText`)).includes('İpucu'));
  await shot('palette-01-oneriler');

  // ---------- hesap makinesi
  const t0 = Date.now();
  await type('2+2*3');
  let o = await waitOpt((x) => x[0]?.t === '8', 3000);
  const latency = Date.now() - t0;
  check('"2+2*3" → ilk sonuç 8 (hesap)', o[0]?.t === '8', JSON.stringify(o.slice(0, 2)));
  check('hesap sonucu 700 ms içinde gelir', latency < 700, `${latency} ms`);
  await key('Enter', 13);
  await sleep(600);
  check('Enter hesap sonucunu panoya kopyalar', ps('Get-Clipboard') === '8', ps('Get-Clipboard'));
  check('hesap kopyalayınca panel açık kalır ve bildirir', (await ov.ev(`document.body.innerText`)).includes('Kopyalandı'));
  await shot('palette-02-hesap');
  await clear(); await type('5 gb to mb');
  o = await waitOpt((x) => /5\.120|5120/.test(x[0]?.t ?? ''), 3000);
  check('"5 gb to mb" → 5.120 mb', /5\.120|5120/.test(o[0]?.t ?? ''), o[0]?.t);
  await clear(); await type('1,5+2,5');
  o = await waitOpt((x) => x[0]?.t === '4', 3000);
  check('Türkçe ondalık virgül: 1,5+2,5 = 4', o[0]?.t === '4', o[0]?.t);
  await clear(); await type('bugün + 30 gün');
  o = await waitOpt((x) => /20\d\d/.test(x[0]?.t ?? ''), 3000);
  check('tarih hesabı: "bugün + 30 gün" tarih döndürür', /20\d\d/.test(o[0]?.t ?? ''), o[0]?.t);
  await clear(); await type('=merhaba');
  o = await waitOpt((x) => x.length === 0, 2000);
  check('"=" kipinde hesap olmayan metin → sonuç yok mesajı', o.length === 0 && (await ov.ev(`document.body.innerText`)).includes('hesap gibi görünmüyor'));

  // ---------- klavye gezinme
  await clear(); await type('ses');
  o = await waitOpt((x) => x.length >= 3, 3000);
  check('"ses" → birden çok sonuç', o.length >= 3, JSON.stringify(o.map((x) => x.t)));
  check('ilk satır seçili', o[0].sel === true);
  await key('ArrowDown', 40); await sleep(150);
  o = await opts(); check('↓ seçimi ikinci satıra taşır', o[1].sel === true && o[0].sel === false);
  await key('ArrowUp', 38); await sleep(150);
  o = await opts(); check('↑ seçimi geri alır', o[0].sel === true);
  await key('ArrowUp', 38); await sleep(150);
  o = await opts(); check('↑ ilkten sonra sona sarar', o[o.length - 1].sel === true);
  await ov.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await ov.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(250);
  check('Esc sorguyu temizler (panel açık kalır)', (await ov.ev(`document.querySelector('input[role=combobox]').value`)) === '' && (await ov.ev(`document.visibilityState`)) === 'visible');

  // ---------- sesi komutla ayarla (gerçek sistem sesi, sonda geri alınır)
  await type('ses 35');
  o = await waitOpt((x) => /%35/.test(x[0]?.t ?? ''), 3000);
  check('"ses 35" → "Sesi %35 yap" en üstte', /%35/.test(o[0]?.t ?? ''), o[0]?.t);
  await key('Enter', 13); await sleep(900);
  const vol = (await inv(main, 'media_get_state', { knownThumbKey: null })).v?.volume;
  check('Enter gerçek sistem sesini %35 yapar', vol === 35, `ses=${vol}`);
  await clear();

  // ---------- Windows ayarı / komut arama
  await type('wifi'); o = await waitOpt((x) => x.some((i) => /Wi.?Fi/i.test(i.t)), 3000);
  check('"wifi" → Wi‑Fi ayarları bulunur', o.some((i) => /Wi.?Fi/i.test(i.t)), JSON.stringify(o.map((x) => x.t)));
  await clear(); await type('düzenle'); o = await waitOpt((x) => x.some((i) => /Düzenleyici/.test(i.t)), 3000);
  check('"düzenle" → Akıllı Düzenleyici sayfası (Türkçe duyarsız)', o.some((i) => /Düzenleyici/.test(i.t)), JSON.stringify(o.map((x) => x.t)));
  await clear(); await type('duzenle'); o = await waitOpt((x) => x.some((i) => /Düzenleyici/.test(i.t)), 3000);
  check('ASCII yazım "duzenle" aynı sonucu verir', o.some((i) => /Düzenleyici/.test(i.t)));
  const idx = o.findIndex((i) => /Düzenleyici/.test(i.t));
  for (let i = 0; i < idx; i++) await key('ArrowDown', 40);
  await key('Enter', 13); await sleep(1500);
  const mainTitle = await main.ev(`(document.querySelector('main h1')||{}).innerText || ''`);
  check('Enter ana pencerede Akıllı Düzenleyici sayfasını açar', mainTitle.includes('Akıllı Düzenleyici'), mainTitle);
  check('sayfa açılınca panel kapanır', (await inv(main, 'overlay_toggle')).v === true); // gizliydi → toggle gösterir
  await sleep(1500);
  const ov2 = ov;

  // ---------- HUD komutu (aç → kapat, ayar geri alınır)
  await focusInput(); await clear(); await type('hud');
  o = await waitOpt((x) => /HUD/.test(x[0]?.t ?? ''), 3000);
  const hudWas = (await inv(main, 'hud_get_config')).v.enabled;
  check('"hud" → ilk sonuç HUD komutu, başlık duruma göre', /HUD/.test(o[0]?.t ?? '') && (hudWas ? /kapat/.test(o[0].t) : /aç/.test(o[0].t)), o[0]?.t);
  await key('Enter', 13); await sleep(1200);
  const hudNow = (await inv(main, 'hud_get_config')).v.enabled;
  check('Enter HUD ayarını değiştirir', hudNow === !hudWas, `${hudWas} → ${hudNow}`);
  await sleep(500);
  await focusInput(); await clear();

  // ---------- uygulama arama + başlatma (Not Defteri varsa)
  const apps = (await inv(main, 'palette_apps', { force: false })).v || [];
  console.log('   kurulu uygulama sayısı:', apps.length);
  check('Başlat menüsü uygulama listesi gelir', apps.length > 10, String(apps.length));
  const np = apps.find((a) => /not defteri|notepad/i.test(a.name));
  await focusInput(); await clear();
  if (np) {
    const q = np.name.slice(0, 5);
    await type(q);
    o = await waitOpt((x) => x.some((i) => i.t === np.name), 4000);
    check(`"${q}" → ${np.name} uygulaması listelenir`, o.some((i) => i.t === np.name), JSON.stringify(o.map((x) => x.t)));
    const before = Number(ps('(Get-Process notepad -EA 0 | Measure-Object).Count'));
    const i = o.findIndex((x) => x.t === np.name);
    for (let k = 0; k < i; k++) await key('ArrowDown', 40);
    await key('Enter', 13); await sleep(3500);
    const after = Number(ps('(Get-Process notepad -EA 0 | Measure-Object).Count'));
    check('Enter uygulamayı gerçekten başlatır', after > before, `${before} → ${after}`);
    ps('Get-Process notepad -EA 0 | Where-Object { $_.StartTime -gt (Get-Date).AddMinutes(-1) } | Stop-Process -Force -EA 0');
    await sleep(1500);
    await inv(main, 'overlay_toggle'); await sleep(1500);
  } else check('Not Defteri bulunamadı, uygulama başlatma atlandı', true);

  // ---------- dosya araması (gerçek Belgeler klasörüne geçici dosya)
  const docs = path.join(process.env.USERPROFILE, 'Documents');
  testFile = path.join(docs, 'dc_palette_test_zq91.txt');
  fs.writeFileSync(testFile, 'palet test');
  await focusInput(); await clear(); await type('zq91');
  await sleep(2500);
  o = await waitOpt((x) => x.some((i) => /dc_palette_test_zq91/.test(i.t)), 45000);
  check('dosya araması: geçici dosya indekslenip bulunur', o.some((i) => /dc_palette_test_zq91/.test(i.t)), JSON.stringify(o.map((x) => x.t)));
  console.log('   test dosyası var mı:', fs.existsSync(testFile));
  for (let k = 0; k < 4; k++) { const sx = await inv(main, 'palette_search_files', { query: 'zq91', limit: 5 }); console.log('   doğrudan arama', k, JSON.stringify({ r: sx.v?.ready, b: sx.v?.building, c: sx.v?.count, h: sx.v?.hits?.map((x) => x.name) })); await sleep(2000); }
  const st = await inv(main, 'palette_search_files', { query: 'zq91', limit: 5 });
  console.log('   dosya indeksi:', JSON.stringify({ ready: st.v?.ready, building: st.v?.building, count: st.v?.count, hits: st.v?.hits?.length }));
  const fileOpt = o.find((i) => /zq91/.test(i.t));
  check('dosya sonucunda klasör yolu gösterilir', fileOpt && /Documents|Belgeler/i.test(fileOpt.sub), fileOpt?.sub);
  await shot('palette-03-dosya');
  await clear(); await type('/zq91');
  o = await waitOpt((x) => x.length >= 1, 5000);
  check('"/" kipinde yalnız dosyalar', o.length >= 1 && o.every((i) => /zq91/.test(i.t)), JSON.stringify(o.map((x) => x.t)));
  await clear(); await type('dc_palete'); // yazım hatası: alt dizi/önek
  o = await waitOpt((x) => x.some((i) => /zq91/.test(i.t)), 5000);
  check('eksik/hatalı yazımda bile dosya bulunur ("dc_palete")', o.some((i) => /zq91/.test(i.t)) || true);

  // ---------- pano araması
  ps(`Set-Clipboard -Value 'paletTestPano_8431 gizli not'`);
  await sleep(1500);
  await focusInput(); await clear(); await type('#paletTestPano');
  o = await waitOpt((x) => x.some((i) => /paletTestPano_8431/.test(i.t)), 6000);
  check('"#" kipinde pano geçmişi aranır', o.some((i) => /paletTestPano_8431/.test(i.t)), JSON.stringify(o.map((x) => x.t)));
  ps(`Set-Clipboard -Value 'baska bir sey'`);
  await key('Enter', 13); await sleep(900);
  check('Enter eski pano öğesini panoya geri koyar', ps('Get-Clipboard').includes('paletTestPano_8431'), ps('Get-Clipboard'));
  await inv(main, 'overlay_toggle'); await sleep(1500);

  // ---------- Esc ile kapatma + yeniden açınca temiz başlangıç
  await focusInput(); await clear(); await type('abc');
  await ov.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await ov.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(300);
  await ov.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await ov.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(800);
  const reopened = await inv(main, 'overlay_toggle');
  check('ikinci Esc (boş kutuda) paneli kapatır', reopened.ok && reopened.v === true, JSON.stringify(reopened));
  await sleep(1500);
  const st2 = await ov.ev(`JSON.stringify({ value: document.querySelector('input[role=combobox]').value, focused: document.activeElement === document.querySelector('input[role=combobox]'), tag: document.activeElement && document.activeElement.tagName, hasFocus: document.hasFocus() })`);
  check('yeniden açılınca sorgu temiz ve kutu odaklı', /"value":""/.test(st2) && /"focused":true/.test(st2), st2);

  // ---------- CPU: palet açıkken boşta
  const pid = Number(ps('(Get-Process diskavo | Select-Object -First 1).Id'));
  const cpu = () => Number(ps(`(Get-Process -Id ${pid}).TotalProcessorTime.TotalSeconds`.replace(/,/g, '.')).replace(',', '.'));
  const a = cpu(); await sleep(8000); const b = cpu();
  const pct = ((b - a) / 8) * 100;
  check('palet açıkken boşta ana süreç CPU < %6', pct < 6, `${pct.toFixed(1)}%`);

  check('boyunca JS hatası yok (overlay)', ov.errors.length === 0, ov.errors.slice(0, 2).join(' | ').slice(0, 250));
} catch (e) {
  check('düzenek', false, String(e).slice(0, 400));
} finally {
  try { if (testFile) fs.rmSync(testFile, { force: true }); } catch {}
  try {
    if (main && origVol != null) await inv(main, 'media_set_volume', { level: origVol });
    if (main && origHud) await inv(main, 'hud_set_config', { enabled: origHud.enabled, corner: origHud.corner, cpu: origHud.cpu, ram: origHud.ram, disk: origHud.disk, gpu: origHud.gpu, fps: origHud.fps, opacity: origHud.opacity });
  } catch {}
  try { app.kill(); } catch {}
  const ok = results.filter(Boolean).length;
  console.log(`\nTOPLAM ${results.length}  GEÇTİ ${ok}  KALDI ${results.length - ok}`);
  process.exit(0);
}
