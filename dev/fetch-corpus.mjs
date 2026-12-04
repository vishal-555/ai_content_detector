// Downloads the human-written test texts and builds the two half-human, half-AI texts.
// They are not committed because they belong to their authors (see corpus/README.md).
// Usage: node fetch-corpus.mjs
import fs from 'node:fs';

const dir = new URL('./corpus/', import.meta.url);
const save = (name, text) => { fs.writeFileSync(new URL(name, dir), `${text.trim()}\n`); console.log('saved', name, text.split(/\s+/).length, 'words'); };
const read = (name) => fs.readFileSync(new URL(name, dir), 'utf8');
const paragraphs = (text) => text.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean);

function decode(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// First `n` words, keeping paragraph breaks.
function firstWords(paras, n) {
  const out = [];
  let count = 0;
  for (const p of paras) {
    const words = p.split(/\s+/).filter(Boolean);
    if (count + words.length > n) { out.push(words.slice(0, n - count).join(' ')); break; }
    out.push(words.join(' '));
    count += words.length;
  }
  return out.filter(Boolean).join('\n\n');
}

// Whole paragraphs until at least `n` words.
function leadingParagraphs(paras, n) {
  const out = [];
  let count = 0;
  for (const p of paras) { if (count >= n) break; out.push(p); count += p.split(/\s+/).length; }
  return out;
}

async function paulGraham(slug) {
  // The site isn't UTF-8 (curly quotes would come out as U+FFFD), so decode it as Windows-1252.
  const html = new TextDecoder('windows-1252').decode(await (await fetch(`https://paulgraham.com/${slug}.html`)).arrayBuffer());
  // The essay starts at the first verdana <font> tag and runs to the notes. Footnote markers
  // have their own </font>, so stopping at the first </font> would cut the essay short.
  const start = html.search(/<font size="?2"? face="?verdana"?>/i);
  let body = html.slice(Math.max(start, 0)).split(/<b>Notes<\/b>|Thanks<\/b>/)[0]
    .replace(/<br\s*\/?>\s*<br\s*\/?>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  body = decode(body).replace(/\[\s*\d+\s*\]/g, '').replace(/[ \t\r]+/g, ' ');
  const text = firstWords(paragraphs(body).map((p) => p.replace(/\s+/g, ' ')), 600);
  // Drop the "Month Year" date line the essays start with.
  return text.replace(/^(January|February|March|April|May|June|July|August|September|October|November|December) \d{4}\s+/, '');
}

async function substack(postId) {
  const post = await (await fetch(`https://substack.com/api/v1/posts/by-id/${postId}`, { headers: { 'User-Agent': 'Mozilla/5.0' } })).json();
  const html = (post.post ?? post).body_html
    .replace(/<(figure|figcaption|script|style|button)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(p|h[1-6]|li|blockquote|br)\b[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  return paragraphs(decode(html)).join('\n\n');
}

// Human-written: three essays from before ChatGPT existed (2020-2021), and one
// recent Substack post that Pangram rated 100% human.
save('human_pg_early.txt', await paulGraham('early'));
save('human_pg_think.txt', await paulGraham('think'));
save('human_pg_goodtaste.txt', await paulGraham('goodtaste'));
save('human_substack.txt', await substack(227282321));

// Half human, half AI.
save('mixed_pg_then_ai.txt', [...leadingParagraphs(paragraphs(read('human_pg_think.txt')), 230), ...leadingParagraphs(paragraphs(read('ai_essay.txt')), 230)].join('\n\n'));
save('mixed_ai_then_pg.txt', [...leadingParagraphs(paragraphs(read('ai_blog.txt')), 200), ...leadingParagraphs(paragraphs(read('human_pg_goodtaste.txt')), 230)].join('\n\n'));
