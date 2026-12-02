// Diskavo uçtan uca fonksiyonel test düzeneği.
// Release exe'yi izole bir sandbox ortamında (LOCALAPPDATA/APPDATA/USERPROFILE/TEMP
// yönlendirilmiş) başlatır, WebView2 DevTools (CDP) üzerinden gerçek Tauri IPC
// komutlarını çağırır ve sonuçları dosya sistemi / kayıt defteri üzerinden doğrular.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const EXE = process.env.DC_EXE || path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..', '..', 'src-tauri', 'target', 'release', 'diskavo.exe');
const PORT = 9400 + Math.floor(Math.random() * 300);
const SB = path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), 'sandbox');

const LAD = path.join(SB, 'LocalAppData');
const RAD = path.join(SB, 'RoamingAppData');
// USERPROFILE gerçek kalır (değişirse WebView2 açılmıyor). Başka-profil engeli var olmayan
// bir yol ile test edilir: kontrol, varlık kontrolünden ÖNCE çalışır.
const FOREIGN_FILE = String.raw`C:\Users\e2e_olmayan_kullanici\gizli.txt`;
const TEMP = path.join(LAD, 'Temp');
const DOCS = path.join(SB, 'Belgeler');
const EXPORTS = path.join(SB, 'exports');
const STARTUP_DIR = path.join(RAD, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const APPROVED_RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
const APPROVED_FOLDER = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder';
const REG_NAME = 'DeepCleanE2E';
const STARTUP_FILE = 'DeepCleanE2E_baslangic.url';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 86400;
const now = Math.floor(Date.now() / 1000);

function write(p, content, ageDays = 0) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  if (ageDays) {
    const t = now - ageDays * DAY;
    fs.utimesSync(p, t, t);
  }
  return p;
}
const reg = (args) => {
  try {
    return execFileSync('reg', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  } catch (e) {
    return null;
  }
};

// ---------------------------------------------------------------- fixtures
fs.rmSync(SB, { recursive: true, force: true });
const big = Buffer.alloc(3 * 1024 * 1024, 7);
const dupContent = Buffer.alloc(200 * 1024, 42);
write(path.join(DOCS, 'büyük_video_ğüşiöç.mp4'), big);
write(path.join(DOCS, 'rapor.pdf'), 'pdf içerik');
write(path.join(DOCS, 'alt', 'derin', 'not.txt'), 'derin not');
write(path.join(DOCS, 'kopyalar', 'a', 'foto.jpg'), dupContent);
write(path.join(DOCS, 'kopyalar', 'b', 'foto.jpg'), dupContent);
write(path.join(DOCS, 'kopyalar', 'c', 'farkli_isim.jpg'), dupContent);
write(path.join(DOCS, 'kopyalar', 'd', 'foto.jpg'), Buffer.alloc(200 * 1024, 43)); // aynı ad, farklı içerik
write(path.join(DOCS, 'kurulum.exe'), 'MZ fake');

const oldTemp = write(path.join(TEMP, 'eski_kalinti.tmp'), Buffer.alloc(50 * 1024, 1), 3);
const newTemp = write(path.join(TEMP, 'yeni_aktif.tmp'), Buffer.alloc(10 * 1024, 1));
write(path.join(LAD, 'CrashDumps', 'app.exe.1234.dmp'), Buffer.alloc(80 * 1024, 2));
write(path.join(LAD, 'D3DSCache', 'abc', 'cache.idx'), Buffer.alloc(20 * 1024, 3));
write(path.join(LAD, 'Google', 'Chrome', 'User Data', 'Default', 'Cache', 'Cache_Data', 'f_000001'), Buffer.alloc(30 * 1024, 4));
write(path.join(RAD, 'npm-cache', '_cacache', 'x'), Buffer.alloc(15 * 1024, 5));
write(path.join(STARTUP_DIR, STARTUP_FILE), '[InternetShortcut]\r\nURL=about:blank\r\n');
fs.mkdirSync(EXPORTS, { recursive: true });

// Kayıt defteri: zararsız test Run değeri (var olmayan exe)
reg(['add', RUN_KEY, '/v', REG_NAME, '/t', 'REG_SZ', '/d', `"${path.join(SB, 'yok.exe')}"`, '/f']);

// ---------------------------------------------------------------- launch
const env = {
  ...process.env,
  LOCALAPPDATA: LAD,
  APPDATA: RAD,
  TEMP,
  TMP: TEMP,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  // Ayrı WebView2 profili: kullanıcının açık Diskavo örneğinin tarayıcı sürecine bağlanmayı önler
  WEBVIEW2_USER_DATA_FOLDER: path.join(SB, 'WebView2'),
};
const app = spawn(EXE, [], { env, stdio: 'ignore' });
const killApp = () => {
  try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
};

let ws;
try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    try {
      const t = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      page = t.find((x) => x.type === 'page');
    } catch {}
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('WebView2 sayfası bulunamadı');

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  const exceptions = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === 'Runtime.exceptionThrown') {
      exceptions.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const i = ++id;
      pending.set(i, resolve);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  await send('Runtime.enable');
  for (let i = 0; i < 40; i++) {
    const r = await send('Runtime.evaluate', { expression: '!!window.__TAURI_INTERNALS__ && document.readyState', returnByValue: true });
    if (r.result?.result?.value === 'complete') break;
    await sleep(250);
  }

  // invoke helper: { ok, value } | { ok:false, error }
  const call = async (cmd, args = {}) => {
    const expr = `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})
      .then(v => JSON.stringify({ ok: true, value: v === undefined ? null : v }), e => JSON.stringify({ ok: false, error: String(e) }))`;
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    const v = r.result?.result?.value;
    return v ? JSON.parse(v) : { ok: false, error: 'evaluate failed: ' + JSON.stringify(r).slice(0, 200) };
  };

  // ------------------------------------------------------------ 1. sistem
  const elev = await call('is_elevated');
  check('is_elevated yanıt veriyor', elev.ok && typeof elev.value === 'boolean', String(elev.value));
  const adm = await call('get_admin_scan_state');
  check('get_admin_scan_state', adm.ok && 'pending_path' in adm.value, JSON.stringify(adm.value));
  const drives = await call('get_drives');
  check('get_drives sürücü listeler', drives.ok && drives.value.length > 0 && drives.value.every((d) => d.total_bytes >= d.used_bytes),
    drives.ok ? drives.value.map((d) => d.mount_point).join(',') : drives.error);

  // ------------------------------------------------------------ 2. tarama
  const scan = await call('start_scan', { path: DOCS });
  const sv = scan.value || {};
  check('start_scan tamamlanır', scan.ok, scan.error || `${sv.total_files} dosya`);
  check('tarama dosya sayısı doğru (8)', sv.total_files === 8, String(sv.total_files));
  check('en büyük dosya Unicode adla ilk sırada', sv.top_files?.[0]?.name === 'büyük_video_ğüşiöç.mp4', sv.top_files?.[0]?.name);
  check('kategori: mp4 → Video', sv.top_files?.[0]?.category === 'Video');
  check('klasör boyutları toplanıyor', (sv.top_folders || []).some((f) => f.name === 'kopyalar' && f.size >= 800 * 1024));
  check('tarama hatasız', (sv.errors || []).length === 0, (sv.errors || []).join('; '));

  const missing = await call('start_scan', { path: path.join(SB, 'olmayan_klasor') });
  check('olmayan yol taranınca çökmez ve hata raporlar', missing.ok && missing.value.total_files === 0 && missing.value.errors.length > 0,
    missing.ok ? missing.value.errors[0] : missing.error);

  // İptal: büyük bir ağaç (C:\Windows\WinSxS) taranırken iptal
  const cancelExpr = `(async () => {
    const T = window.__TAURI_INTERNALS__;
    const p = T.invoke('start_scan', { path: 'C:\\\\Windows' });
    await new Promise(r => setTimeout(r, 400));
    await T.invoke('cancel_scan');
    const t0 = performance.now();
    const r = await p;
    return JSON.stringify({ files: r.total_files, waitMs: Math.round(performance.now() - t0), ms: r.duration_ms });
  })()`;
  const cr = await send('Runtime.evaluate', { expression: cancelExpr, awaitPromise: true, returnByValue: true });
  const cv = JSON.parse(cr.result?.result?.value || '{}');
  check('cancel_scan taramayı hızla durdurur', cv.waitMs !== undefined && cv.waitMs < 3000, JSON.stringify(cv));

  // İlerleme olayları (uzun tarama: C:\Windows ilk 1.5 sn)
  const progExpr = `(async () => {
    const T = window.__TAURI_INTERNALS__;
    const ev = [];
    const cb = T.transformCallback(e => ev.push(e.payload));
    const id = await T.invoke('plugin:event|listen', { event: 'scan-progress', target: { kind: 'Any' }, handler: cb });
    const p = T.invoke('start_scan', { path: 'C:\\\\Windows' });
    await new Promise(r => setTimeout(r, 1500));
    await T.invoke('cancel_scan');
    await p;
    await T.invoke('plugin:event|unlisten', { event: 'scan-progress', eventId: id });
    return JSON.stringify({ n: ev.length, last: ev.length ? ev[ev.length-1].scanned_files : 0 });
  })()`;
  const pr = JSON.parse((await send('Runtime.evaluate', { expression: progExpr, awaitPromise: true, returnByValue: true })).result?.result?.value || '{}');
  check('scan-progress olayları ~150 ms aralıkla gelir', pr.n >= 3, JSON.stringify(pr));

  // Son tarama sonucu iptal edilen C:\Windows taraması oldu; asıl fixture'ı yeniden tara
  const scan2 = await call('start_scan', { path: DOCS });
  const topFiles = scan2.value.top_files;

  // ------------------------------------------------------------ 3. yinelenenler
  const dup = await call('find_duplicates', { path: DOCS, minSizeBytes: 1024 });
  const groups = dup.value?.groups || [];
  check('find_duplicates tamamlanır', dup.ok, dup.error || `${groups.length} grup`);
  check('tek grup, 3 kopya (farklı isim dahil, aynı ad/farklı içerik hariç)',
    groups.length === 1 && groups[0].files.length === 3 && !groups[0].files.some((f) => f.path.includes(`${path.sep}d${path.sep}`)),
    JSON.stringify(groups.map((g) => g.files.map((f) => path.relative(DOCS, f.path)))));
  check('israf edilen bayt = 2 × 200 KB', dup.value?.total_wasted_bytes === 2 * 200 * 1024, String(dup.value?.total_wasted_bytes));

  // ------------------------------------------------------------ 4. dosya açma güvenliği
  const ex = await call('open_file', { filePath: path.join(DOCS, 'kurulum.exe') });
  check('open_file .exe reddeder', !ex.ok && ex.error.includes('GÜVENLİK'), ex.error);
  const nf = await call('open_file', { filePath: path.join(DOCS, 'yok.txt') });
  check('open_file olmayan dosyada hata', !nf.ok, nf.error);
  // Olmayan dosyada üst klasörü açmak tasarım gereği (Explorer penceresi açar); testte yalnızca boş yol denenir.
  const oe = await call('open_in_explorer', { filePath: '' });
  check('open_in_explorer boş yolda hata', !oe.ok, oe.error);

  // ------------------------------------------------------------ 5. karantina (tarama meta verisiyle)
  const video = topFiles.find((f) => f.name.startsWith('büyük_video'));
  const pdf = topFiles.find((f) => f.name === 'rapor.pdf');
  // pdf taramadan sonra değişsin → reddedilmeli
  fs.writeFileSync(pdf.path, 'pdf içerik DEĞİŞTİ ve uzadı');
  const q = await call('quarantine_files', {
    items: [
      { path: video.path, expected_size: video.size, expected_modified: video.modified_timestamp },
      { path: pdf.path, expected_size: pdf.size, expected_modified: pdf.modified_timestamp },
      { path: FOREIGN_FILE, expected_size: null, expected_modified: null },
      { path: 'C:\\Windows\\System32\\notepad.exe', expected_size: null, expected_modified: null },
    ],
  });
  check('quarantine_files: yalnız geçerli dosya taşınır (1/4)', q.ok && q.value.affected_count === 1, q.ok ? q.value.message : q.error);
  check('değişmiş dosya reddedilir', q.value?.errors.some((e) => e.includes('değişmiş')), '');
  check('başka kullanıcı profili reddedilir', q.value?.errors.some((e) => e.includes('başka bir kullanıcının')), '');
  check('System32 reddedilir', q.value?.errors.some((e) => e.includes('kritik')), '');
  check('karantina alan açmış gibi göstermez (freed_bytes=0)', q.value?.freed_bytes === 0);
  check('kaynak dosya taşındı', !fs.existsSync(video.path));
  check('değişmiş pdf yerinde', fs.existsSync(pdf.path));

  // Aynı adlı kopyaları karantinaya al (çakışma regresyonu)
  const dupFiles = groups[0].files.filter((f) => f.name === 'foto.jpg');
  const q2 = await call('quarantine_files', {
    items: dupFiles.map((f) => ({ path: f.path, expected_size: f.size, expected_modified: f.modified_timestamp })),
  });
  check('aynı adlı iki foto.jpg karantinaya alınır', q2.ok && q2.value.affected_count === 2, q2.value?.message);

  let recs = (await call('get_quarantine_records')).value;
  const qPaths = new Set(recs.map((r) => r.quarantine_path));
  check('her kaydın karantina yolu benzersiz', qPaths.size === recs.length && recs.every((r) => fs.existsSync(r.quarantine_path)), `${recs.length} kayıt`);
  check('karantina klasörü sandbox içinde', recs.every((r) => r.quarantine_path.startsWith(path.join(LAD, 'DiskavoData', 'Quarantine'))));

  // Geri yükleme + çakışma
  const vRec = recs.find((r) => r.original_path === video.path);
  fs.writeFileSync(video.path, 'kullanıcı yeni dosya oluşturdu');
  const conflict = await call('restore_quarantine', { recordId: vRec.id });
  check('geri yüklemede hedef çakışması engellenir', !conflict.ok && conflict.error.includes('HEDEF ÇAKIŞMASI'), conflict.error);
  check('çakışmada mevcut dosya korunur', fs.readFileSync(video.path, 'utf8') === 'kullanıcı yeni dosya oluşturdu');
  fs.rmSync(video.path);
  const restore = await call('restore_quarantine', { recordId: vRec.id });
  check('restore_quarantine dosyayı içeriğiyle geri getirir', restore.ok && fs.statSync(video.path).size === big.length, restore.error);
  const again = await call('restore_quarantine', { recordId: vRec.id });
  check('aynı kayıt ikinci kez geri yüklenemez', !again.ok);

  // Kalıcı silme
  const fRec = recs.find((r) => r.original_path === dupFiles[0].path);
  const del = await call('delete_quarantine_permanent', { recordId: fRec.id });
  check('delete_quarantine_permanent açılan baytı döndürür', del.ok && del.value === 200 * 1024, String(del.value ?? del.error));
  check('kalıcı silinen dosya diskten kalktı', !fs.existsSync(fRec.quarantine_path));
  const delRestored = await call('delete_quarantine_permanent', { recordId: vRec.id });
  check('geri yüklenmiş kayıt kalıcı silinemez', !delRestored.ok, delRestored.error);
  recs = (await call('get_quarantine_records')).value;
  check('kayıt durumları doğru', recs.find((r) => r.id === vRec.id).status === 'Restored' && recs.find((r) => r.id === fRec.id).status === 'PermanentlyDeleted');

  // ------------------------------------------------------------ 6. temizlik önerileri
  const cs = await call('get_cleanup_recommendations');
  const ids = (cs.value?.candidates || []).map((c) => c.id).sort();
  const SANDBOX_IDS = ['chrome_cache', 'crash_dumps', 'd3d_cache', 'npm_cache', 'user_temp'];
  check('get_cleanup_recommendations sandbox adaylarını bulur', cs.ok && SANDBOX_IDS.every((i) => ids.includes(i)), ids.join(','));
  const temp = cs.value.candidates.find((c) => c.id === 'user_temp');
  check('Temp adayı yalnız 24 saatten eski dosyayı sayar', temp && temp.size === 50 * 1024, String(temp?.size));
  const dlc = cs.value.candidates.find((c) => c.id === 'old_downloads');
  check('İndirilenler (gerçek klasör, salt okunur) varsa yüksek risk ve varsayılan seçili değil', !dlc || (!dlc.is_selected_by_default && dlc.risk_level === 'High'), dlc ? dlc.path : 'aday yok');
  check('risk toplamları tutarlı',
    cs.value.low_risk_bytes + cs.value.medium_risk_bytes + cs.value.high_risk_bytes === cs.value.estimated_reclaimable_bytes);

  // old_downloads GERÇEK kullanıcı klasörü olduğu için temizlenmez
  const clean = await call('clean_candidates', { candidateIds: SANDBOX_IDS });
  check('clean_candidates çalışır', clean.ok && clean.value.success, clean.ok ? clean.value.message : clean.error);
  check('eski temp dosyası taşındı, yenisi yerinde', !fs.existsSync(oldTemp) && fs.existsSync(newTemp));
  check('aday klasörleri silinmedi (yalnız dosyalar)', fs.existsSync(path.join(LAD, 'CrashDumps')) && fs.existsSync(path.join(RAD, 'npm-cache')));
  const cs2 = await call('get_cleanup_recommendations');
  check('temizlik sonrası sandbox önerileri boşalır', cs2.ok && !cs2.value.candidates.some((c) => SANDBOX_IDS.includes(c.id)), cs2.value?.candidates.map((c) => c.id).join(','));
  const bad = await call('clean_candidates', { candidateIds: ['../../etc'] });
  check('bilinmeyen aday kimliği reddedilir', !bad.ok, bad.error);

  // ------------------------------------------------------------ 7. geçmiş + raporlar
  const hist = await call('get_scan_history');
  check('get_scan_history kayıt döndürür', hist.ok && hist.value.some((h) => h.root_path === DOCS), `${hist.value?.length} kayıt`);

  // export komutları "son sonuç"ları kullanır: cleanup için yeniden analiz edilmiş boş özet var
  for (const type of ['scan', 'duplicates', 'cleanup', 'quarantine']) {
    const csvPath = path.join(EXPORTS, `${type}.csv`);
    const jsonPath = path.join(EXPORTS, `${type}.json`);
    const c = await call('export_report_csv', { reportType: type, savePath: csvPath });
    const j = await call('export_report_json', { reportType: type, savePath: jsonPath });
    let csvOk = false, jsonOk = false;
    try {
      const buf = fs.readFileSync(csvPath);
      csvOk = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf; // UTF-8 BOM (Excel)
    } catch {}
    try {
      JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      jsonOk = true;
    } catch {}
    check(`rapor ${type}: CSV (BOM) + JSON geçerli`, c.ok && j.ok && csvOk && jsonOk, (c.error || '') + (j.error || ''));
  }
  const scanCsv = fs.readFileSync(path.join(EXPORTS, 'scan.csv'), 'utf8');
  check('CSV Türkçe karakterleri korur', scanCsv.includes('büyük_video_ğüşiöç.mp4'));
  const badType = await call('export_report_csv', { reportType: 'xyz', savePath: path.join(EXPORTS, 'x.csv') });
  check('geçersiz rapor türü reddedilir', !badType.ok);

  // ------------------------------------------------------------ 8. başlangıç programları
  const so = await call('get_startup_overview');
  const items = so.value?.items || [];
  const regItem = items.find((i) => i.name === REG_NAME);
  const folderItem = items.find((i) => (i.name || '').startsWith('DeepCleanE2E_baslangic'));
  check('get_startup_overview test Run değerini listeler', so.ok && !!regItem, so.error || `${items.length} öğe`);
  check('get_startup_overview başlangıç klasörü dosyasını listeler', !!folderItem, items.filter((i) => /startup|klas/i.test(i.location || '')).map((i) => i.name).join(','));

  for (const [label, item] of [['Run', regItem], ['Klasör', folderItem]]) {
    if (!item) continue;
    const off = await call('set_startup_item_enabled', { itemKey: item.id, enabled: false });
    const mid = (await call('get_startup_overview')).value.items.find((i) => i.id === item.id);
    const on = await call('set_startup_item_enabled', { itemKey: item.id, enabled: true });
    const end = (await call('get_startup_overview')).value.items.find((i) => i.id === item.id);
    check(`başlangıç ${label}: devre dışı → etkin döngüsü`, off.ok && off.value.success && mid && !mid.is_enabled && on.value?.success && end?.is_enabled,
      `${off.value?.message || off.error} / ${on.value?.message || on.error}`);
  }
  check('Run değeri silinmedi (yalnız StartupApproved kullanıldı)', reg(['query', RUN_KEY, '/v', REG_NAME]) !== null);
  check('başlangıç klasörü dosyası yerinde', fs.existsSync(path.join(STARTUP_DIR, STARTUP_FILE)));
  const prot = items.find((i) => i.is_protected);
  if (prot) {
    const pOff = await call('set_startup_item_enabled', { itemKey: prot.id, enabled: false });
    check('korumalı öğe devre dışı bırakılamaz', !(pOff.value?.success), prot.name);
  }
  const so2 = (await call('get_startup_overview')).value; check('denetim kaydı tutuluyor (4 değişiklik)', so2.recent_changes.filter((c) => c.item_name.startsWith('DeepCleanE2E')).length >= 4, String(so2.recent_changes.length));

  check('test boyunca yakalanmamış JS istisnası yok', exceptions.length === 0, exceptions.slice(0, 2).join(' | '));
} catch (e) {
  check('düzenek', false, String(e?.stack || e));
} finally {
  try { ws?.close(); } catch {}
  killApp();
  // kayıt defteri temizliği
  reg(['delete', RUN_KEY, '/v', REG_NAME, '/f']);
  reg(['delete', APPROVED_RUN, '/v', REG_NAME, '/f']);
  reg(['delete', APPROVED_FOLDER, '/v', STARTUP_FILE, '/f']);
  const leftovers = [reg(['query', RUN_KEY, '/v', REG_NAME]), reg(['query', APPROVED_RUN, '/v', REG_NAME]), reg(['query', APPROVED_FOLDER, '/v', STARTUP_FILE])];
  console.log('REGISTRY_CLEAN', leftovers.every((x) => x === null));
  const failed = results.filter((r) => !r.ok);
  console.log(`\nTOPLAM ${results.length}  GEÇTİ ${results.length - failed.length}  KALDI ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
}
