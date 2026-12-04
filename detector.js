// AI text detection with the desklib model (a fine-tuned DeBERTa-v3-large).
// Works in the browser (offscreen.js) and in Node (for testing).
//
// 1. Whole-text verdict (the main result): the model reads the whole text at once,
//    up to ~760 tokens. That is what tested most reliably. Longer texts are read in
//    ~500-token parts, and the parts are averaged, weighted by length.
// 2. Section map (rougher): the text is cut into ~300-token sections at sentence and
//    paragraph breaks, and each section is scored on its own to show where the
//    AI-looking parts are. Less text gives the model less to go on, so a single
//    section is noisier than the whole-text verdict.

export const MAX_TOKENS = 2048;   // cap per scan (about 1,700 words of English prose)
const MIN_TOKENS = 40;
const MODEL_MAX = 768;            // the model was trained on up to 768 tokens
const WHOLE_MAX = 760;            // leaves room for the [CLS] and [SEP] tokens
const SECTION_TARGET = 300;       // section size for the map
const SECTION_CAP = 500;
const PART_TARGET = 500;          // part size when a text is too long to read at once

// Probability cut-offs. Set conservatively: calling human writing "AI" is the costly mistake.
export const AI_AT = 0.9;
export const UNSURE_AT = 0.5;

export function labelFor(p) {
  if (p >= AI_AT) return 'ai';
  if (p >= UNSURE_AT) return 'unsure';
  return 'human';
}
const VERDICTS = { ai: 'Likely AI-generated', unsure: 'Uncertain', human: 'Likely human-written' };
export const verdictFor = (p) => VERDICTS[labelFor(p)];

// Clean up invisible characters and line endings that say nothing about who wrote the text.
export function normalizeText(text) {
  return text
    .replace(/\r\n?/g, '\n')                       // Windows line endings
    .replace(/[\u00a0\u2007\u202f\u2009]/g, ' ')   // non-breaking and thin spaces
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')   // zero-width characters
    .replace(/[ \t]+\n/g, '\n')                    // trailing spaces on lines
    .replace(/\n{3,}/g, '\n\n')                    // runs of blank lines
    .trim();
}

// Split into sentences, keeping the whitespace before each sentence attached to it.
function splitSentences(text) {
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

const countTokens = (tokenizer, text) => tokenizer.encode(text, { add_special_tokens: false }).length;

// A "sentence" longer than a section (e.g. text without punctuation) is cut at word breaks.
function splitLong(unit, n, tokenizer) {
  const words = unit.text.match(/\s*\S+/g) || [unit.text];
  const per = Math.ceil(words.length / Math.ceil(n / SECTION_TARGET));
  const out = [];
  for (let i = 0; i < words.length; i += per) {
    const text = words.slice(i, i + per).join('');
    out.push({ text, para: unit.para && i === 0, n: countTokens(tokenizer, text) });
  }
  return out;
}

// Group sentences into chunks of about `target` tokens, never more than `cap`.
// A chunk may end early at a paragraph break, but only once it is 3/4 full.
function group(units, target, cap) {
  const out = [];
  let cur = null;
  for (const u of units) {
    if (cur && (cur.n >= target || cur.n + u.n > cap || (u.para && cur.n >= target * 0.75))) { out.push(cur); cur = null; }
    cur ??= { text: '', n: 0 };
    cur.text += u.text;
    cur.n += u.n;
  }
  if (cur) {
    const last = out[out.length - 1];
    // A short tail is too little to judge on its own, so fold it into the previous chunk.
    if (last && cur.n < target / 2 && last.n + cur.n <= cap) { last.text += cur.text; last.n += cur.n; }
    else out.push(cur);
  }
  return out;
}

async function probabilityAI({ tokenizer, model }, text) {
  const inputs = tokenizer(text, { truncation: true, max_length: MODEL_MAX });
  const { logits } = await model(inputs);
  return 1 / (1 + Math.exp(-logits.data[0]));
}

// onProgress({ frac, whole }) - `whole` is set as soon as the whole-text verdict is known.
export async function detect(text, engine, onProgress = () => {}) {
  const t0 = performance.now();
  const units = [];
  let total = 0;
  let truncated = false;
  for (const u of splitSentences(normalizeText(text))) {
    const n = countTokens(engine.tokenizer, u.text);
    for (const piece of n > SECTION_TARGET ? splitLong(u, n, engine.tokenizer) : [{ ...u, n }]) {
      if (total + piece.n > MAX_TOKENS && total > 0) { truncated = true; break; }
      units.push(piece);
      total += piece.n;
    }
    if (truncated) break;
  }
  if (total < MIN_TOKENS) {
    throw new Error(`Need more text: got about ${total} tokens, need at least ${MIN_TOKENS} (about 30 words). 150+ words is much more reliable.`);
  }

  const readsWhole = total <= WHOLE_MAX;
  let whole;
  let chunks;
  let done = 0;
  let passes;
  if (readsWhole) {
    // Whole text in one pass, then a rougher map from ~300-token sections.
    chunks = total >= SECTION_TARGET ? group(units, SECTION_TARGET, SECTION_CAP) : [];
    passes = 1 + (chunks.length > 1 ? chunks.length : 0);
    whole = await probabilityAI(engine, units.map((u) => u.text).join(''));
    onProgress({ frac: ++done / passes, whole });
    if (chunks.length > 1) {
      for (const c of chunks) { c.p = await probabilityAI(engine, c.text); onProgress({ frac: ++done / passes, whole }); }
    } else {
      chunks = [{ text: units.map((u) => u.text).join(''), n: total, p: whole }];
    }
  } else {
    // Too long for one pass: read ~500-token parts and average them by length.
    chunks = group(units, PART_TARGET, WHOLE_MAX);
    passes = chunks.length;
    for (const c of chunks) { c.p = await probabilityAI(engine, c.text); onProgress({ frac: ++done / passes }); }
    whole = chunks.reduce((a, c) => a + c.p * c.n, 0) / total;
  }

  let pos = 0;
  const sections = chunks.map((c) => {
    const s = { text: c.text.trim(), tokens: c.n, start: pos, end: pos + c.n, p: +c.p.toFixed(3), label: labelFor(c.p) };
    pos += c.n;
    return s;
  });
  const share = (label) => sections.filter((s) => s.label === label).reduce((a, s) => a + s.tokens, 0) / total;
  const label = labelFor(whole);
  return {
    pAI: +whole.toFixed(3),
    label,
    verdict: VERDICTS[label],
    sections,
    aiShare: +share('ai').toFixed(3),
    unsureShare: +share('unsure').toFixed(3),
    tokens: total,
    truncated,
    readsWhole,
    seconds: +((performance.now() - t0) / 1000).toFixed(1),
  };
}
