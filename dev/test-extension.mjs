// End-to-end test of the real extension in Chrome: loads it, serves test articles from a
// local server (127.0.0.1 only), clicks the toolbar icon, scans, and checks the per-tab
// memory, the toolbar icon symbols, scans that go on after the popup closes, that the
// model stays loaded, text boxes, the READ line, the short-text warning, and the X post
// labels (on test pages built like x.com's older and rebuilt layouts).
// Uses a fresh temporary Chrome profile.
//
// Usage: node test-extension.mjs gpu           (graphics chip, if available)
//        node test-extension.mjs cpu           (graphics chip disabled: tests the CPU fallback)
//        node test-extension.mjs gpu offline   (every hostname blocked: proves scans need no internet)
//        node test-extension.mjs gpu x-live [address]
//             (only the X labels, on a public x.com page, signed out. Needs the internet, and
//              the page must have a post over 50 words. Default: https://x.com/karpathy)
// Chrome path: set CHROME_PATH, or the default Windows install location is used.
// Each line shows what happened; lines marked FAIL did not match what was expected.
import puppeteer from 'puppeteer-core';
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { countWords } from '../shared.js';

const mode = process.argv[2] === 'cpu' ? 'cpu' : 'gpu';
const offline = process.argv.includes('offline');
const xLive = process.argv.includes('x-live');
const xLiveUrl = process.argv.find((a) => /^https:\/\/(x|twitter)\.com\//.test(a)) || 'https://x.com/karpathy';
const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const extPath = fileURLToPath(new URL('..', import.meta.url));
const corpus = new URL('./corpus/', import.meta.url);
const shots = new URL('./screenshots/', import.meta.url);
fs.mkdirSync(shots, { recursive: true });
const read = (f) => fs.readFileSync(new URL(f, corpus), 'utf8');
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function expect(ok, what) {
  if (!ok) failures++;
  log(`   ${ok ? 'ok' : 'FAIL'}: ${what}`);
}

// A tiny site with a few articles.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;
const article = (title, text) => page(title, `<nav>Home About</nav><article>${text.split(/\n\n+/).map((p) => `<p>${esc(p)}</p>`).join('')}</article>`);
const paras = (text) => text.split(/\r?\n(?:[ \t]*\r?\n)+/).map((p) => p.trim()).filter(Boolean);
const startOf = (f) => read(f).replace(/\s+/g, ' ').trim().slice(0, 40); // how the READ line starts
const MEDIUM = read('ai_essay.txt').split(/\s+/).filter(Boolean).slice(0, 100).join(' ');
const site = {
  '/ai.html': article('AI post', read('ai_blog.txt')),
  '/ai2.html': article('AI report', read('ai_report.txt')),
  '/human.html': article('Human post', read('human_substack.txt')),
  '/essay.html': article('Essay', read('human_pg_early.txt')),
  '/short.html': article('Short note', 'Back soon. The shop is closed for the holiday.'),
  // v2.2: a text checker with a plain text box, a chat-style editor box, an editor where
  // each paragraph is its own box (like Notion), and a 100-word text.
  '/box.html': page('Text checker', '<h1>Text checker</h1><p>Paste your text below, then press Check.</p><textarea id="box" rows="10" cols="80"></textarea><button>Check</button>'),
  '/editor.html': page('Compose', '<h1>Compose</h1><div id="ed" contenteditable="true" style="min-height:4em;border:1px solid"></div><button>Send</button>'),
  '/blocks.html': page('Notes', `<nav>Home Notes</nav><main>${paras(read('human_substack.txt')).map((p) => `<div contenteditable="true">${esc(p)}</div>`).join('')}</main>`),
  '/medium.html': article('Medium note', MEDIUM),
};

// v2.3: X (Twitter) test pages. Their markup copies what matters on x.com: the rebuilt site
// (checked live, signed out, Dec 2026) wraps each post in a link to /status/ and marks the
// text with lang and dir="auto"; the older site marks posts with data-testid="tweet" and
// "tweetText" (from a maintained userscript for it). Clicks on a post "open" it: the page
// notes where it would have gone in window.__navigatedTo.
const cut = (f, from, n) => read(f).split(/\s+/).filter(Boolean).slice(from, from + n).join(' ');
const X = {
  ai: cut('ai_blog.txt', 0, 80),
  human: cut('human_substack.txt', 0, 80),
  short: 'Shipping the new build tonight. Thanks to everyone who tested it this week!',
  spanish: 'Ayer fuimos al mercado del barrio para comprar fruta, pan y queso para la semana. Había mucha gente porque era sábado, pero los vendedores fueron muy amables y nos dejaron probar casi todo. Al final compramos demasiadas naranjas, así que hoy voy a preparar zumo para toda la familia y quizá una tarta por la tarde si queda tiempo.',
  moreShown: cut('ai_report.txt', 0, 60),
  moreFull: read('ai_report.txt').split(/\s+/).filter(Boolean).join(' '),
  quoteOuter: 'Worth a read.',
  quoted: cut('ai_essay.txt', 0, 70),
  later: cut('ai_personal.txt', 0, 75),
  laterShort: 'Back at my desk. Coffee first, then the inbox.',
  later2: cut('ai_blog.txt', 100, 70),
  reply: cut('human_pg_early.txt', 0, 90),
  oldAi: cut('ai_original.txt', 0, 80),
  oldHuman: cut('human_pg_goodtaste.txt', 0, 80),
  oldShort: 'Great thread, saving this for later.',
  oldQuoteOuter: 'This.',
  oldQuoted: cut('ai_report.txt', 100, 70),
  oldMore: cut('human_pg_think.txt', 0, 55),
};
const xNewPost = (n, text, { lang = 'en', more = '', quote = '' } = {}) => `<li><div class="flex flex-col"><div role="link" data-href="/user${n}/status/${n}" tabindex="0">`
  + `<a aria-hidden="true" href="/user${n}/status/${n}" tabindex="-1"></a><article class="flex flex-col gap-1"><div class="flex gap-2"><div class="avatar"></div>`
  + '<div class="flex flex-col gap-3"><div class="flex flex-col gap-0.5">'
  + `<div class="head"><a href="/user${n}"><div dir="auto"><span>User ${n}</span></div></a> <a href="/user${n}"><span dir="ltr">@user${n}</span></a> <a href="/user${n}/status/${n}">Dec 4</a></div>`
  + `<div dir="auto" lang="${lang}" class="whitespace-pre-wrap"><span>${esc(text)}</span>${more ? ` <button lang="en" type="button" class="more" data-full="${esc(more).replace(/"/g, '&quot;')}">Show more</button>` : ''}</div></div>`
  + (quote ? `<div role="link" data-href="/quoted${n}/status/${n}0" tabindex="0"><article class="flex flex-col"><div class="head"><span dir="auto">Quoted ${n}</span></div><div dir="auto" lang="en" class="line-clamp-5"><span>${esc(quote)}</span></div></article></div>` : '')
  + '<div role="group" aria-label="3 replies, 12 likes"><button type="button">3</button></div></div></div></article></div></div></li>';
const xNewPosts = {
  1: xNewPost(1, X.ai), 2: xNewPost(2, X.human), 3: xNewPost(3, X.short), 4: xNewPost(4, X.spanish, { lang: 'es' }),
  5: xNewPost(5, X.moreShown, { more: X.moreFull }), 6: xNewPost(6, X.quoteOuter, { quote: X.quoted }),
  7: xNewPost(7, X.later), 8: xNewPost(8, X.laterShort), 9: xNewPost(9, X.later2), 10: xNewPost(10, X.reply),
};
const xNewScript = `<script>
const posts = ${JSON.stringify(xNewPosts).replace(/</g, '\\u003c')};
const list = () => document.querySelector('ul');
window.addPosts = (...ns) => { for (const n of ns) list().insertAdjacentHTML('beforeend', posts[n]); };
window.redraw = (n) => { document.querySelector('[data-href="/user' + n + '/status/' + n + '"]').closest('li').outerHTML = posts[n]; };
window.goTo = () => { history.pushState({}, '', '/user1/status/1'); list().innerHTML = posts[1] + posts[10]; };
document.addEventListener('click', (e) => {
  const more = e.target.closest('button.more');
  if (more) { more.parentElement.querySelector('span').textContent = more.dataset.full; more.remove(); return; }
  const link = e.target.closest('[role="link"][data-href]');
  if (link) window.__navigatedTo = link.dataset.href;
});
</script>`;
const xOldPost = (n, text, { more = false, quote = '' } = {}) => `<div data-testid="cellInnerDiv"><div><div><article data-testid="tweet" role="article" tabindex="0"><div><div>`
  + `<div data-testid="User-Name"><a href="/old${n}" role="link"><span>Old ${n}</span></a> <a href="/old${n}/status/${n}" role="link"><time datetime="2026-12-04T10:00:00.000Z">Dec 4</time></a></div>`
  + `<div><div data-testid="tweetText" lang="en" dir="auto" id="id__t${n}"><span>${esc(text)}</span></div>${more ? '<button data-testid="tweet-text-show-more-link" type="button">Show more</button>' : ''}</div>`
  + (quote ? `<div id="id__q${n}"><div dir="ltr"><span>Quote</span></div><div tabindex="0" role="link"><div data-testid="User-Name"><span>Quoted ${n}</span></div><div data-testid="tweetText" lang="en" dir="auto"><span>${esc(quote)}</span></div></div></div>` : '')
  + '<div role="group" aria-label="2 replies"></div></div></div></article></div></div></div>';
site['/x-new.html'] = page('Home / X', `<main><section><div><ul>${[1, 2, 3, 4, 5, 6].map((n) => xNewPosts[n]).join('')}</ul></div></section></main>${xNewScript}`);
site['/x-old.html'] = page('Home / X', '<main role="main"><div data-testid="primaryColumn"><section role="region"><div aria-label="Timeline: Your Home Timeline">'
  + [xOldPost(1, X.oldAi), xOldPost(2, X.oldHuman), xOldPost(3, X.oldShort), xOldPost(4, X.oldQuoteOuter, { quote: X.oldQuoted }), xOldPost(5, X.oldMore, { more: true })].join('')
  + '</div></section></div></main>');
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
  // Ready when both the status line and the engine field have left "STARTING".
  await p.waitForFunction(() => !/STARTING/.test(document.getElementById('line')?.textContent ?? 'STARTING')
    && !/STARTING/.test(document.getElementById('engine')?.textContent ?? 'STARTING'), { timeout: 120000, polling: 50 });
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
  const shown = (i) => (document.getElementById(i).hidden ? '' : t(i));
  return {
    line: t('line'), prob: t('prob'), tokens: t('tokens'), source: t('source'), engine: t('engine'),
    mapnote: t('mapnote'), map: runs.map(([c, n]) => `${c}x${n}`).join(' '), caution: shown('caution'), read: shown('read'),
    scope: t('scope'), hint: t('hint'),
  };
});
const engineStatus = (p) => p.evaluate(async () => (await chrome.runtime.sendMessage({ target: 'offscreen', type: 'status' }))?.data);
const tabIdOf = (p) => p.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id);
const badgeOf = (p, tabId) => p.evaluate((t) => chrome.action.getBadgeText({ tabId: t }), tabId);
const titleOf = (p, tabId) => p.evaluate((t) => chrome.action.getTitle({ tabId: t }), tabId);
const isDone = (s) => /^\d[\d,]* TOKENS \//.test(s.tokens);
const scoreOf = (s) => s.prob.replace('%', '');
async function scanTab(p) {
  const t0 = Date.now();
  await p.click('#scanTab');
  await p.waitForFunction(() => /^\d[\d,]* TOKENS \//.test(document.getElementById('tokens').textContent) || document.getElementById('line').classList.contains('err'), { timeout: 900000, polling: 200 });
  return ((Date.now() - t0) / 1000).toFixed(1);
}
async function waitIdle(p, maxSec = 180) { // until the engine has no scan running or waiting
  const t0 = Date.now();
  for (;;) {
    const s = await engineStatus(p);
    if (s && !s.busy && !s.waiting) return ((Date.now() - t0) / 1000).toFixed(1);
    if ((Date.now() - t0) / 1000 > maxSec) throw new Error('the engine stayed busy');
    await sleep(250);
  }
}

// X labels: one entry per label on the page, with the start of the post text it belongs to.
const xLabels = (pg) => pg.evaluate(() => [...document.querySelectorAll('[data-aitd-label]')].map((h) => ({
  state: h.getAttribute('data-aitd-label'),
  score: h.getAttribute('data-aitd-score'),
  words: Number(h.getAttribute('data-aitd-words')),
  part: h.hasAttribute('data-aitd-part'),
  pill: h.shadowRoot?.querySelector('.pill')?.textContent ?? '',
  title: h.shadowRoot?.querySelector('.pill')?.title ?? '',
  text: (h.previousElementSibling?.innerText ?? '').replace(/\s+/g, ' ').trim(),
})));
async function waitLabels(pg, n, maxSec = 300) { // until there are n labels and none is waiting
  const t0 = Date.now();
  for (;;) {
    const labels = await xLabels(pg);
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    if (labels.length >= n && !labels.some((l) => l.state === 'waiting')) return { labels, sec };
    if ((Date.now() - t0) / 1000 > maxSec) return { labels, sec: `TIMEOUT after ${sec}` };
    await sleep(250);
  }
}
const labelOf = (labels, text) => labels.find((l) => l.text.startsWith(text.slice(0, 40)));
const pillCenter = (pg, text) => pg.evaluate((start) => {
  const host = [...document.querySelectorAll('[data-aitd-label]')]
    .find((h) => (h.previousElementSibling?.innerText ?? '').replace(/\s+/g, ' ').trim().startsWith(start));
  host.scrollIntoView({ block: 'center' });
  const r = host.shadowRoot.querySelector('.pill').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, text.slice(0, 40));
// The popup that the extension opens itself (chrome.action.openPopup), if it does within 8 s.
const popupOpened = () => browser.waitForTarget((t) => t.url().startsWith(`chrome-extension://${id}/popup.html`), { timeout: 8000 })
  .then((t) => t.asPage(), () => null);

if (xLive) {
  // Only the X labels, on the real x.com (signed out, so X shows its rebuilt site).
  log(`=== X LIVE CHECK: ${xLiveUrl} ===`);
  const live = await browser.newPage();
  // x.com may turn away a browser that calls itself headless, so use Chrome's normal name.
  await live.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
  await live.setViewport({ width: 1280, height: 2200 });
  await live.goto(xLiveUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await live.waitForSelector('article', { timeout: 30000 });
  await sleep(3000);
  let p = await openPopup(live);
  await p.click('#scanTab');
  const { labels, sec } = await waitLabels(live, 1, 240);
  await sleep(1000);
  const s = await snap(p);
  log(`1. ${labels.length} label(s), all done after ${sec}s. Popup: ${s.prob} ${s.line} (${s.tokens}), from ${s.source}`);
  for (const l of labels) log(`   ${l.pill} (${l.words} words): ${l.text.slice(0, 70)}`);
  // Every English post text over 50 words (not counting "Show more") has a finished label; no shorter one has a label.
  const blocks = await live.evaluate(() => [...document.querySelectorAll('article')].flatMap((art) => {
    const sel = art.matches('[data-testid="tweet"]') ? '[data-testid="tweetText"]' : '[lang][dir="auto"]';
    return [...art.querySelectorAll(sel)].filter((el) => el.closest('article') === art && !el.closest('a, button')).map((el) => {
      const more = [...el.querySelectorAll('button')].reduce((n, b) => n + (b.innerText.match(/\S+/g) || []).length, 0);
      const host = el.nextElementSibling?.hasAttribute('data-aitd-label') ? el.nextElementSibling : null;
      return { words: (el.innerText.match(/\S+/g) || []).length - more, lang: el.getAttribute('lang') || '', label: host?.getAttribute('data-aitd-label') ?? null };
    });
  }));
  const english = blocks.filter((b) => !b.lang || b.lang.startsWith('en'));
  log(`   post texts on the page: ${blocks.length} (${english.filter((b) => b.words > 50).length} English ones over 50 words)`);
  expect(s.source === 'X POSTS' && labels.length > 0, 'the scan labeled posts, and the popup shows the X post counts');
  expect(english.every((b) => (b.words > 50 ? ['ai', 'unsure', 'human'].includes(b.label) : b.label === null)),
    'every English post over 50 words has a finished label, and no shorter post has one');
  await p.close();
  const before = live.url();
  const opened = popupOpened();
  const at = await pillCenter(live, labels[0].text);
  await live.mouse.click(at.x, at.y);
  const pop = await opened;
  await sleep(1500);
  log(`2. clicked a label: address before ${before}, after ${live.url()}; popup opened: ${!!pop}`);
  expect(live.url() === before, 'clicking a label does not open the post');
  if (pop) {
    await pop.waitForFunction(() => !/STARTING/.test(document.getElementById('engine').textContent), { timeout: 60000 });
    const ps = await snap(pop);
    log(`   popup: ${ps.prob} ${ps.line}, from ${ps.source}, ${ps.read.slice(0, 70)}`);
    expect(ps.source === 'X POST' && ps.prob === `${labels[0].score}%`, 'the popup shows that post\'s scan');
    await pop.close();
  } else expect(false, 'the popup opened for the clicked label');
  await browser.close();
  server.close();
  log(failures ? `\n${failures} CHECK(S) FAILED` : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
}

log(`=== ${mode.toUpperCase()} RUN${offline ? ' (OFFLINE)' : ''} ===`);
const tab1 = await browser.newPage();
await tab1.goto(`${base}/ai.html`);
if (offline) {
  const reach = await tab1.evaluate(() => fetch('https://huggingface.co/', { mode: 'no-cors' }).then(() => 'REACHABLE', () => 'blocked'));
  log(`0. internet check: huggingface.co is ${reach}`);
  expect(reach === 'blocked', 'the internet is blocked, so this run proves scans work offline');
}
let p = await openPopup(tab1);
const id1 = await tabIdOf(p);
log(`1. first popup open: shown in ${openSec}s ->`, (await snap(p)).line);
await p.close();
await sleep(1500);
p = await openPopup(tab1);
log(`   reopened while the model loads: shown in ${openSec}s ->`, (await snap(p)).line);
let sec = await scanTab(p);
let s = await snap(p);
log(`2. first scan (includes model load): ${sec}s ->`, JSON.stringify(s));
expect(isDone(s), 'the scan finished');
expect(s.read.startsWith(`READ (${countWords(read('ai_blog.txt'))} WORDS): "${startOf('ai_blog.txt')}`) && s.caution === '',
  'the popup shows what it read (READ line), and no short-text warning');
expect(await badgeOf(p, id1) === scoreOf(s), `the icon shows the score: "${await badgeOf(p, id1)}" (tooltip: ${await titleOf(p, id1)})`);
const st = await engineStatus(p);
log('   engine:', JSON.stringify(st), '| browser cache entries:', JSON.stringify(await p.evaluate(() => caches.keys())));
await p.screenshot({ path: fileURLToPath(new URL(`${mode}_ai.png`, shots)) });
await p.close();

p = await openPopup(tab1);
s = await snap(p);
log(`3. reopened on the same tab: shown in ${openSec}s ->`, JSON.stringify(s));
expect(/SAVED/.test(s.tokens), 'the saved result shows');
const st3 = await engineStatus(p);
expect(st3.loaded && !st3.busy, 'the model is still loaded, and opening the popup did not start a scan');
sec = await scanTab(p);
log(`4. rescan with the model already loaded: ${sec}s ->`, (await snap(p)).line);
await p.close();

if (mode === 'gpu') {
  await tab1.goto(`${base}/human.html`);
  p = await openPopup(tab1);
  log('5. same tab, different page:', (await snap(p)).line);
  expect(await badgeOf(p, id1) === '', `Chrome removed the old score from the icon: "${await badgeOf(p, id1)}"`);
  sec = await scanTab(p);
  s = await snap(p);
  log(`   scanned the human page in ${sec}s ->`, JSON.stringify(s));
  expect(await badgeOf(p, id1) === scoreOf(s), `the icon shows the new score: "${await badgeOf(p, id1)}"`);
  await p.screenshot({ path: fileURLToPath(new URL(`${mode}_human.png`, shots)) });
  await p.close();

  const tab2 = await browser.newPage();
  await tab2.goto(`${base}/essay.html`);
  p = await openPopup(tab2);
  const id2 = await tabIdOf(p);
  log('6. new tab, never scanned:', (await snap(p)).line);
  sec = await scanTab(p);
  s = await snap(p);
  log(`   scanned the essay in ${sec}s ->`, JSON.stringify(s));
  await p.screenshot({ path: fileURLToPath(new URL(`${mode}_essay.png`, shots)) });
  await p.close();
  await tab2.goto(`${base}/essay.html#part-2`);
  await sleep(300);
  p = await openPopup(tab2);
  log('7. same page, #fragment changed:', (await snap(p)).tokens);
  expect(/SAVED/.test((await snap(p)).tokens), 'the result stays');
  log(`   icon after the #fragment change: "${await badgeOf(p, id2)}"`);
  const before = Object.keys(await p.evaluate(() => chrome.storage.session.get(null)));
  await tab1.close();
  await sleep(500);
  const after = Object.keys(await p.evaluate(() => chrome.storage.session.get(null)));
  log(`8. saved results before closing tab 1: ${JSON.stringify(before)}, after: ${JSON.stringify(after)}`);
  expect(!after.includes(`tab:${id1}`), 'closing a tab removes its saved result');
  await p.close();

  const tab3 = await browser.newPage();
  await tab3.goto(`${base}/ai.html`);
  p = await openPopup(tab3);
  await p.click('#scanTab');
  await sleep(300);
  await p.close();
  log('9. started a scan and closed the popup 0.3 s later');
  await sleep(15000);
  p = await openPopup(tab3);
  s = await snap(p);
  log('   reopened 15 s later:', JSON.stringify(s));
  expect(isDone(s), 'the result was saved');
  await p.close();

  // ---- Scans that go on in the background, and the icon symbols ----
  const tab4 = await browser.newPage();
  await tab4.goto(`${base}/ai2.html`);
  p = await openPopup(tab4);
  const id4 = await tabIdOf(p);
  await p.click('#scanTab');
  await p.close(); // at once
  log('10. clicked Scan and closed the popup at once');
  await sleep(400);
  p = await openPopup(tab4);
  s = await snap(p);
  const running = await badgeOf(p, id4);
  log(`    0.4 s later: icon "${running}", popup: ${s.line}`);
  expect(running === '...', 'the icon shows "..." while the scan runs');
  await waitIdle(p);
  await p.close();
  p = await openPopup(tab4);
  s = await snap(p);
  log(`    when done: icon "${await badgeOf(p, id4)}", popup: ${s.prob} ${s.line} (${s.tokens})`);
  expect(isDone(s) && await badgeOf(p, id4) === scoreOf(s), 'the scan finished without the popup, and the icon shows its score');
  await p.close();

  const tab5 = await browser.newPage();
  await tab5.goto(`${base}/essay.html`);
  p = await openPopup(tab5);
  const id5 = await tabIdOf(p);
  await p.click('#scanTab');
  await p.close();
  await tab4.bringToFront(); // do something else in another tab
  log('11. started a scan of the essay, closed the popup and went to another tab');
  await sleep(1000);
  p = await openPopup(tab4);
  log(`    from the other tab while it runs: essay tab icon "${await badgeOf(p, id5)}", this tab's icon "${await badgeOf(p, id4)}"`);
  expect(await badgeOf(p, id5) === '...', 'the essay tab shows "..."');
  await waitIdle(p);
  log(`    after the scan: essay tab icon "${await badgeOf(p, id5)}"`);
  await p.close();
  p = await openPopup(tab5);
  s = await snap(p);
  log(`    back on the essay tab: ${s.prob} ${s.line} (${s.tokens})`);
  expect(isDone(s) && await badgeOf(p, id5) === scoreOf(s), 'the result is there and matches the icon');
  await p.close();

  const tab6 = await browser.newPage();
  await tab6.goto(`${base}/ai.html`);
  const tab7 = await browser.newPage();
  await tab7.goto(`${base}/ai2.html`);
  p = await openPopup(tab6);
  const id6 = await tabIdOf(p);
  await p.click('#scanTab');
  await p.close();
  p = await openPopup(tab7);
  const id7 = await tabIdOf(p);
  await p.click('#scanTab');
  await sleep(300);
  s = await snap(p);
  log(`12. two tabs at once. Second popup: ${s.line}; icons "${await badgeOf(p, id6)}" and "${await badgeOf(p, id7)}"`);
  expect(/WAITING/.test(s.line), 'the second scan waits for the first');
  await p.waitForFunction(() => /^\d[\d,]* TOKENS \//.test(document.getElementById('tokens').textContent) || document.getElementById('line').classList.contains('err'), { timeout: 120000, polling: 200 });
  s = await snap(p);
  log(`    second scan finished in the open popup: ${s.prob} ${s.line}; icons "${await badgeOf(p, id6)}" and "${await badgeOf(p, id7)}"`);
  expect(isDone(s) && /^\d+$/.test(await badgeOf(p, id6)) && /^\d+$/.test(await badgeOf(p, id7)), 'both scans finished and both icons show a score');
  await p.close();

  const tab8 = await browser.newPage();
  await tab8.goto(`${base}/essay.html`);
  p = await openPopup(tab8);
  const id8 = await tabIdOf(p);
  await p.click('#scanTab');
  await p.close();
  await tab8.goto(`${base}/human.html`); // the tab changes page while the essay is scanned
  p = await openPopup(tab8);
  log(`13. scan started, then the tab went to another page. Popup during the scan: ${(await snap(p)).line}`);
  await waitIdle(p);
  await p.close();
  p = await openPopup(tab8);
  s = await snap(p);
  log(`    after the scan: icon "${await badgeOf(p, id8)}", popup: ${s.line}`);
  expect(await badgeOf(p, id8) === '' && /CHANGED PAGE/.test(s.line), 'the new page shows no score, and the popup says the tab changed page');
  await p.close();

  const tab9 = await browser.newPage();
  await tab9.goto(`${base}/short.html`);
  p = await openPopup(tab9);
  const id9 = await tabIdOf(p);
  await p.click('#scanTab');
  await p.close();
  await sleep(500);
  p = await openPopup(tab9);
  await waitIdle(p);
  await p.close();
  p = await openPopup(tab9);
  s = await snap(p);
  log(`14. page with too little text: icon "${await badgeOf(p, id9)}" (tooltip: ${await titleOf(p, id9)}), popup: ${s.line}`);
  expect(await badgeOf(p, id9) === '!' && /LAST SCAN FAILED/.test(s.line), 'the icon shows "!" and the popup shows why');
  await p.screenshot({ path: fileURLToPath(new URL(`${mode}_error.png`, shots)) });
  await p.close();

  const tab10 = await browser.newPage();
  await tab10.goto(`${base}/short.html`);
  p = await openPopup(tab10);
  const id10 = await tabIdOf(p);
  await p.$eval('#paste', (el, v) => { el.value = v; }, read('ai_essay.txt'));
  await p.click('#scanPaste');
  await p.close(); // at once
  log('15. pasted a text, clicked Scan pasted text and closed the popup at once');
  await sleep(400);
  p = await openPopup(tab10);
  log(`    0.4 s later: icon "${await badgeOf(p, id10)}"`);
  await waitIdle(p);
  await p.close();
  p = await openPopup(tab10);
  s = await snap(p);
  log(`    when done: icon "${await badgeOf(p, id10)}", popup: ${s.prob} ${s.line} (${s.tokens}, from ${s.source})`);
  expect(isDone(s) && s.source === 'PASTED TEXT' && await badgeOf(p, id10) === scoreOf(s), 'the pasted-text scan finished without the popup, and the icon shows its score');
  await p.close();

  await tab5.reload(); // the essay tab, scanned in step 11
  p = await openPopup(tab4);
  const cleared = await badgeOf(p, id5);
  await p.close();
  p = await openPopup(tab5);
  s = await snap(p);
  const back = await badgeOf(p, id5);
  log(`16. reloaded the essay tab: icon "${cleared}" (seen from another tab); after opening its popup: icon "${back}", popup: ${s.tokens}`);
  expect(/SAVED/.test(s.tokens) && back === scoreOf(s), 'the saved result shows, and opening the popup put the score back on the icon');
  await p.close();

  // ---- v2.2: text boxes, what was read, and the short-text warning ----
  const tab11 = await browser.newPage();
  await tab11.goto(`${base}/box.html`);
  await tab11.evaluate((t) => { const b = document.getElementById('box'); b.value = t; b.focus(); }, read('ai_blog.txt'));
  p = await openPopup(tab11);
  sec = await scanTab(p);
  s = await snap(p);
  log(`17. text pasted into a plain text box (cursor in the box, nothing highlighted): ${s.prob} ${s.line} (${s.tokens}, from ${s.source}) in ${sec}s`);
  log(`    ${s.read.slice(0, 100)}`);
  expect(isDone(s) && /LIKELY AI/.test(s.line) && s.source === 'TEXT BOX' && s.read.startsWith(`READ (${countWords(read('ai_blog.txt'))} WORDS)`),
    'the scan read the whole text box');
  await p.screenshot({ path: fileURLToPath(new URL(`${mode}_textbox.png`, shots)) });
  await p.close();

  const tab12 = await browser.newPage();
  await tab12.goto(`${base}/editor.html`);
  await tab12.evaluate((t) => { const e = document.getElementById('ed'); e.innerText = t; e.focus(); }, read('ai_report.txt'));
  p = await openPopup(tab12);
  await scanTab(p);
  s = await snap(p);
  log(`18. text in a chat-style editor box, the only one on the page: ${s.prob} ${s.line} (${s.tokens}, from ${s.source}); ${s.read.slice(0, 60)}`);
  expect(isDone(s) && s.source === 'TEXT BOX' && s.read.startsWith(`READ (${countWords(read('ai_report.txt'))} WORDS)`), 'the scan read only the editor box');
  await p.close();
  await tab12.goto(`${base}/blocks.html`);
  const nBlocks = await tab12.evaluate(() => { const b = document.querySelectorAll('[contenteditable]'); b[0].focus(); return b.length; });
  p = await openPopup(tab12);
  await scanTab(p);
  s = await snap(p);
  log(`    page where each of its ${nBlocks} paragraphs is an editor box (like Notion), cursor in the first: from ${s.source}, ${s.tokens}; ${s.read.slice(0, 60)}`);
  expect(nBlocks > 1 && isDone(s) && s.source === 'MAIN CONTENT' && s.read.startsWith(`READ (${countWords(read('human_substack.txt'))} WORDS)`),
    'the scan read the whole page content, not one paragraph');
  await p.close();

  p = await openPopup(tab5); // the essay, scanned in step 11
  s = await snap(p);
  log(`19. what was read, after reopening the popup. Essay tab: ${s.read.slice(0, 90)}`);
  expect(/SAVED/.test(s.tokens) && s.read.startsWith(`READ (${countWords(read('human_pg_early.txt'))} WORDS): "${startOf('human_pg_early.txt')}`),
    'a saved result shows what was read');
  await p.close();
  p = await openPopup(tab9); // the short page, which failed in step 14
  s = await snap(p);
  log(`    short page: ${s.read}`);
  expect(/LAST SCAN FAILED/.test(s.line) && s.read === 'READ (9 WORDS): "Back soon. The shop is closed for the holiday."', 'a failed scan also shows what was read');
  await p.close();

  const tab13 = await browser.newPage();
  await tab13.goto(`${base}/medium.html`);
  p = await openPopup(tab13);
  const id13 = await tabIdOf(p);
  await scanTab(p);
  s = await snap(p);
  const tip = await titleOf(p, id13);
  log(`20. a ${countWords(MEDIUM)}-word text: ${s.prob} ${s.line} / warning "${s.caution}"; icon tooltip: ${tip}`);
  expect(isDone(s) && s.caution === 'SHORT TEXT: LESS RELIABLE' && /Short text \(100 words\): less reliable/.test(tip), 'the popup and the icon tooltip say the text is short');
  await p.screenshot({ path: fileURLToPath(new URL(`${mode}_short.png`, shots)) });
  await p.close();
  p = await openPopup(tab5);
  s = await snap(p);
  const essayTip = await titleOf(p, id5);
  log(`    the essay: warning "${s.caution}", icon tooltip: ${essayTip}`);
  expect(s.caution === '' && !/Short text/.test(essayTip), 'no warning for a long text');
  await p.close();

  // ---- v2.3: X (Twitter) post labels and the right-click check ----
  const tab14 = await browser.newPage();
  await tab14.goto(`${base}/x-new.html`);
  p = await openPopup(tab14);
  const id14 = await tabIdOf(p);
  await p.click('#scanTab');
  let w = await waitLabels(tab14, 4);
  await sleep(1000); // the counts reach the popup through storage
  s = await snap(p);
  let labels = w.labels;
  log(`21. X page (rebuilt layout), Scan this tab: ${labels.length} labels, all done after ${w.sec}s (the model was already loaded)`);
  for (const l of labels) log(`    ${l.pill} (${l.words} words): ${l.text.slice(0, 50)}`);
  log(`    popup: ${s.prob} ${s.line} / ${s.tokens} / ${s.read.slice(0, 60)} / from ${s.source}`);
  const expected = [X.ai, X.human, X.moreShown, X.quoted];
  expect(labels.length === 4 && expected.every((t) => labelOf(labels, t)?.state.match(/^(ai|unsure|human)$/)),
    'labels on the 4 English posts over 50 words (one is a quoted post), none on the short post, the quoting post or the Spanish post');
  expect(labelOf(labels, X.moreShown)?.part && /PART/.test(labelOf(labels, X.moreShown).pill) && !labelOf(labels, X.ai).part,
    'the post cut by "Show more" is marked PART');
  expect(s.source === 'X POSTS' && s.scope === '(HIGHEST POST)' && /^4 POSTS CHECKED \//.test(s.tokens)
    && /2 OF 50 WORDS OR LESS/.test(s.tokens) && /1 NOT IN ENGLISH/.test(s.tokens) && s.read.startsWith('READ (4 POSTS,'),
  'the popup shows the post counts');
  const top = String(Math.max(...labels.map((l) => Number(l.score))));
  expect(await badgeOf(p, id14) === top && /^X posts:/.test(await titleOf(p, id14)), `the icon shows the highest post score: "${await badgeOf(p, id14)}" (tooltip: ${await titleOf(p, id14)})`);
  await p.screenshot({ path: fileURLToPath(new URL(`${mode}_x_posts.png`, shots)) });
  await tab14.screenshot({ path: fileURLToPath(new URL(`${mode}_x_page.png`, shots)) });
  await p.close();

  const aiLabel = labelOf(labels, X.ai);
  p = await openPopup(tab10); // a tab with no X posts: scan the first post's text as pasted text
  await p.$eval('#paste', (el, v) => { el.value = v; }, X.ai);
  await p.click('#scanPaste');
  await p.waitForFunction(() => /^\d[\d,]* TOKENS \//.test(document.getElementById('tokens').textContent), { timeout: 120000, polling: 200 });
  s = await snap(p);
  log(`22. the first post's text, pasted: ${s.prob}; its label: ${aiLabel.score}%`);
  expect(s.prob === `${aiLabel.score}%`, 'a label gives the same score as a scan of the same text');
  await p.close();

  await tab14.bringToFront();
  await tab14.evaluate(() => window.addPosts(7, 8)); // more posts load as you scroll
  w = await waitLabels(tab14, 5);
  labels = w.labels;
  log(`23. two more posts loaded: ${labels.length} labels after ${w.sec}s. New: ${labelOf(labels, X.later)?.pill}; short new post labeled: ${!!labelOf(labels, X.laterShort)}`);
  expect(labelOf(labels, X.later)?.state.match(/^(ai|unsure|human)$/) && !labelOf(labels, X.laterShort), 'the new long post got a label, the new short one did not');
  await tab14.evaluate(() => window.redraw(1)); // X removes a post and draws it again
  let first = null;
  for (let i = 0; i < 60 && !first; i++) {
    first = labelOf(await xLabels(tab14), X.ai)?.state ?? null;
    if (!first) await sleep(50);
  }
  log(`    the first post was drawn again: its new label's first state was "${first}"`);
  expect(first === aiLabel.state, 'a post drawn again gets its label back at once, without a new scan');

  await tab14.evaluate(() => document.querySelector('button.more').click());
  let opened5 = null;
  for (let i = 0; i < 240; i++) { // until that label is for the whole post and finished, or 60 s
    opened5 = labelOf(await xLabels(tab14), X.moreShown);
    if (opened5 && !opened5.part && /^(ai|unsure|human)$/.test(opened5.state)) break;
    await sleep(250);
  }
  log(`24. clicked "Show more": that label is now ${opened5?.pill} (${opened5?.words} words, full text ${countWords(X.moreFull)})`);
  expect(opened5 && !opened5.part && opened5.words === countWords(X.moreFull), 'the label now covers the whole post');
  await sleep(500);
  p = await openPopup(tab14);
  s = await snap(p);
  log(`    popup: ${s.tokens}`);
  expect(/^5 POSTS CHECKED \//.test(s.tokens), 'the whole post replaced its shown part in the counts');
  await p.close();

  let opened = popupOpened();
  let at = await pillCenter(tab14, X.ai);
  await tab14.mouse.click(at.x, at.y);
  let pop = await opened;
  const went = await tab14.evaluate(() => window.__navigatedTo ?? null);
  log(`25. clicked the first post's label: the post opened: ${went ?? 'no'}; the popup opened: ${!!pop}`);
  expect(went === null, 'a click on a label does not reach X, so the post does not open');
  if (pop) {
    await pop.waitForFunction(() => !/STARTING/.test(document.getElementById('engine').textContent), { timeout: 60000 });
    s = await snap(pop);
    log(`    popup: ${s.prob} ${s.line} (${s.tokens}), from ${s.source}, ${s.read.slice(0, 40)}`);
    expect(s.source === 'X POST' && s.prob === `${aiLabel.score}%` && s.read.startsWith(`READ (${countWords(X.ai)} WORDS)`), 'the popup opened with that post\'s scan');
    await pop.screenshot({ path: fileURLToPath(new URL(`${mode}_x_post.png`, shots)) });
    await pop.close();
  } else expect(false, 'the popup opened for the clicked label');

  await tab14.evaluate((start) => { // highlight the second post's text
    const block = [...document.querySelectorAll('[lang][dir="auto"]')].find((e) => e.innerText.startsWith(start));
    const r = document.createRange();
    r.selectNodeContents(block.querySelector('span'));
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  }, X.human.slice(0, 40));
  p = await openPopup(tab14);
  await scanTab(p);
  s = await snap(p);
  log(`26. highlighted the second post on the X page, Scan this tab: ${s.prob} ${s.line}, from ${s.source}, ${s.read.slice(0, 40)}`);
  expect(isDone(s) && s.source === 'SELECTION' && s.prob === `${labelOf(labels, X.human).score}%`, 'highlighted text is scanned as a selection, with the same score as its label');
  await tab14.evaluate(() => { getSelection().removeAllRanges(); window.addPosts(9); });
  await waitLabels(tab14, 6);
  await sleep(1500);
  const kept = await snap(p);
  log(`    a new post was labeled while the popup was open: popup still shows ${kept.source}, ${kept.prob}`);
  expect(kept.source === 'SELECTION' && kept.prob === s.prob, 'new post counts do not replace a result on screen');
  await p.close();

  await tab14.evaluate(() => window.goTo()); // open a post: X changes page without reloading
  w = await waitLabels(tab14, 2);
  await sleep(500);
  p = await openPopup(tab14);
  s = await snap(p);
  log(`27. X changed page without reloading (${tab14.url().replace(base, '')}): labels ${w.labels.map((l) => l.pill).join(', ')}; popup: ${s.tokens} / ${s.read.slice(0, 70)}`);
  expect(w.labels.length === 2 && labelOf(w.labels, X.reply) && /^2 POSTS CHECKED \//.test(s.tokens) && s.read.includes(X.reply.slice(0, 30)),
    'the new page\'s posts are labeled, and the popup counts only them');
  await p.close();

  const tab15 = await browser.newPage();
  await tab15.goto(`${base}/x-old.html`);
  p = await openPopup(tab15);
  await p.click('#scanTab');
  w = await waitLabels(tab15, 4);
  labels = w.labels;
  await sleep(1000);
  s = await snap(p);
  log(`28. X page (older layout): ${labels.length} labels after ${w.sec}s: ${labels.map((l) => l.pill).join(', ')}; popup: ${s.tokens}`);
  expect(labels.length === 4 && [X.oldAi, X.oldHuman, X.oldQuoted, X.oldMore].every((t) => labelOf(labels, t)?.state.match(/^(ai|unsure|human)$/))
    && labelOf(labels, X.oldMore).part && !labelOf(labels, X.oldShort) && !labelOf(labels, X.oldQuoteOuter),
  'labels on the 4 long posts (one quoted, one cut by "Show more" and marked PART), none on the short ones');
  await p.close();
  await tab15.reload();
  p = await openPopup(tab15);
  s = await snap(p);
  log(`    after a reload: labels on the page: ${(await xLabels(tab15)).length}; popup hint: ${s.hint}`);
  expect((await xLabels(tab15)).length === 0 && /RELOADED/.test(s.hint), 'a reload removes the labels, and the popup says so');
  await p.close();

  const sw = await (await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith(`chrome-extension://${id}/`))).worker();
  const menu = await sw.evaluate(() => new Promise((r) => chrome.contextMenus.update('check-selection', {}, () => r(chrome.runtime.lastError?.message ?? 'ok'))));
  log(`29. right-click item "Check for AI text": ${menu === 'ok' ? 'registered' : menu}`);
  expect(menu === 'ok', 'the right-click item exists (Chrome\'s menu itself can\'t be clicked from a test)');
}
await browser.close();
server.close();
log(failures ? `\n${failures} CHECK(S) FAILED` : '\nALL CHECKS PASSED');
process.exitCode = failures ? 1 : 0;
