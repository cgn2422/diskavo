// Eski adlı veri klasörlerinden (DeepClean / DEEP CLEAN) Diskavo'ya geçiş testi.
// Eski sürümden kalan bir sandbox verisi (DeepClean + deepclean.db + karantina kayıtları) KOPYALANIP gerçek exe ile açılır.
// Kullanım: node scripts/e2e/migration.mjs <eski sandbox klasörü>  (içinde LocalAppData\DeepClean ve RoamingAppData\DEEP CLEAN olmalı)
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const EXE = process.env.DC_EXE || path.resolve(HERE, '..', '..', 'src-tauri', 'target', 'release', 'diskavo.exe');
const SRC = process.argv[2];
if (!SRC || !fs.existsSync(path.join(SRC, 'LocalAppData', 'DeepClean'))) { console.log('Kullanım: node scripts/e2e/migration.mjs <içinde LocalAppData/DeepClean olan klasör>'); process.exit(2); }
const SB = path.join(HERE, 'sandbox-migration');
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(path.join(SB, 'LocalAppData', 'Temp'), { recursive: true });
fs.mkdirSync(path.join(SB, 'RoamingAppData'), { recursive: true });
fs.cpSync(path.join(SRC, 'LocalAppData', 'DeepClean'), path.join(SB, 'LocalAppData', 'DeepClean'), { recursive: true });
if (fs.existsSync(path.join(SRC, 'RoamingAppData', 'DEEP CLEAN'))) fs.cpSync(path.join(SRC, 'RoamingAppData', 'DEEP CLEAN'), path.join(SB, 'RoamingAppData', 'DEEP CLEAN'), { recursive: true });
const PORT = 9900 + Math.floor(Math.random() * 90);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, ok, d = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

// Kopya farklı bir yolda olduğundan, kayıtlardaki mutlak yolları kopyanın eski klasörüne göre ayarla (gerçek kullanıcıda zaten eşleşir)
execFileSync('python', ['-c', `import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute("update quarantine set quarantine_path=replace(quarantine_path,?,?)",(sys.argv[2],sys.argv[3]));c.commit()`,
  path.join(SB, 'LocalAppData', 'DeepClean', 'deepclean.db'), path.join(SRC, 'LocalAppData', 'DeepClean'), path.join(SB, 'LocalAppData', 'DeepClean')]);

// Gerçek bir aktif karantina kaydı ekle: dosya eski klasörün Quarantine altında, kayıt Quarantined, özgün yol sandbox içinde
const QFILE = path.join(SB, 'LocalAppData', 'DeepClean', 'Quarantine', '20261122_000000_000_999999_gecis_testi.txt');
fs.mkdirSync(path.dirname(QFILE), { recursive: true });
fs.writeFileSync(QFILE, 'GECIS TESTI ICERIGI');
const ORIG = path.join(SB, 'geri-yuklenecek', 'gecis_testi.txt');
execFileSync('python', ['-c', `
import sqlite3,sys
c=sqlite3.connect(sys.argv[1]); c.row_factory=sqlite3.Row
r=c.execute('select * from quarantine limit 1').fetchone()
cols=[k for k in r.keys() if k!='id']
vals=[r[k] for k in cols]
d=dict(zip(cols,vals)); d['quarantine_path']=sys.argv[2]; d['original_path']=sys.argv[3]; d['status']='Quarantined'; import hashlib; d['sha256']=hashlib.sha256(b'GECIS TESTI ICERIGI').hexdigest(); d['size']=len(b'GECIS TESTI ICERIGI')
c.execute('insert into quarantine ('+','.join(d.keys())+') values ('+','.join('?'*len(d))+')', list(d.values())); c.commit()`,
  path.join(SB, 'LocalAppData', 'DeepClean', 'deepclean.db'), QFILE, ORIG]);

// Geçiş öncesi: eski veritabanındaki karantina kayıt sayısı (sqlite3 yoksa python)
const countRows = (db) => execFileSync('python', ['-c', `import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);print(c.execute('select count(*) from quarantine').fetchone()[0])`, db], { encoding: 'utf8' }).trim();
const before = Number(countRows(path.join(SB, 'LocalAppData', 'DeepClean', 'deepclean.db')));
const filesBefore = fs.readdirSync(path.join(SB, 'LocalAppData', 'DeepClean', 'Quarantine')).length;
console.log(`geçiş öncesi: ${before} karantina kaydı, ${filesBefore} karantina dosyası`);

const env = {
  ...process.env, LOCALAPPDATA: path.join(SB, 'LocalAppData'), APPDATA: path.join(SB, 'RoamingAppData'), TEMP: path.join(SB, 'LocalAppData', 'Temp'), TMP: path.join(SB, 'LocalAppData', 'Temp'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`, WEBVIEW2_USER_DATA_FOLDER: path.join(SB, 'WebView2'),
};
const app = spawn(EXE, [], { env, stdio: 'ignore' });
try {
  let t;
  for (let i = 0; i < 60 && !t; i++) {
    try { t = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((x) => x.type === 'page' && !/#(hud|overlay|radial)/.test(x.url)); } catch {}
    if (!t) await sleep(500);
  }
  check('uygulama yeni exe ile açıldı', !!t);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await sleep(2500);

  const L = path.join(SB, 'LocalAppData'), R = path.join(SB, 'RoamingAppData');
  check('yeni veri klasörü oluştu (DiskavoData)', fs.existsSync(path.join(L, 'DiskavoData')));
  check('eski veri klasörü kalmadı (DeepClean)', !fs.existsSync(path.join(L, 'DeepClean')));
  check('veritabanı yeniden adlandırıldı', fs.existsSync(path.join(L, 'DiskavoData', 'diskavo.db')) && !fs.existsSync(path.join(L, 'DiskavoData', 'deepclean.db')));
  check('karantina dosyaları taşındı', fs.readdirSync(path.join(L, 'DiskavoData', 'Quarantine')).length === filesBefore);
  check('ayar klasörü taşındı (Diskavo)', !fs.existsSync(path.join(R, 'DEEP CLEAN')) && (fs.existsSync(path.join(R, 'Diskavo')) || !fs.existsSync(path.join(SRC, 'RoamingAppData', 'DEEP CLEAN'))));
  const bk = fs.readdirSync(path.join(L, 'DiskavoData')).find((n) => n.startsWith('migration-backup-'));
  check('geçiş öncesi yedek duruyor', !!bk && fs.existsSync(path.join(L, 'DiskavoData', bk, 'deepclean.db')));

  const recs = await ev(`window.__TAURI_INTERNALS__.invoke('get_quarantine_records').then(v => JSON.stringify(v), e => 'ERR ' + e)`);
  let list = []; try { list = JSON.parse(recs); } catch { console.log('kayıtlar okunamadı:', String(recs).slice(0, 200)); }
  check('uygulama taşınan veritabanını okuyor', list.length === before, `${list.length}/${before} kayıt`);
  const active = list.filter((r) => r.status === 'Quarantined');
  check('aktif karantina kayıtlarının yolu yeni klasörde ve dosya mevcut', active.every((r) => r.quarantine_path.includes('DiskavoData') && fs.existsSync(r.quarantine_path)), `${active.length} aktif kayıt`);
  check('eklenen gerçek karantina kaydı bulundu', active.length >= 1, `${active.length} aktif kayıt`);
  const mine = active.find((r) => r.quarantine_path.endsWith('gecis_testi.txt'));
  if (mine) {
    const res = await ev(`window.__TAURI_INTERNALS__.invoke('restore_quarantine', { recordId: ${JSON.stringify(mine.id)} }).then(v => 'OK ' + JSON.stringify(v).slice(0, 80), e => 'ERR ' + e)`);
    check('taşınan kayıttan dosya geri yüklenebiliyor', fs.existsSync(ORIG) && fs.readFileSync(ORIG, 'utf8') === 'GECIS TESTI ICERIGI', String(res).slice(0, 120));
  }
  check('hiçbir kayıtta eski yol kalmadı', list.every((r) => !r.quarantine_path.includes(path.sep + 'DeepClean' + path.sep)));
} finally {
  try { app.kill(); } catch {}
  try { execFileSync('taskkill', ['/IM', 'diskavo.exe', '/F'], { stdio: 'ignore' }); } catch {}
}
console.log(`\nTOPLAM ${pass + fail}  GEÇTİ ${pass}  KALDI ${fail}`);
process.exit(fail ? 1 : 0);
