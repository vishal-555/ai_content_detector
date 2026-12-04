// Small helpers used by both the popup and the background script.

// Storage key for a tab's last result or error (chrome.storage.session).
export const tabKey = (tabId) => `tab:${tabId}`;

// "Same page" ignores the #fragment, so jumping around within a page keeps the result.
export function samePage(a, b) {
  const strip = (u) => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return u || ''; } };
  return strip(a) === strip(b);
}
