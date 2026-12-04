// Runs the model on its own thread. All of an extension's pages share one main
// thread in Chrome, so running the model there froze the popup while it loaded.
// Started by offscreen.js, which relays messages (workers can't use chrome.* APIs).
import { env, AutoTokenizer, AutoModelForSequenceClassification } from './lib/transformers.min.js';
import { detect } from './detector.js';

const MODEL = 'desklib-v1.01-int8'; // folder under models/
const here = (path) => new URL(path, self.location.href).href;

env.allowRemoteModels = false;       // everything is bundled: never fetch from the internet
env.allowLocalModels = true;
env.localModelPath = here('./models/');
env.useBrowserCache = false;         // the files are already on disk, don't copy 477 MB into a cache
env.useWasmCache = false;
env.backends.onnx.wasm.wasmPaths = here('./lib/');

let engine = null; // { tokenizer, model, device, threads, loadSec }
let loading = null;
const emit = (event) => self.postMessage({ event });

async function hasGPU() {
  try { return !!(await navigator.gpu?.requestAdapter()); } catch { return false; }
}

async function warmUp(tokenizer, model) {
  // A tiny first run compiles the GPU kernels, so the first real scan isn't slow.
  await model(tokenizer('Warming up the model before the first scan.', { truncation: true, max_length: 32 }));
}

async function doLoad() {
  const t0 = performance.now();
  emit({ type: 'loading' });
  const tokenizer = await AutoTokenizer.from_pretrained(MODEL);
  // No progress_callback here on purpose: in testing it made loading 5-10x slower
  // (about 6 s without it, 32-60 s with it).
  const load = (device) => AutoModelForSequenceClassification.from_pretrained(MODEL, {
    dtype: 'q8', model_file_name: 'model', device,
  });
  const since = (t) => +((performance.now() - t) / 1000).toFixed(1);
  const timings = { tokenizer: since(t0) };

  let device = (await hasGPU()) ? 'webgpu' : 'wasm';
  let model = null;
  let t = performance.now();
  try {
    model = await load(device);
    timings.model = since(t); t = performance.now();
    await warmUp(tokenizer, model);
    timings.warmUp = since(t);
  } catch (e) {
    if (device !== 'webgpu') throw e;
    console.warn('Graphics chip failed, falling back to the processor:', e);
    try { await model?.dispose(); } catch { /* already gone */ }
    device = 'wasm';
    t = performance.now();
    model = await load(device);
    timings.model = since(t); t = performance.now();
    await warmUp(tokenizer, model);
    timings.warmUp = since(t);
  }
  engine = {
    tokenizer, model, device,
    threads: device === 'wasm' ? (env.backends.onnx.wasm.numThreads || 1) : null,
    loadSec: since(t0),
  };
  emit({ type: 'ready', info: { device, threads: engine.threads, loadSec: engine.loadSec, timings, isolated: self.crossOriginIsolated } });
  return engine;
}

function ensureLoaded() {
  if (engine) return Promise.resolve(engine);
  loading ??= doLoad().finally(() => { loading = null; });
  return loading;
}

self.onmessage = async ({ data }) => {
  const { id, type } = data;
  try {
    let result;
    if (type === 'load') {
      await ensureLoaded();
    } else if (type === 'scan') {
      const e = await ensureLoaded();
      const r = await detect(data.text, e, (p) => emit({ type: 'scanning', tabId: data.tabId, ...p }));
      result = { ...r, device: e.device };
    } else {
      throw new Error(`Unknown request: ${type}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e?.message || e) });
  }
};
