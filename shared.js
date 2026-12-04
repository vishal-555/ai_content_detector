// Small helpers used by both the popup and the background script.

// Storage key for a tab's last result or error (chrome.storage.session).
export const tabKey = (tabId) => `tab:${tabId}`;

// "Same page" ignores the #fragment, so jumping around within a page keeps the result.
export function samePage(a, b) {
  const strip = (u) => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return u || ''; } };
  return strip(a) === strip(b);
}

// Under this many words, a score is much less reliable, and the popup says so.
export const SHORT_WORDS = 150;

// Word count and the first characters of a text, so the popup can show what a scan read.
export const countWords = (text) => (String(text ?? '').match(/\S+/g) || []).length;
export function previewOf(text, max = 200) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max).trimEnd()}...` : t;
}
