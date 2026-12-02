// Temiz kurulum simülasyonu: boş AppData/LocalAppData ile ilk açılış, HUD açma, overlay ve medya.
// Gerçek kullanıcı verisine dokunmaz (profil klasörleri scripts/e2e/sandbox-fresh altına yönlendirilir).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const EXE = process.env.DC_EXE || path.resolve(HERE, '..', '..', 'src-tauri', 'target', 'release', 'diskavo.exe');
const SB = path.join(HERE, 'sandbox-fresh');
fs.rmSync(SB, { recursive: true, force: true });
const LAD = path.join(SB, 'LocalAppData');
const TEMP = path.join(LAD, 'Temp');
fs.mkdirSync(TEMP, { recursive: true });
fs.mkdirSync(path.join(SB, 'RoamingAppData'), { recursive: true });
const PORT = 9400 + Math.floor(Math.random() * 200);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (n, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const env = {
  ...process.env, LOCALAPPDATA: LAD, APPDATA: path.join(SB, 'RoamingAppData'), TEMP, TMP: TEMP,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  WEBVIEW2_USER_DATA_FOLDER: path.join(SB, 'WebView2'),
};
const app = spawn(EXE, [], { env, stdio: 'ignore' });
const targets = async () => { try { return await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { return []; } };

async function connect(match) {
  let t;
  for (let i = 0; i < 60 && !t; i++) { t = (await targets()).find((x) => x.type === 'page' && match(x)); if (!t) await sleep(500); }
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
  const ev = async (expression, ms = 8000) => {
    const r = await Promise.race([send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }), sleep(ms).then(() => ({ timeout: true }))]);
    if (r.timeout) throw new Error('ZAMAN AŞIMI (arayüz yanıt vermiyor)');
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval error');
    return r.result?.result?.value;
  };
  await send('Runtime.enable');
  return { ev, send, errors, ws };
}
const invoke = (c, cmd, args = {}) => c.ev(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then(v => ({ok:true,v}), e => ({ok:false,e:String(e)}))`);

try {
  const main = await connect((x) => !/#(hud|overlay)/.test(x.url));
  check('ana pencere açıldı (temiz profil)', !!main);
  await sleep(2500);
  console.log('  ilk açılış başlığı:', await main.ev('document.title'));
  console.log('  ilk açılış metni:', (await main.ev(`document.body.innerText.slice(0,200).replace(/\\n/g,' | ')`)));
  check('ilk açılışta JS hatası yok', main.errors.length === 0, main.errors.slice(0, 3).join(' || '));
  fs.mkdirSync(path.join(HERE, 'shots'), { recursive: true });
  const shot = async (c, name) => { const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(HERE, 'shots', name + '.png'), Buffer.from(r.result.data, 'base64')); };
  await shot(main, 'fresh-01-ilk-acilis');

  // ---- Temiz profilde tüm sayfaları gez (hata, NaN/undefined, boş ekran)
  await main.ev(`(() => { const b=[...document.querySelectorAll('[role=dialog] button')].find(x=>x.textContent.trim()==='Atla'); if(b) b.click(); return true; })()`);
  await sleep(600);
  const labels = await main.ev(`[...document.querySelector('aside').querySelectorAll('button')].map(b => b.textContent.trim()).filter(Boolean)`);
  console.log('  sayfa sayısı:', labels.length);
  for (const label of labels) {
    const before = main.errors.length;
    const r = await main.ev(`(() => { const b=[...document.querySelector('aside').querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(label)}); if(!b) return null; b.click(); return true; })()`);
    await sleep(1400);
    const info = await main.ev(`(() => { const m=document.querySelector('main'); const t=m?m.innerText:''; return { len:t.length, bad:(t.match(/NaN|undefined|\\[object|null%/g)||[]).slice(0,3), h:(m&&m.querySelector('h1,h2')||{}).innerText||'' }; })()`);
    const errs = main.errors.slice(before);
    check(`sayfa "${label}" temiz profilde açılır`, r && info.len > 20 && info.bad.length === 0 && errs.length === 0, `${info.h} | ${info.bad.join(',')} ${errs.slice(0,1).join('')}`);
  }
  await shot(main, 'fresh-01b-son-sayfa');

  // ---- HUD aç (kilitlenme testi)
  const t0 = Date.now();
  let hud;
  try { hud = await invoke(main, 'hud_set_config', { enabled: true, corner: 'tl', cpu: true, ram: true, disk: true, gpu: true, fps: true, opacity: 80 }); }
  catch (e) { hud = { ok: false, e: e.message }; }
  check('HUD açılır, komut döner (donma yok)', hud.ok, `${Date.now() - t0} ms ${hud.e || ''}`);
  await sleep(3000);
  let alive = true; try { await main.ev('1+1', 4000); } catch { alive = false; }
  check('HUD açıkken ana arayüz yanıt veriyor', alive);
  const hudPage = await connect((x) => /#hud/.test(x.url));
  check('HUD penceresi oluştu', !!hudPage);
  if (hudPage) {
    await sleep(7000);
    console.log('  HUD metni:', await hudPage.ev(`document.body.innerText.replace(/\\n/g,' | ')`));
    await shot(hudPage, 'fresh-02-hud');
    check('HUD FPS değeri görünür', /FPS\s*\d+/.test(await hudPage.ev(`document.body.innerText`)), 'FPS okunamadı');
    check('HUD JS hatası yok', hudPage.errors.length === 0, hudPage.errors.slice(0, 2).join(' || '));
  }

  // ---- Overlay aç/kapat
  const o1 = await invoke(main, 'overlay_toggle');
  check('overlay açılır', o1.ok && o1.v === true, JSON.stringify(o1));
  await sleep(2500);
  const ov = await connect((x) => /#overlay/.test(x.url));
  check('overlay penceresi oluştu', !!ov);

  // ---- Medya
  const m1 = await invoke(main, 'media_get_state', { knownThumbKey: null });
  const st = m1.v || {};
  console.log('  medya:', JSON.stringify({ ...st, thumbnail_base64: st.thumbnail_base64 ? `(${st.thumbnail_base64.length} bayt)` : null }));
  check('medya oturumu görülüyor', m1.ok && st.has_session, JSON.stringify(m1).slice(0, 160));
  check('medya başlığı dolu', !!(st.title || '').trim(), st.title);
  check('ses seviyesi okunur', st.volume_available === true, String(st.volume));
  if (st.has_session) {
    const m2 = await invoke(main, 'media_get_state', { knownThumbKey: st.thumb_key });
    check('aynı kapak ikinci yoklamada tekrar gönderilmez', m2.v.thumbnail_base64 == null || !st.thumbnail_base64, `kapak=${!!st.thumbnail_base64}, ikinci=${!!m2.v.thumbnail_base64}`);
    const p1 = st.position_ms; await sleep(2000);
    const m3 = await invoke(main, 'media_get_state', { knownThumbKey: st.thumb_key });
    check('çalarken konum ilerliyor', st.status !== 'playing' || m3.v.position_ms > p1, `${p1} → ${m3.v.position_ms}`);
    const pp = await invoke(main, 'media_control', { action: 'pause' }); await sleep(900);
    const ms = await invoke(main, 'media_get_state', { knownThumbKey: st.thumb_key });
    check('duraklat çalışır', pp.ok && ms.v.status === 'paused', ms.v.status);
    const pl = await invoke(main, 'media_control', { action: 'play' }); await sleep(900);
    const ms2 = await invoke(main, 'media_get_state', { knownThumbKey: st.thumb_key });
    check('oynat çalışır', pl.ok && ms2.v.status === 'playing', ms2.v.status);
    const v0 = st.volume; const vv = Math.max(5, v0 - 3);
    const sv = await invoke(main, 'media_set_volume', { level: vv }); await sleep(400);
    const ms3 = await invoke(main, 'media_get_state', { knownThumbKey: st.thumb_key });
    check('ses seviyesi ayarlanır', sv.ok && Math.abs(ms3.v.volume - vv) <= 1, `${v0} → ${ms3.v.volume}`);
    await invoke(main, 'media_set_volume', { level: v0 });
    if (st.can_seek && st.duration_ms > 10000) {
      const sk = await invoke(main, 'media_seek', { positionMs: Math.min(st.duration_ms - 5000, st.position_ms + 8000) }); await sleep(1200);
      const ms4 = await invoke(main, 'media_get_state', { knownThumbKey: st.thumb_key });
      check('ileri sarma çalışır', sk.ok && ms4.v.position_ms >= st.position_ms + 5000, `${st.position_ms} → ${ms4.v.position_ms}`);
    }
  }
  if (ov) { await shot(ov, 'fresh-03-overlay'); check('overlay JS hatası yok', ov.errors.length === 0, ov.errors.slice(0, 2).join(' || ')); }
  const apps = await invoke(main, 'overlay_list_apps');
  check('açık uygulama listesi döner', apps.ok && Array.isArray(apps.v) && apps.v.length > 0, `${apps.v?.length} pencere`);
  const o2 = await invoke(main, 'overlay_toggle');
  check('overlay kapanır', o2.ok && o2.v === false, JSON.stringify(o2));
  const hOff = await invoke(main, 'hud_set_config', { enabled: false, corner: 'tl', cpu: true, ram: true, disk: true, gpu: true, fps: true, opacity: 80 });
  check('HUD kapanır', hOff.ok, hOff.e || '');
} catch (e) {
  check('düzenek', false, String(e));
} finally {
  const pid = app.pid;
  try { app.kill(); } catch {}
  const ok = results.filter(Boolean).length;
  console.log(`\nTOPLAM ${results.length}  GEÇTİ ${ok}  KALDI ${results.length - ok}`);
  process.exit(0);
}
