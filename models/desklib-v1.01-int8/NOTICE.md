# desklib AI text detector, 8-bit ONNX

| File | Source | License |
|---|---|---|
| `onnx/model_quantized.onnx` | `ns1703/desklib-ai-text-detector-onnx` on Hugging Face, commit `c70d913faedf75bd47f0dca342f43f1165ee9595`. SHA-256 `43f000b3d291d9124c59e92533cc76d55bbebc40ea4019ebc6ca8f0795acf238` (matches the upload). | MIT |
| `tokenizer.json`, `tokenizer_config.json`, `special_tokens_map.json`, `added_tokens.json` | Original model `desklib/ai-text-detector-v1.01`, commit `5fdea974cd4287c61674951ec78803aa274e2fb7` | MIT |
| `config.json` | From `GabeuxDev/ai-text-detector-v1.01-onnx`, commit `1017cdcc0fa315991a32c5a0eb7e1f8c5e74bf34`, with its `transformers.js_config` entry removed (the ns1703 upload has no config) | MIT |

The model is a fine-tuned `microsoft/deberta-v3-large` by Desklib. The output is one logit; sigmoid gives P(AI-generated).

Checked Dec 2026: this 8-bit file agreed with an independent full-precision export to within 0.002 on average (max 0.041) over 53 test predictions.
