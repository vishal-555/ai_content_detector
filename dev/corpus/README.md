# Test texts

| File | Written by | In git? |
|---|---|---|
| `ai_blog.txt`, `ai_essay.txt`, `ai_original.txt`, `ai_personal.txt`, `ai_report.txt` | An AI model (Claude), Dec 2026. `ai_personal.txt` imitates a casual personal essay, the hard case. | Yes |
| `human_pg_early.txt`, `human_pg_think.txt`, `human_pg_goodtaste.txt` | Paul Graham, first 600 words of [Early Work](https://paulgraham.com/early.html) (Oct 2020), [How to Think for Yourself](https://paulgraham.com/think.html) (Nov 2020) and [Is There Such a Thing as Good Taste?](https://paulgraham.com/goodtaste.html) (Nov 2021). Written before ChatGPT existed. | No, run `node fetch-corpus.mjs` |
| `human_substack.txt` | [gripping tightly to aliveness](https://frogosphere.substack.com/p/gripping-tightly-to-aliveness) (frogosphere, Dec 2026). Pangram rated it 100% human. | No, run `node fetch-corpus.mjs` |
| `mixed_pg_then_ai.txt`, `mixed_ai_then_pg.txt` | About half human, half AI, built from the files above. | No, run `node fetch-corpus.mjs` |

The human-written texts belong to their authors, so they are downloaded for local testing instead of being committed.
