import { env, AutoTokenizer, AutoModelForCausalLM, Tensor } from './lib/transformers.min.js';
import { scoreText } from './scorer.js';

// Use the ONNX runtime files bundled with the extension (MV3 forbids remote code).
// Only the model weights are downloaded from Hugging Face, once, then cached.
env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('lib/');
env.backends.onnx.wasm.numThreads = 1;

const MODEL_ID = 'Xenova/gpt2';
const PANGRAM_URL = 'https://www.pangram.com/';
const N_BARS = 40;
const N_TICKS = 18;
const LABELS = { ai: 'AI', unsure: 'UNSURE', human: 'HUMAN' };
const $ = (id) => document.getElementById(id);
let loaded = null;
let lastText = '';

/* ---------- Visuals ---------- */
function buildGauge() {
  const svg = $('gauge');
  const ns = 'http://www.w3.org/2000/svg';
  const g = document.createElementNS(ns, 'g');
  g.setAttribute('class', 'ticks');
  // 18 ticks sweeping 270 degrees, each a bit longer than the last
  for (let i = 0; i < N_TICKS; i++) {
    const a = (-225 + (270 * i) / (N_TICKS - 1)) * Math.PI / 180;
    const len = 12 + (i / (N_TICKS - 1)) * 16;
    const r1 = 76 - len, r2 = 76;
    const l = document.createElementNS(ns, 'line');
    l.setAttribute('x1', 80 + r1 * Math.cos(a)); l.setAttribute('y1', 80 + r1 * Math.sin(a));
    l.setAttribute('x2', 80 + r2 * Math.cos(a)); l.setAttribute('y2', 80 + r2 * Math.sin(a));
    g.appendChild(l);
  }
  svg.appendChild(g);
  const c = document.createElementNS(ns, 'circle');
  c.setAttribute('cx', 80); c.setAttribute('cy', 80); c.setAttribute('r', 12);
  svg.appendChild(c);
}
function setGauge(frac) {
  const lit = Math.round(frac * N_TICKS);
  $('gauge').querySelectorAll('line').forEach((l, i) => l.classList.toggle('on', i < lit));
}
function buildBars() {
  $('bars').innerHTML = '<i></i>'.repeat(N_BARS);
}
// Progress mode: plain fill from the left.
function setBars(frac) {
  const lit = Math.round(frac * N_BARS);
  $('bars').querySelectorAll('i').forEach((b, i) => { b.className = i < lit ? 'on' : ''; b.title = ''; });
}
// Result mode: each bar is a slice of the text, colored by the section it falls in.
function setMap(res) {
  $('bars').querySelectorAll('i').forEach((b, i) => {
    const pos = ((i + 0.5) / N_BARS) * res.tokensAnalyzed;
    const idx = Math.max(0, res.sections.findIndex((s) => pos >= s.start && pos < s.end));
    const s = res.sections[idx] || res.sections[res.sections.length - 1];
    b.className = s.label === 'human' ? '' : s.label;
    b.title = `SECTION ${idx + 1}: ${LABELS[s.label]} (${s.score})`;
  });
}
function renderSections(sections) {
  const list = $('sections');
  list.replaceChildren();
  sections.forEach((s, i) => {
    // textContent only: page text must never be parsed as HTML in the extension.
    const li = document.createElement('li');
    li.className = s.label;
    li.title = s.text.length > 600 ? s.text.slice(0, 600) + '...' : s.text;
    const cells = [String(i + 1).padStart(2, '0'), LABELS[s.label], String(s.score), s.text.replace(/\s+/g, ' ')];
    ['num', 'tag', 'score', 'snip'].forEach((cls, j) => {
      const span = document.createElement('span');
      span.className = cls;
      span.textContent = cells[j];
      li.appendChild(span);
    });
    list.appendChild(li);
  });
  $('secCount').textContent = `(${sections.length})`;
}
function clearSections(msg) {
  const li = document.createElement('li');
  li.className = 'empty';
  li.textContent = msg;
  $('sections').replaceChildren(li);
  $('secCount').textContent = '';
}
function setBusy(label, busy) {
  $('state').textContent = label;
  $('gauge').classList.toggle('spin', busy);
  if (busy) setGauge(0.35);
  for (const b of document.querySelectorAll('button')) b.disabled = busy;
}
function setStatus(msg, isErr = false) {
  $('status').textContent = msg;
  $('status').className = 'status' + (isErr ? ' err' : '');
}

/* ---------- Model ---------- */
async function loadModel() {
  if (loaded) return loaded;
  setBusy('LOADING MODEL ...', true);
  setStatus('FIRST RUN DOWNLOADS ~130 MB ONCE, THEN IT IS CACHED. KEEP THIS POPUP OPEN.');
  const files = {};
  const progress_callback = (p) => {
    if (p.status === 'progress' && p.total) {
      files[p.file] = [p.loaded, p.total];
      const [l, t] = Object.values(files).reduce((a, [x, y]) => [a[0] + x, a[1] + y], [0, 0]);
      setBars(l / t);
      setStatus(`DOWNLOADING MODEL ${(l / 1e6).toFixed(0)} OF ${(t / 1e6).toFixed(0)} MB. KEEP THIS POPUP OPEN.`);
    }
  };
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID, { progress_callback });
  const model = await AutoModelForCausalLM.from_pretrained(MODEL_ID, {
    dtype: 'q8', model_file_name: 'decoder_model_merged', device: 'wasm', progress_callback,
  });
  loaded = { tokenizer, model, Tensor };
  return loaded;
}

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
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || /^(chrome|edge|about|chrome-extension):/.test(tab.url || '')) {
    throw new Error("CAN'T READ THIS KIND OF PAGE. PASTE THE TEXT INSTEAD.");
  }
  const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: grabPageText });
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
function showResult(res, source) {
  const pct = Math.round(res.aiShare * 100);
  setGauge(res.aiShare);
  setMap(res);
  renderSections(res.sections);
  $('share').textContent = `${pct}%`;
  $('verdict').textContent = 'VERDICT ' + res.verdict.toUpperCase();
  $('ppl').textContent = res.perplexity;
  $('overall').textContent = `${res.score}/100`;
  $('ratio').textContent = res.ratio;
  $('burst').textContent = res.burstiness;
  $('tokens').textContent = `${res.tokensAnalyzed.toLocaleString()} TOKENS / ${res.sections.length} SECTIONS${res.truncated ? ' (FIRST PART ONLY)' : ''}`;
  $('source').textContent = source;
}

async function run(getText) {
  try {
    const { text, source } = await getText();
    lastText = text;
    clearSections('SCANNING ...');
    const m = await loadModel();
    setBusy('ANALYZING ...', true);
    setStatus('SCORING TEXT LOCALLY ...');
    setBars(0);
    const res = await scoreText(text, m, setBars);
    showResult(res, source);
    setBusy('COMPLETE', false);
    const unsure = Math.round(res.unsureShare * 100);
    setStatus(`${unsure ? `${unsure}% OF TEXT IS UNSURE. ` : ''}FREE LOCAL ESTIMATE. A HINT, NOT PROOF. USE COMPARE ON PANGRAM FOR A SECOND OPINION.`);
  } catch (e) {
    setBusy('ERROR', false);
    setGauge(0);
    setBars(0);
    clearSections('NO RESULT');
    setStatus(e.message || String(e), true);
    console.error(e);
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
    setStatus(e.message || String(e), true);
  }
}

buildGauge();
buildBars();
$('scanTab').addEventListener('click', () => run(getTabText));
$('scanPaste').addEventListener('click', () => run(async () => getPastedText()));
$('compare').addEventListener('click', compareOnPangram);
