# Third-party files in this folder

| File | Source | License |
|---|---|---|
| `transformers.min.js` | `@huggingface/transformers` 4.3.2 (npm) | Apache-2.0, see `LICENSE-transformers.js` |
| `ort-wasm-simd-threaded.asyncify.mjs`, `ort-wasm-simd-threaded.asyncify.wasm` | `onnxruntime-web` 1.31.0-dev.20260914-8d85527a0 (npm), Microsoft ONNX Runtime | MIT |

transformers.js v4 is required: v3.7.5 tokenizes the first word of every text differently from the official DeBERTa tokenizer (verified Dec 2026).
