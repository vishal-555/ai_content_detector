# Free AI Text Detector (Chrome extension)

Click the icon on any tab to check its text for AI-generated writing. A trained detector model runs inside Chrome, on the graphics chip when it can and on the processor otherwise. No API key, no account, and scans work offline: the text never leaves your workstation.

This is version 2.2, built on the desklib AI text detector. Version 1 (a GPT-2 based scorer) is kept under the git tag `v1.0-gpt2`.

## Setup

The model file (477 MB) is too big for GitHub, so it isn't in this repo. Download it once after cloning.

1. Download the model into `models/desklib-v1.01-int8/onnx/`. The link is pinned to the exact upload that was tested.
   ```
   curl -L --create-dirs -o models/desklib-v1.01-int8/onnx/model_quantized.onnx https://huggingface.co/ns1703/desklib-ai-text-detector-onnx/resolve/c70d913faedf75bd47f0dca342f43f1165ee9595/onnx/model_quantized.onnx
   ```
   In Windows PowerShell, type `curl.exe` instead of `curl`.
2. Check the file. Its SHA-256 must be `43f000b3d291d9124c59e92533cc76d55bbebc40ea4019ebc6ca8f0795acf238`.
   1. Windows PowerShell: `Get-FileHash models\desklib-v1.01-int8\onnx\model_quantized.onnx`
   2. macOS: `shasum -a 256 models/desklib-v1.01-int8/onnx/model_quantized.onnx`
   3. Linux: `sha256sum models/desklib-v1.01-int8/onnx/model_quantized.onnx`
3. Open `chrome://extensions` and turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick this folder.
5. Pin the extension (puzzle icon, then the pin).

After changing or updating any file here, click the reload icon on the extension's card in `chrome://extensions`. Upgrading from version 1 needs this too, since version 2 changed the extension's permissions.

## Use

1. Open a tab, click the icon, then **Scan this tab**. It reads the first of these that it finds:
   1. The text you highlighted.
   2. The text box that has the cursor, if it holds text. For example, the box on another website where you pasted a text. A box counts only while the cursor is in it. In editors that make each paragraph its own box, such as Notion, the page is read instead.
   3. The page's main article.
   4. The whole page.
2. Check the READ line under the result. It shows how many words were scanned and how the text starts. If it's not the text you meant, highlight the text and scan again, or paste it into the extension's box.
3. You don't have to wait with the popup open. Close it, change tabs or use another app: the scan keeps running, and the icon shows how it's going (see the table below).
4. For Google Docs, PDFs or anything it can't read, paste the text into the box and click **Scan pasted text**. This scan also keeps running after you close the popup.
5. **Compare on Pangram** copies the text to your clipboard and opens pangram.com, so you can paste it into their free checker for a second opinion.

The toolbar icon shows the scan of the tab you're looking at:

| Icon | Meaning |
|---|---|
| `...` on amber | The scan is running, or waiting for another tab's scan to finish. Scans run one at a time. |
| A number, for example `97` | Done. It's the whole-text AI probability, in the verdict color: red = likely AI, amber = uncertain, green = likely human. Hover the icon to read the verdict. |
| `!` on red | The scan failed, for example because the text was too short. Open the popup to see why. |

Each tab has its own symbol. On another tab, the icon shows that tab's own state.

Speed, measured in testing on a laptop with Intel Iris Xe graphics:

1. The model starts loading as soon as you open the popup and stays loaded for 15 minutes after your last scan. Loading usually takes about 8 to 15 seconds. Some test runs were slower overall, and the first scan then took up to 29 seconds.
2. Once it's loaded, a 300-word post takes about 3 seconds on the graphics chip (7 to 9 on the processor). A 500 to 600-word article takes about 10 to 16 seconds on the graphics chip, because the section map reads the text a second time in pieces. The verdict shows up before the map.

## Reading the result

| Panel | What it shows |
|---|---|
| **AI probability** (top) | The main result: the model's probability that the text is AI-written, from reading the whole text at once. 90% or more is "Likely AI-generated", 50% to 89% is "Uncertain", under 50% is "Likely human-written". Under it is a rough section map: the text is cut into sections of about 300 tokens (about 250 words), and each section is scored on its own (red = AI, amber = unsure, green = human). Hover a bar to read its section. While a scan runs, the bar shows its progress. Under 150 words, "SHORT TEXT: LESS RELIABLE" appears under the verdict and in the icon's tooltip. |
| **Text details** (bottom left) | The READ line (how many words were scanned and how the text starts), the length in tokens, the number of sections, where the text came from (SELECTION, TEXT BOX, MAIN CONTENT, WHOLE PAGE or PASTED TEXT), and whether the model runs on the graphics chip (GPU) or the processor (CPU). |
| **Actions** (bottom right) | The scan buttons and Compare on Pangram. |

1. The whole-text score is the result to go by. The section map is rougher, because a section gives the model less text to judge.
2. A text that is part human and part AI usually gets a high whole-text score. The map is where you can see which part looks AI-written.
3. A text under about 350 words usually has only one section, so it gets no map. The popup says so.
4. Texts up to about 760 tokens (about 630 words) are read in one pass. Longer texts are read in parts of about 500 tokens, and the whole-text score is their average, weighted by length.
5. Up to 2,048 tokens (about 1,700 words) are analyzed per scan. For longer texts, "FIRST PART ONLY" appears next to the token count.
6. Under about 40 tokens (about 30 words) the scan fails and asks for more text. Under 150 words, results are much less reliable, and the popup and the icon's tooltip say so.

## Saved results

Each tab remembers its last result until you close the tab, so reopening the popup shows it again, marked "SAVED" with the time and with its READ line. A failed scan is remembered the same way, with the reason and what it read.

1. A result belongs to the page it came from. If the tab has moved to a different page since, the popup shows a note instead of the old result, and the icon shows nothing. Changes after `#` in the address (jumping around within a page) count as the same page.
2. If a tab changes page while its scan runs, the result is saved for the old page and doesn't show on the new one.
3. After a page reload, Chrome clears the icon. The result still applies, because the address is the same: the popup shows it, and opening the popup puts the score back on the icon.
4. A pasted-text scan is saved to the tab you were on when you ran it.
5. Results are kept in memory only (Chrome's session storage). They're gone when you close the tab, reload the extension or restart Chrome.

## Accuracy

Tested Dec 2026 on 11 texts. That's a sanity check, not a measured accuracy rate.

1. All 5 AI-written test texts scored 100% (Likely AI-generated), including one written to imitate a casual personal essay.
2. Human-written: a recent Substack post scored 2% (Pangram also rated it 100% human) and Paul Graham's essay "Early Work" scored 16%. Two other Paul Graham essays scored 84% and 85%: "Uncertain", just under the 90% line for AI. Polished essay writing was the hardest case in these tests.
3. Mixed texts (half Paul Graham, half AI) scored 100% as a whole. The section map found the AI half in one of the two tests. In the other, it also marked the human half as AI.

## Limitations

1. Treat the score as a hint, never as proof. Don't use it on its own to accuse anyone of using AI.
2. It has only been tested on English text.
3. Like other AI detectors, it can be fooled by AI text that has been paraphrased or "humanized", and it can wrongly flag formal or non-native English writing.
4. Text with few full sentences, such as lists, settings or specifications, gives the model little to judge. In one test, an AI-written text that was mostly lists (instructions and device details) scored 12%, "Likely human-written".
5. A text box counts only while the cursor is in it. Text inside a frame (a page shown inside the page) can't be read, even when highlighted. Paste that text instead.

## Privacy

1. The extension reads a tab only when you click **Scan this tab** (Chrome's `activeTab` permission). It can't see your pages otherwise.
2. Scanning needs no internet connection: the model and all code are in this folder, and downloading models is switched off in the code. This was tested with every website blocked.
3. The only button that goes online is **Compare on Pangram**, which opens pangram.com. It copies the text to your clipboard, and you decide whether to paste it there.

## How it works

1. The detector is `desklib/ai-text-detector-v1.01` (MIT license), a DeBERTa-v3-large model fine-tuned to tell human from AI writing. The extension uses an 8-bit copy of it, bundled in `models/`, so nothing is downloaded while you use it and the model can't change underneath you. The 8-bit copy agreed with the full-precision model to within 0.002 on average in testing.
2. It runs with transformers.js and ONNX Runtime Web: on the graphics chip through WebGPU when Chrome offers it, otherwise on the processor with multi-threaded WebAssembly.
3. When you click a scan button, the background script (`background.js`) reads the text and hands it to a hidden offscreen page. The model runs there, in a background thread, so it stays loaded between popups and the popup doesn't freeze while it loads. The popup only shows the progress, so closing it doesn't stop a scan. After 15 minutes without a scan, the hidden page closes and frees the memory.
4. Before scoring, invisible characters and line endings are normalized, since they say nothing about who wrote the text.

More detail, with the reasons behind each decision, is in `handoff.md`.

## Testing

The `dev/` folder has the test tools. They were run with Node.js 24, and the Chrome test needs Chrome installed.

1. `cd dev`, then `npm install`.
2. `npm run corpus` downloads the human-written test texts. They belong to their authors, so they aren't in the repo.
3. `npm run test:detector` scores every test text with Node, using the extension's own code and model.
4. `npm run test:extension` runs the real extension in Chrome: scans, saved results, tab changes, the model staying loaded, the icon symbols, text boxes, the READ line and the short-text warning. It also checks that a scan finishes when you close the popup at once, change tabs, or start two scans together. `npm run test:extension:cpu` tests the processor fallback, and `npm run test:extension:offline` runs with every website blocked. If Chrome isn't in the default Windows location, set `CHROME_PATH`.

## Versions

1. `v2.2-textbox`: this version. Scans read the text box that has the cursor, the popup shows what each scan read, and it warns when a text has under 150 words.
2. `v2.1-background`: scans keep running after the popup closes, the icon shows their progress, and the result is in one panel.
3. `v2.0-desklib`: the first desklib version, with a four-panel popup.
4. `v1.0-gpt2`: the earlier GPT-2 based scorer. Instead of a bundled model, it downloads GPT-2 (about 130 MB) from Hugging Face on first use. Run `git checkout v1.0-gpt2` to try it.

## Credits

1. Model: [desklib/ai-text-detector-v1.01](https://huggingface.co/desklib/ai-text-detector-v1.01) (MIT), 8-bit conversion [ns1703/desklib-ai-text-detector-onnx](https://huggingface.co/ns1703/desklib-ai-text-detector-onnx). Sources and checksums: `models/desklib-v1.01-int8/NOTICE.md`.
2. [transformers.js](https://github.com/huggingface/transformers.js) 4.3.2 (Apache-2.0) and ONNX Runtime Web (MIT). See `lib/NOTICE.md`.
