# Handoff: Free AI Text Detector

Last updated Dec 5, 2026. Version 2.3.0, git tag `v2.3-x-posts`. User-facing docs are in `README.md`; this file is for whoever works on the code next.

## 1. What this is

A Chrome extension (Manifest V3) that checks the current tab, highlighted text or pasted text for AI-generated writing. It's meant as a free, local alternative to Pangram, a paid detector, and it runs only when clicked.

1. **Version 1** (tag `v1.0-gpt2`) scored text with GPT-2 statistics: perplexity, a one-model version of the Binoculars ratio, and burstiness. It couldn't tell clean human essays from AI text (section 5, item 1).
2. **Version 2** (tag `v2.0-desklib`) runs a trained detector, `desklib/ai-text-detector-v1.01`, inside Chrome, on the graphics chip when possible and on the processor otherwise.
3. **Version 2.1** (tag `v2.1-background`) keeps the same detector. Scans run in the background: they keep going when the popup closes, and the toolbar icon shows `...` while a scan runs and the score when it's done. The popup shows the result in one panel.
4. **Version 2.2** (tag `v2.2-textbox`) reads the text box that has the cursor, shows what each scan read (the READ line), and warns when a text has under 150 words.
5. **Version 2.3** (this one, tag `v2.3-x-posts`) works on X (Twitter) the way Pangram does: **Scan this tab** labels each post over 50 words on the page, also new posts as you scroll, and highlighted text on any page can be checked from the right-click menu.

## 2. Status

1. Version 2.3 is complete. On Dec 5, 2026 it passed the end-to-end tests in Chrome on the graphics chip, on the processor, and with the internet blocked, and the live check on x.com (section 7).
2. Five questions are open for the owner (section 9).
3. The X labels were not tested while signed in to X, because the test browser has no X account (section 8, item 13).
4. The model file (477 MB) is not in git. `README.md` > Setup says how to download and verify it.
5. GitHub blocks pushes that contain `lib/transformers.min.js` until the owner allows it once (section 11, item 7).

## 3. Architecture

```
popup.html / popup.js          shows results and progress; its buttons start scans
   |   chrome.runtime: engine, scan-tab, scan-text, read-tab
   v
background.js                  service worker: reads the tab, queues each scan, saves the
   |                           result or error per tab, sets the toolbar badge per tab
   |   chrome.runtime: status, preload, scan
   v
offscreen.html / offscreen.js  hidden page: scan queue (one at a time), 15-minute idle timer
   |   postMessage
   v
engine-worker.js               Web Worker: transformers.js + model, runs detect() from detector.js

offscreen.js -> background.js  "save-result" or "scan-failed" when a scan ends,
                               "close-offscreen" when idle
offscreen.js -> popup.js       progress events, each with tabId and url (dropped if no popup is open)
background.js                  chrome.storage.session "tab:<id>" = { url, result, savedAt }
                               or { url, error, source, words, preview, savedAt }
                               or { url, posts, savedAt } (X post counts),
                               deleted on chrome.tabs.onRemoved

X (v2.3):
x-posts.js (in the X tab)      injected by background.js on Scan this tab; finds the posts,
   |                           draws the labels, watches for new posts until the page reloads
   |   chrome.runtime: scan-post, posts-state, show-post
   v
background.js -> offscreen.js  "scan" with kind "post": the post goes in line behind any page scan
offscreen.js -> background.js  "post-result" -> chrome.tabs.sendMessage -> x-posts.js (the label)
popup.js                       reads the post counts from storage (storage.onChanged)
```

| From -> to | Message | Purpose |
|---|---|---|
| popup -> background | `engine` `{tabId}` | Sent when the popup opens. Starts loading the model, returns the engine status, and puts this tab's badge right again (section 5, item 16). |
| popup -> background | `scan-tab` `{tabId}` | Read the tab and queue a scan. Answers at once with `{ahead, source, text, url, words, preview}`. On X it injects `x-posts.js` instead and answers `{posts: true, source, url}`. |
| popup -> background | `scan-text` `{tabId, url, text}` | Queue a scan of pasted text. It's saved to the tab the popup was opened on. Answers with `{ahead, source, words, preview}`. |
| popup -> background | `read-tab` `{tabId}` | Read the tab's text without a scan, for Compare on Pangram. |
| background -> offscreen | `status`, `preload` | Engine state: loaded, device, threads, load times, `jobs` (`[{tabId, url, running, words, preview}]`, the page scan in progress and the ones waiting) and `posts` (the number of X posts in line). `preload` also starts loading the model. |
| background -> offscreen | `scan` `{kind, tabId, url, text, source, words, preview, postId, run}` | Put a scan in line. Answers at once with `{ahead}`, the number of scans before it. `kind` is `page` (a scan you started) or `post` (an X post). A second page scan for a tab that's already in line is refused. Page scans go ahead of waiting posts. |
| background -> offscreen | `drop-posts` `{tabId, run}` | Take a tab's waiting posts out of the line: the tab closed, or a result could not reach its page because the page reloaded. |
| offscreen -> popup | `loading`, `ready`, `scan-started` `{source, words, preview}`, `scanning` `{frac, whole}`, `done`, `error` | Progress and results of page scans. Scan events carry `tabId` and `url`, and a popup uses only the ones for its tab's current page. X posts send no progress. A `scan-started` that the popup didn't start (the right-click item) switches it to "scanning". |
| offscreen -> background | `save-result`, `scan-failed`, `close-offscreen` | Save a tab's result or error and set its badge; close the offscreen page after 15 idle minutes |
| offscreen -> background | `post-result` `{tabId, run, postId, result or error}` | An X post's result. `background.js` passes it to the page with `chrome.tabs.sendMessage` (target `posts`). |
| x-posts.js -> background | `scan-post` `{run, id, text, words, url}` | Put one post in line. |
| x-posts.js -> background | `posts-state` `{url, posts}` | The page's post counts, sent when they change: `{found, short, foreign, waiting, failed, checked: [{pAI, label, words, partial, preview}]}`. Saved under `tab:<id>`; sets the badge. |
| x-posts.js -> background | `show-post` `{url, result}` | A click on a label: saves that post's result as the tab's result, sets the badge, and opens the popup with `chrome.action.openPopup()`. Answers `{opened}`. |
| popup -> x-posts.js | `ping` | Whether the labels are still on the page. A reload removes them, and the popup then says so. |
| offscreen <-> worker | `load`, `scan`, and events | All model work happens off the main thread |

A scan, step by step:

1. You click **Scan this tab**. The popup sends `scan-tab`. `background.js` reads the page with `chrome.scripting.executeScript` (the activeTab grant from your icon click): the highlighted text, else the text box with the cursor, else the main article, else the whole page (section 5, item 20). It counts the words and keeps the first 200 characters for the READ line, sets the tab's badge to `...`, and sends `scan` to the offscreen page. The offscreen page puts the scan in line and answers at once.
2. The popup shows "SCANNING ..." or "WAITING FOR ANOTHER SCAN TO FINISH ...". From here on, closing it changes nothing.
3. The offscreen page runs the scan in the worker and relays the progress to any open popup.
4. At the end, it sends `save-result` or `scan-failed` to `background.js`, which saves the outcome under `tab:<id>` and sets the badge: the score, or `!`. The badge is set only if the tab still shows the same page (section 5, item 17).
5. Then any open popup gets `done` or `error` and shows the result.

Why there are so many pieces:

1. A popup is destroyed when it closes, so neither the model nor a scan can live there. `background.js` owns each scan from the click to the saved result, and the offscreen page keeps the model loaded between popups.
2. All of an extension's pages share one main thread. When the model loaded on the offscreen page itself, the popup froze for 49 seconds. Moving it into a Web Worker fixed that: the popup now appears in 0.1 to 0.6 seconds, even while the model loads.
3. Offscreen pages can only use the `chrome.runtime` API, so saving results (`chrome.storage`), setting the badge (`chrome.action`) and closing the offscreen page are done by `background.js`, which also listens for closed tabs.
4. Chrome stops an idle service worker, so `background.js` keeps nothing important in memory. Results are in session storage and the queue is in the offscreen page. A message from the offscreen page starts the service worker again.

## 4. Files

| File | What it does |
|---|---|
| `manifest.json` | Permissions: `activeTab`, `scripting`, `clipboardWrite`, `contextMenus` (v2.3, for the right-click item; no install warning), `offscreen`, `storage`. No host permissions, and the badge needs none. The service worker is an ES module (`"type": "module"`). The COOP/COEP keys make extension pages cross-origin isolated, which multi-threaded WebAssembly needs. The CSP allows `wasm-unsafe-eval`. |
| `popup.html`, `popup.css`, `popup.js` | The popup: one result panel across the top, then text details and actions. It starts scans through `background.js` and shows their progress, the saved result or the saved error, the READ line and the short-text warning. On X it shows the post counts (the "posts view"). It holds nothing that a scan needs, so it can close at any time. |
| `background.js` | Service worker. Reads the tab's text (`grabPageText`, injected into the page), queues scans, saves each result or error per tab, sets the per-tab badge, deletes results when a tab closes, and closes the offscreen page when asked. On X it injects `x-posts.js` and passes posts and their results between the page and the engine. It also owns the right-click item. |
| `x-posts.js` | Injected into an X tab on **Scan this tab** (v2.3). Finds the posts, sends each English post over 50 words to be scanned, draws a label under it (in a shadow root, so X's styles can't change it), and watches the page with a `MutationObserver` for new posts until the page reloads. Sends the page's post counts to `background.js`. A classic script (no imports), so it repeats the two constants it needs. |
| `shared.js` | Used by the popup and `background.js`: the storage key (`tab:<id>`), the same-page test (it ignores the `#fragment`), the word count and preview for the READ line (`countWords`, `previewOf`), and the short-text limit (`SHORT_WORDS`, 150). The Chrome test imports `countWords` too. |
| `offscreen.html`, `offscreen.js` | Hidden page that owns the worker, tracks engine status, keeps the scan queue, reports each scan's end to `background.js` and its progress to any open popup, and asks to be closed after 15 idle minutes (`IDLE_MINUTES`). |
| `engine-worker.js` | Loads the tokenizer and model with transformers.js (WebGPU first, WebAssembly fallback), runs a warm-up pass, then runs scans. |
| `detector.js` | The detection logic, shared by the worker, the popup and `background.js` (labels), and the Node test: text cleanup, sentence splitting, sections, scoring, thresholds. It imports nothing, so the service worker doesn't load the model library. |
| `lib/` | transformers.js 4.3.2 and the ONNX Runtime Web asyncify build (27 MB). Versions and licenses in `lib/NOTICE.md`. `transformers.min.js` is the unchanged file from the npm package (SHA-256 `8b5a3171f8876bab2b1820a7d65eb87628e3d30bb5ea85b9dd398e76eb34decb`). |
| `models/desklib-v1.01-int8/` | Tokenizer, config and `NOTICE.md` (sources, commits, SHA-256). `onnx/model_quantized.onnx` is gitignored. |
| `icons/` | Toolbar icons. |
| `dev/` | Test tools and test texts (section 6). Not used by the extension. Leave `dev/` and `.git/` out if the extension is ever zipped for the Chrome Web Store. |

## 5. Key decisions and the evidence behind them

1. **desklib instead of GPT-2.** Once Windows line endings were normalized (they had been inflating GPT-2 perplexity), GPT-2 flagged Paul Graham essays as AI, and no setting of the thresholds separated the test texts. desklib is a trained classifier: DeBERTa-v3-large with mean pooling and a one-logit head, where sigmoid gives P(AI), trained on up to 768 tokens, MIT license.
2. **8-bit model, bundled in the folder.** The full-precision ONNX export (1.7 GB) failed to save to the browser cache and needs WebGPU. The 8-bit conversion (`ns1703/desklib-ai-text-detector-onnx`) agreed with an independent full-precision export to within 0.002 on average (max 0.041) over 53 predictions. It was uploaded by an account with no track record, so it's pinned by commit and SHA-256 and bundled: it can't change or disappear, works offline, and needs no `unlimitedStorage` permission.
3. **Tokenizer and config files.** The tokenizer files are desklib's originals. The ns1703 `tokenizer.json` differed only in float rounding and gave identical tokens on 17 test strings, but the originals are used anyway. `config.json` comes from `GabeuxDev/ai-text-detector-v1.01-onnx` with its `transformers.js_config` entry removed, because the ns1703 upload has no config. Commits are in `models/desklib-v1.01-int8/NOTICE.md`.
4. **transformers.js 4.3.2, not 3.x.** Version 3.7.5 tokenizes the first word of every text differently from the official DeBERTa tokenizer.
5. **The model runs in a Web Worker.** See section 3, "Why there are so many pieces", item 2.
6. **No `progress_callback` while loading.** In an A/B test it made loading 5 to 10 times slower: 6.1 s vs 59.8 s on the main thread, 5.9 s vs 32.1 s in the worker. The popup shows a sweeping animation instead of a percentage.
7. **WebGPU first, WebAssembly fallback.** If `navigator.gpu.requestAdapter()` returns an adapter, WebGPU is tried. If the model fails to load on it, the worker falls back to WebAssembly, which uses 4 threads on the test workstation thanks to cross-origin isolation.
8. **The whole-text score is the verdict.** Reading the whole text at once tested most reliably, so it decides the verdict. The section map (about 300-token sections, never over 500) is labeled "rough". A section closes at a paragraph break only once it's 3/4 full, and a short tail is merged into the previous section. An earlier version closed sections at any paragraph break past 150 tokens. That cut long texts into many small sections and caused false alarms: Paul Graham's "Early Work" had 3 false AI sections, and now has none.
9. **Long texts.** Over 760 tokens, the text is read in parts of about 500 tokens, and the verdict is their length-weighted average. A scan covers at most 2,048 tokens.
10. **Thresholds: 0.9 for AI, 0.5 for uncertain.** Conservative on purpose, because calling human writing AI is the costly mistake. Two human essays scored 0.84 and 0.85, so the 0.9 line matters.
11. **Text cleanup.** Line endings, non-breaking and thin spaces, and zero-width characters are normalized. Curly quotes are left alone: in testing, straightening them barely changed scores (0.017 vs 0.019).
12. **Per-tab memory.** Stored in `chrome.storage.session` under `tab:<id>` as `{url, result, savedAt}`, or `{url, error, source, savedAt}` for a failed scan. Each section's text is trimmed to 300 characters. A saved result is shown only if the tab is still on the same URL, ignoring the `#fragment` (`samePage` in `shared.js`). Otherwise the popup says "THIS TAB HAS CHANGED PAGE SINCE ITS LAST SCAN." and the badge stays empty.
13. **Popup layout.** It follows a design reference the owner supplied: dark grid, monospace uppercase labels, segmented bar, outlined buttons. In v2.1, at the owner's request, the "AI share of text" panel and the "whole-text score" panel became one result panel across the top. The whole-text score is the big number, and the bars under it show the progress during a scan and the rough section map after it. The share line ("X% OF TEXT LOOKS AI") was removed because it hardly ever changed: it counted only sections that scored 0.9 or more, a short text has one section and so could only get 0% or 100%, and human sections seldom reach 0.9. Colors: AI `#ff5a4f` (red), uncertain `#f5b942` (amber), human `#3ccf88` (green). The top border and the result panel take the verdict's color.
14. **Background scans.** The owner asked that a scan keep running when the popup closes or another tab is in front, like their YouTube timestamp extension. So `background.js` owns each scan from the click to the saved result, and the popup only starts scans and shows them. Scans start only from the buttons: a scan on icon click was offered, and the owner declined it.
15. **Toolbar badge.** Set per tab with `chrome.action` and a `tabId`, so each tab shows its own state: `...` on amber (`#F59E0B`) while its scan runs or waits, then the whole-text score from 0 to 100 on the verdict color (red `#DC2626`, amber `#F59E0B`, green `#16A34A`), or `!` on red if the scan failed. The tooltip gives the verdict or the error. The owner chose the score over an "OK" symbol. The `...` symbol and the colors copy the owner's timestamp extension.
16. **Chrome's badge and access rules, confirmed in the tests.** Chrome clears a tab's badge when the tab loads another page or reloads, and keeps it after a `#fragment` change. The activeTab grant also ends when the tab navigates, so `tab.url` is then undefined, and the code reads that as "changed page". After a reload the saved result still applies (same address), so when the popup opens, its `engine` request makes `background.js` put the badge back (`syncBadge`). The grant from that icon click lets it read the address again.
17. **Scans carry their page address.** Every queued scan and every event has a `tabId` and a `url`. A popup treats a scan as its own only if both match its tab's current page, and a finished scan sets the badge only if the tab still shows that page. This was added when test planning showed that a scan of an old page could otherwise show up as the result of the page the tab had moved to.
18. **One scan at a time,** as in v2.0. A second tab's popup says "WAITING FOR ANOTHER SCAN TO FINISH ...", and both tabs show `...`. A second scan for a tab that already has one in line is refused, and the tab keeps its `...`.
19. **Wikipedia's "Signs of AI writing" is not used.** The owner asked to look at [the page](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing) (revision 1389425302 of Dec 3, 2026, CC BY-SA 4.0). A matcher built from its "Words to watch" lists found these signs per 100 words: AI texts `ai_blog` 0.3, `ai_essay` 1.6, `ai_original` 2.4, `ai_personal` 0.0, `ai_report` 1.5; human texts `human_pg_early` 0.7, `human_pg_goodtaste` 0.2, `human_pg_think` 0.2, `human_substack` 0.0. That's about 1.0 for the AI texts and 0.3 for the human ones overall, but 2 of the 5 AI texts had 0 or 1 sign, and the model scored all 5 at 100%. So the signs could only help explain a result. The owner chose not to use them. Note: the first counts given to the owner came from a matcher with a bug (its word lists could never match). The owner decided before seeing the corrected counts above, so this is open again (section 9).
20. **Text boxes (v2.2).** The owner got 88% "Uncertain" for an AI text, but the popup showed only 73 tokens from the "WHOLE PAGE", so the scan had not read that text. A test in Chrome showed one cause: text typed or pasted into a `<textarea>` isn't part of the page's `innerText`, so only the page's other words were read. Now the text box with the cursor comes right after highlighted text: a `<textarea>` that holds text, or a rich editor box (`contenteditable`) if it's the only one in its document or shadow root. The code walks up to the outermost editable element to find the box. Editors that make each paragraph its own box are read as a page, so a click into one paragraph doesn't shrink the scan to that paragraph (test step 18). The cursor is followed into open shadow roots. One-line `<input>` boxes count only when text in them is highlighted, so a search box can't take over a scan.
21. **READ line (v2.2).** It shows how many words were scanned and the first 200 characters, with runs of whitespace collapsed and the text as written (not in capitals). The popup cuts it to two lines, and its tooltip has all 200 characters. `background.js` makes the count and the preview, and they travel with the job, the result, the error and `status.jobs`, so live, saved, failed and running scans all show them.
22. **Short-text warning (v2.2).** Under 150 words (`SHORT_WORDS`), "SHORT TEXT: LESS RELIABLE" shows under the verdict, and the badge tooltip adds "Short text (N words): less reliable." The README already named 150 words as the line for reliable results. The limit counts words, not tokens, to match the READ line.
23. **X posts are labeled one by one (v2.3).** The owner asked that the extension work on X "as Pangram does". Pangram's help pages (last reviewed Jul 24, 2026) say: on the free plan you highlight a post, right-click and choose "Check for AI content"; on a paid plan the extension labels "posts and comments >50 words" in the feed as you scroll, with Human / AI / Mixed labels that you click to see the detailed scan ([X page](https://www.pangram.com/knowledge-hub/can-i-use-pangram-ai-detector-with-x), [feed scan page](https://www.pangram.com/knowledge-hub/how-to-scan-your-social-media-feed-for-ai)). Before v2.3, Scan this tab read X's `<main>` element: the whole timeline, with names, counts and buttons, as one text. Its score meant little. Now Scan this tab on X starts the labels, and the right-click item gives the free-plan check. The labels still start only from a click, as the owner asked at the start: the extension has no host permission for X.
24. **Two X layouts.** X is moving signed-in users to a rebuilt website, country by country, with a target of the end of 2026. The older website stays in use during the move, and signed-out visitors already get the rebuilt one (news reports from Nov 2026, for example [TeslaNorth](https://teslanorth.com/2026/11/24/x-plans-to-roll-out-its-faster-website-worldwide-by-year-end/) and [roboin](https://roboin.io/article/en/2026/07/04/x-loading-gets-blazing-fast-with-migration-to-tanstack-router-and-tailwind/)). Checked live, signed out, on Dec 5, 2026, on the rebuilt site:
    1. There are no `data-testid` attributes.
    2. Each post is an `<article>` inside `div[role="link"][data-href="/<user>/status/<id>"]`.
    3. The post text is a `div` with `lang` and `dir="auto"`. The user name has `dir="auto"` but no `lang`.
    4. A quoted post is a nested `<article>`, in its own `div[role="link"]`.
    5. "Show more" is a `<button lang="en">` (no `dir`) inside the text `div`. Clicking it expands the text in place.
    The older site's markers come from a maintained userscript (Control Panel for Twitter, version 203.003): `[data-testid="tweet"]` for posts and `div[data-testid="tweetText"]` for their text. `[data-testid="tweet-text-show-more-link"]` was not in that script, so the code also takes any element right after the text that reads "Show more". A page counts as X by its address (`x.com`, `twitter.com` and their subdomains) or by these markers. The markers are how the local test pages turn it on.
25. **Which posts get a label.** Each text block is a post, so a quoted post gets its own label. On the older site, the quoted text is a second `tweetText` in the same `<article>`. Like Pangram, a post must have over 50 words; the count leaves out "Show more". A post whose `lang` is set and is not English gets no label, because the model was only tested on English. A post cut by "Show more" is checked as shown and marked PART. When you click "Show more", the longer text is a new post, and it replaces the shorter one in the popup's counts (test step 24).
26. **Labels on the page.** Each label is a `div` right after the post's text, with a shadow root so X's styles don't reach it. It stops click, mouse, pointer, touch and key events, because on both layouts a click anywhere on a post opens it. Tested live: a click on a label left the address unchanged. X removes posts it doesn't show and draws them again, so a `MutationObserver` (its calls grouped every 400 ms) puts the labels back from a cache keyed by the post text, without a new scan (test step 23). Labels carry `data-aitd-label` (the state), `data-aitd-score`, `data-aitd-words` and `data-aitd-part` for the tests.
27. **Post scans share the engine line.** Each post is a `post` job in the same line as page scans, so the model still runs one scan at a time. Page scans go ahead of waiting posts, so a highlighted text doesn't wait behind a feed. Post jobs send no progress to the popup. Results go back through `background.js` to the page (`chrome.tabs.sendMessage`). If a result can't reach the page (it reloaded) or the tab closes, that tab's waiting posts are dropped. Each copy of `x-posts.js` has a `run` id, so results for an older copy are ignored. A copy left over from before an extension reload can't reach the extension, so a new copy removes its labels and takes over.
28. **Post counts in the popup.** `x-posts.js` sends the page's counts when they change. `background.js` saves them under `tab:<id>` (as `posts`) and sets the badge: `...` while posts wait, then the highest post score. X changes its address without reloading, so a new address starts new counts; the cache stays (test step 27). The popup shows the highest post score, "N OF M POSTS LIKELY AI", the counts, a post map (one bar for each post) and "SHORT POSTS: LESS RELIABLE" when a checked post has under 150 words. New counts never replace another result that is on screen (test step 26). The saved outcome is "newest wins": a scan of highlighted text replaces the counts, and the next change in the counts replaces that result. After a reload, the popup asks the page (`ping`) and says that the labels are gone.
29. **A click on a label opens the details,** like Pangram. `show-post` saves the post's result as the tab's result and calls `chrome.action.openPopup()`, which Chrome has offered to all extensions since Chrome 127. It opened the popup in the tests and in the live check. If it fails, the label shows "DETAILS: CLICK THE EXTENSION ICON" for 4 seconds. The post's result keeps its full text (`fullText`), so Compare on Pangram can copy it.
30. **Right-click item.** "Check for AI text" on highlighted text, on any page. The click gives the same activeTab access as a click on the icon. The text is read from the page, with its line breaks. In a frame, which the reader can't reach, Chrome's `selectionText` is used instead (not tested). Then the popup opens with `chrome.action.openPopup()`. A test can't click Chrome's own menu, so test step 29 only checks that the item exists. The scan it starts is the same as a scan of highlighted text (test step 26).

## 6. How to test

Commands are in `README.md` > Testing. In short: `cd dev`, `npm install`, `npm run corpus`, then the test scripts.

1. `fetch-corpus.mjs` downloads the human-written test texts and builds two half-human, half-AI texts. Human texts aren't committed because they belong to their authors. Sources are in `dev/corpus/README.md`.
2. `test-detector.mjs` runs `detector.js` in Node with the bundled model on every text in `dev/corpus/`.
3. `test-extension.mjs` loads the real extension into a fresh, headless Chrome profile with puppeteer-core. It serves test pages from a local server (127.0.0.1 only), clicks the toolbar button with `triggerAction`, and reads the badge with `chrome.action.getBadgeText`. It has 29 steps:
   1. Steps 1 to 9: popup speed, the first scan (with a check of the READ line), the saved result on reopen, the model staying loaded, a changed page, a new tab, a `#fragment` change, closing a tab, and a scan that finishes after the popup closes.
   2. Steps 10 to 16: the badge shows `...` and then the score when the popup closes at once, a tab switch during a scan, two tabs at once (the second waits), a page change during a scan, a failed scan (`!`), a pasted-text scan, and the badge coming back after a reload.
   3. Steps 17 to 20: a plain text box with the cursor in it, a chat-style editor box, a page where each paragraph is its own editor box (read as a page), the READ line on a saved result and on a failed scan, and the short-text warning in the popup and the badge tooltip.
   4. Steps 21 to 29: X posts, on two local test pages built like X's two layouts (section 5, item 24), with posts made from the test texts. Each page has long posts, short posts, a quoted post, a post cut by "Show more" and a Spanish post. The steps check which posts get a label, PART, the popup counts and the badge (21), that a label gives the same score as the same text pasted (22), new posts and a post that X draws again (23), "Show more" (24), a click on a label: the post doesn't open and the popup opens with that post (25), a highlighted post, and new counts not replacing the result on screen (26), a page change without a reload (27), the older layout and a reload (28), and that the right-click item is registered (29).
   5. Modes: `gpu`, `cpu` (graphics chip disabled; steps 1 to 4 only), `gpu offline` (every hostname blocked, confirmed by a check fetch to huggingface.co; the local test pages still load), and `gpu x-live [address]`. The last one runs only an X check on a public x.com page, signed out: it needs the internet, and the page must have an English post over 50 words. Its default page is `https://x.com/karpathy`. It checks that every English post over 50 words gets a finished label, that no shorter post gets one, and that a click on a label opens the popup with that post and doesn't open the post. X can change its pages or its sign-in wall at any time, so this mode is a spot check, not a release gate.
   6. It saves popup screenshots to `dev/screenshots/` (gitignored).

## 7. Test results (Dec 4 and 5, 2026)

Test workstation: Windows 10 laptop, Intel i5-1135G7 with Iris Xe graphics, 16 GB RAM, Chrome 158, Node 24.

Detector, from `test-detector.mjs`. Chrome gave the same scores where both were run. The detector has not changed since v2.0.

| Text | Written by | Whole-text P(AI) | Verdict | Section map |
|---|---|---|---|---|
| `ai_blog`, `ai_essay`, `ai_original`, `ai_personal`, `ai_report` | AI | 1.000 each | Likely AI | all AI |
| `human_substack` (Pangram: 100% human) | Human | 0.019 | Likely human | 0.01, 0.03 |
| `human_pg_early` | Human | 0.158 | Likely human | 0.04, 0.12, 0.19 |
| `human_pg_goodtaste` | Human | 0.844 | Uncertain | 0.98 (AI), 0.12, 0.61 |
| `human_pg_think` | Human | 0.854 | Uncertain | 0.88, 0.60, 0.16 |
| `mixed_pg_then_ai` | Half each | 1.000 | Likely AI | 0.88, 1.00 (AI) |
| `mixed_ai_then_pg` | Half each | 1.000 | Likely AI | 1.00 (AI), 0.99 (AI) |

An earlier, informal run used a copy of `human_pg_think` that an extraction bug had cut off at 531 words, and it scored 0.373. The fixed 600-word copy scores 0.854. The same fix (decoding the site as Windows-1252) moved `human_pg_early` from 0.113 to 0.158.

End to end, from `test-extension.mjs` on v2.3, on Dec 5. Timings are from headless Chrome. All checks passed in all three modes, in one run each.

| Check | GPU | CPU | GPU, offline |
|---|---|---|---|
| Popup appears: first open / reopened while the model loads | 0.4 s / 0.1 s | 0.3 s / 0.1 s | 0.3 s / 0.1 s |
| First scan, including model load (343-token AI post) | 8.5 s, 100%, badge `100` | 9.3 s, 100%, badge `100` | 8.3 s, 100%, badge `100` |
| Model load: tokenizer + model + warm-up | 0.3 + 5.3 + 1.9 s | 0.2 + 4.2 + 1.8 s (4 threads) | 0.2 + 5.2 + 1.8 s |
| Reopen shows the saved result, and no new scan starts | 0.1 s | 0.1 s | 0.1 s |
| Rescan with the model loaded | 2.2 s | 4.8 s | 2.4 s |
| Same tab, new page: badge cleared and note shown, then the human post scanned | 2%, 9.0 s, badge `2` | not run | 2%, 9.4 s, badge `2` |
| New tab: essay (714 tokens) | 16%, 12.4 s | not run | 16%, 12.8 s |
| Steps 7 to 9: `#fragment` change keeps the result and badge, closing a tab deletes the result, a scan is saved after the popup closed | pass | not run | pass |
| Steps 10 to 16: background scans and badge | pass | not run | pass |
| Step 17: the blog post pasted into a plain text box | TEXT BOX, 343 tokens, 100%, 3.0 s | not run | TEXT BOX, 343 tokens, 100%, 3.2 s |
| Steps 18 to 20: editor boxes, READ line, short-text warning | pass | not run | pass |
| Step 21: X labels on the rebuilt layout, model already loaded | 4 labels in 4.2 s | not run | 4 labels in 4.0 s |
| Steps 22 to 29: the other X checks and the right-click item | pass | not run | pass |

The v2.2 runs on Dec 4 passed the same steps 1 to 20, with the same scores.

What steps 10 to 16 showed in the GPU run:

1. Popup closed right after the click: the badge was `...` 0.4 s later, then `100`.
2. Tab switch during a scan: seen from the other tab, the essay tab's badge was `...`, then `16`. Its popup then showed the saved 16% result.
3. Two tabs at once: the second popup said "WAITING FOR ANOTHER SCAN TO FINISH ...", and both badges were `...`. Then both showed `100`.
4. The tab moved to another page during its scan: no badge, and the popup showed the changed-page note.
5. A page with about 11 tokens: badge `!`, tooltip "Scan failed: Need more text: got about 11 tokens, need at least 40 (about 30 words). ...", and the popup gave the same reason.
6. Pasted text, popup closed at once: `...` 0.4 s later, then `100`. The popup showed the source as "PASTED TEXT" (350 tokens).
7. Reload: the essay tab's badge was empty. Opening its popup showed the saved result and put `16` back.

What steps 17 to 20 showed in the GPU run:

1. Text box: the popup showed FROM "TEXT BOX" and `READ (302 WORDS): "If you have ever stared at an overflowing inbox on a Monday morning and wondered ...`. The 343 tokens and the 100% score match the same text as an article.
2. Chat-style editor box, the only one on the page: TEXT BOX, 268 words and 315 tokens, the same as the article version.
3. A page of 14 paragraphs, each its own editor box, with the cursor in the first: MAIN CONTENT, 509 words and 602 tokens, the same as the article version.
4. After reopening the popup: the essay showed `READ (598 WORDS)` with its first words, and the failed short page showed `READ (9 WORDS): "Back soon. The shop is closed for the holiday."`.
5. A 100-word text: "SHORT TEXT: LESS RELIABLE" under the verdict, and the tooltip "Likely AI-generated: 100% AI probability for the whole text. Short text (100 words): less reliable. Click for details." The 598-word essay showed no warning.

What steps 21 to 29 showed in the GPU run. The offline run gave the same scores.

1. Rebuilt layout (step 21): 4 labels, one of them on a quoted post: `AI 100% · LIKELY AI` (80 words), `AI 32% · LIKELY HUMAN` (80 words, from the human Substack text), `AI 100% · LIKELY AI · PART` (60 words shown) and `AI 100% · LIKELY AI` (70 words). The short post, the quoting post and the Spanish post got no label. The popup showed 100%, "3 OF 4 POSTS LIKELY AI" and "4 POSTS CHECKED / 3 AI, 0 UNSURE, 1 HUMAN / 2 OF 50 WORDS OR LESS / 1 NOT IN ENGLISH", from X POSTS. The badge was `100`, with the tooltip "X posts: 3 of 4 checked posts likely AI. Highest AI probability: 100% (Likely AI-generated). Click for details."
2. Step 22: the first post's text, pasted into the popup, scored 100%, the same as its label.
3. Step 23: of two new posts, the long one had a label (100%) 1.9 s later, and the short one got none. A post that the page drew again showed its finished label at once.
4. Step 24: after "Show more", the label covered all 268 words (100%). The popup counted 5 posts, with the whole post in place of its part.
5. Step 25: a click on a label left the address as it was and opened the popup with that post's scan: 100%, 92 tokens, from X POST, READ (80 WORDS).
6. Step 26: the second post, highlighted: 32%, from SELECTION, the same as its label. A post labeled while that popup was open didn't replace the result.
7. Step 27: after a page change without a reload (to `/user1/status/1`), the 2 posts there got labels (100% and 96%), and the popup counted only those 2.
8. Step 28: older layout: 4 labels after 3.7 s (100%, 92%, 100%, and 95% PART). After a reload: no labels, and the popup said "THE PAGE WAS RELOADED, SO ITS LABELS ARE GONE. SCAN THIS TAB TO LABEL THE POSTS AGAIN."
9. Step 29: the right-click item was registered.

Live checks on x.com, Dec 5, signed out (so X showed its rebuilt site):

1. `npm run test:x-live` on `https://x.com/karpathy` passed. The page had 8 post texts, and 2 of them were English with over 50 words. Both got labels, 11.6 s after the click, including the model load: `AI 4% · LIKELY HUMAN · PART` (53 words shown) and `AI 4% · LIKELY HUMAN` (a quoted post, 56 words). The short posts got none. The popup showed "NO POST LIKELY AI (2 CHECKED)" and "2 POSTS CHECKED / 0 AI, 0 UNSURE, 2 HUMAN / 5 OF 50 WORDS OR LESS". A click on a label left the address as it was and opened the popup with that post: 4%, from X POST, READ (53 WORDS).
2. Earlier the same day, a longer script (not in the repo) also clicked "Show more" on the cut post. Its label then covered the whole post: 283 words, 1%. Before that, the popup for that post showed "SHOWN PART ONLY". On the page of a single post (283 words), that post got a label and the short replies did not. After a reload, the popup showed the reloaded note.
3. Not checked live: posts that load as you scroll (X asked to sign in), and pages seen while signed in.

Speed varies between runs. In three GPU runs on Dec 4, the first scan took 22.5 s, 24.0 s and 28.7 s. In the 24.0 s run, the model load alone took 19.9 s (0.5 + 14.2 + 5.1 s), and the later scans were slower too. In the other recorded runs, including the v2.3 runs, the first scan took 8.3 to 14.9 s. Each slow run was the first GPU run of a test session. The cause is not known.

In every run, pages were cross-origin isolated and the browser cache held nothing (the model is read from the extension folder). In the offline runs, a check fetch to huggingface.co was confirmed blocked.

## 8. Known limitations

1. Polished human essays can land in "Uncertain", close to the AI line (0.84 and 0.85 above).
2. The section map can flag human passages. The opening of "Good Taste" scores 0.98 as a section, both alone and inside a mixed text.
3. A mixed text pushes the whole-text score to 100%. Only the map shows the split, and only sometimes.
4. Speed: texts over 300 tokens are read twice (whole text, then sections), so a 600-word text takes about 15 s on Iris Xe graphics, and longer on the processor.
5. A scan covers at most 2,048 tokens. The popup shows "FIRST PART ONLY" when it cuts.
6. Only tested on English, and on 11 test texts. That's a sanity check, not an accuracy rate.
7. Some pages can't be read: Chrome's own pages, the Chrome Web Store, and pages that draw text on a canvas (like Google Docs). Pasting works for those.
8. After a page reload, the badge comes back only when you open the popup on that tab. Doing it without the popup would need the `tabs` permission, which adds an install warning about reading your browsing history.
9. Scans run one at a time, so a long scan on one tab makes the others wait.
10. A text box is read only while it has the cursor. Text in a frame (`<iframe>`) can't be read, even when highlighted, because the reader runs only in the top page.
11. Text with few full sentences gives the model little to judge. An AI-written text of 358 words that was mostly lists (instructions and device details) scored 0.116, "Likely human-written". No part of it scored as AI (0.006 to 0.545).
12. **Most X posts are short.** Most posts have 50 words or less, so they get no label. A post over 50 words is still short for this model: under 150 words, scores are much less reliable (section 5, item 22). The label's tooltip and the popup say so.
13. **X can change its pages.** The labels depend on X's markup (section 5, item 24). It was checked live only on the rebuilt site, signed out, on Dec 5, 2026. The older site's markers come from a userscript and were tested only on local copies. Nothing was tested while signed in to X. If the labels stop, run the `x-live` mode and compare the page with `blocks()` and `readBlock()` in `x-posts.js`.
14. **Scrolling was not tested live.** In the live check, signed out, scrolling down did not load more posts, because X asks signed-out visitors to sign in. Labels for posts that load as you scroll were tested only on the local test pages (step 23).
15. **Labels end at a reload.** They start from a click on Scan this tab and stop when the page reloads or the tab closes. A page change inside X (no reload) keeps them going. Auto-start is open question 4.
16. **Posts wait their turn.** Each post is its own scan, and scans run one at a time (section 5, item 27). A page scan goes first, so a feed with many long posts makes the labels slower to fill in, not the other scans. In the GPU test, with the model already loaded, 4 posts took 4.2 s.
17. **Right-click in a frame.** Text highlighted in a frame is taken from Chrome's `selectionText`, not from the page. This was not tested.

## 9. Open questions for the owner

1. **Wikipedia signs.** The owner decided against them before seeing the corrected counts (section 5, item 19). The options were: a hints panel at the top right; one warning line for strong signs only, such as chatbot leftovers ("as an AI language model"), chatbot link tags (`utm_source=chatgpt.com`) and placeholders ("[Your Name]"); or none.
2. **Per-tab memory defaults.** These can change: "same page" ignores the `#fragment`, a changed page hides the old result and shows a note, pasted-text scans are saved to the current tab, and everything clears when the tab closes or Chrome restarts.
3. **Text boxes without the cursor.** A text box is read only while the cursor is in it. If you paste a text into a website's box and then click that site's button, the cursor leaves the box, and the scan reads the page instead (the READ line shows this). Reading the largest text box that holds text, even without the cursor, would cover that case, but it could pick a box you didn't mean.
4. **Auto-start on X.** Pangram's paid plan labels posts as you scroll, with no click. Here, the labels start only from Scan this tab, as the owner asked at the start. Auto-start needs access to x.com and twitter.com at all times. The options are:
   1. Keep the click (v2.3).
   2. An "Auto-label X posts" switch. Turning it on asks for access to the two sites (`optional_host_permissions` and `chrome.permissions.request`), so only people who turn it on see Chrome's prompt.
   3. Always on: the access goes in the manifest, so Chrome shows the warning at install.
5. **Other sites with posts.** The same labels could work on sites such as LinkedIn or Reddit. Each site needs its own finder, checked on the live site, and each changes its markup over time.

## 10. Ideas for next steps

1. Score all sections in one batched model call, which should cut the map's time.
2. Highlight the AI-looking sections on the page itself. This would need a script injected on click, like the text reader.
3. Calibrate the thresholds on a larger labeled set from the kinds of writing that matter to the owner, such as 50 human and 50 AI texts.
4. Show the section map only on request, to halve scan time for longer texts.

## 11. Release process

1. Bump `version` in `manifest.json`.
2. Run the tests in section 6 and update `README.md` and this file.
3. The repo is public. Before committing, check the staged files for personal details such as local paths, names or email addresses, and scan them for secrets.
4. Commit, tag (`vX.Y-name`, like `v1.0-gpt2`, `v2.0-desklib`, `v2.1-background`, `v2.2-textbox` and `v2.3-x-posts`), and push `main` and the tag.
5. The commit identity is set in this repo's local git config (a GitHub no-reply address). Leave it as it is.
6. Model files (`*.onnx`, `*.onnx_data`) are gitignored because of GitHub's 100 MB file limit. If the model changes, update its `NOTICE.md` (source, commit, SHA-256) and the README's setup steps.
7. **GitHub push protection.** The first push of v2.0 was blocked with "Mistral AI API Key" at `lib/transformers.min.js:40`. It's a false positive. That file is the unchanged transformers.js 4.3.2 file from npm (same SHA-256, section 4), and line 40 is one minified line of about 180,000 characters. It contains a model class name (`Mistral3For` + `ConditionalGeneration`, written split here so this file doesn't trigger the same block) that has the shape of a Mistral key: 32 letters and digits, next to the word "Mistral". It also contains a public gist link with a 32-character ID. GitHub doesn't say which string it matched. A scan with gitleaks' rules plus AI-provider key patterns found no real key in the history or the working tree. To push, the repo owner opens the unblock link from the push error, chooses "It's a false positive", allows the secret, and pushes within 3 hours ([GitHub docs](https://docs.github.com/en/code-security/secret-scanning/working-with-secret-scanning-and-push-protection/working-with-push-protection-from-the-command-line)). A new transformers.js file can trigger this again.
