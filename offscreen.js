// Hidden page that keeps the model alive between popups. The popup is destroyed every
// time it closes, but this page (and the worker it starts) stays until it has been idle.
// The model itself runs in engine-worker.js on its own thread; this page relays
// messages and tracks status, so it can always answer the popup instantly.
const IDLE_MINUTES = 15; // free the memory after this long without use

const worker = new Worker('engine-worker.js', { type: 'module' });
const state = { loaded: false, loading: false, device: null, threads: null, loadSec: null, isolated: null };
let busy = false;
let busyTabId = null;  // tab whose text is being scanned
let queue = Promise.resolve();
let idleTimer = null;
let nextId = 1;
const pending = new Map();

// The popup may be closed, so a failed send is normal.
const tell = (msg) => chrome.runtime.sendMessage({ target: 'popup', ...msg }).catch(() => {});

function status() {
  return { ...state, busy, busyTabId, idleMinutes: IDLE_MINUTES };
}

worker.onmessage = ({ data }) => {
  if (data.event) {
    const ev = data.event;
    if (ev.type === 'ready') {
      Object.assign(state, ev.info, { loaded: true, loading: false });
      tell({ type: 'ready', status: status() });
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

async function scan({ text, source, tabId, url }) {
  busy = true;
  busyTabId = tabId ?? null;
  if (!state.loaded) state.loading = true; // the worker loads the model first if needed
  try {
    const r = await call('scan', { text, tabId });
    // Section text is only used for hover previews, so keep it short for storage.
    const result = { ...r, source, sections: r.sections.map((s) => ({ ...s, text: s.text.slice(0, 300) })) };
    if (Number.isInteger(tabId)) {
      chrome.runtime.sendMessage({ target: 'background', type: 'save-result', tabId, url, result }).catch(() => {});
    }
    tell({ type: 'done', tabId, result });
    return result;
  } finally {
    busy = false;
    busyTabId = null;
    resetIdle();
  }
}

function resetIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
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
      const job = queue.then(() => scan(msg)); // one scan at a time
      queue = job.catch(() => {});
      return job;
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
