// Popup: starts scans and shows results. The scan itself runs in the background
// (background.js hands the text to the hidden engine page, offscreen.js), so it keeps
// going after this popup closes. The toolbar icon shows "..." while a tab's scan runs,
// then its score. Each tab's last result is kept (chrome.storage.session) until the tab closes.
import { labelFor, verdictFor } from './detector.js';
import { tabKey, samePage, SHORT_WORDS } from './shared.js';

const PANGRAM_URL = 'https://www.pangram.com/';
const N_BARS = 64;
const LABELS = { ai: 'AI', unsure: 'UNSURE', human: 'HUMAN' };
const DEVICES = { webgpu: 'GPU', wasm: 'CPU' };
const MAP_NOTE = 'SECTION MAP (ROUGH)';
const WAITING = 'WAITING FOR ANOTHER SCAN TO FINISH ...';
const $ = (id) => document.getElementById(id);
const pct = (x) => `${Math.round(x * 100)}%`;
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

let tab = null;           // the tab this popup was opened on
let lastText = '';        // text of the last scan started here, for Compare on Pangram
let scanning = false;     // a scan of this tab is running or waiting
let started = false;      // that scan has left the line and is running
let hasOutcome = false;   // a result or an error is on screen
let engineLoaded = false;
let notice = '';          // shown on the status line when there is nothing else to show
let readWords = null;     // word count of the text on screen, for the short-text warning

/* ---------- Visuals ---------- */
function setLine(text, kind = '') {
  $('line').textContent = text;
  $('line').className = `line ${kind}`.trim();
}
function setTone(label) { $('grid').className = label ? `grid ${label}` : 'grid'; }
function setScanButtons(enabled) { for (const id of ['scanTab', 'scanPaste']) $(id).disabled = !enabled; }

// While scanning, the bar is a plain progress fill.
function setProgress(frac) {
  setWorking(false);
  const lit = Math.round(frac * N_BARS);
  $('bars').querySelectorAll('i').forEach((b, i) => { b.className = i < lit ? 'on' : ''; b.title = ''; });
}
// While the model loads or the scan waits, there is no exact progress, so a light sweeps across instead.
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
  $('mapnote').textContent = r.sections.length > 1
    ? `${MAP_NOTE}: ${r.sections.length} SECTIONS. HOVER A BAR.`
    : 'ONE SECTION: THE TEXT IS TOO SHORT FOR A MAP.';
}

// What the scan read: its word count and first words, so a wrong read is easy to see.
// textContent and title are plain text, so page text can't inject anything.
function showRead(words, preview) {
  readWords = Number.isFinite(words) ? words : null;
  const shown = readWords !== null && !!preview;
  $('read').hidden = !shown;
  if (!shown) return;
  $('read').textContent = `READ (${readWords.toLocaleString()} WORD${readWords === 1 ? '' : 'S'}): "${preview}"`;
  $('read').title = preview;
}
function showCaution(on) { $('caution').hidden = !on; }

function showVerdict(p) {
  setTone(labelFor(p));
  $('prob').textContent = pct(p);
  setLine(verdictFor(p).toUpperCase(), 'verdict');
  showCaution(readWords !== null && readWords < SHORT_WORDS);
}

function showResult(r, note = '') {
  hasOutcome = true;
  showRead(r.words, r.preview); // first, so the verdict knows whether the text is short
  showVerdict(r.pAI);
  setMap(r);
  const parts = [`${r.tokens.toLocaleString()} TOKENS`, `${r.sections.length} SECTION${r.sections.length === 1 ? '' : 'S'}`];
  if (r.truncated) parts.push('FIRST PART ONLY');
  if (note) parts.push(note);
  $('tokens').textContent = parts.join(' / ');
  $('source').textContent = r.source || '--';
}

function clearResult() {
  hasOutcome = false;
  setTone(null);
  showCaution(false);
  setProgress(0);
  $('prob').textContent = '--';
  $('mapnote').textContent = MAP_NOTE;
}

function showError(message, note = '') {
  clearResult();
  hasOutcome = true;
  setLine(String(message).toUpperCase(), 'err');
  if (note) $('tokens').textContent = note;
}

// A scan of this tab is running or waiting: show that instead of an old result.
function showScanning(waiting) {
  clearResult();
  scanning = true;
  started = !waiting;
  setScanButtons(false);
  $('tokens').textContent = 'SCANNING ...';
  setWorking(true);
  setLine(waiting ? WAITING : engineLoaded ? 'ANALYZING ...' : 'LOADING MODEL ...');
}

function scanEnded() {
  scanning = false;
  started = false;
  setScanButtons(true);
}

function showEngine(s) {
  engineLoaded = !!s.loaded;
  if (!s.loaded) { $('engine').textContent = 'LOADING'; return; }
  const name = DEVICES[s.device] || String(s.device).toUpperCase();
  $('engine').textContent = s.device === 'wasm' ? `${name} (${s.threads} THREAD${s.threads === 1 ? '' : 'S'})` : name;
  $('engine').title = `Model loaded in ${s.loadSec} s. It stays in memory for ${s.idleMinutes} min after the last scan.`;
}

/* ---------- Background script ---------- */
async function ask(msg) {
  let r;
  try { r = await chrome.runtime.sendMessage({ target: 'background', ...msg }); } catch { r = null; }
  if (!r) throw new Error('THE EXTENSION DID NOT ANSWER. TRY RELOADING IT.');
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

// Progress and results from the engine page. They arrive only while this popup is open;
// a result that ends while it is closed is saved, and shown the next time it opens.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target !== 'popup') return;
  // A scan is "mine" if it is for this tab and for the page the tab shows now.
  const mine = tab != null && msg.tabId === tab.id && samePage(msg.url, tab.url);
  if (msg.type === 'loading') {
    engineLoaded = false;
    $('engine').textContent = 'LOADING';
    if (scanning ? started : !hasOutcome) { setWorking(true); setLine('LOADING MODEL ...'); }
  } else if (msg.type === 'ready') {
    showEngine(msg.status);
    if (scanning && started) setLine('ANALYZING ...');
    else if (!scanning && !hasOutcome) { setProgress(0); setLine(notice || 'READY. SCAN THIS TAB OR PASTE TEXT.'); }
  } else if (msg.type === 'scan-started' && mine) {
    started = true;
    setWorking(true);
    setLine(engineLoaded ? 'ANALYZING ...' : 'LOADING MODEL ...');
  } else if (msg.type === 'scanning' && mine) {
    setProgress(msg.frac);
    if (msg.whole !== undefined) showVerdict(msg.whole); // the verdict is ready before the map
    else setLine(`ANALYZING ... ${pct(msg.frac)}`);
  } else if (msg.type === 'done' && mine) {
    scanEnded();
    showResult(msg.result);
  } else if (msg.type === 'error' && mine) {
    scanEnded();
    showError(msg.error);
    if (msg.preview) showRead(msg.words, msg.preview);
  } else if (msg.type === 'error' && msg.tabId == null) {
    $('engine').textContent = 'ERROR';
    if (!hasOutcome && !scanning) setLine(String(msg.error).toUpperCase(), 'err');
  }
});

/* ---------- Run ---------- */
async function startScan(kind) {
  if (tab?.id == null) { setLine('NO TAB FOUND. CLOSE AND OPEN THE POPUP AGAIN.', 'err'); return; }
  let request;
  if (kind === 'tab') {
    request = { type: 'scan-tab', tabId: tab.id };
  } else {
    const text = $('paste').value;
    if (!text.trim()) { setLine('PASTE SOME TEXT FIRST.', 'err'); return; }
    request = { type: 'scan-text', tabId: tab.id, url: tab.url || '', text };
    lastText = text;
  }
  showScanning(false);
  showRead(null, ''); // the old READ line belongs to the old result
  started = false;
  setLine('STARTING SCAN ...');
  try {
    // Answers as soon as the text is with the engine. From then on, closing this popup
    // doesn't stop the scan.
    const r = await ask(request);
    if (r.url) tab.url = r.url; // the address the page reported, in case it changed since this popup opened
    if (r.text) lastText = r.text;
    $('source').textContent = r.source;
    showRead(r.words, r.preview);
    if (scanning && !started && $('line').textContent === 'STARTING SCAN ...') {
      setLine(r.ahead > 0 ? WAITING : engineLoaded ? 'ANALYZING ...' : 'LOADING MODEL ...');
    }
  } catch (e) {
    scanEnded();
    showError(e?.message || e);
  }
}

// Copies the text and opens Pangram so you can paste it into their free checker.
async function compareOnPangram() {
  try {
    let text = lastText || $('paste').value;
    if (!text.trim()) text = (await ask({ type: 'read-tab', tabId: tab?.id })).text;
    await navigator.clipboard.writeText(text.trim());
    await chrome.tabs.create({ url: PANGRAM_URL });
  } catch (e) {
    setLine(String(e?.message || e).toUpperCase(), 'err');
  }
}

/* ---------- Start ---------- */
async function init() {
  // 1. Show this tab's last result or error, if the tab is still on the same page.
  tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0] ?? null;
  if (tab?.id != null) {
    const key = tabKey(tab.id);
    const saved = (await chrome.storage.session.get(key))[key];
    if (saved && samePage(saved.url, tab.url)) {
      if (saved.result) showResult(saved.result, `SAVED ${clock(saved.savedAt)}`);
      else if (saved.error) {
        showError(`LAST SCAN FAILED: ${saved.error}`, `FAILED ${clock(saved.savedAt)}`);
        $('source').textContent = saved.source || '--';
        showRead(saved.words, saved.preview);
      }
    } else if (saved) {
      notice = 'THIS TAB HAS CHANGED PAGE SINCE ITS LAST SCAN.';
    }
  }
  if (!hasOutcome) setLine(notice || 'STARTING ...');

  // 2. Start the engine now, so the model is warm by the time you click.
  //    This also shows whether a scan of this tab is still running, and puts the tab's
  //    score back on the icon if a page reload cleared it. The scan buttons wait for this.
  setScanButtons(false);
  try {
    const s = await ask({ type: 'engine', tabId: tab?.id });
    showEngine(s);
    const job = tab?.id != null ? s.jobs?.find((j) => j.tabId === tab.id) : null;
    if (job && samePage(job.url, tab.url)) {
      showScanning(!job.running);
      showRead(job.words, job.preview);
    } else if (!hasOutcome) {
      if (job) notice = 'THIS TAB HAS CHANGED PAGE SINCE ITS LAST SCAN.'; // that scan is for the old page
      setLine(notice || (s.loaded ? 'READY. SCAN THIS TAB OR PASTE TEXT.' : 'LOADING MODEL ...'));
      setWorking(!s.loaded);
    }
  } catch (e) {
    $('engine').textContent = 'ERROR';
    if (!hasOutcome) setLine(String(e?.message || e).toUpperCase(), 'err');
  }
  setScanButtons(!scanning);
}

$('bars').innerHTML = Array.from({ length: N_BARS }, (_, i) => `<i style="--i:${i}"></i>`).join('');
$('scanTab').addEventListener('click', () => startScan('tab'));
$('scanPaste').addEventListener('click', () => startScan('paste'));
$('compare').addEventListener('click', compareOnPangram);
init();
