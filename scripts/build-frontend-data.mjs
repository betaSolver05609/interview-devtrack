#!/usr/bin/env node
/**
 * Builds the Frontend section's data into public/data/frontend/.
 *
 *  - content/frontend/frontend_0N_*.md (HTML, CSS, JavaScript, TypeScript, React) and the
 *    authored angular.md are split into a refresher (Part 1) and a practice set (rapid-fire
 *    table + Part 2 live-coding questions). nextjs_practice.md is a practice set.
 *  - The frontend-interview-questions repo supplies React deep dives and question bank,
 *    the Next.js refresher and question bank, and every Advanced Frontend area
 *    (08-architecture … 21-dsa-for-frontend): topic guides, worked problems, question banks.
 *
 * Repo links to other repo files are unlinked (the text stays); external links stay.
 *
 * Usage: node scripts/build-frontend-data.mjs [path/to/frontend-interview-questions]
 *        (or set FE_REPO; defaults to ~/Downloads/frontend-interview-questions)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStudyDoc, plain } from './lib/study-doc.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = join(ROOT, 'content/frontend');
const OUT = join(ROOT, 'public/data/frontend');
const REPO =
  process.argv[2] ??
  process.env.FE_REPO ??
  join(homedir(), 'Downloads/frontend-interview-questions');

if (!existsSync(REPO)) {
  console.error(`frontend-interview-questions repo not found at ${REPO}`);
  process.exit(1);
}

const read = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const mdFiles = (dir) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.md') && f !== 'README.md')
        .sort()
    : [];

// ---------------------------------------------------------------- markdown helpers

/** Shifts every ATX heading (outside code fences) by `by` levels, clamped to 1..6. */
function shiftHeadings(md, by) {
  let fence = false;
  return md
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      if (fence) return line;
      const m = /^(#{1,6})(\s.*)$/.exec(line);
      if (!m) return line;
      const level = Math.min(6, Math.max(1, m[1].length + by));
      return '#'.repeat(level) + m[2];
    })
    .join('\n');
}

/** Removes repo chrome (banners, nav, footers) and unlinks links to other repo files. */
function cleanRepo(md) {
  let fence = false;
  const out = [];
  for (let line of md.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) {
      out.push(line);
      continue;
    }
    if (/^\s*<\/?div[^>]*>\s*$/.test(line)) continue;
    if (/<img\s/i.test(line)) continue;
    if (/^\s*<!--.*-->\s*$/.test(line)) continue;
    if (/⬅|⬆ Back|\*\*Jump to:\*\*|^_Part of the|^_These patterns|Suggest a pattern/.test(line))
      continue;
    if (/^\s*(\*\*)?Related:?(\*\*)?:?/.test(line)) continue;
    if (/^\s*>?\s*📚 \*\*\[Full question bank/.test(line)) continue;
    line = line.replace(/<sub>(.*?)<\/sub>/g, '*$1*').replace(/<\/?(sub|br)\s*\/?>/g, '');
    // <a href="relative">text</a> → text ; [text](relative) → text
    line = line.replace(/<a\s+href="(?!https?:)[^"]*"[^>]*>(.*?)<\/a>/g, '$1');
    line = line.replace(/\[([^\]]+)\]\((?!https?:|mailto:|#)[^)]*\)/g, '$1');
    out.push(line);
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** First H1 text of a markdown file (after cleaning), or the file name. */
function h1(md, file) {
  const m = /^#\s+(.+)$/m.exec(md);
  return m ? plain(m[1]).trim() : basename(file, '.md');
}

/** Drops the H1 line itself (and a blank after it). */
const dropH1 = (md) => md.replace(/^#\s+.+\n+/m, '');

// ---------------------------------------------------------------- notes files (Part 1 / Part 2)

/**
 * Splits a "Refresher + 10 Live Coding Questions" notes file:
 * refresher = Part 1 minus the rapid-fire section; practice = rapid-fire + Part 2.
 */
function splitNotes(text, name) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const part1 = lines.findIndex((l) => /^# PART 1/i.test(l));
  const part2 = lines.findIndex((l) => /^# PART 2/i.test(l));
  if (part1 < 0 || part2 < 0) throw new Error(`${name}: missing PART 1 / PART 2 headings`);
  const rapid = lines.findIndex((l, i) => i > part1 && i < part2 && /^## .*rapid-fire/i.test(l));
  const intro = lines.slice(1, part1).join('\n').trim();
  const refresherEnd = rapid > 0 ? rapid : part2;
  const refresher = [`# ${name} refresher`, intro, ...lines.slice(part1 + 1, refresherEnd)].join(
    '\n',
  );
  const rapidMd = rapid > 0 ? lines.slice(rapid, part2).join('\n') : '';
  const practice = [
    `# ${name} practice`,
    rapidMd ? `# Rapid-fire\n\n${rapidMd.replace(/\n---\s*$/, '')}` : '',
    `# Live coding questions`,
    ...lines.slice(part2 + 1),
  ].join('\n');
  return { refresher, practice };
}

// ---------------------------------------------------------------- repo areas

/** Topic order from a section README: `## Group` headings and `| [Title](topics/x.md) |` rows. */
function topicGroups(dir) {
  const groups = [];
  const seen = new Set();
  const readme = join(dir, 'README.md');
  if (existsSync(readme)) {
    for (const line of read(readme).split('\n')) {
      const g = /^##\s+(.+)$/.exec(line);
      if (g) groups.push({ title: plain(g[1]).trim(), files: [] });
      const row = /^\|\s*\[[^\]]+\]\(topics\/([^)]+\.md)\)/.exec(line);
      if (row && groups.length && !seen.has(row[1])) {
        seen.add(row[1]);
        groups.at(-1).files.push(row[1]);
      }
    }
  }
  const rest = mdFiles(join(dir, 'topics')).filter((f) => !seen.has(f));
  if (rest.length) groups.push({ title: 'More topics', files: rest });
  return groups.filter((g) => g.files.length);
}

/** Topic articles → one refresher doc: README groups are parts, each article a section. */
function topicsDoc(dir, title) {
  const parts = [`# ${title}`];
  for (const g of topicGroups(dir)) {
    parts.push(`# ${g.title}`);
    for (const f of g.files) {
      parts.push(shiftHeadings(cleanRepo(read(join(dir, 'topics', f))), 1));
    }
  }
  return parts.join('\n\n');
}

/** A repo file's sections as one guide: the file's H1 is dropped, its `##` stay sections. */
function readmeDoc(file, title) {
  const body = dropH1(cleanRepo(read(file)));
  // A README without sections still needs one to render.
  return `# ${title}\n\n${/^## /m.test(body) ? body : `## ${title}\n\n${body}`}`;
}

/** Several standalone write-ups (company guides) → one doc, one section each. */
function guidesDoc(dir, title, files) {
  const parts = [`# ${title}`];
  for (const f of files) parts.push(shiftHeadings(cleanRepo(read(join(dir, f))), 1));
  return parts.join('\n\n');
}

const STARS = { '🟢': '⭐', '🟡': '⭐⭐', '🔴': '⭐⭐⭐' };

/**
 * Fully worked problems ("## 1. The Question" + design/solution sections) → problem cards:
 * the question is the prompt, everything after it the model solution.
 */
function workedDoc(dir, files, title) {
  const parts = [`# ${title}`];
  files.forEach((f, i) => {
    const md = cleanRepo(read(join(dir, f)));
    const name = h1(md, f).replace(/^(React|Pattern) Deep-Dive:\s*/, '');
    const diff = /\*\*Difficulty:\*\*\s*(🟢|🟡|🔴)/u.exec(md);
    const stars = STARS[diff?.[1]] ?? '⭐⭐';
    // The first section ("The Question" / "The Problem" / "The Pattern") is the prompt.
    const sections = dropH1(md).split(/\n(?=## )/);
    const head = sections.findIndex((s) => /^## /.test(s));
    const first = sections[head] ?? '';
    const question = first
      .replace(/^## .+\n/, '')
      .replace(/^>\s?/gm, '')
      .trim()
      .replace(/\n+/g, ' ');
    const rest = sections
      .slice(head + 1)
      .filter((s) => !/^## \d+\.\s*(Curated Resources|Related Topics)/.test(s))
      .join('\n');
    parts.push(
      `## Q${i + 1}: ${name} ${stars}\n\n**Prompt:** ${question}\n\n${shiftHeadings(rest, 1)}`,
    );
  });
  return parts.join('\n\n---\n\n');
}

/** Question-bank files (prompt bullets) → one bank doc, one section per file. */
function bankDoc(dir, title) {
  const bankDir = join(dir, 'question-bank');
  const parts = [
    `# ${title}`,
    'Prompts only: no model answers. Answer out loud first, then check the refresher.',
  ];
  if (existsSync(bankDir)) {
    // README table order, then any file it doesn't list.
    const order = [];
    const readme = join(bankDir, 'README.md');
    if (existsSync(readme)) {
      for (const m of read(readme).matchAll(/\]\(([\w.-]+\.md)\)/g)) {
        if (!order.includes(m[1]) && existsSync(join(bankDir, m[1]))) order.push(m[1]);
      }
    }
    for (const f of mdFiles(bankDir)) if (!order.includes(f)) order.push(f);
    for (const f of order) {
      const md = cleanRepo(read(join(bankDir, f)));
      parts.push(`## ${h1(md, f)}`, bankBody(md));
    }
  } else if (existsSync(join(dir, 'question-bank.md'))) {
    // 06-react keeps its bank in one file, grouped by `###` headings.
    const md = cleanRepo(read(join(dir, 'question-bank.md')));
    const body = md.slice(md.search(/^### /m));
    parts.push(shiftHeadings(body.replace(/^\*\d+ questions\*$/gm, ''), -1));
  }
  return parts.join('\n\n');
}

/** Keeps a bank file's prompt bullets (and sub-headings), dropping its intro text. */
function bankBody(md) {
  return dropH1(md)
    .split('\n')
    .filter((l) => /^\s*- (🟢|🟡|🔴)/u.test(l) || /^#{3,}\s/.test(l))
    .join('\n');
}

/**
 * "Predict the output" questions: the repo's 03-javascript/output-based-questions.md (Q1–Q45)
 * plus content/frontend/js_output_extra.md (Q46+), placed before the repo's closing summary.
 * Each `**Qn — title**` + code + `**Output:**` becomes a card with the answer hidden.
 */
function outputDoc() {
  const repo = cleanRepo(read(join(REPO, '03-javascript/output-based-questions.md')));
  const extra = read(join(CONTENT, 'js_output_extra.md'));
  const summaryAt = repo.search(/^## .*What these test/m);
  const body =
    summaryAt > 0
      ? `${repo.slice(0, summaryAt)}${extra}\n\n${repo.slice(summaryAt)}`
      : `${repo}\n\n${extra}`;
  return `# JavaScript output questions\n\n${dropH1(body)}`.replace(/^\*\*(Q\d+) — /gm, '**$1 ');
}

// ---------------------------------------------------------------- the catalog

/** Basic tracks: each tab has its own docs (refresher first). */
const TRACKS = [
  { id: 'html', title: 'HTML', icon: 'bi-filetype-html', notes: 'frontend_01_html.md' },
  { id: 'css', title: 'CSS', icon: 'bi-filetype-css', notes: 'frontend_02_css.md' },
  {
    id: 'javascript',
    title: 'JavaScript',
    icon: 'bi-filetype-js',
    notes: 'frontend_03_javascript.md',
    output: true,
  },
  {
    id: 'typescript',
    title: 'TypeScript',
    icon: 'bi-filetype-tsx',
    notes: 'frontend_04_typescript.md',
  },
  {
    id: 'react',
    title: 'React',
    icon: 'bi-lightning-charge',
    notes: 'frontend_05_react.md',
    repo: '06-react',
    deepDives: true,
    worked: ['build-a-virtualized-list.md'],
  },
  { id: 'nextjs', title: 'Next.js', icon: 'bi-n-square', repo: '07-nextjs', nextjs: true },
  { id: 'angular', title: 'Angular', icon: 'bi-triangle', notes: 'angular.md' },
];

/** Advanced Frontend areas, in repo order. */
const ADVANCED = [
  ['architecture', '08-architecture', 'Architecture', 'bi-diagram-3'],
  ['performance', '09-performance', 'Performance', 'bi-speedometer2'],
  ['security', '10-security', 'Security', 'bi-shield-lock'],
  ['accessibility', '11-accessibility', 'Accessibility', 'bi-universal-access'],
  ['networking', '12-networking', 'Networking', 'bi-hdd-network'],
  ['state-management', '13-state-management', 'State management', 'bi-layers'],
  ['testing', '14-testing', 'Testing', 'bi-check2-square'],
  ['system-design', '15-system-design', 'Frontend system design', 'bi-diagram-2'],
  ['machine-coding', '16-machine-coding', 'Machine coding', 'bi-code-slash'],
  ['interview-patterns', '17-interview-patterns', 'Interview patterns', 'bi-chat-square-dots'],
  ['design-patterns', '18-design-patterns', 'Design patterns', 'bi-puzzle'],
  ['build-your-own', '19-build-your-own', 'Build your own', 'bi-tools'],
  ['company-guides', '20-company-guides', 'Company guides', 'bi-buildings'],
  ['dsa', '21-dsa-for-frontend', 'DSA for frontend', 'bi-graph-up'],
];

const KIND = {
  refresher: { label: 'Refresher', icon: 'bi-journal-text' },
  overview: { label: 'Overview', icon: 'bi-list-ul' },
  'deep-dives': { label: 'Deep dives', icon: 'bi-book' },
  practice: { label: 'Practice', icon: 'bi-pencil-square' },
  problems: { label: 'Worked problems', icon: 'bi-tools' },
  output: { label: 'Output questions', icon: 'bi-terminal' },
  bank: { label: 'Question bank', icon: 'bi-question-circle' },
  guides: { label: 'Guides', icon: 'bi-journal-text' },
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const stats = [];
/** Builds one doc, writes it, and returns its index entry. */
function emit(docId, kind, md, opts = {}) {
  const doc = buildStudyDoc(docId, md, opts);
  writeFileSync(join(OUT, `${docId}.json`), JSON.stringify(doc));
  const questions = doc.sections.reduce(
    (n, s) => n + s.blocks.filter((b) => b.t === 'q').length,
    0,
  );
  stats.push(`${docId} ${doc.sections.length}s/${questions}q`);
  return { kind, ...KIND[kind], doc: docId, sections: doc.sections.length, questions };
}

const PRACTICE_OPTS = { qaTables: true };
const BANK_OPTS = { bankLists: true };

const tracks = TRACKS.map((t) => {
  const docs = [];
  const repo = t.repo && join(REPO, t.repo);
  if (t.notes) {
    const { refresher, practice } = splitNotes(read(join(CONTENT, t.notes)), t.title);
    docs.push(emit(`${t.id}-refresher`, 'refresher', refresher));
    if (t.deepDives) {
      docs.push(emit(`${t.id}-deep-dives`, 'deep-dives', topicsDoc(repo, `${t.title} deep dives`)));
    }
    let practiceMd = practice;
    if (t.worked) {
      // Worked repo problems continue the live-coding numbering.
      const extra = workedDoc(repo, t.worked, '')
        .replace(/^# \n+/, '')
        .replace(/## Q(\d+):/g, (_, n) => `## Q${10 + Number(n)}:`);
      practiceMd += `\n\n---\n\n${extra}`;
    }
    docs.push(emit(`${t.id}-practice`, 'practice', practiceMd, PRACTICE_OPTS));
    if (t.output) docs.push(emit(`${t.id}-output`, 'output', outputDoc()));
  }
  if (t.nextjs) {
    docs.push(emit(`${t.id}-refresher`, 'refresher', topicsDoc(repo, 'Next.js refresher')));
    docs.push(
      emit(
        `${t.id}-practice`,
        'practice',
        read(join(CONTENT, 'nextjs_practice.md')),
        PRACTICE_OPTS,
      ),
    );
  }
  if (repo)
    docs.push(emit(`${t.id}-bank`, 'bank', bankDoc(repo, `${t.title} question bank`), BANK_OPTS));
  return { id: t.id, title: t.title, icon: t.icon, docs };
});

const advanced = ADVANCED.map(([id, folder, title, icon]) => {
  const dir = join(REPO, folder);
  const docs = [];
  const roots = mdFiles(dir);
  const docId = (k) => `adv-${id}-${k}`;
  if (id === 'company-guides') {
    docs.push(emit(docId('guides'), 'guides', guidesDoc(dir, 'Company guides', roots)));
  } else if (existsSync(join(dir, 'topics'))) {
    docs.push(emit(docId('refresher'), 'refresher', topicsDoc(dir, `${title} refresher`)));
  } else {
    docs.push(emit(docId('overview'), 'overview', readmeDoc(join(dir, 'README.md'), title)));
  }
  if (id !== 'company-guides' && roots.length) {
    docs.push(
      emit(docId('problems'), 'problems', workedDoc(dir, roots, `${title}: worked problems`)),
    );
  }
  if (existsSync(join(dir, 'question-bank'))) {
    docs.push(emit(docId('bank'), 'bank', bankDoc(dir, `${title} question bank`), BANK_OPTS));
  }
  return { id, title, icon, docs };
});

writeFileSync(join(OUT, 'index.json'), JSON.stringify({ tracks, advanced }, null, 2));

// Nothing from the repo's own navigation should survive.
for (const f of readdirSync(OUT)) {
  const text = read(join(OUT, f));
  if (/README\.md|banner\.svg/.test(text)) console.warn(`  warning: repo nav left in ${f}`);
}
console.log(`  frontend: ${tracks.length} tracks, ${advanced.length} advanced areas`);
console.log('  ' + stats.join('\n  '));
