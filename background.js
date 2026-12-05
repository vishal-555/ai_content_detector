// Background service worker. It owns the scans, so a scan keeps running after the popup closes.
// 1. Reads the page text (with the access Chrome gives when you click the icon or the
//    right-click item): the highlighted text, else the text box that has the cursor, else the
//    main article, else the whole page. Hands it to the hidden engine page (offscreen.js),
//    which runs the model.
// 2. On X (Twitter), Scan this tab labels each post instead (x-posts.js), like Pangram's feed
//    labels: each post over 50 words is scanned on its own, and new posts get labels as you
//    scroll. One score for a whole timeline would mean little.
// 3. Right-click > "Check for AI text" scans the highlighted text, like Pangram's right-click
//    check, and opens the popup.
// 4. Shows each tab's scan on the toolbar icon: "..." while it runs or waits, then the
//    whole-text score in the verdict color, or "!" if the scan failed. On X: "..." while
//    posts wait for their check, then the highest post score.
// 5. Remembers each tab's last result, error or post counts (chrome.storage.session) until
//    the tab closes. Session storage lives in memory only and is wiped when Chrome restarts.
// 6. Opens the engine page when needed, and closes it when it has been idle, to free memory.
//    Offscreen pages can't close themselves, so they ask us.
import { labelFor, verdictFor } from './detector.js';
import { tabKey, samePage, SHORT_WORDS, countWords, previewOf } from './shared.js';

const DEFAULT_TITLE = 'Check this tab for AI text';
const MENU_ID = 'check-selection';
const BADGE = {
  running: { bg: '#F59E0B', fg: '#000000' },
  ai: { bg: '#DC2626', fg: '#FFFFFF' },
  unsure: { bg: '#F59E0B', fg: '#000000' },
  human: { bg: '#16A34A', fg: '#FFFFFF' },
  error: { bg: '#DC2626', fg: '#FFFFFF' },
};

/* ---------- Toolbar icon ---------- */
// state: 'running', 'error', or the whole-text probability (0 to 1).
// info: { error } for 'error', { words } for a result, and { title } to set the tooltip.
async function setBadge(tabId, state, info = {}) {
  let text;
  let colors;
  let title;
  if (state === 'running') {
    text = '...'; colors = BADGE.running; title = 'Scanning this tab for AI text ...';
  } else if (state === 'error') {
    text = '!'; colors = BADGE.error; title = `Scan failed: ${info.error}`;
  } else {
    const score = Math.round(state * 100);
    const short = Number.isFinite(info.words) && info.words < SHORT_WORDS ? ` Short text (${info.words} words): less reliable.` : '';
    text = String(score); colors = BADGE[labelFor(state)];
    title = `${verdictFor(state)}: ${score}% AI probability for the whole text.${short} Click for details.`;
  }
  try {
    await Promise.all([
      chrome.action.setBadgeText({ tabId, text }),
      chrome.action.setBadgeBackgroundColor({ tabId, color: colors.bg }),
      chrome.action.setBadgeTextColor({ tabId, color: colors.fg }),
      chrome.action.setTitle({ tabId, title: info.title || title }),
    ]);
  } catch { /* the tab was closed */ }
}

async function clearBadge(tabId, title = DEFAULT_TITLE) {
  try {
    await Promise.all([chrome.action.setBadgeText({ tabId, text: '' }), chrome.action.setTitle({ tabId, title })]);
  } catch { /* the tab was closed */ }
}

// X posts: "..." while posts wait for their check, then the highest score of the checked posts.
async function setPostsBadge(tabId, posts) {
  const n = posts.checked.length;
  if (posts.waiting > 0) {
    await setBadge(tabId, 'running', { title: `Checking X posts for AI text ... ${posts.waiting} waiting, ${n} checked.` });
  } else if (!n) {
    await clearBadge(tabId, 'No X posts over 50 words checked on this page yet. Scroll to find more.');
  } else {
    const top = Math.max(...posts.checked.map((c) => c.pAI));
    const ai = posts.checked.filter((c) => c.label === 'ai').length;
    await setBadge(tabId, top, {
      title: `X posts: ${ai} of ${n} checked post${n === 1 ? '' : 's'} likely AI. Highest AI probability: ${Math.round(top * 100)}% (${verdictFor(top)}). Click for details.`,
    });
  }
}

// Shows the tab's saved result or error, but only while the tab is still on that page.
// tab.url can be read only while the access from your click lasts, and Chrome ends that
// access when the tab loads a different page. So a missing url also means "changed page".
async function showSavedBadge(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  const saved = (await chrome.storage.session.get(tabKey(tabId)))[tabKey(tabId)];
  if (tab.url && saved && samePage(tab.url, saved.url)) {
    if (saved.posts) await setPostsBadge(tabId, saved.posts);
    else if (saved.error) await setBadge(tabId, 'error', { error: saved.error });
    else await setBadge(tabId, saved.result.pAI, { words: saved.result.words });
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

// Takes a tab's X posts out of the line, if the engine page is open. Never opens it.
function dropPosts(tabId, run) {
  chrome.runtime.sendMessage({ target: 'offscreen', type: 'drop-posts', tabId, run }).catch(() => {});
}

/* ---------- Page text ---------- */
// Runs inside the page, only after you click Scan or the right-click item (activeTab
// permission). It must not use anything from outside itself. Order: highlighted text, the
// text box that has the cursor, then on X the posts, else the main article, else the whole page.
function grabPageText() {
  const url = location.href;
  // The element with the cursor, also inside web components (open shadow roots).
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;

  // 1. Highlighted text, in a text box or on the page.
  if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && el.selectionEnd > el.selectionStart) {
    return { text: el.value.slice(el.selectionStart, el.selectionEnd), source: 'SELECTION', url };
  }
  const sel = String(window.getSelection() || '').trim();
  if (sel.length > 0) return { text: sel, source: 'SELECTION', url };

  // 2. The text box that has the cursor, if it holds text. Text typed or pasted into a
  //    plain text box is not part of the page text, so it has to be read here.
  if (el?.tagName === 'TEXTAREA' && el.value.trim()) return { text: el.value, source: 'TEXT BOX', url };
  //    A rich editor box (contenteditable, as in many chat apps) counts only if it is the
  //    only one on the page. Editors that make each paragraph its own box (such as Notion)
  //    are read as a page, so one click into a paragraph doesn't shrink the scan to it.
  if (el?.isContentEditable) {
    let box = el;
    while (box.parentElement?.isContentEditable) box = box.parentElement;
    const boxes = [...box.getRootNode().querySelectorAll('[contenteditable]')]
      .filter((e) => e.isContentEditable && !e.parentElement?.isContentEditable);
    if (boxes.length === 1 && box.innerText.trim()) return { text: box.innerText, source: 'TEXT BOX', url };
  }

  // 3. X (Twitter): each post is labeled on its own. Known by its address, or by the way X
  //    builds its posts: the older site marks them data-testid="tweet", the rebuilt site
  //    wraps each one in a link to /status/.
  const onX = /(^|\.)(x|twitter)\.com$/.test(location.hostname)
    || !!document.querySelector('article[data-testid="tweet"], [role="link"][data-href*="/status/"] article');
  if (onX) return { posts: true, source: 'X POSTS', url };

  // 4. The main article, or else the whole page.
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
  if (page?.posts) return page;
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

// Scan this tab: reads the tab and puts its text in line. On X, starts the post labels instead.
// Each scan carries its word count and first words, so the popup can show what it read.
async function scanTab(tabId) {
  const page = await readTab(tabId);
  if (page.posts) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['x-posts.js'] });
    } catch {
      throw new Error("CAN'T LABEL THE POSTS ON THIS PAGE. HIGHLIGHT A POST AND SCAN AGAIN.");
    }
    return { posts: true, source: page.source, url: page.url };
  }
  const about = { words: countWords(page.text), preview: previewOf(page.text) };
  const queued = await startScan({ tabId, url: page.url, text: page.text, source: page.source, ...about });
  return { ...queued, source: page.source, text: page.text, url: page.url, ...about };
}

async function saveOutcome(tabId, url, outcome) {
  if (!Number.isInteger(tabId)) return;
  if (!(await chrome.tabs.get(tabId).catch(() => null))) return; // the tab was closed during the scan
  await chrome.storage.session.set({ [tabKey(tabId)]: { url, ...outcome, savedAt: Date.now() } });
  await showSavedBadge(tabId);
}

/* ---------- Right-click ---------- */
// "Check for AI text" on highlighted text, like Pangram's right-click check. The click gives
// the same access as a click on the icon. The text is read from the page, which keeps its
// line breaks; in a frame (which the reader can't reach) Chrome's copy of it is used.
async function checkSelection(info, tab) {
  if (!Number.isInteger(tab?.id) || tab.id < 0) return;
  let page = null;
  if (!info.frameId) page = await readTab(tab.id).catch(() => null);
  const text = page?.source === 'SELECTION' ? page.text : String(info.selectionText || '');
  if (!text.trim()) return;
  const url = page?.url || info.pageUrl || tab.url || '';
  const about = { words: countWords(text), preview: previewOf(text) };
  try {
    await startScan({ tabId: tab.id, url, text, source: 'SELECTION', ...about });
  } catch { /* a scan of this tab is already in line: its "..." shows on the icon */ }
  // The popup shows the progress, then the result. If Chrome doesn't open it, the icon still shows the score.
  await chrome.action.openPopup({ windowId: tab.windowId }).catch(() => {});
}

function addMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_ID, title: 'Check for AI text', contexts: ['selection'] }, () => void chrome.runtime.lastError);
  });
}
chrome.runtime.onInstalled.addListener(addMenu);
chrome.runtime.onStartup.addListener(addMenu);
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID) checkSelection(info, tab).catch(() => {});
});

/* ---------- Messages ---------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target !== 'background') return false;
  const fromTab = sender.tab?.id; // set for messages from x-posts.js
  const handle = async () => {
    switch (msg.type) {
      case 'engine': { // the popup opened: start loading the model, report its status, update the icon
        const status = await callEngine({ type: 'preload' });
        if (Number.isInteger(msg.tabId)) await syncBadge(msg.tabId, status);
        return status;
      }
      case 'scan-tab':
        return scanTab(msg.tabId);
      case 'scan-text': {
        const about = { words: countWords(msg.text), preview: previewOf(msg.text) };
        const queued = await startScan({ tabId: msg.tabId, url: msg.url || '', text: msg.text, source: 'PASTED TEXT', ...about });
        return { ...queued, source: 'PASTED TEXT', ...about };
      }
      case 'read-tab':
        return readTab(msg.tabId);
      case 'save-result':
        return saveOutcome(msg.tabId, msg.url, { result: msg.result });
      case 'scan-failed':
        return saveOutcome(msg.tabId, msg.url, { error: msg.error, source: msg.source || '', words: msg.words, preview: msg.preview });
      case 'close-offscreen':
        return chrome.offscreen.closeDocument().catch(() => {});

      // X posts (x-posts.js <-> engine page)
      case 'scan-post': // a post to check: it goes in line behind any scan you started
        return callEngine({
          type: 'scan', kind: 'post', tabId: fromTab, run: msg.run, postId: msg.id, url: msg.url || '',
          text: String(msg.text ?? ''), source: 'X POST', words: msg.words, preview: previewOf(msg.text),
        });
      case 'post-result': { // from the engine page: hand the result to the page's labels
        const delivered = await chrome.tabs.sendMessage(msg.tabId, {
          target: 'posts', type: 'post-result', run: msg.run, id: msg.postId, result: msg.result, error: msg.error,
        }).then(() => true, () => false);
        if (!delivered) dropPosts(msg.tabId, msg.run); // the page was reloaded or closed: its other posts aren't needed
        return null;
      }
      case 'posts-state': // the page's post counts: saved for the popup, shown on the icon
        if (!Number.isInteger(fromTab)) return null;
        await chrome.storage.session.set({ [tabKey(fromTab)]: { url: msg.url, posts: msg.posts, savedAt: Date.now() } });
        await setPostsBadge(fromTab, msg.posts);
        return null;
      case 'show-post': { // a click on a post's label: show that post's scan in the popup
        if (!Number.isInteger(fromTab)) return { opened: false };
        await chrome.storage.session.set({ [tabKey(fromTab)]: { url: msg.url, result: msg.result, savedAt: Date.now() } });
        await setBadge(fromTab, msg.result.pAI, { words: msg.result.words });
        return chrome.action.openPopup({ windowId: sender.tab.windowId })
          .then(() => ({ opened: true }), (e) => ({ opened: false, error: String(e?.message || e) }));
      }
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
  dropPosts(tabId);
});
