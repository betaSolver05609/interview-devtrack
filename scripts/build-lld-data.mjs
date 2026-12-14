#!/usr/bin/env node
/**
 * Builds the LLD section's data into public/data/lld/.
 *
 *  - content/lld/*.md (refresher, practice set) become study documents.
 *  - A local copy of the low-level-design-solutions repo provides ~400 problems with Python
 *    and Java tutorials, the "Top LLD questions of 2026" list (README) and 2026 company
 *    interview experiences.
 *
 * References to the source website are removed from everything we publish: links to a
 * problem we have become in-app links named after the problem; every other link to it (and
 * any label or heading left empty) is dropped. The build fails if any reference survives.
 *
 * Usage: node scripts/build-lld-data.mjs [path-to-repo]
 *        (or set LLD_SOURCE; defaults to ~/Downloads/codezym-low-level-design-solutions)
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import { buildStudyDoc, plain, slug } from './lib/study-doc.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = join(ROOT, 'content/lld');
const OUT = join(ROOT, 'public/data/lld');
const SOURCE = resolve(
  process.argv[2] ??
    process.env.LLD_SOURCE ??
    join(homedir(), 'Downloads/codezym-low-level-design-solutions'),
);
const RANGES = ['1-100', '101-300', '301-500', '501-700'];
const PROBLEM_URL = /https?:\/\/(?:www\.)?codezym\.com\/question\/[\w-]+/;
/** Any link to the source site: markdown link, autolink or bare URL. */
const SITE_LINK =
  /\[([^\]]*)\]\(\s*<?(https?:\/\/(?:www\.)?codezym\.com[^)\s>]*)>?\s*\)|<?(https?:\/\/(?:www\.)?codezym\.com[^\s)>\]]*)>?/gi;
const SITE_MENTION = /codezym/i;
/** In-app route of a problem; the study viewer turns these links into router navigation. */
const problemRoute = (id) => `/lld/questions/all/${id}`;

const problems = [];
if (!existsSync(SOURCE)) {
  console.error(`Source repo not found at ${SOURCE}. Pass its path as the first argument.`);
  process.exit(1);
}

const read = (p) => readFileSync(p, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
const normalizeUrl = (u) =>
  u
    .replace(/^http:/, 'https:')
    .replace(/www\./, '')
    .replace(/[/.,;:]+$/, '');

/** Video thumbnails become plain "▶ title" links; other images are decorative and dropped. */
const stripImages = (md) =>
  md
    .replace(/\[!\[([^\]]*)\]\([^)]*\)\]\(([^)]+)\)/g, '[▶ $1]($2)')
    .replace(/^\s*!\[[^\]]*\]\([^)]*\)\s*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '');

/** Drops the H1 and the "Problem Statement" heading + link. */
const stripHeader = (md) =>
  md
    .replace(/^#\s+.*\n/m, '')
    .replace(
      /^(?:#{2,6}[ \t]*)?\**Problem Statement\**:?\**[ \t]*\n*[ \t]*(?:\[[^\]]*\]\()?https?:\/\/(?:www\.)?codezym\.com\S*[ \t]*(?:\n|$)/im,
      '',
    );

/** True when nothing but list/heading/emphasis markers and link labels remain. */
const isEmptyish = (line) =>
  !line
    .replace(/[#>*_\-:|·•]+/g, ' ')
    .replace(/\b(problem statement|practice link|all questions list|question list|link)\b/gi, ' ')
    .trim();

// ------------------------------------------------------------------ source-site scrub

/**
 * Rewrites links to the source site (see file comment) and its name in prose.
 * @param {Map<string, {id: string, title: string}>} known problem URL → in-app problem
 */
function scrub(md, known) {
  const out = [];
  let inFence = false;
  for (let line of md.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    let dropped = false;
    let linked = false;

    line = line.replace(SITE_LINK, (_m, text, url1, url2) => {
      const target = known.get(normalizeUrl(url1 ?? url2));
      if (target) {
        linked = true;
        const label = !text || /https?:|codezym/i.test(text) ? target.title : text;
        return `[${label.replace(/[[\]]/g, '')}](${problemRoute(target.id)})`;
      }
      dropped = true;
      return '';
    });

    // Labels that described the external link now describe the in-app one.
    if (linked)
      line = line.replace(/\bPractice Link\b/gi, 'Solution').replace(/\bPractice\s+on\b/gi, 'See');

    // The site's name in prose.
    line = line
      .replace(/[^.!?\n]*\bCodeZym link\b[^.!?\n]*[.!?]?\s*/gi, '')
      .replace(/\bonline CodeZym editor\b/gi, 'online editor')
      .replace(/\bexpected by CodeZym\b/gi, 'expected by the online judge');
    if (SITE_MENTION.test(line) && (/^\s*#/.test(line) || /^\s*CodeZym\b/i.test(line))) {
      line = '';
      dropped = true;
    }
    line = line.replace(/\bCodeZym\b/gi, 'the online judge');

    if (dropped && isEmptyish(line)) {
      // A short label paragraph right above a removed link ("Amazon LLD questions") goes too.
      if (!inFence) {
        let i = out.length - 1;
        while (i >= 0 && !out[i].trim()) i--;
        const label = out[i];
        const before = out[i - 1];
        if (
          label !== undefined &&
          (before === undefined || !before.trim()) &&
          label.trim().length <= 100 &&
          !/^\s*(```|[-*+]\s|\d+\.\s|>|\|)/.test(label)
        ) {
          out.splice(i);
        }
      }
      continue;
    }
    out.push(line);
  }
  return dropEmptyHeadings(out).join('\n');
}

/** Removes headings whose section became empty (next is a same/higher heading, a rule or EOF). */
function dropEmptyHeadings(lines) {
  let changed = true;
  while (changed) {
    changed = false;
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*(```|~~~)/.test(lines[i])) inFence = !inFence;
      const h = !inFence && /^(#{2,6})\s/.exec(lines[i]);
      if (!h) continue;
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      const next = lines[j];
      const nextH = next && /^(#{1,6})\s/.exec(next);
      if (
        next === undefined ||
        /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(next) ||
        (nextH && nextH[1].length <= h[1].length)
      ) {
        lines.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return lines;
}

// ------------------------------------------------------------------ problems

const LANG = (file) => (/python/i.test(file) ? 'Python' : /java/i.test(file) ? 'Java' : 'Notes');

function cleanTitle(h1, folder) {
  const t = h1
    ? plain(h1)
        .replace(/\s*[-–:|]?\s*\b(?:in|using|with)\s+(?:Python|Java)\b.*$/i, '')
        .replace(/\s*[-–—:|,]\s*(?:Python|Java)\b.*$/i, '')
        .replace(/\s*\((?:Python|Java)[^)]*\)\s*$/i, '')
        .trim()
    : '';
  if (t) return t;
  return folder
    .replace(/^q?\d+[-_]?/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

function summaryOf(md) {
  const tokens = marked.lexer(md);
  const p = tokens.find(
    (t) => t.type === 'paragraph' && !/^(?:https?:|\[|\**(?:youtube|video)\b)/i.test(t.text.trim()),
  );
  if (!p) return null;
  const text = plain(p.text)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ');
  return text.length > 220 ? `${text.slice(0, 217).replace(/\s+\S*$/, '')}…` : text;
}

/** Pass 1: metadata and raw tutorials (links can only be rewritten once all URLs are known). */
function collectProblems() {
  const out = [];
  for (const range of RANGES) {
    const dir = join(SOURCE, range);
    if (!existsSync(dir)) {
      problems.push(`missing folder ${range}`);
      continue;
    }
    for (const folder of readdirSync(dir).sort()) {
      const full = join(dir, folder);
      if (!statSync(full).isDirectory()) continue;
      const files = readdirSync(full)
        .filter((f) => f.endsWith('.md'))
        .sort();
      if (!files.length) {
        problems.push(`${range}/${folder}: no tutorials`);
        continue;
      }
      const docs = files.map((f) => ({ file: f, lang: LANG(f), md: read(join(full, f)) }));
      // Python tutorials have the cleanest titles (Java ones often add a teaching angle).
      const h1 = [...docs]
        .sort((a, b) => Number(b.lang === 'Python') - Number(a.lang === 'Python'))
        .map((d) => /^#\s+(.+)$/m.exec(d.md)?.[1])
        .find(Boolean);
      const url = docs.map((d) => PROBLEM_URL.exec(d.md)?.[0]).find(Boolean);
      const perLang = (lang) => docs.filter((d) => d.lang === lang).length;
      out.push({
        id: slug(folder.replace(/_/g, '-')),
        number: Number(/\d+/.exec(folder)?.[0] ?? 0),
        title: cleanTitle(h1, folder),
        range,
        kind: /design/i.test(folder) || /^q\d/i.test(folder) ? 'design' : 'dsa',
        url: url ? normalizeUrl(url) : null,
        languages: [...new Set(docs.map((d) => d.lang))],
        docs: docs
          .sort((a, b) => a.lang.localeCompare(b.lang) || a.file.localeCompare(b.file))
          .map((d) => ({
            ...d,
            label:
              perLang(d.lang) > 1
                ? `${d.lang}: ${basename(d.file, '.md')
                    .replace(/^[\d-]+|q-?\d+-?/gi, '')
                    .replace(/[-_]+/g, ' ')
                    .trim()}`
                : d.lang,
          })),
      });
    }
  }
  const seen = new Set();
  for (const p of out) {
    if (seen.has(p.id)) problems.push(`duplicate problem id ${p.id}`);
    seen.add(p.id);
  }
  return out.sort((a, b) => a.number - b.number || a.id.localeCompare(b.id));
}

/** Fails the build if the source site is still referenced anywhere in `json`. */
function assertScrubbed(name, json) {
  const m = SITE_MENTION.exec(json);
  if (m) {
    const at = m.index;
    problems.push(`${name}: still mentions the source site: …${json.slice(at - 60, at + 60)}…`);
  }
}

// ------------------------------------------------------------------ main

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'p'), { recursive: true });

const all = collectProblems();
const known = new Map(all.filter((p) => p.url).map((p) => [p.url, { id: p.id, title: p.title }]));

const readme = read(join(SOURCE, 'README.md'));
const topStart = readme.indexOf('# Top Low Level Design Round Interview Questions');
const topMd = topStart >= 0 ? readme.slice(topStart) : '';
const topUrls = new Set((topMd.match(new RegExp(PROBLEM_URL, 'g')) ?? []).map(normalizeUrl));

const index = [];
for (const p of all) {
  const solutions = p.docs.map((d) => {
    const md = scrub(stripImages(stripHeader(d.md)), known);
    return { language: d.lang, label: d.label, md, html: marked.parse(md) };
  });
  const meta = {
    id: p.id,
    number: p.number,
    title: p.title,
    range: p.range,
    kind: p.kind,
    summary: summaryOf((solutions.find((s) => s.language === 'Python') ?? solutions[0]).md),
    languages: p.languages,
    top: !!p.url && topUrls.has(p.url),
  };
  index.push(meta);
  const json = JSON.stringify({
    ...meta,
    solutions: solutions.map(({ language, label, html }) => ({ language, label, html })),
  });
  assertScrubbed(p.id, json);
  writeFileSync(join(OUT, 'p', `${p.id}.json`), json);
}
const indexJson = JSON.stringify({ problems: index });
assertScrubbed('index', indexJson);
writeFileSync(join(OUT, 'index.json'), indexJson);
console.log(
  `  problems: ${index.length} (${index.filter((p) => p.kind === 'design').length} design, ` +
    `${index.filter((p) => p.top).length} in the 2026 top list)`,
);

const expDir = join(SOURCE, '0-company-wise-interview-questions/2026');
const experiencesMd =
  '# LLD & coding interview experiences (2026)\n\n' +
  'Questions reported from 2026 interviews, collected from public forums and blogs.\n\n' +
  (existsSync(expDir)
    ? readdirSync(expDir)
        .filter((f) => f.endsWith('.md'))
        .sort()
        .map((f) => read(join(expDir, f)))
        .join('\n\n---\n\n')
    : '');

const DOCS = [
  { id: 'lld-refresher', md: () => read(join(CONTENT, 'lld_refresher.md')) },
  { id: 'lld-practice', md: () => read(join(CONTENT, 'lld_interview_questions_and_answers.md')) },
  { id: 'lld-top-2026', md: () => topMd },
  { id: 'lld-experiences', md: () => experiencesMd },
];
for (const doc of DOCS) {
  try {
    const md = doc.md();
    if (!md.trim()) throw new Error('no content');
    const built = buildStudyDoc(doc.id, scrub(stripImages(md), known));
    const json = JSON.stringify(built);
    assertScrubbed(doc.id, json);
    writeFileSync(join(OUT, `${doc.id}.json`), json);
    console.log(`  ${doc.id}: ${built.sections.length} sections, ${built.questionCount} questions`);
  } catch (err) {
    problems.push(`${doc.id}: ${err.message}`);
  }
}

if (problems.length) {
  console.log('\nProblems:');
  problems.forEach((p) => console.log(`  - ${p}`));
  process.exit(1);
}
console.log(`Wrote ${OUT}`);
