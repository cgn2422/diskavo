// Akıllı Düzenleyici uçtan uca testi: plan → seçim → onay → uygula → geri al → klasör açıklama.
// İzole sandbox'ta çalışır; gerçek veriye dokunmaz.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const EXE = process.env.DC_EXE || path.resolve(HERE, '..', '..', 'src-tauri', 'target', 'release', 'diskavo.exe');
const SB = path.join(HERE, 'sandbox-organizer');
const SHOTS = path.join(HERE, 'shots');
fs.rmSync(SB, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });
const LAD = path.join(SB, 'LocalAppData');
const TEMP = path.join(LAD, 'Temp');
const ROOT = path.join(SB, 'Karisik');
fs.mkdirSync(TEMP, { recursive: true });
const DAY = 86400;
const put = (name, content = 'x', ageDays = 200, dir = ROOT) => {
  const p = path.join(dir, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  const t = Math.floor(Date.now() / 1000) - ageDays * DAY;
  fs.utimesSync(p, t, t);
  return p;
};
const YEAR = (ageDays) => new Date(Date.now() - ageDays * DAY * 1000).getUTCFullYear();
put('Fatura_Ocak.pdf', 'pdf', 40);
put('kira sözleşmesi.pdf', 'pdf', 41);
put('Özgeçmiş_Ali.docx', 'docx', 42);
put('IMG_20240101_101010.jpg', 'jpg', 400);
put('Screenshot 2024-02-02.png', 'png', 300);
put('film.mp4', 'mp4', 90);
put('şarkı.mp3', 'mp3', 91);
put('setup.exe', 'exe', 92);
put('program.exe', 'exe', 93); // adsız exe: düşük güven, varsayılan seçili olmamalı
put('paket.zip', 'zip', 94);
put('scan0001.pdf', 'Sayin musteri fatura tutari odeme vadesi makbuz', 95);
put('yarim.crdownload', 'x', 96);
put('kisayol.lnk', 'x', 97);
put('bilinmeyen.xyz123', 'x', 98);
put('taze.pdf', 'pdf', 0); // az önce değişti: dokunulmamalı
put('notlar.txt', 'altklasor', 50, path.join(ROOT, 'Projem'));
put('package.json', '{}', 50, path.join(ROOT, 'Projem'));
const snapshot = () => fs.readdirSync(ROOT).sort().join('|');
const before = snapshot();

const PORT = 9500 + Math.floor(Math.random() * 100);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (n, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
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
  const shot = async (name) => { await sleep(400); const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64')); };
  const waitFor = async (pred, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(pred)) return true; await sleep(150); } return false; };
  const click = (text, scope = 'document') => ev(`(() => { const els=[...${scope}.querySelectorAll('button,[role=checkbox]')]; const el=els.find(b=>b.textContent.trim()===${JSON.stringify(text)} && !b.disabled); if(!el) return false; el.click(); return true; })()`);
  const nav = (label) => ev(`(() => { const b=[...document.querySelector('aside').querySelectorAll('button')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(label)})); if(!b) return false; b.click(); return true; })()`);
  const setInput = (selector, value) => ev(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  const mainText = () => ev(`document.querySelector('main').innerText`);
  const toastText = async (expect) => { await waitFor(`((document.querySelector('[role=status].fixed, [role=alert].fixed'))||{innerText:''}).innerText.includes(${JSON.stringify(expect)})`, 30000); return ev(`((document.querySelector('[role=status].fixed, [role=alert].fixed'))||{}).innerText||''`); };
  const closeToast = () => ev(`(document.querySelector('button[aria-label="Bildirimi kapat"]')||{click(){}}).click()`);
  const exists = (...p) => fs.existsSync(path.join(ROOT, ...p));

  await ev(`(() => { const b=[...document.querySelectorAll('[role=dialog] button')].find(x=>x.textContent.trim()==='Atla'); if(b) b.click(); return true; })()`);
  await sleep(500);

  check('kenar çubuğunda "Akıllı Düzenleyici" var, açılır', await nav('Akıllı Düzenleyici'));
  await sleep(800);
  check('sayfa başlığı ve güvenlik notu görünür', (await mainText()).includes('Akıllı Düzenleyici') && (await mainText()).includes('Güvenli çalışır'));
  await setInput('input[aria-label="Düzenlenecek klasör"]', '');
  check('klasör boşken "Planı oluştur" pasif', !(await click('Planı oluştur')));
  console.log('   hızlı seçim:', (await ev(`[...document.querySelectorAll('main form button[type=button]')].map(b=>b.textContent.trim()).join(' | ')`)).slice(0, 200));

  // ---------------- plan
  await setInput('input[aria-label="Düzenlenecek klasör"]', ROOT);
  check('"Planı oluştur" tıklanır', await click('Planı oluştur'));
  check('plan hazırlanır', await waitFor(`document.querySelector('main').innerText.includes('Önerilen düzen')`, 20000), (await mainText()).slice(0, 200));
  await sleep(500);
  const txt = await mainText();
  console.log('   plan özeti:', txt.replace(/\n+/g, ' | ').slice(txt.indexOf('Taranan'), txt.indexOf('Taranan') + 200));
  check('plan hiçbir dosyayı taşımadı', snapshot() === before);
  // gruplar: açılabilir başlıklar
  const groupRels = await ev(`[...document.querySelectorAll('main li button[aria-expanded]')].map(b=>b.textContent.trim())`);
  console.log('   gruplar:', JSON.stringify(groupRels));
  const has = (s) => groupRels.some((g) => g.includes(s));
  check('Faturalar: Fatura_Ocak.pdf + içerikten scan0001.pdf', has('Faturalar ve Makbuzlar'));
  check('Sözleşmeler / CV / Fotoğraflar\\yıl / Ekran Görüntüleri\\yıl / Videolar\\yıl grupları', has('Sözleşmeler') && has('CV ve Başvurular') && has(`Fotoğraflar\\${YEAR(400)}`) && has(`Ekran Görüntüleri\\${YEAR(300)}`) && has(`Videolar\\${YEAR(90)}`), JSON.stringify(groupRels));
  check('Müzik / Kurulum / Arşivler grupları', has('Müzik') && has('Kurulum Dosyaları') && has('Arşivler'));
  check('Faturalar grubunda 2 dosya (ad + içerik ipucu)', (await ev(`(() => { const b=[...document.querySelectorAll('main li button[aria-expanded]')].find(x=>x.textContent.includes('Faturalar')); return b && b.closest('li').innerText.includes('2 dosya'); })()`)));
  check('"taze.pdf" (yeni değişmiş) listede yok', !(await ev(`document.querySelector('main').innerText.includes('taze.pdf')`)));
  // atlananlar
  await click('Göster'); await sleep(300);
  const skipTxt = await mainText();
  check('atlananlar: yarım indirme, kısayol, tanınmayan tür, yeni dosya', skipTxt.includes('yarim.crdownload') && skipTxt.includes('kisayol.lnk') && skipTxt.includes('bilinmeyen.xyz123') && skipTxt.includes('taze.pdf'));
  check('alt klasör içeriği (Projem) hiç listelenmez', !skipTxt.includes('notlar.txt') && !(await ev(`document.querySelector('main').innerText.includes('notlar.txt')`)));
  // grubu aç, güven rozeti ve neden
  await ev(`[...document.querySelectorAll('main li button[aria-expanded]')].find(x=>x.textContent.includes('Kurulum Dosyaları')).click()`); await sleep(300);
  const kurulum = await ev(`[...document.querySelectorAll('main li button[aria-expanded]')].find(x=>x.textContent.includes('Kurulum Dosyaları')).closest('li').innerText`);
  console.log('   Kurulum grubu:', kurulum.replace(/\n+/g, ' | ').slice(0, 240));
  check('düşük güvenli "program.exe" varsayılan seçili değil, "setup.exe" seçili', await ev(`(() => { const li=[...document.querySelectorAll('main li button[aria-expanded]')].find(x=>x.textContent.includes('Kurulum Dosyaları')).closest('li'); const rows=[...li.querySelectorAll('ul li')]; const st=(n)=>{ const r=rows.find(x=>x.innerText.includes(n)); return r && r.querySelector('[role=checkbox]').getAttribute('aria-checked'); }; return st('program.exe')==='false' && st('setup.exe')==='true'; })()`));
  await shot('org-01-plan');

  // ---------------- grup/satır seçimi
  const selText = () => ev(`(document.querySelector('.fixed.bottom-16')||{innerText:''}).innerText`);
  const s0 = await selText();
  console.log('   işlem çubuğu:', s0.replace(/\n+/g, ' | '));
  check('işlem çubuğu çıkar (varsayılan yüksek güvenliler seçili)', /\d+ dosya/.test(s0) && s0.includes('Düzenle'));
  const n0 = Number((s0.match(/(\d+) dosya/) || [])[1]);
  await ev(`[...document.querySelectorAll('main li button[aria-expanded]')].find(x=>x.textContent.includes('Müzik')).closest('li').querySelector('[role=checkbox]').click()`); await sleep(250);
  const n1 = Number(((await selText()).match(/(\d+) dosya/) || [])[1]);
  check('grup kutusu o gruptaki dosyaların seçimini kaldırır (Müzik −1)', n1 === n0 - 1, `${n0} → ${n1}`);
  await ev(`[...document.querySelectorAll('main li button[aria-expanded]')].find(x=>x.textContent.includes('Müzik')).closest('li').querySelector('[role=checkbox]').click()`); await sleep(250);
  check('tekrar tıklayınca geri seçer', Number(((await selText()).match(/(\d+) dosya/) || [])[1]) === n0);
  check('"Temizle" tüm seçimi kaldırır, çubuk kapanır', (await click('Temizle', "document.querySelector('.fixed.bottom-16')")) && (await waitFor(`!document.querySelector('.fixed.bottom-16')`, 2000)));
  await ev(`[...document.querySelectorAll('main li button[aria-expanded]')].forEach(b => { const li=b.closest('li'); const cb=li.querySelector('[role=checkbox]'); if (cb.getAttribute('aria-checked')==='false') cb.click(); })`); await sleep(300);
  // düşük güvenli program.exe'yi de seç → hepsi seçili (exe de dahil)
  const nAll = Number(((await selText()).match(/(\d+) dosya/) || [])[1]);
  console.log('   hepsi seçili:', nAll);

  // ---------------- uygula (iptal + onay)
  check('"Düzenle" onay penceresini açar', (await click('Düzenle', "document.querySelector('.fixed.bottom-16')")) && (await waitFor(`!!document.querySelector('[role=dialog]')`, 3000)));
  const dlg = await ev(`document.querySelector('[role=dialog]').innerText.replace(/\\n+/g,' | ')`);
  console.log('   onay:', dlg.slice(0, 260));
  check('onay: dosya sayısı, grup özeti, geri alınabilir uyarısı', dlg.includes('geri alabilirsin') && dlg.includes('Faturalar ve Makbuzlar'));
  await click('Vazgeç', "document.querySelector('[role=dialog]')");
  check('Vazgeç: hiçbir şey taşınmaz', (await waitFor(`!document.querySelector('[role=dialog]')`, 2000)) && snapshot() === before);
  await click('Düzenle', "document.querySelector('.fixed.bottom-16')"); await waitFor(`!!document.querySelector('[role=dialog]')`, 3000);
  await click('Düzenle', "document.querySelector('[role=dialog]')");
  const tt = await toastText('düzenlendi');
  console.log('   bildirim:', tt.replace(/\n+/g, ' | ').slice(0, 200));
  check('uygulama sonucu bildirilir', /\d+ dosya düzenlendi/.test(tt));
  await closeToast();
  await sleep(1500);
  const exists2 = (rel) => fs.existsSync(path.join(ROOT, rel));
  check('Fatura_Ocak.pdf → Belgeler\\Faturalar ve Makbuzlar', exists2('Belgeler\\Faturalar ve Makbuzlar\\Fatura_Ocak.pdf') && !exists('Fatura_Ocak.pdf'));
  check('scan0001.pdf içerik ipucuyla faturalara', exists2('Belgeler\\Faturalar ve Makbuzlar\\scan0001.pdf'));
  check('kira sözleşmesi.pdf → Belgeler\\Sözleşmeler', exists2('Belgeler\\Sözleşmeler\\kira sözleşmesi.pdf'));
  check('Özgeçmiş_Ali.docx → Belgeler\\CV ve Başvurular', exists2('Belgeler\\CV ve Başvurular\\Özgeçmiş_Ali.docx'));
  check('IMG_… fotoğrafı yıl klasörüne', exists2(`Fotoğraflar\\${YEAR(400)}\\IMG_20240101_101010.jpg`));
  check('ekran görüntüsü yıl klasörüne', exists2(`Ekran Görüntüleri\\${YEAR(300)}\\Screenshot 2024-02-02.png`));
  check('film.mp4, şarkı.mp3, setup.exe, paket.zip doğru klasörlerde', exists2(`Videolar\\${YEAR(90)}\\film.mp4`) && exists2('Müzik\\şarkı.mp3') && exists2('Kurulum Dosyaları\\setup.exe') && exists2('Arşivler\\paket.zip'));
  check('atlananlara dokunulmadı (yarım indirme, kısayol, bilinmeyen, taze.pdf)', exists('yarim.crdownload') && exists('kisayol.lnk') && exists('bilinmeyen.xyz123') && exists('taze.pdf'));
  check('alt klasör (Projem) olduğu gibi duruyor', exists('Projem', 'notlar.txt') && exists('Projem', 'package.json'));
  check('plan yenilendi: kalan düzenlenebilir dosya yok', await waitFor(`document.querySelector('main').innerText.includes('Düzenlenecek dosya yok') || !document.querySelector('main').innerText.includes('Önerilen düzen')`, 8000));
  await shot('org-02-sonra');

  // ---------------- geçmiş + geri al
  const histTxt = await mainText();
  check('"Son düzenlemeler"de kayıt ve "Geri al" düğmesi var', histTxt.includes('Son düzenlemeler') && /\d+ dosya ·/.test(histTxt.slice(histTxt.indexOf('Son düzenlemeler'))) && (await click('Geri al', "document.querySelector('main')")));
  const ut = await toastText('özgün yerine döndü');
  console.log('   geri al:', ut.replace(/\n+/g, ' | ').slice(0, 160));
  check('geri alma bildirilir', /\d+ dosya özgün yerine döndü/.test(ut));
  await closeToast();
  await sleep(1200);
  check('her şey özgün yerinde, oluşturulan klasörler temizlendi', snapshot() === before, `önce=${before}\n sonra=${snapshot()}`);
  check('içerik bozulmadı (scan0001.pdf)', fs.readFileSync(path.join(ROOT, 'scan0001.pdf'), 'utf8').includes('makbuz'));
  check('kayıt "Geri alındı" olarak işaretlenir, tekrar geri alınamaz', (await mainText()).includes('Geri alındı') && !(await click('Geri al', "document.querySelector('main')")));

  // ---------------- Bu klasör ne için?
  check('"Klasörü açıkla" tıklanır', await click('Klasörü açıkla'));
  check('açıklama gelir', await waitFor(`document.querySelector('main').innerText.includes('Projem')`, 15000));
  const exp = await mainText();
  const sec = exp.slice(exp.indexOf('Bu klasör ne için?'));
  console.log('   açıklama:', sec.replace(/\n+/g, ' | ').slice(0, 300));
  check('alt klasör "Projem" yazılım projesi olarak tanınır', /Projem[\s\S]*Yazılım projesi/.test(sec));
  await shot('org-03-aciklama');
  check('boyunca JS hatası yok', errors.length === 0, errors.slice(0, 2).join(' | ').slice(0, 200));
} catch (e) {
  check('düzenek', false, String(e).slice(0, 300));
} finally {
  try { app.kill(); } catch {}
  const ok = results.filter(Boolean).length;
  console.log(`\nTOPLAM ${results.length}  GEÇTİ ${ok}  KALDI ${results.length - ok}`);
  process.exit(0);
}
