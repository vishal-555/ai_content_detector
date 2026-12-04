// Background service worker. Two small jobs:
// 1. Remember each tab's last result (chrome.storage.session) until the tab closes.
//    Session storage lives in memory only and is wiped when Chrome restarts.
// 2. Close the hidden model page (offscreen.js) when it has been idle, to free memory.
//    Offscreen pages can't close themselves, so they ask us.
const tabKey = (tabId) => `tab:${tabId}`;

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target !== 'background') return;
  if (msg.type === 'close-offscreen') {
    chrome.offscreen.closeDocument().catch(() => {});
  } else if (msg.type === 'save-result' && Number.isInteger(msg.tabId)) {
    chrome.storage.session.set({ [tabKey(msg.tabId)]: { url: msg.url || '', result: msg.result, savedAt: Date.now() } });
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(tabKey(tabId));
});
