// Shared scoring logic. Works in the browser (extension) and in Node (for testing).
//
// Method (zero-shot, no training data needed):
//   1. Perplexity  - how "surprised" a small language model (GPT-2) is by the text.
//      AI text tends to pick likely words, so it scores LOW perplexity.
//   2. Burstiness  - how much perplexity varies from passage to passage.
//      Humans mix plain and surprising passages; AI text is more uniform.
//   3. Surprise ratio - perplexity divided by the model's own expected surprise
//      (entropy). This is a single-model version of the "Binoculars" method and
//      corrects for topics that are simply hard/easy to predict.
//
// Pangram-style sections: every token is scored once, in context. The text is then
// split into sections (about 150 tokens, cut at sentence or paragraph breaks), each
// section gets its own score, and we report what share of the text looks AI-written.

export const WINDOW = 256;          // tokens per model call
const CONTEXT = 64;                 // overlap, so the start of each window still has context
const STEP = WINDOW - CONTEXT;      // new tokens scored per model call
export const MAX_TOKENS = 2048;     // cap work per click (about 1,500 words)
const MIN_TOKENS = 50;
const BLOCK = 32;                   // tokens per block for burstiness
const SECTION_TARGET = 150;         // close a section once it has this many tokens
const SECTION_MIN = 80;             // ...or at a paragraph break once it has at least this many

// Section score cut-offs (0-100). Tune these with your own known samples (see README).
export const AI_THRESHOLD = 60;     // at or above: section looks AI-written
export const UNSURE_THRESHOLD = 45; // between the two: uncertain

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sig = (x) => 1 / (1 + Math.exp(-x));

function logSoftmaxStats(row, target) {
  let max = -Infinity;
  for (let i = 0; i < row.length; i++) if (row[i] > max) max = row[i];
  let sum = 0;
  for (let i = 0; i < row.length; i++) sum += Math.exp(row[i] - max);
  const logZ = max + Math.log(sum);
  let entropy = 0;
  for (let i = 0; i < row.length; i++) {
    const lp = row[i] - logZ;
    entropy -= Math.exp(lp) * lp;
  }
  return { nll: logZ - row[target], entropy };
}

// Split into sentences. Whitespace is moved to the START of the next sentence,
// because GPT-2 tokens carry their leading space (" word"), so tokenizing the
// pieces separately gives the same tokens as tokenizing the whole text.
function splitUnits(text) {
  const seg = new Intl.Segmenter('en', { granularity: 'sentence' });
  const units = [];
  let carry = '';
  for (const { segment } of seg.segment(text)) {
    const core = segment.replace(/\s+$/, '');
    if (!core.trim()) { carry += segment; continue; }
    units.push({ text: carry + core, para: units.length === 0 || /\n/.test(carry) });
    carry = segment.slice(core.length);
  }
  return units;
}

// Turn per-token surprise values into the three signals and a 0-100 score.
function signals(nll, ent, a, b) {
  const n = [], e = [];
  for (let i = Math.max(a, 1); i < b; i++) { n.push(nll[i]); e.push(ent[i]); }
  if (n.length === 0) return null;
  const meanNll = mean(n);
  const perplexity = Math.exp(meanNll);
  const ratio = meanNll / mean(e);

  const blockPpl = [];
  for (let i = 0; i + BLOCK <= n.length; i += BLOCK) blockPpl.push(Math.exp(mean(n.slice(i, i + BLOCK))));
  let burstiness = 0;
  if (blockPpl.length >= 2) {
    const m = mean(blockPpl);
    burstiness = Math.sqrt(mean(blockPpl.map((p) => (p - m) ** 2))) / m;
  }

  // Rough defaults for GPT-2 small - see README for how to calibrate them.
  const sPpl = sig((Math.log(35) - Math.log(perplexity)) * 3);              // low ppl -> AI
  const sRatio = sig((0.83 - ratio) * 12);                                 // low ratio -> AI
  const sBurst = blockPpl.length >= 3 ? sig((0.45 - burstiness) * 8) : 0.5; // uniform -> AI
  const score = Math.round(100 * (0.45 * sRatio + 0.35 * sPpl + 0.20 * sBurst));
  return { score, perplexity, ratio, burstiness };
}

function labelFor(score) {
  if (score >= AI_THRESHOLD) return 'ai';
  if (score >= UNSURE_THRESHOLD) return 'unsure';
  return 'human';
}

function verdictFor(aiShare) {
  if (aiShare === 0) return 'Human written';
  if (aiShare < 0.34) return 'Mostly human';
  if (aiShare < 0.67) return 'Mixed';
  if (aiShare < 1) return 'Mostly AI';
  return 'AI generated';
}

// Typography is not evidence of authorship, but GPT-2 finds rare characters very
// "surprising", which would push scores toward human. Normalize them first.
export function normalizeText(text) {
  return text
    .replace(/\r\n?/g, '\n')                       // Windows line endings
    .replace(/[    ]/g, ' ')  // non-breaking / thin spaces
    .replace(/[​-‍⁠﻿]/g, '')  // zero-width characters
    .replace(/[‘’‛′]/g, "'")  // curly single quotes / apostrophes
    .replace(/[“”‟″]/g, '"')  // curly double quotes
    .replace(/[ \t]+\n/g, '\n')                    // trailing spaces on lines
    .replace(/\n{3,}/g, '\n\n')                    // runs of blank lines
    .trim();
}

export async function scoreText(text, { tokenizer, model, Tensor }, onProgress = () => {}) {
  // 1. Sentences -> tokens, remembering where each sentence sits in the token list.
  const ids = [];
  const spans = [];
  let truncated = false;
  for (const u of splitUnits(normalizeText(text))) {
    let t = tokenizer.encode(u.text, { add_special_tokens: false });
    if (ids.length + t.length > MAX_TOKENS) { truncated = true; t = t.slice(0, MAX_TOKENS - ids.length); }
    if (t.length > SECTION_TARGET * 2) {
      // A very long "sentence" (e.g. no punctuation): cut it into section-sized pieces.
      for (let i = 0; i < t.length; i += SECTION_TARGET) {
        const piece = t.slice(i, i + SECTION_TARGET);
        spans.push({ a: ids.length, b: ids.length + piece.length, para: u.para && i === 0, text: tokenizer.decode(piece) });
        ids.push(...piece);
      }
    } else if (t.length) {
      spans.push({ a: ids.length, b: ids.length + t.length, para: u.para, text: truncated ? tokenizer.decode(t) : u.text });
      ids.push(...t);
    }
    if (truncated) break;
  }
  if (ids.length < MIN_TOKENS) {
    throw new Error(`Need more text: got ${ids.length} tokens, need at least ${MIN_TOKENS} (about 40 words). 150+ words is much more reliable.`);
  }

  // 2. Score every token once, in context, with overlapping windows.
  const n = ids.length;
  const nll = new Float32Array(n).fill(NaN);
  const ent = new Float32Array(n).fill(NaN);
  const windows = Math.ceil((n - 1) / STEP);
  for (let w = 0, s = 1; s < n; w++, s += STEP) {
    const start = Math.max(0, s - CONTEXT);
    const end = Math.min(n, s + STEP);
    const chunk = ids.slice(start, end);
    const input_ids = new Tensor('int64', BigInt64Array.from(chunk.map(BigInt)), [1, chunk.length]);
    const attention_mask = new Tensor('int64', new BigInt64Array(chunk.length).fill(1n), [1, chunk.length]);
    const { logits } = await model({ input_ids, attention_mask });
    const V = logits.dims[2];
    const data = logits.data;
    for (let t = s; t < end; t++) {
      const pos = t - 1 - start; // logits at pos predict the token at pos + 1
      const r = logSoftmaxStats(data.subarray(pos * V, (pos + 1) * V), ids[t]);
      nll[t] = r.nll;
      ent[t] = r.entropy;
    }
    onProgress((w + 1) / windows);
  }

  // 3. Group sentences into sections and score each one.
  const groups = [];
  let cur = null;
  for (const sp of spans) {
    const size = cur ? cur.b - cur.a : 0;
    if (cur && (size >= SECTION_TARGET || (sp.para && size >= SECTION_MIN))) { groups.push(cur); cur = null; }
    if (!cur) cur = { a: sp.a, b: sp.b, text: '' };
    cur.b = sp.b;
    cur.text += sp.text;
  }
  if (cur) {
    // A short tail is too noisy on its own, so fold it into the previous section.
    if (groups.length && cur.b - cur.a < SECTION_MIN / 2) {
      const last = groups[groups.length - 1];
      last.b = cur.b;
      last.text += cur.text;
    } else groups.push(cur);
  }

  const sections = groups.map((g) => {
    const s = signals(nll, ent, g.a, g.b);
    return { start: g.a, end: g.b, tokens: g.b - g.a, text: g.text.trim(), score: s.score, label: labelFor(s.score), perplexity: +s.perplexity.toFixed(1) };
  });
  const share = (label) => sections.filter((s) => s.label === label).reduce((x, s) => x + s.tokens, 0) / n;
  const aiShare = share('ai');
  const overall = signals(nll, ent, 0, n);

  return {
    aiShare: +aiShare.toFixed(3),
    unsureShare: +share('unsure').toFixed(3),
    verdict: verdictFor(aiShare),
    sections,
    score: overall.score,                  // whole-text score, as before
    perplexity: +overall.perplexity.toFixed(1),
    ratio: +overall.ratio.toFixed(3),
    burstiness: +overall.burstiness.toFixed(2),
    tokensAnalyzed: n,
    truncated,
  };
}
