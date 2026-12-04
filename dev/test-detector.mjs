// Runs the extension's detector (../detector.js) on every text in corpus/ with Node,
// using the same bundled model files. No browser needed.
// Usage: node test-detector.mjs
import { env, AutoTokenizer, AutoModelForSequenceClassification } from '@huggingface/transformers';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { detect } from '../detector.js';

const MODEL = 'desklib-v1.01-int8';
env.localModelPath = fileURLToPath(new URL('../models/', import.meta.url));
env.allowRemoteModels = false;

const tokenizer = await AutoTokenizer.from_pretrained(MODEL);
const model = await AutoModelForSequenceClassification.from_pretrained(MODEL, { dtype: 'q8', model_file_name: 'model', device: 'cpu' });
const engine = { tokenizer, model };

const corpus = new URL('./corpus/', import.meta.url);
for (const f of fs.readdirSync(corpus).filter((name) => name.endsWith('.txt')).sort()) {
  const r = await detect(fs.readFileSync(new URL(f, corpus), 'utf8'), engine);
  const map = r.sections.map((s) => `${s.p.toFixed(2)}${s.label === 'ai' ? '*' : s.label === 'unsure' ? '?' : ''}`).join(' ');
  console.log(`${f.padEnd(24)} P(AI) ${r.pAI.toFixed(3)}  ${r.verdict.padEnd(21)} map: ${map.padEnd(18)} AI share ${String(Math.round(r.aiShare * 100)).padStart(3)}%  ${r.tokens} tokens  ${r.seconds}s`);
}
console.log('map: * = AI section, ? = unsure section');
