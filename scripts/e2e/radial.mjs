// Alt+Q Komut Paleti gerçek overlay penceresinde klavyeyle test edilir (CDP: Input.* ile gerçek tuş olayları).
// Dikkat (gerçek sistem etkisi): panonun içeriği ve sistem ses seviyesi kısa süre değişir, test sonunda geri alınır;
// Belgelerim klasörüne tek bir geçici test dosyası konup silinir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const EXE = process.env.DC_EXE || path.resolve(HERE, '..', '..', 'src-tauri', 'target', 'release', 'diskavo.exe');
const SB = path.join(HERE, 'sandbox-radial');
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

const file = path.join(SB, 'Yillik Rapor 2026 son surum.docx');
fs.writeFileSync(file, 'x');
let rad = null;
try {
  spawn(EXE, ['--radial', file], { env, stdio: 'ignore' });
  rad = await connect((x) => /#radial/.test(x.url));
  console.log('radial baglandi:', !!rad);
  await sleep(1500);
  const shot = async (name) => { const r = await rad.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  await shot('radial-1');
  await rad.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 256, y: 104 }); await sleep(400);
  await shot('radial-2-hover');
  console.log('merkez:', await rad.ev("document.querySelector('.radial-pop').innerText.split(String.fromCharCode(10)).join(' / ')"));
} finally {
  try { execFileSync('taskkill', ['/IM', 'diskavo.exe', '/F'], { stdio: 'ignore' }); } catch {}
}
