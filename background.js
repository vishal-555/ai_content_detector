// Background service worker. It owns the scans, so a scan keeps running after the popup closes.
// 1. Reads the page text (with the access Chrome gives when you click the icon) and hands it
//    to the hidden engine page (offscreen.js), which runs the model.
// 2. Shows each tab's scan on the toolbar icon: "..." while it runs or waits, then the
//    whole-text score in the verdict color, or "!" if the scan failed.
// 3. Remembers each tab's last result or error (chrome.storage.session) until the tab closes.
//    Session storage lives in memory only and is wiped when Chrome restarts.
// 4. Opens the engine page when needed, and closes it when it has been idle, to free memory.
//    Offscreen pages can't close themselves, so they ask us.
import { labelFor, verdictFor } from './detector.js';
import { tabKey, samePage } from './shared.js';

const DEFAULT_TITLE = 'Check this tab for AI text';
const BADGE = {
  running: { bg: '#F59E0B', fg: '#000000' },
  ai: { bg: '#DC2626', fg: '#FFFFFF' },
  unsure: { bg: '#F59E0B', fg: '#000000' },
  human: { bg: '#16A34A', fg: '#FFFFFF' },
  error: { bg: '#DC2626', fg: '#FFFFFF' },
};

/* ---------- Toolbar icon ---------- */
// state: 'running', 'error', or the whole-text probability (0 to 1).
async function setBadge(tabId, state, detail = '') {
  let text;
  let colors;
  let title;
  if (state === 'running') {
    text = '...'; colors = BADGE.running; title = 'Scanning this tab for AI text ...';
  } else if (state === 'error') {
    text = '!'; colors = BADGE.error; title = `Scan failed: ${detail}`;
  } else {
    const score = Math.round(state * 100);
    text = String(score); colors = BADGE[labelFor(state)];
    title = `${verdictFor(state)}: ${score}% AI probability for the whole text. Click for details.`;
  }
  try {
    await Promise.all([
      chrome.action.setBadgeText({ tabId, text }),
      chrome.action.setBadgeBackgroundColor({ tabId, color: colors.bg }),
      chrome.action.setBadgeTextColor({ tabId, color: colors.fg }),
      chrome.action.setTitle({ tabId, title }),
    ]);
  } catch { /* the tab was closed */ }
}

async function clearBadge(tabId) {
  try {
    await Promise.all([chrome.action.setBadgeText({ tabId, text: '' }), chrome.action.setTitle({ tabId, title: DEFAULT_TITLE })]);
  } catch { /* the tab was closed */ }
}

// Shows the tab's saved result or error, but only while the tab is still on that page.
// tab.url can be read only while the access from your click lasts, and Chrome ends that
// access when the tab loads a different page. So a missing url also means "changed page".
async function showSavedBadge(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  const saved = (await chrome.storage.session.get(tabKey(tabId)))[tabKey(tabId)];
  if (tab.url && saved && samePage(tab.url, saved.url)) {
    await setBadge(tabId, saved.error ? 'error' : saved.result.pAI, saved.error);
  } else {
    await clearBadge(tabId);
  }
}

// After a page reload, Chrome clears the icon, but the saved result still applies (same
// address). The popup asks for this when it opens, while the access from that click lets
// us read the address again.
async function syncBadge(tabId, status) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  const job = status.jobs?.find((j) => j.tabId === tabId);
  if (job && tab.url && samePage(job.url, tab.url)) await setBadge(tabId, 'running');
  else await showSavedBadge(tabId);
}

/* ---------- Engine page ---------- */
let creating = null;
async function ensureEngine() {
  const open = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (!open.length) {
    creating ??= chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Runs the bundled AI-detection model so it stays loaded between scans.',
    }).catch((e) => {
      if (!/single offscreen/i.test(String(e?.message || e))) throw e;
    }).finally(() => { creating = null; });
    await creating;
  }
  // A new page needs a moment before it answers.
  for (let i = 0; i < 50; i++) {
    try {
      const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'status' });
      if (r?.ok) return r.data;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('THE DETECTION ENGINE DID NOT START. TRY RELOADING THE EXTENSION.');
}

async function callEngine(msg) {
  await ensureEngine();
  const r = await chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
  if (!r?.ok) throw new Error(r?.error || 'THE DETECTION ENGINE DID NOT ANSWER.');
  return r.data;
}

/* ---------- Page text ---------- */
// Runs inside the page, only after you click Scan (activeTab permission).
function grabPageText() {
  const url = location.href;
  const el = document.activeElement;
  if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && el.selectionEnd > el.selectionStart) {
    return { text: el.value.slice(el.selectionStart, el.selectionEnd), source: 'SELECTION', url };
  }
  const sel = String(window.getSelection() || '').trim();
  if (sel.length > 0) return { text: sel, source: 'SELECTION', url };
  const main = document.querySelector('article, main, [role="main"]');
  return { text: (main || document.body).innerText, source: main ? 'MAIN CONTENT' : 'WHOLE PAGE', url };
}

async function readTab(tabId) {
  let page;
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId }, func: grabPageText });
    page = results?.[0]?.result;
  } catch {
    throw new Error("CAN'T READ THIS PAGE. PASTE THE TEXT INSTEAD.");
  }
  if (!page?.text?.trim()) throw new Error('NO READABLE TEXT FOUND. HIGHLIGHT TEXT OR PASTE IT.');
  return page;
}

/* ---------- Scans ---------- */
// Hands a text to the engine and answers as soon as the scan is in line. The scan runs on
// in the engine page, which reports the end as "save-result" or "scan-failed".
async function startScan(job) {
  const tracked = Number.isInteger(job.tabId);
  // Set "..." first, so it can't overwrite the result of a very fast scan.
  if (tracked) await setBadge(job.tabId, 'running');
  try {
    return await callEngine({ type: 'scan', ...job });
  } catch (e) {
    // If this tab already has a scan in line, its "..." is still right.
    if (tracked && !/ALREADY/.test(String(e?.message))) await showSavedBadge(job.tabId);
    throw e;
  }
}

async function saveOutcome(tabId, url, outcome) {
  if (!Number.isInteger(tabId)) return;
  if (!(await chrome.tabs.get(tabId).catch(() => null))) return; // the tab was closed during the scan
  await chrome.storage.session.set({ [tabKey(tabId)]: { url, ...outcome, savedAt: Date.now() } });
  await showSavedBadge(tabId);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'background') return false;
  const handle = async () => {
    switch (msg.type) {
      case 'engine': { // the popup opened: start loading the model, report its status, update the icon
        const status = await callEngine({ type: 'preload' });
        if (Number.isInteger(msg.tabId)) await syncBadge(msg.tabId, status);
        return status;
      }
      case 'scan-tab': {
        const page = await readTab(msg.tabId);
        const queued = await startScan({ tabId: msg.tabId, url: page.url, text: page.text, source: page.source });
        return { ...queued, source: page.source, text: page.text, url: page.url };
      }
      case 'scan-text': {
        const queued = await startScan({ tabId: msg.tabId, url: msg.url || '', text: msg.text, source: 'PASTED TEXT' });
        return { ...queued, source: 'PASTED TEXT' };
      }
      case 'read-tab':
        return readTab(msg.tabId);
      case 'save-result':
        return saveOutcome(msg.tabId, msg.url, { result: msg.result });
      case 'scan-failed':
        return saveOutcome(msg.tabId, msg.url, { error: msg.error, source: msg.source || '' });
      case 'close-offscreen':
        return chrome.offscreen.closeDocument().catch(() => {});
      default:
        throw new Error(`Unknown request: ${msg.type}`);
    }
  };
  handle().then(
    (data) => sendResponse({ ok: true, data }),
    (e) => sendResponse({ ok: false, error: String(e?.message || e) }),
  );
  return true; // answer asynchronously
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(tabKey(tabId));
});
