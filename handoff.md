# Handoff: Free AI Text Detector

Last updated Dec 4, 2026. Version 2.0.0, git tag `v2.0-desklib`. User-facing docs are in `README.md`; this file is for whoever works on the code next.

## 1. What this is

A Chrome extension (Manifest V3) that checks the current tab, highlighted text or pasted text for AI-generated writing. It's meant as a free, local alternative to Pangram, a paid detector, and it runs only when clicked.

1. **Version 1** (tag `v1.0-gpt2`) scored text with GPT-2 statistics: perplexity, a one-model version of the Binoculars ratio, and burstiness. It couldn't tell clean human essays from AI text (section 5, item 1).
2. **Version 2** (this one) runs a trained detector, `desklib/ai-text-detector-v1.01`, inside Chrome, on the graphics chip when possible and on the processor otherwise.

## 2. Status

1. Version 2 is complete. On Dec 4, 2026 it passed the end-to-end tests in Chrome on the graphics chip, on the processor, and with the internet blocked (section 7).
2. Two choices are waiting on the owner (section 9).
3. The model file (477 MB) is not in git. `README.md` > Setup says how to download and verify it.

## 3. Architecture

```
popup.html / popup.js          reads the tab, shows progress and results
   |   chrome.runtime messages: status, preload, scan
   v
offscreen.html / offscreen.js  hidden page: status, scan queue, 15-minute idle timer
   |   postMessage
   v
engine-worker.js               Web Worker: transformers.js + model, runs detect() from detector.js

offscreen.js -> background.js  "save-result" (per tab), "close-offscreen" (when idle)
background.js                  chrome.storage.session "tab:<id>" = { url, result, savedAt },
                               deleted on chrome.tabs.onRemoved
popup.js                       on open, shows the saved result if the tab is still on that page
```

| From -> to | Message | Purpose |
|---|---|---|
| popup -> offscreen | `status` | Engine state: loaded, device, threads, busy, busy tab |
| popup -> offscreen | `preload` | Start loading the model. Sent as soon as the popup opens. |
| popup -> offscreen | `scan` `{text, source, tabId, url}` | Run a scan. Scans are queued and run one at a time. |
| offscreen -> popup | `loading`, `ready`, `scanning` `{frac, whole}`, `done`, `error` | Progress and results. If no popup is open, these are simply dropped. |
| offscreen -> background | `save-result`, `close-offscreen` | Save a tab's result; close the offscreen page after 15 idle minutes |
| offscreen <-> worker | `load`, `scan`, and events | All model work happens off the main thread |

Why there are so many pieces:

1. A popup is destroyed when it closes, so the model can't live there. The offscreen page keeps it loaded between popups.
2. All of an extension's pages share one main thread. When the model loaded on the offscreen page itself, the popup froze for 49 seconds. Moving it into a Web Worker fixed that: the popup now appears in 0.1 to 0.6 seconds, even while the model loads.
3. Offscreen pages can only use the `chrome.runtime` API, so saving results (`chrome.storage`) and closing the offscreen page are done by `background.js`, which also listens for closed tabs.

## 4. Files

| File | What it does |
|---|---|
| `manifest.json` | Permissions: `activeTab`, `scripting`, `clipboardWrite`, `offscreen`, `storage`. No host permissions. The COOP/COEP keys make extension pages cross-origin isolated, which multi-threaded WebAssembly needs. The CSP allows `wasm-unsafe-eval`. |
| `popup.html`, `popup.css`, `popup.js` | The popup: a 2x2 grid. Reads page text with `chrome.scripting.executeScript` (activeTab), shows progress and results, restores the tab's saved result. |
| `offscreen.html`, `offscreen.js` | Hidden page that owns the worker, tracks engine status, queues scans, sends results to the popup and `background.js`, and asks to be closed after 15 idle minutes (`IDLE_MINUTES`). |
| `engine-worker.js` | Loads the tokenizer and model with transformers.js (WebGPU first, WebAssembly fallback), runs a warm-up pass, then runs scans. |
| `detector.js` | The detection logic, shared by the worker, the popup (labels) and the Node test: text cleanup, sentence splitting, sections, scoring, thresholds. |
| `background.js` | Service worker. Saves and deletes per-tab results, closes the offscreen page when asked. |
| `lib/` | transformers.js 4.3.2 and the ONNX Runtime Web asyncify build (27 MB). Versions and licenses in `lib/NOTICE.md`. |
| `models/desklib-v1.01-int8/` | Tokenizer, config and `NOTICE.md` (sources, commits, SHA-256). `onnx/model_quantized.onnx` is gitignored. |
| `icons/` | Toolbar icons. |
| `dev/` | Test tools and test texts (section 6). Not used by the extension. Leave `dev/` and `.git/` out if the extension is ever zipped for the Chrome Web Store. |

## 5. Key decisions and the evidence behind them

1. **desklib instead of GPT-2.** Once Windows line endings were normalized (they had been inflating GPT-2 perplexity), GPT-2 flagged Paul Graham essays as AI, and no setting of the thresholds separated the test texts. desklib is a trained classifier: DeBERTa-v3-large with mean pooling and a one-logit head, where sigmoid gives P(AI), trained on up to 768 tokens, MIT license.
2. **8-bit model, bundled in the folder.** The full-precision ONNX export (1.7 GB) failed to save to the browser cache and needs WebGPU. The 8-bit conversion (`ns1703/desklib-ai-text-detector-onnx`) agreed with an independent full-precision export to within 0.002 on average (max 0.041) over 53 predictions. It was uploaded by an account with no track record, so it's pinned by commit and SHA-256 and bundled: it can't change or disappear, works offline, and needs no `unlimitedStorage` permission.
3. **Tokenizer and config files.** The tokenizer files are desklib's originals. The ns1703 `tokenizer.json` differed only in float rounding and gave identical tokens on 17 test strings, but the originals are used anyway. `config.json` comes from `GabeuxDev/ai-text-detector-v1.01-onnx` with its `transformers.js_config` entry removed, because the ns1703 upload has no config. Commits are in `models/desklib-v1.01-int8/NOTICE.md`.
4. **transformers.js 4.3.2, not 3.x.** Version 3.7.5 tokenizes the first word of every text differently from the official DeBERTa tokenizer.
5. **The model runs in a Web Worker.** See section 3, item 2.
6. **No `progress_callback` while loading.** In an A/B test it made loading 5 to 10 times slower: 6.1 s vs 59.8 s on the main thread, 5.9 s vs 32.1 s in the worker. The popup shows a sweeping animation instead of a percentage.
7. **WebGPU first, WebAssembly fallback.** If `navigator.gpu.requestAdapter()` returns an adapter, WebGPU is tried. If the model fails to load on it, the worker falls back to WebAssembly, which uses 4 threads on the test workstation thanks to cross-origin isolation.
8. **The whole-text score is the verdict.** Reading the whole text at once tested most reliably, so it decides the verdict. The section map (about 300-token sections, never over 500) is labeled "rough". A section closes at a paragraph break only once it's 3/4 full, and a short tail is merged into the previous section. An earlier version closed sections at any paragraph break past 150 tokens. That cut long texts into many small sections and caused false alarms: Paul Graham's "Early Work" had 3 false AI sections, and now has none.
9. **Long texts.** Over 760 tokens, the text is read in parts of about 500 tokens, and the verdict is their length-weighted average. A scan covers at most 2,048 tokens.
10. **Thresholds: 0.9 for AI, 0.5 for uncertain.** Conservative on purpose, because calling human writing AI is the costly mistake. Two human essays scored 0.84 and 0.85, so the 0.9 line matters.
11. **Text cleanup.** Line endings, non-breaking and thin spaces, and zero-width characters are normalized. Curly quotes are left alone: in testing, straightening them barely changed scores (0.017 vs 0.019).
12. **Per-tab memory.** Stored in `chrome.storage.session` under `tab:<id>` as `{url, result, savedAt}`, with each section's text trimmed to 300 characters. A saved result is shown only if the tab is still on the same URL, ignoring the `#fragment`. Otherwise the popup says "THIS TAB HAS CHANGED PAGE SINCE ITS LAST SCAN." A scan that finishes after the popup closes is still saved.
13. **Popup layout.** It follows a design reference the owner supplied: dark grid, monospace uppercase labels, segmented bar, outlined buttons. The owner asked for less on screen, so it's down to four panels: AI share of text, whole-text score, text details and actions. The gauge, signal list, section list and footer were removed. Colors: AI `#ff5a4f` (red), uncertain `#f5b942` (amber), human `#3ccf88` (green). The top border and the score panel take the verdict's color.

## 6. How to test

Commands are in `README.md` > Testing. In short: `cd dev`, `npm install`, `npm run corpus`, then the test scripts.

1. `fetch-corpus.mjs` downloads the human-written test texts and builds two half-human, half-AI texts. Human texts aren't committed because they belong to their authors. Sources are in `dev/corpus/README.md`.
2. `test-detector.mjs` runs `detector.js` in Node with the bundled model on every text in `dev/corpus/`.
3. `test-extension.mjs` loads the real extension into a fresh, headless Chrome profile with puppeteer-core. It serves test articles from a local server (127.0.0.1 only) and clicks the toolbar button with `triggerAction`. It checks: popup speed, first scan, the saved result on reopen, the model staying loaded, a changed page, a new tab, a `#fragment` change, closing a tab, and a scan that finishes after the popup closes. Modes: `gpu`, `cpu` (graphics chip disabled), and `gpu offline` (every hostname blocked).

## 7. Test results (Dec 4, 2026)

Test workstation: Windows 10 laptop, Intel i5-1135G7 with Iris Xe graphics, 16 GB RAM, Chrome 158, Node 24.

Detector, from `test-detector.mjs`. Chrome gave the same scores where both were run.

| Text | Written by | Whole-text P(AI) | Verdict | Section map | AI share |
|---|---|---|---|---|---|
| `ai_blog`, `ai_essay`, `ai_original`, `ai_personal`, `ai_report` | AI | 1.000 each | Likely AI | all AI | 100% |
| `human_substack` (Pangram: 100% human) | Human | 0.019 | Likely human | 0.01, 0.03 | 0% |
| `human_pg_early` | Human | 0.158 | Likely human | 0.04, 0.12, 0.19 | 0% |
| `human_pg_goodtaste` | Human | 0.844 | Uncertain | 0.98 (AI), 0.12, 0.61 | 32% |
| `human_pg_think` | Human | 0.854 | Uncertain | 0.88, 0.60, 0.16 | 0% |
| `mixed_pg_then_ai` | Half each | 1.000 | Likely AI | 0.88, 1.00 (AI) | 60% |
| `mixed_ai_then_pg` | Half each | 1.000 | Likely AI | 1.00 (AI), 0.99 (AI) | 100% |

An earlier, informal run used a copy of `human_pg_think` that an extraction bug had cut off at 531 words, and it scored 0.373. The fixed 600-word copy scores 0.854. The same fix (decoding the site as Windows-1252) moved `human_pg_early` from 0.113 to 0.158.

End to end, from `test-extension.mjs`. Timings are from headless Chrome:

| Check | GPU | CPU | GPU, offline |
|---|---|---|---|
| Popup appears: first open / reopened during loading | 0.5 s / 0.1 s | 0.4 s / 0.1 s | 0.4 s / 0.1 s |
| First scan, including model load (343-token AI post) | 13.8 s, 100% | 15.3 s, 100% | 18.5 s, 100% |
| Model load: tokenizer + model + warm-up | 0.2 + 7.9 + 3.4 s | 0.4 + 6.6 + 2.5 s (4 threads) | 0.3 + 11.6 + 3.6 s |
| Reopen shows the saved result | 0.1 s | 0.1 s | 0.1 s |
| Rescan with the model loaded | 3.2 s | 8.2 s | 2.8 s |
| Same tab, new page: note shown, then human post scanned | 2%, 14.3 s | not run | 2%, 11.8 s |
| New tab: essay (714 tokens) | 16%, 15.7 s | not run | 16%, 14.6 s |
| `#fragment` change keeps the result / closing a tab deletes it / scan saved after the popup closed | pass / pass / pass | not run | pass / pass / pass |

In every run, pages were cross-origin isolated and the browser cache held nothing (the model is read from the extension folder). In the offline run, a check fetch to huggingface.co was confirmed blocked.

## 8. Known limitations

1. Polished human essays can land in "Uncertain", close to the AI line (0.84 and 0.85 above).
2. The section map can flag human passages. The opening of "Good Taste" scores 0.98 as a section, both alone and inside a mixed text.
3. A mixed text pushes the whole-text score to 100%. Only the map shows the split, and only sometimes.
4. Speed: texts over 300 tokens are read twice (whole text, then sections), so a 600-word text takes about 15 s on Iris Xe graphics, and longer on the processor.
5. A scan covers at most 2,048 tokens. The popup shows "FIRST PART ONLY" when it cuts.
6. Only tested on English, and on 11 test texts. That's a sanity check, not an accuracy rate.
7. Some pages can't be read: Chrome's own pages, the Chrome Web Store, and pages that draw text on a canvas (like Google Docs). Pasting works for those.

## 9. Open questions for the owner

1. **Top-right panel.** It shows the whole-text score as a placeholder. The options are:
   1. Keep the whole-text score.
   2. Remove the panel so "AI share of text" spans the top.
   3. Bring back GPT-2 just for a perplexity number.
2. **Per-tab memory defaults.** These can change: "same page" ignores the `#fragment`, a changed page hides the old result and shows a note, pasted-text scans are saved to the current tab, and everything clears when the tab closes or Chrome restarts.

## 10. Ideas for next steps

1. Score all sections in one batched model call, which should cut the map's time.
2. Highlight the AI-looking sections on the page itself. This would need a script injected on click, like the text reader.
3. Calibrate the thresholds on a larger labeled set from the kinds of writing that matter to the owner, such as 50 human and 50 AI texts.
4. Show the section map only on request, to halve scan time for longer texts.

## 11. Release process

1. Bump `version` in `manifest.json`.
2. Run the tests in section 6 and update `README.md` and this file.
3. The repo is public. Before committing, check the staged files for personal details such as local paths, names or email addresses.
4. Commit, tag (`vX.Y-name`, like `v1.0-gpt2` and `v2.0-desklib`), and push `main` and the tag.
5. The commit identity is set in this repo's local git config (a GitHub no-reply address). Leave it as it is.
6. Model files (`*.onnx`, `*.onnx_data`) are gitignored because of GitHub's 100 MB file limit. If the model changes, update its `NOTICE.md` (source, commit, SHA-256) and the README's setup steps.
