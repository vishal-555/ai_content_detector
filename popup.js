// Popup: collects the text and shows the result. The model runs in a hidden
// offscreen page (offscreen.js), so it stays loaded after this popup closes.
// Each tab's last result is kept (chrome.storage.session) until the tab closes.
import { labelFor, verdictFor } from './detector.js';

const PANGRAM_URL = 'https://www.pangram.com/';
const N_BARS = 48;
const LABELS = { ai: 'AI', unsure: 'UNSURE', human: 'HUMAN' };
const DEVICES = { webgpu: 'GPU', wasm: 'CPU' };
const $ = (id) => document.getElementById(id);
const pct = (x) => `${Math.round(x * 100)}%`;
const tabKey = (id) => `tab:${id}`;
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// "Same page" ignores the #fragment, so jumping around within a page keeps the result.
function samePage(a, b) {
  const strip = (u) => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return u || ''; } };
  return strip(a) === strip(b);
}

let tab = null;        // the tab this popup was opened on
let lastText = '';
let scanning = false;  // this popup started the scan that is running
let hasResult = false;
let notice = '';       // shown on the verdict line when there is no result

/* ---------- Visuals ---------- */
function setLine(text, kind = '') {
  $('line').textContent = text;
  $('line').className = `bottom line ${kind}`.trim();
}
function setTone(label) { $('grid').className = label ? `grid ${label}` : 'grid'; }
function setButtons(enabled) { for (const b of document.querySelectorAll('button')) b.disabled = !enabled; }

// While scanning, the bar is a plain progress fill.
function setProgress(frac) {
  setWorking(false);
  const lit = Math.round(frac * N_BARS);
  $('bars').querySelectorAll('i').forEach((b, i) => { b.className = i < lit ? 'on' : ''; b.title = ''; });
}
// While the model loads there is no exact progress, so a light sweeps across instead.
function setWorking(on) {
  if (on) $('bars').querySelectorAll('i').forEach((b) => { b.className = ''; b.title = ''; });
  $('bars').classList.toggle('working', on);
}

// When done, each bar is a slice of the text, colored by the section it falls in.
function setMap(r) {
  setWorking(false);
  $('bars').querySelectorAll('i').forEach((b, i) => {
    const pos = ((i + 0.5) / N_BARS) * r.tokens;
    let idx = r.sections.findIndex((s) => pos >= s.start && pos < s.end);
    if (idx < 0) idx = r.sections.length - 1;
    const s = r.sections[idx];
    b.className = s.label;
    // title is plain text (never parsed as HTML), so page text can't inject anything
    b.title = `SECTION ${idx + 1} OF ${r.sections.length}: ${LABELS[s.label]} (${pct(s.p)} AI)\n${s.text.slice(0, 160)}${s.text.length > 160 ? '...' : ''}`;
  });
}

function showVerdict(p) {
  setTone(labelFor(p));
  $('prob').textContent = pct(p);
  setLine(`VERDICT ${verdictFor(p).toUpperCase()}`, 'verdict');
}

function showResult(r, note = '') {
  hasResult = true;
  showVerdict(r.pAI);
  setMap(r);
  $('share').textContent = pct(r.aiShare);
  $('share').classList.toggle('hot', r.aiShare > 0);
  const parts = [`${r.tokens.toLocaleString()} TOKENS`, `${r.sections.length} SECTION${r.sections.length === 1 ? '' : 'S'}`];
  if (r.truncated) parts.push('FIRST PART ONLY');
  if (note) parts.push(note);
  $('tokens').textContent = parts.join(' / ');
  $('source').textContent = r.source || '--';
}

function clearResult() {
  hasResult = false;
  setTone(null);
  setProgress(0);
  $('prob').textContent = '--';
  $('share').textContent = '--';
  $('share').classList.remove('hot');
}

function showEngine(s) {
  if (!s.loaded) { $('engine').textContent = 'LOADING'; return; }
  const name = DEVICES[s.device] || String(s.device).toUpperCase();
  $('engine').textContent = s.device === 'wasm' ? `${name} (${s.threads} THREAD${s.threads === 1 ? '' : 'S'})` : name;
  $('engine').title = `Model loaded in ${s.loadSec} s. It stays in memory for ${s.idleMinutes} min after the last scan.`;
}

/* ---------- Engine (offscreen page) ---------- */
async function callEngine(msg) {
  let r;
  try { r = await chrome.runtime.sendMessage({ target: 'offscreen', ...msg }); } catch { throw new Error('NO_ENGINE'); }
  if (!r) throw new Error('NO_ENGINE');
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

// Opens the offscreen page if needed and starts loading the model.
async function startEngine() {
  const open = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (!open.length) {
    try {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['WORKERS'],
        justification: 'Runs the bundled AI-detection model so it stays loaded between scans.',
      });
    } catch (e) {
      if (!/single offscreen/i.test(String(e?.message || e))) throw e;
    }
  }
  for (let i = 0; i < 50; i++) {
    try { return await callEngine({ type: 'preload' }); } catch (e) { if (e.message !== 'NO_ENGINE') throw e; }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('THE DETECTION ENGINE DID NOT START. TRY RELOADING THE EXTENSION.');
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target !== 'popup') return;
  const forThisTab = scanning || (tab && msg.tabId === tab.id);
  if (msg.type === 'loading') {
    $('engine').textContent = 'LOADING';
    if (!hasResult) { setWorking(true); setLine('LOADING MODEL ...'); }
  } else if (msg.type === 'ready') {
    showEngine(msg.status);
    if (!hasResult && !scanning) { setProgress(0); setLine(notice || 'READY. SCAN THIS TAB OR PASTE TEXT.'); }
  } else if (msg.type === 'scanning' && forThisTab) {
    setProgress(msg.frac);
    if (msg.whole !== undefined) showVerdict(msg.whole); // the verdict is ready before the map
    else setLine(`ANALYZING ... ${pct(msg.frac)}`);
  } else if (msg.type === 'done' && !scanning && tab && msg.tabId === tab.id) {
    showResult(msg.result); // a scan for this tab finished after the popup was reopened
  } else if (msg.type === 'error') {
    setLine(String(msg.error).toUpperCase(), 'err');
  }
});

/* ---------- Text sources ---------- */
// Runs inside the page only when you click (activeTab permission).
function grabPageText() {
  const el = document.activeElement;
  if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && el.selectionEnd > el.selectionStart) {
    return { text: el.value.slice(el.selectionStart, el.selectionEnd), source: 'SELECTION' };
  }
  const sel = String(window.getSelection() || '').trim();
  if (sel.length > 0) return { text: sel, source: 'SELECTION' };
  const main = document.querySelector('article, main, [role="main"]');
  return { text: (main || document.body).innerText, source: main ? 'MAIN CONTENT' : 'WHOLE PAGE' };
}

async function getTabText() {
  const t = tab ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!t?.id || /^(chrome|edge|about|devtools|chrome-extension):/.test(t.url || '')) {
    throw new Error("CAN'T READ THIS KIND OF PAGE. PASTE THE TEXT INSTEAD.");
  }
  const results = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: grabPageText });
  const r = results?.[0]?.result;
  if (!r || !r.text.trim()) throw new Error('NO READABLE TEXT FOUND. HIGHLIGHT TEXT OR PASTE IT.');
  return r;
}

function getPastedText() {
  const text = $('paste').value;
  if (!text.trim()) throw new Error('PASTE SOME TEXT FIRST.');
  return { text, source: 'PASTED TEXT' };
}

/* ---------- Run ---------- */
async function run(getText) {
  try {
    const { text, source } = await getText();
    lastText = text;
    scanning = true;
    setButtons(false);
    clearResult();
    $('tokens').textContent = 'SCANNING ...';
    $('source').textContent = source;
    setLine('ANALYZING ...');
    setWorking(true); // switches to a progress fill once the model starts reading
    await startEngine();
    const r = await callEngine({ type: 'scan', text, source, tabId: tab?.id ?? null, url: tab?.url ?? '' });
    showResult(r);
  } catch (e) {
    clearResult();
    setLine(String(e?.message || e).toUpperCase(), 'err');
    console.error(e);
  } finally {
    scanning = false;
    setButtons(true);
  }
}

// Copies the text and opens Pangram so you can paste it into their free checker.
async function compareOnPangram() {
  try {
    let text = lastText || $('paste').value;
    if (!text.trim()) text = (await getTabText()).text;
    await navigator.clipboard.writeText(text.trim());
    await chrome.tabs.create({ url: PANGRAM_URL });
  } catch (e) {
    setLine(String(e?.message || e).toUpperCase(), 'err');
  }
}

/* ---------- Start ---------- */
async function init() {
  // 1. Show this tab's saved result, if it is still on the same page.
  tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0] ?? null;
  if (tab?.id != null) {
    const key = tabKey(tab.id);
    const saved = (await chrome.storage.session.get(key))[key];
    if (saved && samePage(saved.url, tab.url)) showResult(saved.result, `SAVED ${clock(saved.savedAt)}`);
    else if (saved) notice = 'THIS TAB HAS CHANGED PAGE SINCE ITS LAST SCAN.';
  }
  if (!hasResult) setLine(notice || 'STARTING ...');

  // 2. Start the engine now, so the model is warm by the time you click.
  try {
    const s = await startEngine();
    showEngine(s);
    if (s.busy && tab && s.busyTabId === tab.id) { setLine('ANALYZING ...'); setWorking(true); }
    else if (!hasResult && !scanning) {
      setLine(notice || (s.loaded ? 'READY. SCAN THIS TAB OR PASTE TEXT.' : 'LOADING MODEL ...'));
      setWorking(!s.loaded);
    }
  } catch (e) {
    $('engine').textContent = 'ERROR';
    if (!hasResult) setLine(String(e?.message || e).toUpperCase(), 'err');
  }
}

$('bars').innerHTML = Array.from({ length: N_BARS }, (_, i) => `<i style="--i:${i}"></i>`).join('');
$('scanTab').addEventListener('click', () => run(getTabText));
$('scanPaste').addEventListener('click', () => run(async () => getPastedText()));
$('compare').addEventListener('click', compareOnPangram);
init();
