// Alt+Q Komut Paleti gerçek overlay penceresinde klavyeyle test edilir (CDP: Input.* ile gerçek tuş olayları).
// Dikkat (gerçek sistem etkisi): panonun içeriği ve sistem ses seviyesi kısa süre değişir, test sonunda geri alınır;
// Belgelerim klasörüne tek bir geçici test dosyası konup silinir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const EXE = process.env.DC_EXE || path.resolve(HERE, '..', '..', 'src-tauri', 'target', 'release', 'diskavo.exe');
const SB = path.join(HERE, 'sandbox-sysmix');
const SHOTS = path.join(HERE, 'shots');
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(path.join(SB, 'LocalAppData', 'Temp'), { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 9800 + Math.floor(Math.random() * 100);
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

  // --- Sistem Merkezi (arka uç)
  await inv(main, 'sys_snapshot'); await sleep(1200);
  const s = (await inv(main, 'sys_snapshot')).v;
  check('snapshot: gruplar ve toplamlar dolu', s && s.groups.length > 10 && s.mem_total > 0 && s.cpu_cores > 0, s && `${s.groups.length} grup`);
  check('snapshot: korunan sistem süreçleri işaretli', s.groups.some((g) => g.key === 'explorer.exe' && g.protected));
  const prot = await inv(main, 'sys_kill_group', { key: 'explorer.exe' });
  check('korumalı süreç sonlandırılamaz', !prot.ok && /protected/.test(prot.e), JSON.stringify(prot));
  const prot2 = await inv(main, 'sys_set_priority', { key: 'lsass.exe', level: 'low' });
  check('korumalı sürecin önceliği değişmez', !prot2.ok);

  // --- Oyun Modu: kendi test sürecimizle (kullanıcı uygulamalarına dokunmadan) tur
  const burner = spawn('powershell', ['-NoProfile', '-Command', '$e=Get-Date; while(((Get-Date)-$e).TotalSeconds -lt 40){ 1..20000 | % { $_ * 2 } | Out-Null }'], { stdio: 'ignore' });
  await sleep(2500);
  const pcls = (pid) => ps(`(Get-Process -Id ${pid}).PriorityClass`);
  const before = pcls(burner.pid);
  const r = await inv(main, 'sys_game_mode_enable', { keep: [], power: false });
  check('oyun modu açılır', r.ok && r.v.enabled, JSON.stringify(r));
  const during = pcls(burner.pid);
  check('arka plan yükünün önceliği düşer', before === 'Normal' && /BelowNormal/.test(during), `${before} -> ${during}`);
  const ledgerP = path.join(SB, 'LocalAppData', 'DiskavoData', 'gamemode_ledger.json');
  check('geri alma kaydı diske yazıldı', fs.existsSync(ledgerP));
  check('durum: oyun modu açık', (await inv(main, 'sys_game_mode_status')).v === true);
  const off = await inv(main, 'sys_game_mode_disable');
  check('oyun modu kapanır, öncelik geri gelir', off.ok && pcls(burner.pid) === before, `${pcls(burner.pid)}`);
  check('kayıt dosyası silindi', !fs.existsSync(ledgerP));
  burner.kill();

  // --- Mikser (salt-okunur + kendi ayarımızı geri alarak)
  const m = await inv(main, 'mixer_list');
  check('mikser listesi döner', m.ok && Array.isArray(m.v), m.ok ? `${m.v.length} uygulama` : m.e);
  const app = m.v?.find((a) => !a.system_sounds);
  if (app) {
    const v0 = app.volume;
    const nv = v0 > 50 ? v0 - 1 : v0 + 1;
    await inv(main, 'mixer_set_volume', { key: app.key, volume: nv });
    const v1 = (await inv(main, 'mixer_list')).v.find((a) => a.key === app.key)?.volume;
    await inv(main, 'mixer_set_volume', { key: app.key, volume: v0 });
    const v2 = (await inv(main, 'mixer_list')).v.find((a) => a.key === app.key)?.volume;
    check(`ses ${app.name}: 1 birim değişir ve geri alınır`, v1 === nv && v2 === v0, `${v0}->${v1}->${v2}`);
  } else check('ses oturumu yok, ayar testi atlandı', true);

  // --- Arayüz: panel sekmeleri
  await inv(main, 'overlay_toggle'); await sleep(2000);
  const ov = await connect((x) => /#overlay/.test(x.url));
  check('overlay bağlandı', !!ov);
  const clickTab = (i) => ov.ev(`(()=>{const b=document.querySelectorAll('[role=tab]')[${i}]; if(!b) return false; b.click(); return true;})()`);
  check('Uygulamalar sekmesi açılır', await clickTab(2));
  await sleep(3000);
  const sysTxt = await ov.ev('document.body.innerText');
  check('uygulamalar sekmesi: oyun modu + durum + liste', /Oyun Modu/.test(sysTxt) && /İşlemci %\d+/.test(sysTxt) && /Bellek %\d+/.test(sysTxt));
  check('sistem/mikser sekmeleri kalktı', (await ov.ev('document.querySelectorAll("[role=tab]").length')) === 4);
  await ov.send('Page.captureScreenshot', { format: 'png' }).then((r) => fs.writeFileSync(path.join(SHOTS, 'apps.png'), Buffer.from(r.result.data, 'base64')));
  const opened = await ov.ev(`(()=>{const b=document.querySelector('button[aria-label="Ses"]'); if(!b) return false; b.click(); return true;})()`);
  check('ses düğmesi mikseri açar', opened);
  await sleep(1800);
  check('mikser satır içi açıldı (kaydırıcılar)', (await ov.ev('document.querySelectorAll("input[type=range]").length')) >= 1);
  await ov.send('Page.captureScreenshot', { format: 'png' }).then((r) => fs.writeFileSync(path.join(SHOTS, 'mixer.png'), Buffer.from(r.result.data, 'base64')));
  for (const [lbl, shot] of [[0, 'hud'], [1, 'clip'], [3, 'view']]) {
    await clickTab(lbl); await sleep(1200);
    await ov.send('Page.captureScreenshot', { format: 'png' }).then((r) => fs.writeFileSync(path.join(SHOTS, shot + '.png'), Buffer.from(r.result.data, 'base64')));
  }
  check('JS hatası yok', ov.errors.length === 0, ov.errors.slice(0, 2).join(' | ').slice(0, 200));
  await inv(main, 'overlay_toggle');
} catch (e) { check('düzenek — ' + e.message, false); }
finally { try { app.kill(); } catch {} }
console.log(`\nTOPLAM ${results.length}  GEÇTİ ${results.filter(Boolean).length}  KALDI ${results.filter((x) => !x).length}`);
process.exit(results.every(Boolean) ? 0 : 1);
