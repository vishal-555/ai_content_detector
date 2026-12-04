# Handoff: Free AI Text Detector

Last updated Dec 4, 2026. Version 2.1.0, git tag `v2.1-background`. User-facing docs are in `README.md`; this file is for whoever works on the code next.

## 1. What this is

A Chrome extension (Manifest V3) that checks the current tab, highlighted text or pasted text for AI-generated writing. It's meant as a free, local alternative to Pangram, a paid detector, and it runs only when clicked.

1. **Version 1** (tag `v1.0-gpt2`) scored text with GPT-2 statistics: perplexity, a one-model version of the Binoculars ratio, and burstiness. It couldn't tell clean human essays from AI text (section 5, item 1).
2. **Version 2** (tag `v2.0-desklib`) runs a trained detector, `desklib/ai-text-detector-v1.01`, inside Chrome, on the graphics chip when possible and on the processor otherwise.
3. **Version 2.1** (this one, tag `v2.1-background`) keeps the same detector. Scans now run in the background: they keep going when the popup closes, and the toolbar icon shows `...` while a scan runs and the score when it's done. The popup shows the result in one panel.

## 2. Status

1. Version 2.1 is complete. On Dec 4, 2026 it passed the end-to-end tests in Chrome on the graphics chip, on the processor, and with the internet blocked (section 7).
2. Two questions are open for the owner (section 9).
3. The model file (477 MB) is not in git. `README.md` > Setup says how to download and verify it.
4. GitHub blocks pushes that contain `lib/transformers.min.js` until the owner allows it once (section 11, item 7).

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
                               or { url, error, source, savedAt }, deleted on chrome.tabs.onRemoved
```

| From -> to | Message | Purpose |
|---|---|---|
| popup -> background | `engine` `{tabId}` | Sent when the popup opens. Starts loading the model, returns the engine status, and puts this tab's badge right again (section 5, item 16). |
| popup -> background | `scan-tab` `{tabId}` | Read the tab and queue a scan. Answers at once with `{ahead, source, text, url}`. |
| popup -> background | `scan-text` `{tabId, url, text}` | Queue a scan of pasted text. It's saved to the tab the popup was opened on. |
| popup -> background | `read-tab` `{tabId}` | Read the tab's text without a scan, for Compare on Pangram. |
| background -> offscreen | `status`, `preload` | Engine state: loaded, device, threads, load times, and `jobs` (`[{tabId, url, running}]`, the scan in progress and the ones waiting). `preload` also starts loading the model. |
| background -> offscreen | `scan` `{tabId, url, text, source}` | Put a scan in line. Answers at once with `{ahead}`, the number of scans before it. A second scan for a tab that's already in line is refused. |
| offscreen -> popup | `loading`, `ready`, `scan-started`, `scanning` `{frac, whole}`, `done`, `error` | Progress and results. Scan events carry `tabId` and `url`, and a popup uses only the ones for its tab's current page. |
| offscreen -> background | `save-result`, `scan-failed`, `close-offscreen` | Save a tab's result or error and set its badge; close the offscreen page after 15 idle minutes |
| offscreen <-> worker | `load`, `scan`, and events | All model work happens off the main thread |

A scan, step by step:

1. You click **Scan this tab**. The popup sends `scan-tab`. `background.js` reads the page with `chrome.scripting.executeScript` (the activeTab grant from your icon click), sets the tab's badge to `...`, and sends `scan` to the offscreen page. The offscreen page puts the scan in line and answers at once.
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
| `manifest.json` | Permissions: `activeTab`, `scripting`, `clipboardWrite`, `offscreen`, `storage`. No host permissions, and the badge needs none. The service worker is an ES module (`"type": "module"`). The COOP/COEP keys make extension pages cross-origin isolated, which multi-threaded WebAssembly needs. The CSP allows `wasm-unsafe-eval`. |
| `popup.html`, `popup.css`, `popup.js` | The popup: one result panel across the top, then text details and actions. It starts scans through `background.js` and shows their progress, the saved result or the saved error. It holds nothing that a scan needs, so it can close at any time. |
| `background.js` | Service worker. Reads the tab's text, queues scans, saves each result or error per tab, sets the per-tab badge, deletes results when a tab closes, and closes the offscreen page when asked. |
| `shared.js` | Used by the popup and `background.js`: the storage key (`tab:<id>`) and the same-page test, which ignores the `#fragment`. |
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

## 6. How to test

Commands are in `README.md` > Testing. In short: `cd dev`, `npm install`, `npm run corpus`, then the test scripts.

1. `fetch-corpus.mjs` downloads the human-written test texts and builds two half-human, half-AI texts. Human texts aren't committed because they belong to their authors. Sources are in `dev/corpus/README.md`.
2. `test-detector.mjs` runs `detector.js` in Node with the bundled model on every text in `dev/corpus/`.
3. `test-extension.mjs` loads the real extension into a fresh, headless Chrome profile with puppeteer-core. It serves test pages from a local server (127.0.0.1 only), clicks the toolbar button with `triggerAction`, and reads the badge with `chrome.action.getBadgeText`. It has 16 steps:
   1. Steps 1 to 9: popup speed, the first scan, the saved result on reopen, the model staying loaded, a changed page, a new tab, a `#fragment` change, closing a tab, and a scan that finishes after the popup closes.
   2. Steps 10 to 16: the badge shows `...` and then the score when the popup closes at once, a tab switch during a scan, two tabs at once (the second waits), a page change during a scan, a failed scan (`!`), a pasted-text scan, and the badge coming back after a reload.
   3. Modes: `gpu`, `cpu` (graphics chip disabled; steps 1 to 4 only), and `gpu offline` (every hostname blocked, confirmed by a check fetch to huggingface.co).
   4. It saves popup screenshots to `dev/screenshots/` (gitignored).

## 7. Test results (Dec 4, 2026)

Test workstation: Windows 10 laptop, Intel i5-1135G7 with Iris Xe graphics, 16 GB RAM, Chrome 158, Node 24.

Detector, from `test-detector.mjs`. Chrome gave the same scores where both were run. The detector did not change in v2.1.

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

End to end, from `test-extension.mjs` on v2.1. Timings are from headless Chrome. All checks passed in all three modes.

| Check | GPU | CPU | GPU, offline |
|---|---|---|---|
| Popup appears: first open / reopened while the model loads | 0.6 s / 0.1 s | 0.4 s / not recorded | 0.5 s / 0.1 s |
| First scan, including model load (343-token AI post) | 12.3 s, 100%, badge `100` | 13.9 s, 100%, badge `100` | 13.7 s, 100%, badge `100` |
| Model load: tokenizer + model + warm-up | 0.3 + 7.2 + 2.7 s | 0.3 + 4.5 + 2.6 s (4 threads) | 0.3 + 8.2 + 3.0 s |
| Reopen shows the saved result, and no new scan starts | 0.1 s | 0.1 s | 0.1 s |
| Rescan with the model loaded | 2.8 s | 8.0 s | 2.8 s |
| Same tab, new page: badge cleared and note shown, then the human post scanned | 2%, 11.4 s, badge `2` | not run | 2%, 10.4 s, badge `2` |
| New tab: essay (714 tokens) | 16%, 14.2 s | not run | 16%, 15.4 s |
| Steps 7 to 9: `#fragment` change keeps the result and badge, closing a tab deletes the result, a scan is saved after the popup closed | pass | not run | pass |
| Steps 10 to 16: background scans and badge | pass | not run | pass |

What steps 10 to 16 showed in the GPU run:

1. Popup closed right after the click: the badge was `...` 0.4 s later, then `100`.
2. Tab switch during a scan: seen from the other tab, the essay tab's badge was `...`, then `16`. Its popup then showed the saved 16% result.
3. Two tabs at once: the second popup said "WAITING FOR ANOTHER SCAN TO FINISH ...", and both badges were `...`. Then both showed `100`.
4. The tab moved to another page during its scan: no badge, and the popup showed the changed-page note.
5. A page with about 11 tokens: badge `!`, tooltip "Scan failed: Need more text: got about 11 tokens, need at least 40 (about 30 words). ...", and the popup gave the same reason.
6. Pasted text, popup closed at once: `...` 0.4 s later, then `100`. The popup showed the source as "PASTED TEXT" (350 tokens).
7. Reload: the essay tab's badge was empty. Opening its popup showed the saved result and put `16` back.

Speed varies between runs. In two GPU runs on the same day, the first scan took 22.5 s and 28.7 s. In the other recorded runs it took 9.8 to 14.9 s. The cause is not known.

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

## 9. Open questions for the owner

1. **Wikipedia signs.** The owner decided against them before seeing the corrected counts (section 5, item 19). The options were: a hints panel at the top right; one warning line for strong signs only, such as chatbot leftovers ("as an AI language model"), chatbot link tags (`utm_source=chatgpt.com`) and placeholders ("[Your Name]"); or none.
2. **Per-tab memory defaults.** These can change: "same page" ignores the `#fragment`, a changed page hides the old result and shows a note, pasted-text scans are saved to the current tab, and everything clears when the tab closes or Chrome restarts.

## 10. Ideas for next steps

1. Score all sections in one batched model call, which should cut the map's time.
2. Highlight the AI-looking sections on the page itself. This would need a script injected on click, like the text reader.
3. Calibrate the thresholds on a larger labeled set from the kinds of writing that matter to the owner, such as 50 human and 50 AI texts.
4. Show the section map only on request, to halve scan time for longer texts.

## 11. Release process

1. Bump `version` in `manifest.json`.
2. Run the tests in section 6 and update `README.md` and this file.
3. The repo is public. Before committing, check the staged files for personal details such as local paths, names or email addresses, and scan them for secrets.
4. Commit, tag (`vX.Y-name`, like `v1.0-gpt2`, `v2.0-desklib` and `v2.1-background`), and push `main` and the tag.
5. The commit identity is set in this repo's local git config (a GitHub no-reply address). Leave it as it is.
6. Model files (`*.onnx`, `*.onnx_data`) are gitignored because of GitHub's 100 MB file limit. If the model changes, update its `NOTICE.md` (source, commit, SHA-256) and the README's setup steps.
7. **GitHub push protection.** The first push of v2.0 was blocked with "Mistral AI API Key" at `lib/transformers.min.js:40`. It's a false positive. That file is the unchanged transformers.js 4.3.2 file from npm (same SHA-256, section 4), and line 40 is one minified line of about 180,000 characters. It contains a model class name (`Mistral3For` + `ConditionalGeneration`, written split here so this file doesn't trigger the same block) that has the shape of a Mistral key: 32 letters and digits, next to the word "Mistral". It also contains a public gist link with a 32-character ID. GitHub doesn't say which string it matched. A scan with gitleaks' rules plus AI-provider key patterns found no real key in the history or the working tree. To push, the repo owner opens the unblock link from the push error, chooses "It's a false positive", allows the secret, and pushes within 3 hours ([GitHub docs](https://docs.github.com/en/code-security/secret-scanning/working-with-secret-scanning-and-push-protection/working-with-push-protection-from-the-command-line)). A new transformers.js file can trigger this again.
