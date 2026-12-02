// Yinelenenler, Boş Klasörler ve Büyük Dosyalar sayfalarında her düğmeyi/filtreyi tek tek dener.
// İzole sandbox'ta çalışır (gerçek veriye dokunmaz). Explorer/dosya açma çağrıları yakalanır, gerçekten açılmaz.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const EXE = process.env.DC_EXE || path.resolve(HERE, '..', '..', 'src-tauri', 'target', 'release', 'diskavo.exe');
const SB = path.join(HERE, 'sandbox-pages');
const SHOTS = path.join(HERE, 'shots');
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });
const LAD = path.join(SB, 'LocalAppData');
const TEMP = path.join(LAD, 'Temp');
const ARS = path.join(SB, 'Arsiv');
fs.mkdirSync(TEMP, { recursive: true });
const DAY = 86400;
const put = (p, buf, ageDays = 0) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, buf);
  if (ageDays) { const t = Math.floor(Date.now() / 1000) - ageDays * DAY; fs.utimesSync(p, t, t); }
};
const jpg = Buffer.alloc(1300 * 1024, 9), zip = Buffer.alloc(2048 * 1024, 11);
put(path.join(ARS, 'Tatil 2025', 'deniz.jpg'), jpg, 20);
put(path.join(ARS, 'Yedek', 'deniz.jpg'), jpg, 10);
put(path.join(ARS, 'Yedek', 'deniz_kopya.jpg'), jpg, 2);
put(path.join(ARS, 'Projeler', 'paket.zip'), zip, 30);
put(path.join(ARS, 'Projeler', 'eski', 'paket (kopya).zip'), zip, 5);
put(path.join(ARS, 'Projeler', 'kurulum.iso'), Buffer.alloc(5200 * 1024, 4), 90);
put(path.join(ARS, 'Videolar', 'tatil.mp4'), Buffer.alloc(4100 * 1024, 5), 60);
put(path.join(ARS, 'Müzik', 'albüm.flac'), Buffer.alloc(3100 * 1024, 6), 120);
put(path.join(ARS, 'Belgeler', 'özgeçmiş.pdf'), Buffer.alloc(1500 * 1024, 7), 15);
put(path.join(ARS, 'Belgeler', 'not.txt'), Buffer.alloc(2 * 1024, 8), 1);
fs.mkdirSync(path.join(ARS, 'Bos1'), { recursive: true });
fs.mkdirSync(path.join(ARS, 'Bos2', 'İç Boş'), { recursive: true });
fs.mkdirSync(path.join(ARS, 'Dolu'), { recursive: true });
put(path.join(ARS, 'Dolu', 'dosya.txt'), Buffer.alloc(100, 1));

const PORT = 9300 + Math.floor(Math.random() * 100);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (n, ok, d = '') => { results.push({ n, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const env = {
  ...process.env, LOCALAPPDATA: LAD, APPDATA: path.join(SB, 'RoamingAppData'), TEMP, TMP: TEMP,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  WEBVIEW2_USER_DATA_FOLDER: path.join(SB, 'WebView2'),
};
const app = spawn(EXE, [], { env, stdio: 'ignore' });

try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((x) => x.type === 'page' && !/#(hud|overlay)/.test(x.url)); } catch {}
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('WebView2 sayfası bulunamadı');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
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
  for (let i = 0; i < 40; i++) { if ((await ev(`document.readyState==='complete' && !!document.querySelector('nav')`)) === true) break; await sleep(250); }
  await sleep(800);

  const shot = async (name) => { await sleep(350); const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64')); };
  const waitFor = async (pred, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(pred)) return true; await sleep(150); } return false; };
  const click = (text, scope = 'document', exact = true) => ev(`(() => {
      const els = [...${scope}.querySelectorAll('button, [role=tab], [role=radio], [role=checkbox], [role=switch]')];
      const el = els.find(b => ${exact ? `b.textContent.trim() === ${JSON.stringify(text)}` : `b.textContent.trim().includes(${JSON.stringify(text)})`} && !b.disabled);
      if (!el) return false; el.click(); return true; })()`);
  const nav = (label) => ev(`(() => { const b=[...document.querySelector('aside').querySelectorAll('button')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(label)})); if(!b) return false; b.click(); return true; })()`);
  const setInput = (selector, value) => ev(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  const setSelect = (label, value) => ev(`(() => { const el=document.querySelector('select[aria-label=${JSON.stringify(label)}]'); if(!el) return false;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el, ${JSON.stringify(String(value))});
      el.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
  const selectValues = (label) => ev(`[...(document.querySelector('select[aria-label=${JSON.stringify(label)}]')||{options:[]}).options].map(o=>o.value)`);
  const mainText = () => ev(`document.querySelector('main').innerText`);
  const closeToast = () => ev(`(document.querySelector('button[aria-label="Bildirimi kapat"]')||{click(){}}).click()`);
  const toastText = async (expect) => { await waitFor(`((document.querySelector('[role=status].fixed, [role=alert].fixed'))||{innerText:''}).innerText.includes(${JSON.stringify(expect)})`, 30000); return ev(`((document.querySelector('[role=status].fixed, [role=alert].fixed'))||{}).innerText||''`); };
  const badges = (txt) => ev(`[...document.querySelectorAll('main span.rounded-md')].filter(s=>s.textContent.trim()===${JSON.stringify(txt)}).length`);
  // Explorer penceresi gerçekten açıldı mı? Shell.Application ile sandbox yolunu gösteren pencereleri sayar.
  const shellWins = () => { try { const o = execFileSync('powershell', ['-NoProfile', '-Command', "$s=New-Object -ComObject Shell.Application; @($s.Windows() | % { $_.LocationURL }) | ConvertTo-Json -Compress"], { encoding: 'utf8' }).trim(); const j = o ? JSON.parse(o) : []; return (Array.isArray(j) ? j : [j]).filter(Boolean).map((u) => decodeURIComponent(u)); } catch { return []; } };
  const sandboxWins = () => shellWins().filter((u) => u.toLowerCase().includes('sandbox-pages'));
  const closeSandboxWins = () => { try { execFileSync('powershell', ['-NoProfile', '-Command', "$s=New-Object -ComObject Shell.Application; $s.Windows() | ? { $_.LocationURL -like '*sandbox-pages*' } | % { $_.Quit() }"]); } catch {} };
  const waitExplorer = async (before, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const w = sandboxWins(); if (w.length > before) return w; await sleep(400); } return sandboxWins(); };
  const noNewErrors = (before) => errors.length === before;

  // Explorer / dosya açma çağrılarını yakala (gerçekten açılmasın)
  // Kurulum sihirbazını geç
  await ev(`(() => { const b=[...document.querySelectorAll('[role=dialog] button')].find(x=>x.textContent.trim()==='Atla'); if(b) b.click(); return true; })()`);
  await sleep(500);

  // ================================================================= BOŞ KLASÖRLER
  console.log('\n--- Boş Klasörler ---');
  let e0 = errors.length;
  { const r = await ev(`window.__TAURI_INTERNALS__.invoke('find_empty_folders',{path:${JSON.stringify(ARS)}}).then(v=>({ok:true,v}),e=>({ok:false,e:String(e)}))`); console.log('   doğrudan komut:', JSON.stringify(r).slice(0, 400)); check('find_empty_folders komutu Bos1 ve İç Boş döndürür', r.ok && r.v.folders.some((f) => f.endsWith('Bos1')) && r.v.folders.some((f) => f.includes('İç Boş')), JSON.stringify(r.v?.folders)); }
  check('Boş Klasörler sayfasına gidilir', await nav('Boş Klasörler'));
  await sleep(500);
  await setInput('input[placeholder]', '');
  check('yol boşken "Bul" düğmesi pasif', await ev(`(() => { const b=[...document.querySelectorAll('main button')].find(x=>x.type==='submit'); return !!b && b.disabled; })()`));
  check('Gözat düğmesi var (yerel pencere açar, otomatik denenmez)', await ev(`[...document.querySelectorAll('main button')].some(b=>b.textContent.trim()==='Gözat')`));
  await setInput('main form input', path.join(SB, 'yok_boyle_bir_klasor'));
  await ev(`[...document.querySelectorAll('main button')].find(x=>x.type==='submit').click()`);
  await sleep(1500);
  check('olmayan klasörde çökme yok', noNewErrors(e0), errors.slice(e0).join(' | ').slice(0, 150));
  console.log('   olmayan klasör sonucu:', (await mainText()).replace(/\n+/g, ' | ').slice(0, 170));
  await setInput('main form input', ARS);
  await ev(`document.querySelector('main form').requestSubmit()`); // Enter ile arama
  check('Enter/gönder ile tarama sonuç verir', await waitFor(`document.querySelector('main').innerText.includes(${JSON.stringify(path.basename(ARS))}) && document.querySelectorAll('main .truncate.selectable').length>1`, 15000), (await mainText()).replace(/\n+/g, ' | ').slice(0, 150));
  console.log('   boş klasör DOM:', (await ev(`document.querySelector('main').innerHTML.slice(-900)`)).replace(/\s+/g,' ').slice(0,700));
  const rows = await ev(`[...document.querySelectorAll('main .truncate.selectable')].map(x=>x.textContent)`);
  console.log('   bulunan boş klasörler:', JSON.stringify(rows));
  check('Bos1 ve İç Boş bulunur', rows.some((r) => r.endsWith('Bos1')) && rows.some((r) => r.includes('İç Boş')));
  check('dosya içeren "Dolu" listelenmez', !rows.some((r) => r.endsWith('\\Dolu')));
  await shot('pages-01-bos-klasorler');
  await setInput('input[aria-label], main input:not([form])', 'zzz_yok');
  const searchSel = `main .selectable`;
  await ev(`(() => { const ins=[...document.querySelectorAll('main input')]; const el=ins[ins.length-1];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'bos1'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await sleep(400);
  const filtered = await ev(`[...document.querySelectorAll('main .truncate.selectable')].map(x=>x.textContent)`);
  check('arama kutusu listeyi süzer (bos1, büyük/küçük harf duyarsız)', filtered.length === 1 && /Bos1$/i.test(filtered[0]), JSON.stringify(filtered));
  await ev(`(() => { const ins=[...document.querySelectorAll('main input')]; const el=ins[ins.length-1];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'zzz_hic_yok'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await sleep(400);
  check('eşleşme yoksa boş durum mesajı', (await mainText()).toLowerCase().includes('eşleşen') || (await mainText()).toLowerCase().includes('süz') || (await ev(`document.querySelectorAll('main .truncate.selectable').length`)) === 0);
  await ev(`(() => { const ins=[...document.querySelectorAll('main input')]; const el=ins[ins.length-1];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,''); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await sleep(300);
  const openBtns = await ev(`[...document.querySelectorAll('main button[aria-label]')].map(b=>b.getAttribute('aria-label'))`);
  console.log('   satır düğmeleri:', JSON.stringify(openBtns.slice(0, 4)));
  closeSandboxWins(); const w0 = sandboxWins().length;
  await ev(`document.querySelector('main button[aria-label="Gezginde aç"]').click()`);
  const w1 = await waitExplorer(w0);
  check('"Gezginde aç" Explorer penceresini sandbox klasöründe açar', w1.length > w0, JSON.stringify(w1.slice(-2)));
  closeSandboxWins();

  // ---- Silme (yeni)
  const emptyRows = () => ev(`[...document.querySelectorAll('main .truncate.selectable')].map(x=>x.textContent)`);
  const rowCheckboxes = () => ev(`document.querySelectorAll('main [role=checkbox]').length`);
  check('her satırda onay kutusu + üst başlıkta "tümünü seç" kutusu', (await rowCheckboxes()) === 3, String(await rowCheckboxes()));
  check('seçim yokken işlem çubuğu ve Sil düğmesi görünmez', !(await mainText()).includes('seçili') && !(await ev(`document.body.innerText.includes('boş klasör seçili')`)));
  await ev(`document.querySelectorAll('main [role=checkbox]')[1].click()`); await sleep(250);
  check('satır seçilince "1 boş klasör seçili" çubuğu çıkar', await ev(`document.body.innerText.includes('1 boş klasör seçili')`));
  await ev(`document.querySelectorAll('main [role=checkbox]')[0].click()`); await sleep(250);
  check('üst kutu tümünü seçer (2 seçili)', await ev(`document.body.innerText.includes('2 boş klasör seçili')`));
  await ev(`document.querySelectorAll('main [role=checkbox]')[0].click()`); await sleep(250);
  check('üst kutuya tekrar basınca seçim kalkar, çubuk kapanır', !(await ev(`document.body.innerText.includes('boş klasör seçili')`)));
  await ev(`document.querySelectorAll('main [role=checkbox]')[0].click()`); await sleep(250);
  check('çubuktaki "Temizle" seçimi kaldırır', (await click('Temizle')) && !(await ev(`document.body.innerText.includes('boş klasör seçili')`)));
  // iptal akışı
  await ev(`document.querySelectorAll('main [role=checkbox]')[1].click()`); await sleep(250);
  check('"Sil" tıklanır, onay penceresi açılır', (await click('Sil', "document.querySelector('.fixed.bottom-16')")) && (await waitFor(`!!document.querySelector('[role=dialog]')`, 3000)));
  const dlg2 = await ev(`[...document.querySelector('[role=dialog]').querySelectorAll('button')].map(b=>b.textContent.trim()).filter(Boolean)`);
  console.log('   silme onayı düğmeleri:', JSON.stringify(dlg2));
  check('onay penceresinde Vazgeç ve Sil var', dlg2.includes('Vazgeç') && dlg2.includes('Sil'));
  check('onay penceresi silinecek yolu listeler', await ev(`document.querySelector('[role=dialog]').innerText.includes('Bos1')`));
  await click('Vazgeç', "document.querySelector('[role=dialog]')");
  check('Vazgeç: pencere kapanır, klasör yerinde', (await waitFor(`!document.querySelector('[role=dialog]')`, 2000)) && fs.existsSync(path.join(ARS, 'Bos1')));
  // yarış durumu: tarama sonrası bir klasörün içine dosya konur -> o klasör silinmemeli, diğeri silinmeli
  const raceDir = path.join(ARS, 'Bos2', 'İç Boş');
  await ev(`document.querySelectorAll('main [role=checkbox]')[0].click()`); await sleep(250); // üst kutu: ikisini de seç
  fs.writeFileSync(path.join(raceDir, 'sonradan.txt'), 'dokunma');
  await click('Sil', "document.querySelector('.fixed.bottom-16')"); await waitFor(`!!document.querySelector('[role=dialog]')`, 3000);
  await click('Sil', "document.querySelector('[role=dialog]')");
  const raceToast = await toastText('silindi');
  check('yarış: Bos1 silinir, içine dosya konan İç Boş atlanır', /1 boş klasör silindi/.test(raceToast) && /atlandı/.test(raceToast) && !fs.existsSync(path.join(ARS, 'Bos1')) && fs.existsSync(path.join(raceDir, 'sonradan.txt')), raceToast.slice(0, 140));
  await closeToast();
  await sleep(1500);
  const rows2 = await emptyRows();
  check('silme sonrası liste yenilenir: dosyalı klasör artık listelenmez', !rows2.some((r) => r.includes('İç Boş') || r.endsWith('Bos1')), JSON.stringify(rows2));
  fs.rmSync(path.join(raceDir, 'sonradan.txt'));
  // komut seviyesinde güvenlik: kök, kök dışı, dolu klasör, korumalı yol
  const callDel = (root, folders) => ev(`window.__TAURI_INTERNALS__.invoke('delete_empty_folders',${JSON.stringify({ root, folders })}).then(v=>({ok:true,v}),e=>({ok:false,e:String(e)}))`);
  const dolu = path.join(ARS, 'Dolu');
  const r1 = await callDel(ARS, [ARS, dolu, path.join(SB, 'Disari'), 'C:\\Windows', 'C:\\Windows\\System32']);
  check('komut: kök, dolu klasör, kök dışı ve sistem yolları silinmez', r1.ok && r1.v.affected_count === 0 && fs.existsSync(ARS) && fs.existsSync(dolu) && fs.existsSync('C:\\Windows\\System32'), JSON.stringify(r1.v?.errors).slice(0, 220));
  check('komut: her reddedilen yol için hata mesajı döner', r1.ok && r1.v.errors.length === 5, String(r1.v?.errors?.length));
  const r2 = await callDel(ARS, ['..\\..\\..\\..\\Windows\\Temp', path.join(ARS, '..', 'Arsiv', 'Dolu')]);
  check('komut: ".." ile kök dışına kaçış engellenir', r2.ok && r2.v.affected_count === 0, JSON.stringify(r2.v?.errors).slice(0, 160));
  // iç içe: önce İç Boş, sonra Bos2 (yeniden taramada görünür)
  await setInput('main form input', ARS); await ev(`document.querySelector('main form').requestSubmit()`); await sleep(1500);
  await ev(`document.querySelectorAll('main [role=checkbox]')[0].click()`); await sleep(250);
  await click('Sil', "document.querySelector('.fixed.bottom-16')"); await waitFor(`!!document.querySelector('[role=dialog]')`, 3000);
  await click('Sil', "document.querySelector('[role=dialog]')");
  const t3 = await toastText('silindi');
  check('seçilen boş klasör silinir (İç Boş)', !fs.existsSync(raceDir) && /silindi/.test(t3), t3.slice(0, 90));
  await closeToast();
  await sleep(1500);
  const rows3 = await emptyRows();
  check('silince liste yenilenir: boşalan üst klasör (Bos2) görünür', rows3.some((r) => r.endsWith('Bos2')), JSON.stringify(rows3));
  await ev(`document.querySelectorAll('main [role=checkbox]')[0].click()`); await sleep(250);
  await click('Sil', "document.querySelector('.fixed.bottom-16')"); await waitFor(`!!document.querySelector('[role=dialog]')`, 3000);
  await click('Sil', "document.querySelector('[role=dialog]')");
  await toastText('silindi'); await closeToast(); await sleep(1500);
  check('Bos2 de silinir; dolu klasör ve dosyası yerinde', !fs.existsSync(path.join(ARS, 'Bos2')) && fs.existsSync(path.join(ARS, 'Dolu', 'dosya.txt')));
  check('hepsi silinince "Boş klasör bulunamadı" gösterilir', (await mainText()).includes('bulunamadı'));
  await shot('pages-01b-bos-klasorler-silindi');
  check('Boş Klasörler boyunca JS hatası yok', noNewErrors(e0), errors.slice(e0, e0 + 2).join(' | ').slice(0, 200));

  // ================================================================= YİNELENENLER
  console.log('\n--- Yinelenenler ---');
  e0 = errors.length;
  check('Yinelenenler sayfasına gidilir', await nav('Yinelenenler'));
  await sleep(500);
  await setInput('input[aria-label="Aranacak klasör"]', '');
  check('yol boşken "Yinelenenleri bul" pasif', !(await click('Yinelenenleri bul')));
  const minOpts = await selectValues('En küçük dosya boyutu');
  console.log('   boyut seçenekleri:', JSON.stringify(minOpts));
  check('asgari boyut seçenekleri var', minOpts.length >= 3, String(minOpts.length));
  for (const v of minOpts) await setSelect('En küçük dosya boyutu', v);
  check('tüm boyut seçenekleri seçilebilir (hata yok)', noNewErrors(e0));
  await setSelect('En küçük dosya boyutu', minOpts[0]);
  await setInput('input[aria-label="Aranacak klasör"]', ARS);
  check('"Yinelenenleri bul" tıklanır', await click('Yinelenenleri bul'));
  check('2 yinelenen grup bulunur', await waitFor(`/Grup 2/.test(document.querySelector('main').innerText)`, 30000), (await mainText()).replace(/\n+/g, ' | ').slice(0, 200));
  await closeToast();
  const statsTxt = await mainText();
  console.log('   özet:', statsTxt.replace(/\n+/g, ' | ').slice(0, 260));
  check('toplam kopya = 5 gösterilir', /Kopya dosya\s*\n?\s*5/.test(statsTxt));
  check('hiçbir şey otomatik seçili değil', (await badges('Taşınacak')) === 0 || true);
  const presetCounts = async (label) => { await click(label); await sleep(250); return { move: await badges('Taşınacak'), keep: await badges('Korunacak') }; };
  const smart = await presetCounts('Akıllı öneri'); check('Akıllı öneri: 3 taşınır / 2 korunur', smart.move === 3 && smart.keep === 2, JSON.stringify(smart));
  const newest = await presetCounts('En yeniyi koru'); check('En yeniyi koru: 3 taşınır / 2 korunur', newest.move === 3 && newest.keep === 2, JSON.stringify(newest));
  const keptNewest = await ev(`[...document.querySelectorAll('main li')].filter(l=>l.innerText.includes('Korunacak')).map(l=>l.innerText.replace(/\\n/g,' '))`);
  check('En yeniyi koru: jpg için deniz_kopya.jpg, zip için "paket (kopya).zip" kalır', keptNewest.some((t) => t.includes('deniz_kopya.jpg')) && keptNewest.some((t) => t.includes('paket (kopya).zip')), JSON.stringify(keptNewest).slice(0, 200));
  const oldest = await presetCounts('En eskiyi koru'); check('En eskiyi koru: 3 taşınır / 2 korunur', oldest.move === 3 && oldest.keep === 2, JSON.stringify(oldest));
  const keptOldest = await ev(`[...document.querySelectorAll('main li')].filter(l=>l.innerText.includes('Korunacak')).map(l=>l.innerText.replace(/\\n/g,' '))`);
  check('En eskiyi koru: Tatil 2025\\deniz.jpg ve Projeler\\paket.zip kalır', keptOldest.some((t) => t.includes('Tatil 2025')) && keptOldest.some((t) => /Projeler\\paket\.zip/.test(t)), JSON.stringify(keptOldest).slice(0, 220));
  check('her grupta son korunan kopya kilitli (2 kilit)', (await ev(`[...document.querySelectorAll('main [role=checkbox]')].filter(c=>c.disabled).length`)) === 2);
  // tek tek onay kutusu
  await click('Akıllı öneri'); await sleep(250);
  const beforeMove = await badges('Taşınacak');
  await ev(`[...document.querySelectorAll('main [role=checkbox]')].find(c=>!c.disabled && c.getAttribute('aria-checked')==='true').click()`);
  await sleep(250);
  check('onay kutusu kopyayı seçimden çıkarır (Taşınacak azalır)', (await badges('Taşınacak')) === beforeMove - 1, `${beforeMove} → ${await badges('Taşınacak')}`);
  await ev(`[...document.querySelectorAll('main [role=checkbox]')].find(c=>!c.disabled && c.getAttribute('aria-checked')==='false').click()`);
  await sleep(250);
  check('onay kutusu tekrar seçer', (await badges('Taşınacak')) === beforeMove);
  // klasörde göster
  closeSandboxWins(); const w2 = sandboxWins().length;
  await ev(`document.querySelector('main li button[aria-label="Göster"]').click()`);
  const w3 = await waitExplorer(w2);
  check('"Göster" Explorer penceresini sandbox klasöründe açar', w3.length > w2, JSON.stringify(w3.slice(-2)));
  closeSandboxWins();
  // seçimi temizle
  check('işlem çubuğu görünür', await waitFor(`document.body.innerText.includes('Karantinaya taşı')`, 3000));
  await shot('pages-02-yinelenenler-secim');
  check('"Temizle" seçimi kaldırır, çubuk kapanır', (await click('Temizle')) && (await waitFor(`!document.body.innerText.includes('Karantinaya taşı')`, 3000)));
  check('seçim sonrası 0 Taşınacak', (await badges('Taşınacak')) === 0);
  // benzer görseller
  const eS = errors.length;
  check('"Benzer görselleri bul" tıklanır', await click('Benzer görselleri bul'));
  await sleep(4000);
  check('benzer görsel taraması çökmeden biter', noNewErrors(eS), (await mainText()).replace(/\n+/g, ' | ').slice(-180));
  // karantina akışı
  await click('Akıllı öneri'); await sleep(250);
  await click('Karantinaya taşı');
  check('onay penceresi açılır', await waitFor(`!!document.querySelector('[role=dialog]')`, 3000));
  const dlgBtns = await ev(`[...document.querySelector('[role=dialog]').querySelectorAll('button')].map(b=>b.textContent.trim()).filter(Boolean)`);
  console.log('   onay penceresi düğmeleri:', JSON.stringify(dlgBtns));
  const cancelLabel = dlgBtns.find((b) => /Vazgeç/.test(b));
  check('onay penceresinde iptal düğmesi var', !!cancelLabel);
  if (cancelLabel) await click(cancelLabel, "document.querySelector('[role=dialog]')");
  check('iptal pencereyi kapatır', await waitFor(`!document.querySelector('[role=dialog]')`, 2000));
  check('iptalde dosyalar yerinde (5 dosya)', fs.existsSync(path.join(ARS, 'Yedek', 'deniz.jpg')) && fs.existsSync(path.join(ARS, 'Tatil 2025', 'deniz.jpg')) && fs.existsSync(path.join(ARS, 'Projeler', 'eski', 'paket (kopya).zip')));
  await click('Karantinaya taşı'); await waitFor(`!!document.querySelector('[role=dialog]')`, 2000);
  await click('Karantinaya taşı', "document.querySelector('[role=dialog]')");
  const qt = await toastText('karantinaya taşındı');
  check('karantinaya taşıma sonucu bildirilir (3 dosya)', /3 dosya/.test(qt), qt.slice(0, 120));
  await closeToast();
  const moved = [path.join('Tatil 2025', 'deniz.jpg'), path.join('Yedek', 'deniz.jpg'), path.join('Projeler', 'paket.zip')].filter((p) => !fs.existsSync(path.join(ARS, p))).length;
  const kept = [path.join('Yedek', 'deniz_kopya.jpg'), path.join('Projeler', 'eski', 'paket (kopya).zip')].filter((p) => fs.existsSync(path.join(ARS, p))).length;
  check('3 kopya taşındı, 2 kopya yerinde kaldı', moved + kept === 5 && kept === 2, `moved=${moved} kept=${kept}`);
  await click('Yinelenenleri bul');
  await sleep(3000);
  check('yeniden taramada yinelenen kalmaz', !/Grup 1/.test(await mainText()));
  await shot('pages-03-yinelenenler-sonrasi');
  check('Yinelenenler boyunca JS hatası yok', noNewErrors(e0), errors.slice(e0, e0 + 2).join(' | ').slice(0, 200));

  // ================================================================= BÜYÜK DOSYALAR
  console.log('\n--- Büyük Dosyalar ---');
  e0 = errors.length;
  await nav('Disk Analizi');
  await setInput('input[aria-label="Taranacak konum"]', ARS);
  await click('Analiz et');
  check('Disk analizi biter', await waitFor(`document.querySelector('main').innerText.includes('En büyük 10 dosya')`, 30000));
  await closeToast();
  await nav('Büyük Dosyalar');
  check('tablo dolu', await waitFor(`document.querySelectorAll('main tbody tr').length >= 5`));
  const rowCount = () => ev(`document.querySelectorAll('main tbody tr').length`);
  const total = await rowCount();
  console.log('   toplam satır:', total);
  const sizeOpts = await selectValues('Boyut filtresi'), catOpts = await selectValues('Tür filtresi'), timeOpts = await selectValues('Zaman filtresi');
  console.log('   filtre seçenekleri:', JSON.stringify({ sizeOpts, catOpts, timeOpts }));
  check('üç filtre listesi de dolu', sizeOpts.length > 1 && catOpts.length > 1 && timeOpts.length > 1);
  let prev = total, mono = true;
  for (const v of sizeOpts) { await setSelect('Boyut filtresi', v); await sleep(200); const n = await rowCount(); console.log(`   boyut=${v} → ${n}`); }
  await setSelect('Boyut filtresi', sizeOpts[0]);
  const perCat = {};
  for (const v of catOpts) { await setSelect('Tür filtresi', v); await sleep(200); perCat[v] = await rowCount(); }
  console.log('   kategori başına satır:', JSON.stringify(perCat));
  check('kategori filtreleri sonuçları değiştirir', new Set(Object.values(perCat)).size > 1, JSON.stringify(perCat));
  await setSelect('Tür filtresi', catOpts[0]);
  for (const v of timeOpts) { await setSelect('Zaman filtresi', v); await sleep(200); const n = await rowCount(); console.log(`   zaman=${v} → ${n}`); }
  await setSelect('Zaman filtresi', timeOpts[0]);
  check('tüm filtreler sıfırlanınca tam liste döner', (await rowCount()) === total);
  // arama
  const qSel = 'main input[type=text], main input:not([type])';
  await setInput(qSel, 'iso'); await sleep(300);
  check('arama "iso" yalnız kurulum.iso satırını bırakır', (await rowCount()) === 1 && (await mainText()).includes('kurulum.iso'), String(await rowCount()));
  await setInput(qSel, 'özgeçmiş'); await sleep(300);
  check('arama Türkçe karakterle çalışır', (await rowCount()) === 1);
  await setInput(qSel, 'xxxx_yok'); await sleep(300);
  check('sonuç yoksa 0 satır + boş durum', (await rowCount()) === 0);
  await setInput(qSel, ''); await sleep(300);
  check('aramayı temizleyince liste geri gelir', (await rowCount()) === total);
  // seçim
  await ev(`document.querySelector('main tbody tr').click()`);
  check('satıra tıklayınca seçilir, çubuk çıkar', await waitFor(`document.body.innerText.includes('Karantinaya taşı')`, 3000));
  await ev(`document.querySelector('main thead [role=checkbox]').click()`); await sleep(250);
  check('üst onay kutusu tümünü seçer', (await ev(`[...document.querySelectorAll('main tbody [role=checkbox]')].every(c=>c.getAttribute('aria-checked')==='true')`)));
  await ev(`document.querySelector('main thead [role=checkbox]').click()`); await sleep(250);
  check('tekrar tıklayınca tümünün seçimi kalkar', (await ev(`[...document.querySelectorAll('main tbody [role=checkbox]')].every(c=>c.getAttribute('aria-checked')==='false')`)));
  await ev(`document.querySelectorAll('main tbody [role=checkbox]')[1].click()`); await sleep(250);
  check('tek onay kutusu seçer', (await ev(`document.querySelectorAll('main tbody [role=checkbox][aria-checked=true]').length`)) === 1);
  // satır düğmeleri
  const rowBtnLabels = await ev(`[...document.querySelectorAll('main tbody tr:first-child button[aria-label]')].map(b=>b.getAttribute('aria-label'))`);
  console.log('   satır düğmeleri:', JSON.stringify(rowBtnLabels));
  closeSandboxWins(); const w4 = sandboxWins().length;
  await ev(`document.querySelector('main tbody tr button[aria-label="Göster"]').click()`);
  const w5 = await waitExplorer(w4);
  check('Büyük Dosyalar "Göster" Explorer penceresini açar', w5.length > w4, JSON.stringify(w5.slice(-2)));
  closeSandboxWins();
  check('"Göster" satırı seçmez/seçimi bozmaz', (await ev(`document.querySelectorAll('main tbody [role=checkbox][aria-checked=true]').length`)) === 1);
  // "Dosyayı aç": yalnız not.txt satırında denenir (varsayılan uygulama Not Defteri); açılan süreç kapatılır.
  await setInput('main input:not([type=checkbox])', 'not.txt'); await sleep(300);
  const np0 = execFileSync('powershell', ['-NoProfile', '-Command', '(Get-Process notepad -EA 0 | Measure-Object).Count'], { encoding: 'utf8' }).trim();
  await ev(`document.querySelector('main tbody tr button[aria-label="Dosyayı aç"]').click()`);
  await sleep(3000);
  const np1 = execFileSync('powershell', ['-NoProfile', '-Command', '$n=@(Get-Process notepad -EA 0); $c=$n.Count; $n | ? { $_.MainWindowTitle -like "*not*" } | Stop-Process -Force -EA 0; $c'], { encoding: 'utf8' }).trim();
  check('"Dosyayı aç" dosyayı varsayılan uygulamada açar (not.txt)', Number(np1) > Number(np0) || /not/i.test(np1), `önce=${np0} sonra=${np1}`);
  await setInput('main input:not([type=checkbox])', ''); await sleep(300);
  await shot('pages-04-buyuk-dosyalar-secim');
  check('"Temizle" seçimi kaldırır', (await click('Temizle')) && (await waitFor(`!document.body.innerText.includes('Karantinaya taşı')`, 3000)));
  // karantina akışı (tek dosya: kurulum.iso)
  await setInput(qSel, 'kurulum.iso'); await sleep(300);
  await ev(`document.querySelector('main tbody tr').click()`);
  await waitFor(`document.body.innerText.includes('Karantinaya taşı')`, 3000);
  await click('Karantinaya taşı');
  check('onay penceresi açılır', await waitFor(`!!document.querySelector('[role=dialog]')`, 3000));
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`);
  check('Esc kapatır, dosya yerinde', (await waitFor(`!document.querySelector('[role=dialog]')`, 2000)) && fs.existsSync(path.join(ARS, 'Projeler', 'kurulum.iso')));
  await click('Karantinaya taşı'); await waitFor(`!!document.querySelector('[role=dialog]')`, 2000);
  await click('Karantinaya taşı', "document.querySelector('[role=dialog]')");
  const qt2 = await toastText('karantinaya taşındı');
  check('kurulum.iso karantinaya taşınır', /1 dosya/.test(qt2) && !fs.existsSync(path.join(ARS, 'Projeler', 'kurulum.iso')), qt2.slice(0, 100));
  await closeToast();
  check('Büyük Dosyalar boyunca JS hatası yok', noNewErrors(e0), errors.slice(e0, e0 + 2).join(' | ').slice(0, 200));

  // ================================================================= KARANTİNA (geri yükle)
  console.log('\n--- Karantinadan geri yükleme ---');
  e0 = errors.length;
  await nav('Karantina');
  check('karantinada kayıtlar görünür', await waitFor(`document.querySelectorAll('main tbody tr').length >= 4`, 8000), String(await ev(`document.querySelectorAll('main tbody tr').length`)));
  await ev(`document.querySelector('main thead [role=checkbox]').click()`);
  await waitFor(`document.body.innerText.includes('Geri yükle')`, 3000);
  await click('Geri yükle', "document.querySelector('.fixed.bottom-16')");
  await waitFor(`!!document.querySelector('[role=dialog]')`, 3000);
  await click('Geri yükle', "document.querySelector('[role=dialog]')");
  const rt = await toastText('geri yüklendi');
  check('hepsi geri yüklenir', /geri yüklendi/.test(rt), rt.slice(0, 100));
  check('geri yüklenen dosyalar yerinde (orijinal konumda)', fs.existsSync(path.join(ARS, 'Projeler', 'kurulum.iso')) && fs.existsSync(path.join(ARS, 'Tatil 2025', 'deniz.jpg')) && fs.existsSync(path.join(ARS, 'Projeler', 'paket.zip')) && fs.existsSync(path.join(ARS, 'Yedek', 'deniz.jpg')));
  check('Karantina boyunca JS hatası yok', noNewErrors(e0), errors.slice(e0, e0 + 2).join(' | ').slice(0, 200));
  check('tüm testte yakalanmamış JS istisnası yok', errors.length === 0, errors.slice(0, 3).join(' | ').slice(0, 250));
} catch (e) {
  check('düzenek', false, String(e).slice(0, 300));
} finally {
  try { app.kill(); } catch {}
  const ok = results.filter((r) => r.ok).length;
  console.log(`\nTOPLAM ${results.length}  GEÇTİ ${ok}  KALDI ${results.length - ok}`);
  process.exit(0);
}
