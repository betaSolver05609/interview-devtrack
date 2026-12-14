/**
 * Build-time syntax highlighting for fenced code blocks (highlight.js), so the app ships
 * plain HTML with `hljs-*` classes and no highlighter in the bundle.
 *
 * Each block becomes:
 *   <div class="st-codeblock">
 *     <div class="st-codebar"><span>Java</span><button class="st-copy">Copy</button></div>
 *     <pre><code class="hljs"><span class="st-line">…</span>…</code></pre>
 *   </div>
 * One `.st-line` per source line lets CSS draw line numbers that are never copied.
 */
import hljs from 'highlight.js';

const LABELS = {
  java: 'Java',
  python: 'Python',
  py: 'Python',
  sql: 'SQL',
  js: 'JavaScript',
  javascript: 'JavaScript',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  json: 'JSON',
  bash: 'Shell',
  sh: 'Shell',
  shell: 'Shell',
  text: 'Text',
  plaintext: 'Text',
  mermaid: 'Diagram',
  markdown: 'Markdown',
  jsx: 'JSX',
  tsx: 'TSX',
  html: 'HTML',
  xml: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  jsonc: 'JSON',
  http: 'HTTP',
  nginx: 'Nginx',
  graphql: 'GraphQL',
  yaml: 'YAML',
  protobuf: 'Protobuf',
};
/** Unlabelled blocks are auto-detected among these; weak matches stay plain text. */
const AUTO = ['java', 'python', 'sql', 'javascript', 'typescript', 'json', 'bash'];
const PLAIN = new Set(['', 'text', 'plaintext', 'mermaid', 'txt']);

const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Splits highlighted HTML into lines. highlight.js spans can cross line breaks (block
 * comments, multi-line strings), so open spans are closed at each break and reopened.
 */
function toLines(html) {
  const lines = [];
  const open = [];
  let line = '';
  const re = /(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+|<)/g;
  for (const [, start, end, nl, text] of html.matchAll(re)) {
    if (start) {
      open.push(start);
      line += start;
    } else if (end) {
      open.pop();
      line += end;
    } else if (nl) {
      lines.push(line + '</span>'.repeat(open.length));
      line = open.join('');
    } else {
      line += text;
    }
  }
  lines.push(line);
  return lines.map((l) => `<span class="st-line">${l || ' '}</span>`).join('\n');
}

/** marked renderer override for fenced code. */
export function renderCode({ text, lang }) {
  const requested = (lang ?? '').trim().split(/\s+/)[0].toLowerCase();
  const code = text.replace(/\t/g, '    ').replace(/\n+$/, '');
  let html;
  let language = requested;

  if (!PLAIN.has(requested) && hljs.getLanguage(requested)) {
    html = hljs.highlight(code, { language: requested, ignoreIllegals: true }).value;
  } else if (!requested) {
    const auto = hljs.highlightAuto(code, AUTO);
    if (auto.language && auto.relevance >= 8) {
      html = auto.value;
      language = auto.language;
    }
  }
  html ??= escapeHtml(code);

  const label = LABELS[language] ?? (language ? language.toUpperCase() : 'Text');
  return (
    `<div class="st-codeblock">` +
    `<div class="st-codebar"><span>${escapeHtml(label)}</span>` +
    `<button type="button" class="st-copy" aria-label="Copy code">Copy</button></div>` +
    `<pre><code class="hljs">${toLines(html)}</code></pre></div>\n`
  );
}
