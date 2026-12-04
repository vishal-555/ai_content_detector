# Free AI Text Detector (Chrome extension)

Runs only when you click it. Everything runs locally in your browser - no API key, no account, and no text sent anywhere.

## Install
1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and pick this folder
4. Pin the extension (puzzle icon -> pin)

After changing any file here, click the reload icon on the extension's card in `chrome://extensions`.

## Use
- Open a tab and click the icon -> **Scan this tab**. It reads the page's main article, or only the text you highlighted.
- For Google Docs, PDFs or anything it can't read, paste the text into the box -> **Scan pasted text**.
- **Compare on Pangram** copies the text to your clipboard and opens pangram.com. Paste it into their free daily scan to get a second opinion.
- The first run downloads the GPT-2 model (about 130 MB) from Hugging Face. Keep the popup open while it downloads. After that it's cached and each scan takes a few seconds.

## Reading the result
- **AI share of text** works like Pangram's result. The text is split into sections of about 150 tokens (roughly 110 words), cut at sentence and paragraph breaks. Each section is scored, and the headline number is the share of the text in sections that look AI-written.
- The bar is a map of the text from start to end: bright = AI, grey = unsure, dark = human. Hover a bar to see its section.
- **Sections** lists each section with its score (0-100). Hover a row to read the section.
- The verdict comes from the AI share: 0% = human written, under 34% = mostly human, under 67% = mixed, under 100% = mostly AI, 100% = AI generated.
- Up to about 2,000 tokens (roughly 1,500 words) are analyzed per scan.

## How it works
It scores the text with a small language model (GPT-2) and combines three signals:
1. **Perplexity** - how predictable the text is. AI text is usually very predictable.
2. **Surprise ratio** - perplexity compared with the model's expected surprise. This is a one-model version of the "Binoculars" method.
3. **Burstiness** - how much predictability varies across the text. Human writing varies more.

Before scoring, typography is normalized (line endings, non-breaking spaces, curly quotes), since it says nothing about who wrote the text.

## Limitations (read this)
- It's much less accurate than Pangram. In testing (Dec 2026) it called a casual human Substack post human, matching Pangram, but it flagged two of three Paul Graham essays as mostly or fully AI. Clear, plain human writing looks "predictable" to GPT-2, and no setting of the thresholds fixed that.
- Under ~150 words, results are unreliable. Single sections are noisier than the whole text.
- Formal, technical or non-native-English human writing can get false "AI" results. AI text that's been paraphrased or "humanized" can get past it.
- Treat the score as a hint, never as proof.

## Tuning
Thresholds live in `scorer.js`: `AI_THRESHOLD` / `UNSURE_THRESHOLD` for sections, and the centers (`35` and `0.83`) in `signals()`. To calibrate, scan about 10 texts you know are human and 10 you know are AI, then move the values to sit between the two groups.

## Possible upgrade: a trained detector
`desklib/ai-text-detector-v1.01` (MIT license) is a trained detector that ran in this browser in testing. Use the community int8 ONNX conversion `ns1703/desklib-ai-text-detector-onnx` (477 MB) pinned to commit `c70d913faedf75bd47f0dca342f43f1165ee9595`, with transformers.js v4. It needs a `config.json` (that repo has none) and the `unlimitedStorage` permission for caching.
