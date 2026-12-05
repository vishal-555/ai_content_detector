// Labels the posts on X (Twitter) with their AI check, like Pangram's feed labels.
// background.js injects this file when you click Scan this tab on an X page (activeTab), so
// it runs only after that click. From then on it also labels new posts as they load, until
// the page reloads. Each post is scanned on its own by the bundled model (through
// background.js and the hidden engine page). Nothing leaves the workstation.
//
// 1. A post is a text block in an <article>: [data-testid="tweetText"] on the older X site,
//    or an element with lang and dir="auto" on the rebuilt site. A quoted post is its own
//    block, so it gets its own label.
// 2. Like Pangram, only posts over 50 words get a label. Posts that X marks as not English
//    are skipped too: the model was only tested on English.
// 3. Each label sits under its post's text. Hover it for the details, click it to open them
//    in the popup. Clicks on a label don't reach X, so they don't open the post.
// This is a classic script (no imports), so the few constants it needs are repeated here.
(() => {
  const old = globalThis.__aitdPosts;
  if (old?.connected()) { old.refresh(); return 'refreshed'; }
  old?.stop(); // left over from before the extension was reloaded: it can't reach the extension any more

  const MIN_WORDS = 51;     // like Pangram: posts over 50 words
  const SHORT_WORDS = 150;  // as in shared.js: under this, a score is less reliable
  const TAG = 'data-aitd-label';
  const NAMES = { ai: 'LIKELY AI', unsure: 'UNSURE', human: 'LIKELY HUMAN' };
  const runtime = chrome.runtime;
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const posts = new Map();       // post text -> { id, text, words, partial, state, result, error }
  const byId = new Map();        // id -> post text
  const reads = new WeakMap();   // text block -> { raw, text, partial }, so unchanged blocks aren't read again
  const hostKey = new WeakMap(); // label -> post text
  let nextId = 1;
  let alive = true;
  let view = newView();
  let timer = 0;
  let lastReport = '';

  // What the popup shows is for the page X shows now. X changes page without reloading, so a
  // new address starts a new count. Results are kept, so a post seen before isn't scanned again.
  function newView() {
    return { url: location.href, seen: new Set(), order: [], short: 0, foreign: 0 };
  }

  const countWords = (t) => (t.match(/\S+/g) || []).length;
  const previewOf = (t, max) => {
    const s = t.replace(/\s+/g, ' ').trim();
    return s.length > max ? `${s.slice(0, max).trimEnd()}...` : s;
  };
  const isMore = (el) => el?.matches?.('[data-testid="tweet-text-show-more-link"]') || /^show more$/i.test(el?.textContent?.trim() ?? '');

  /* ---------- Finding posts ---------- */
  function blocks() {
    const out = [];
    for (const art of document.querySelectorAll('article')) {
      const sel = art.matches('[data-testid="tweet"]') ? '[data-testid="tweetText"]' : '[lang][dir="auto"]';
      for (const el of art.querySelectorAll(sel)) {
        if (el.closest('article') !== art) continue;           // a post inside this post: read with that post
        if (el.parentElement?.closest(sel)) continue;           // part of a bigger text block
        if (el.closest(`a, button, [contenteditable], [${TAG}]`)) continue; // link previews, buttons, editors
        out.push(el);
      }
    }
    return out;
  }

  // The text as shown, without X's "Show more" button. Emoji pictures keep their character.
  function readBlock(el) {
    const raw = el.textContent;
    const known = reads.get(el);
    if (known?.raw === raw) return known;
    let text = '';
    let partial = false;
    for (const c of el.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) text += c.data;
      else if (c.nodeType !== Node.ELEMENT_NODE || c.hasAttribute(TAG)) continue;
      else if (c.tagName === 'BUTTON' || isMore(c)) partial = true;
      else if (c.tagName === 'IMG') text += c.alt || '';
      else text += c.innerText;
    }
    let next = el.nextElementSibling;
    if (next?.hasAttribute(TAG)) next = next.nextElementSibling;
    if (isMore(next)) partial = true; // older X: the "Show more" link comes after the text
    const read = { raw, text: text.trim(), partial };
    reads.set(el, read);
    return read;
  }

  function isEnglish(el) {
    const lang = (el.getAttribute('lang') || '').toLowerCase();
    return !lang || lang === 'en' || lang.startsWith('en-');
  }

  /* ---------- Labels ---------- */
  const CSS = `
    :host { all: initial; display: block; margin: 6px 0 2px; line-height: 1; }
    .pill {
      display: inline-block; max-width: 100%; box-sizing: border-box; padding: 4px 8px;
      border: 1px solid #5c5c5c; border-radius: 4px; background: #0a0a0a; color: #8a8a8a;
      font: 600 11px/1.2 "IBM Plex Mono", "JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace;
      letter-spacing: .06em; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      cursor: pointer; user-select: none;
    }
    .pill:hover { background: #1c1c1c; }
    .pill.ai { border-color: #ff5a4f; color: #ff5a4f; }
    .pill.unsure { border-color: #f5b942; color: #f5b942; }
    .pill.human { border-color: #3ccf88; color: #3ccf88; }
    .pill.error { border-color: #ff5a4f; }
  `;
  // Clicks on a label must not reach X, which would open the post.
  const swallow = (e) => { e.stopPropagation(); if (e.type === 'click' || e.type === 'auxclick') e.preventDefault(); };
  const STOPPED = ['click', 'auxclick', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown'];

  function labelFor(el, key) {
    let host = el.nextElementSibling;
    if (host?.hasAttribute(TAG) && !hostKey.has(host)) { host.remove(); host = null; } // left by an older copy of this script
    if (!host?.hasAttribute(TAG)) {
      host = document.createElement('div');
      host.setAttribute(TAG, 'waiting');
      host.attachShadow({ mode: 'open' }).innerHTML = `<style>${CSS}</style><span class="pill"></span>`;
      for (const t of STOPPED) host.addEventListener(t, swallow);
      host.addEventListener('click', () => openDetails(host));
      el.after(host);
    }
    hostKey.set(host, key);
    return host;
  }

  function dropLabel(el) {
    const host = el.nextElementSibling;
    if (host?.hasAttribute(TAG)) host.remove();
  }

  function paint(host, post) {
    const pill = host.shadowRoot.querySelector('.pill');
    if (host.dataset.note) return; // a short note after a click is showing
    let state;
    let text;
    let title;
    if (post.state === 'waiting') {
      state = 'waiting';
      text = 'AI CHECK ...';
      title = 'Waiting for the AI check (Free AI Text Detector, on this workstation).';
    } else if (post.state === 'error') {
      state = 'error';
      text = 'AI CHECK FAILED';
      title = `The AI check failed: ${post.error}`;
    } else {
      const r = post.result;
      const score = Math.round(r.pAI * 100);
      state = r.label;
      text = `AI ${score}% · ${NAMES[r.label]}${post.partial ? ' · PART' : ''}`;
      title = [
        `${r.verdict}: ${score}% AI probability.`,
        `${post.words} words${post.words < SHORT_WORDS ? `. Under ${SHORT_WORDS} words, a score is less reliable` : ''}.`,
        post.partial ? 'Only the part shown was checked. Click "Show more" to check all of it.' : '',
        'Checked on this workstation by Free AI Text Detector. Click for details.',
      ].filter(Boolean).join('\n');
      host.setAttribute('data-aitd-score', String(score));
    }
    host.setAttribute(TAG, state);
    host.setAttribute('data-aitd-words', String(post.words));
    host.toggleAttribute('data-aitd-part', post.partial);
    pill.className = `pill ${state}`;
    pill.textContent = text;
    pill.title = title;
  }

  // Shows a short note on a label for a few seconds.
  function note(host, text) {
    const pill = host.shadowRoot.querySelector('.pill');
    host.dataset.note = '1';
    pill.textContent = text;
    setTimeout(() => {
      delete host.dataset.note;
      const post = posts.get(hostKey.get(host));
      if (post) paint(host, post);
    }, 4000);
  }

  // Clicking a label opens this post's scan in the popup, like a scan of highlighted text.
  async function openDetails(host) {
    const post = posts.get(hostKey.get(host));
    if (post?.state !== 'done') return;
    const result = { ...post.result, words: post.words, preview: previewOf(post.text, 200), partial: post.partial, fullText: post.text.slice(0, 20000) };
    const r = await toBackground({ type: 'show-post', url: location.href, result });
    if (!r?.ok || !r.data?.opened) note(host, 'DETAILS: CLICK THE EXTENSION ICON');
  }

  /* ---------- Scans ---------- */
  function toBackground(msg) {
    if (!alive) return Promise.resolve(null);
    try {
      return runtime.sendMessage({ target: 'background', run, ...msg }).catch(lost);
    } catch (e) {
      return Promise.resolve(lost(e));
    }
  }
  // The extension was reloaded or removed, so this copy can't reach it any more.
  function lost(e) {
    if (!connected()) stop();
    return { ok: false, error: String(e?.message || e) };
  }
  function connected() {
    try { return alive && !!runtime.id; } catch { return false; }
  }

  async function check(post) {
    const r = await toBackground({ type: 'scan-post', id: post.id, text: post.text, words: post.words, url: location.href });
    if (!r?.ok && post.state === 'waiting') {
      post.state = 'error';
      post.error = r?.error || 'The extension did not answer.';
      schedule();
    }
  }

  runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!alive || msg?.target !== 'posts') return false;
    if (msg.type === 'ping') {
      sendResponse({ alive: true });
    } else if (msg.type === 'post-result' && msg.run === run) {
      const post = posts.get(byId.get(msg.id));
      if (post) {
        if (msg.error) { post.state = 'error'; post.error = msg.error; } else { post.state = 'done'; post.result = msg.result; }
        schedule();
      }
      sendResponse({ ok: true });
    }
    return false;
  });

  /* ---------- The page ---------- */
  function scanPage() {
    if (!alive) return;
    if (location.href !== view.url) view = newView();
    for (const el of blocks()) {
      const { text, partial } = readBlock(el);
      const words = countWords(text);
      if (!words) continue;
      const key = text.replace(/\s+/g, ' ');
      const english = isEnglish(el);
      if (!view.seen.has(key)) {
        view.seen.add(key);
        if (!english) view.foreign++;
        else if (words < MIN_WORDS) view.short++;
        else addToView(key);
      }
      if (!english || words < MIN_WORDS) { dropLabel(el); continue; }
      let post = posts.get(key);
      if (!post) {
        post = { id: nextId++, text, words, partial, state: 'waiting' };
        posts.set(key, post);
        byId.set(post.id, key);
        check(post);
      }
      paint(labelFor(el, key), post);
    }
    report();
  }

  // A post opened with "Show more" replaces its shorter part in the count.
  function addToView(key) {
    view.order = view.order.filter((k) => !(posts.get(k)?.partial && key.startsWith(k.slice(0, 200))));
    view.order.push(key);
  }

  // Sends the page's counts to background.js, which saves them for the popup and sets the icon.
  function report() {
    const inView = view.order.map((k) => posts.get(k)).filter(Boolean);
    const checked = inView.filter((p) => p.state === 'done').slice(-200).map((p) => ({
      pAI: p.result.pAI, label: p.result.label, words: p.words, partial: p.partial, preview: previewOf(p.text, 120),
    }));
    const summary = {
      found: view.seen.size,
      short: view.short,
      foreign: view.foreign,
      waiting: [...posts.values()].filter((p) => p.state === 'waiting').length,
      failed: inView.filter((p) => p.state === 'error').length,
      checked,
    };
    const sig = JSON.stringify([location.href, summary]);
    if (sig === lastReport) return;
    lastReport = sig;
    toBackground({ type: 'posts-state', url: location.href, posts: summary });
  }

  function schedule() {
    if (alive && !timer) timer = setTimeout(() => { timer = 0; scanPage(); }, 400);
  }

  // New posts appear as you scroll, and X redraws posts it had removed: both are labeled.
  // Changes that are only our own labels are ignored.
  const ours = (n) => n.nodeType === Node.ELEMENT_NODE && n.hasAttribute(TAG);
  const observer = new MutationObserver((records) => {
    if (records.every((r) => r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every(ours))) return;
    schedule();
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  const addressCheck = setInterval(() => { if (location.href !== view.url) schedule(); }, 1000);

  function stop() {
    alive = false;
    observer.disconnect();
    clearInterval(addressCheck);
    clearTimeout(timer);
    for (const host of document.querySelectorAll(`[${TAG}]`)) if (hostKey.has(host)) host.remove();
  }

  // A new click on Scan this tab sends the counts again and retries the posts that failed.
  function refresh() {
    for (const post of posts.values()) {
      if (post.state === 'error') { post.state = 'waiting'; check(post); }
    }
    lastReport = '';
    scanPage();
  }

  globalThis.__aitdPosts = { connected, stop, refresh };
  scanPage();
  return 'started';
})();
