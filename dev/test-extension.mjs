// End-to-end test of the real extension in Chrome: loads it, serves test articles from a
// local server (127.0.0.1 only), clicks the toolbar icon, scans, and checks the per-tab
// memory and that the model stays loaded. Uses a fresh temporary Chrome profile.
//
// Usage: node test-extension.mjs gpu           (graphics chip, if available)
//        node test-extension.mjs cpu           (graphics chip disabled: tests the CPU fallback)
//        node test-extension.mjs gpu offline   (every hostname blocked: proves scans need no internet)
// Chrome path: set CHROME_PATH, or the default Windows install location is used.
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2] === 'cpu' ? 'cpu' : 'gpu';
const offline = process.argv.includes('offline');
const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const extPath = fileURLToPath(new URL('..', import.meta.url));
const corpus = new URL('./corpus/', import.meta.url);
const shots = new URL('./screenshots/', import.meta.url);
fs.mkdirSync(shots, { recursive: true });
const read = (f) => fs.readFileSync(new URL(f, corpus), 'utf8');
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A tiny site with three articles.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const article = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body><nav>Home About</nav><article>${text.split(/\n\n+/).map((p) => `<p>${esc(p)}</p>`).join('')}</article></body>`;
const site = { '/ai.html': article('AI post', read('ai_blog.txt')), '/human.html': article('Human post', read('human_substack.txt')), '/essay.html': article('Essay', read('human_pg_early.txt')) };
const server = http.createServer((req, res) => {
  const body = site[new URL(req.url, 'http://x').pathname];
  res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(body || '');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await puppeteer.launch({
  executablePath: chrome, headless: true, pipe: true, enableExtensions: true, protocolTimeout: 900000,
  args: [
    '--no-first-run',
    ...(mode === 'gpu' ? ['--enable-unsafe-webgpu'] : ['--disable-gpu']),
    // Offline: every hostname fails to resolve. The test site is reached by IP, so it still loads.
    ...(offline ? ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] : []),
  ],
});
const id = await browser.installExtension(extPath);
const ext = (await browser.extensions()).get(id);

let openSec = 0;
async function openPopup(tabPage) { // simulates clicking the toolbar icon on that tab
  const t0 = Date.now();
  const found = browser.waitForTarget((t) => t.url().startsWith(`chrome-extension://${id}/popup.html`), { timeout: 30000 });
  await tabPage.bringToFront();
  await ext.triggerAction(tabPage);
  const p = await (await found).asPage();
  p.on('pageerror', (e) => log('   [popup error]', String(e).slice(0, 300)));
  await p.waitForFunction(() => !/STARTING/.test(document.getElementById('line')?.textContent ?? 'STARTING'), { timeout: 120000, polling: 50 });
  openSec = ((Date.now() - t0) / 1000).toFixed(1);
  return p;
}
const snap = (p) => p.evaluate(() => {
  const t = (i) => document.getElementById(i).textContent;
  const runs = [];
  for (const b of document.querySelectorAll('#bars i')) {
    const c = b.className || '-';
    if (runs.length && runs[runs.length - 1][0] === c) runs[runs.length - 1][1]++; else runs.push([c, 1]);
  }
  return { line: t('line'), prob: t('prob'), share: t('share'), tokens: t('tokens'), source: t('source'), engine: t('engine'), map: runs.map(([c, n]) => `${c}x${n}`).join(' ') };
});
const engineStatus = (p) => p.evaluate(async () => (await chrome.runtime.sendMessage({ target: 'offscreen', type: 'status' }))?.data);
async function scanTab(p) {
  const t0 = Date.now();
  await p.click('#scanTab');
  await p.waitForFunction(() => /^\d[\d,]* TOKENS \//.test(document.getElementById('tokens').textContent) || document.getElementById('line').classList.contains('err'), { timeout: 900000, polling: 200 });
  return ((Date.now() - t0) / 1000).toFixed(1);
}

log(`=== ${mode.toUpperCase()} RUN${offline ? ' (OFFLINE)' : ''} ===`);
const tab1 = await browser.newPage();
await tab1.goto(`${base}/ai.html`);
if (offline) {
  const reach = await tab1.evaluate(() => fetch('https://huggingface.co/', { mode: 'no-cors' }).then(() => 'REACHABLE', () => 'blocked'));
  log(`0. internet check: huggingface.co is ${reach}${reach === 'REACHABLE' ? ' - the offline setting did not work, so this run proves nothing' : ''}`);
}
let p = await openPopup(tab1);
log(`1. first popup open: shown in ${openSec}s ->`, (await snap(p)).line);
await p.close();
await sleep(1500);
p = await openPopup(tab1);
log(`   reopened while the model loads: shown in ${openSec}s ->`, (await snap(p)).line);
let sec = await scanTab(p);
log(`2. first scan (includes model load): ${sec}s ->`, JSON.stringify(await snap(p)));
const st = await engineStatus(p);
log('   engine:', JSON.stringify(st), '| browser cache entries:', JSON.stringify(await p.evaluate(() => caches.keys())));
await p.screenshot({ path: fileURLToPath(new URL(`${mode}_ai.png`, shots)) });
await p.close();

p = await openPopup(tab1);
log(`3. reopened on the same tab: shown in ${openSec}s ->`, JSON.stringify(await snap(p)));
log(`   model still loaded: ${(await engineStatus(p)).loaded}`);
sec = await scanTab(p);
log(`4. rescan with the model already loaded: ${sec}s ->`, (await snap(p)).line);
await p.close();

if (mode === 'gpu') {
  await tab1.goto(`${base}/human.html`);
  p = await openPopup(tab1);
  log('5. same tab, different page:', (await snap(p)).line);
  sec = await scanTab(p);
  log(`   scanned the human page in ${sec}s ->`, JSON.stringify(await snap(p)));
  await p.screenshot({ path: fileURLToPath(new URL(`${mode}_human.png`, shots)) });
  await p.close();

  const tab2 = await browser.newPage();
  await tab2.goto(`${base}/essay.html`);
  p = await openPopup(tab2);
  log('6. new tab, never scanned:', (await snap(p)).line);
  sec = await scanTab(p);
  log(`   scanned the essay in ${sec}s ->`, JSON.stringify(await snap(p)));
  await p.close();
  await tab2.goto(`${base}/essay.html#part-2`);
  await sleep(300);
  p = await openPopup(tab2);
  log('7. same page, #fragment changed (result should stay):', (await snap(p)).tokens);
  const before = Object.keys(await p.evaluate(() => chrome.storage.session.get(null)));
  await tab1.close();
  await sleep(500);
  const after = Object.keys(await p.evaluate(() => chrome.storage.session.get(null)));
  log(`8. saved results before closing tab 1: ${JSON.stringify(before)}, after: ${JSON.stringify(after)}`);
  await p.close();

  const tab3 = await browser.newPage();
  await tab3.goto(`${base}/ai.html`);
  p = await openPopup(tab3);
  await p.click('#scanTab');
  await sleep(300);
  await p.close();
  log('9. started a scan and closed the popup right away');
  await sleep(15000);
  p = await openPopup(tab3);
  log('   reopened 15s later (result should be saved):', JSON.stringify(await snap(p)));
  await p.close();
}
await browser.close();
server.close();
