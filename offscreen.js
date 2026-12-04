// Hidden page that keeps the model alive between popups. The popup is destroyed every
// time it closes, but this page (and the worker it starts) stays until it has been idle.
// The model itself runs in engine-worker.js on its own thread. This page keeps the line
// of scans (one at a time), relays progress to any open popup, and reports each result to
// background.js, which saves it and updates the toolbar icon.
const IDLE_MINUTES = 15; // free the memory after this long without use

const worker = new Worker('engine-worker.js', { type: 'module' });
const state = { loaded: false, loading: false, device: null, threads: null, loadSec: null, isolated: null };
let current = null;  // the scan in progress: { tabId, url, text, source, words, preview }
const line = [];     // scans waiting their turn, oldest first
let idleTimer = null;
let nextId = 1;
const pending = new Map();

// Open popups listen for these. If no popup is open, a failed send is normal.
const tell = (msg) => chrome.runtime.sendMessage({ target: 'popup', ...msg }).catch(() => {});
const toBackground = (msg) => chrome.runtime.sendMessage({ target: 'background', ...msg }).catch(() => {});

// Each scan carries its tab and page address, so a popup can tell whether a scan is for
// the page its tab shows now, and what it read.
function status() {
  return {
    ...state,
    busy: current !== null,
    waiting: line.length,
    jobs: [current, ...line].filter(Boolean)
      .map((j) => ({ tabId: j.tabId, url: j.url, running: j === current, words: j.words, preview: j.preview })),
    idleMinutes: IDLE_MINUTES,
  };
}

worker.onmessage = ({ data }) => {
  if (data.event) {
    const ev = data.event;
    if (ev.type === 'ready') {
      Object.assign(state, ev.info, { loaded: true, loading: false });
      tell({ type: 'ready', status: status() });
    } else if (ev.type === 'scanning') {
      tell({ ...ev, url: current?.url ?? '' });
    } else {
      tell(ev);
    }
    return;
  }
  const p = pending.get(data.id);
  pending.delete(data.id);
  if (data.ok) p?.resolve(data.result); else p?.reject(new Error(data.error));
};
worker.onerror = (e) => {
  const error = new Error(`The detection engine stopped: ${e.message || 'unknown error'}`);
  for (const p of pending.values()) p.reject(error);
  pending.clear();
  state.loading = false;
  tell({ type: 'error', error: error.message });
};

function call(type, payload = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, ...payload });
  });
}

function preload() {
  if (state.loaded || state.loading) return;
  state.loading = true;
  call('load').catch((e) => { state.loading = false; tell({ type: 'error', error: e.message }); });
}

// Puts a scan in line and answers at once. The scan reports back when it ends.
function enqueue(job) {
  if (job.tabId !== null && (current?.tabId === job.tabId || line.some((j) => j.tabId === job.tabId))) {
    throw new Error('A SCAN OF THIS TAB IS ALREADY RUNNING.');
  }
  const ahead = (current ? 1 : 0) + line.length;
  line.push(job);
  setTimeout(runNext, 0); // start after this request has been answered
  return { ahead };
}

async function runNext() {
  if (current || !line.length) return;
  const job = line.shift();
  current = job;
  if (!state.loaded) state.loading = true; // the worker loads the model first if needed
  tell({ type: 'scan-started', tabId: job.tabId, url: job.url });
  try {
    const r = await call('scan', { text: job.text, tabId: job.tabId });
    // Section text is only used for hover previews, so keep it short for storage.
    const result = {
      ...r, source: job.source, words: job.words, preview: job.preview,
      sections: r.sections.map((s) => ({ ...s, text: s.text.slice(0, 300) })),
    };
    await toBackground({ type: 'save-result', tabId: job.tabId, url: job.url, result });
    tell({ type: 'done', tabId: job.tabId, url: job.url, result });
  } catch (e) {
    if (!state.loaded) state.loading = false;
    const error = String(e?.message || e);
    const about = { source: job.source, words: job.words, preview: job.preview };
    await toBackground({ type: 'scan-failed', tabId: job.tabId, url: job.url, error, ...about });
    tell({ type: 'error', tabId: job.tabId, url: job.url, error, ...about });
  } finally {
    current = null;
    resetIdle();
    runNext();
  }
}

function resetIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (current || line.length) { resetIdle(); return; }
    chrome.runtime.sendMessage({ target: 'background', type: 'close-offscreen' }).catch(() => {});
  }, IDLE_MINUTES * 60 * 1000);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  resetIdle();
  const handle = async () => {
    if (msg.type === 'status') return status();
    if (msg.type === 'preload') { preload(); return status(); }
    if (msg.type === 'scan') {
      return enqueue({
        tabId: Number.isInteger(msg.tabId) ? msg.tabId : null,
        url: msg.url || '',
        text: String(msg.text ?? ''),
        source: msg.source || '',
        words: Number.isFinite(msg.words) ? msg.words : null,
        preview: String(msg.preview ?? ''),
      });
    }
    throw new Error(`Unknown request: ${msg.type}`);
  };
  handle().then(
    (data) => sendResponse({ ok: true, data }),
    (e) => sendResponse({ ok: false, error: String(e?.message || e) }),
  );
  return true; // answer asynchronously
});

resetIdle();
