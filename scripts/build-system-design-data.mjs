#!/usr/bin/env node
/**
 * Builds the company-wise System Design data for the app.
 *
 *  - Question lists come from the system-design-questions repo (<company>/README.md).
 *  - Interview conversations come from content/system-design/<company>/<nn>-<slug>.md
 *    (format: content/system-design/STYLE_GUIDE.md). Questions without one fall back
 *    to the repo's original solution so the app is usable while writing is in progress.
 *
 * Usage:
 *   node scripts/build-system-design-data.mjs [--source <dir>]   build public/data/system-design/
 *   node scripts/build-system-design-data.mjs --check [files...]  validate conversations only
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT_DIR = join(ROOT, 'content/system-design');
const OUT_DIR = join(ROOT, 'public/data/system-design');
const DEFAULT_SOURCE =
  'C:/Users/Sonurosu/Desktop/Learning/interview wise system design/system-design-questions';

const COMPANY_ORDER = [
  'common',
  'google',
  'amazon',
  'meta',
  'microsoft',
  'apple',
  'netflix',
  'uber',
  'airbnb',
  'stripe',
];
const COMPANY_NAMES = { common: 'Common (asked everywhere)', meta: 'Meta' };

/** Sections every conversation has, in this order. `deep-dive` may repeat 1–3 times. */
const SECTIONS = [
  { kind: 'clarify', match: /^Clarify requirements$/ },
  { kind: 'estimate', match: /^Estimate scale$/ },
  { kind: 'api', match: /^API design$/ },
  { kind: 'data-model', match: /^Data model$/ },
  { kind: 'high-level', match: /^High-level design$/ },
  { kind: 'deep-dive', match: /^Deep dive: .+$/, repeat: [1, 3] },
  { kind: 'trade-offs', match: /^Bottlenecks and trade-offs$/ },
  { kind: 'wrap-up', match: /^Wrap-up$/ },
  { kind: 'cheat-sheet', match: /^Cheat sheet$/ },
];
const LEVELS = ['Easy', 'Medium', 'Hard'];
const WORDS = { min: 1500, max: 3200 };

marked.setOptions({ gfm: true });
const md = (text) => marked.parse(text.trim());

// ---------------------------------------------------------------- parsing helpers

function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: null, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(\w+):\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    let value = kv[2].trim();
    if (value.startsWith('[') && value.endsWith(']')) {
      value = value
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else value = value.replace(/^["']|["']$/g, '');
    meta[kv[1]] = value;
  }
  return { meta, body: text.slice(m[0].length) };
}

/** Splits markdown into `## ` sections, ignoring headings inside code fences. */
function splitSections(body) {
  const sections = [];
  let current = null;
  let inFence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const h = !inFence && /^## (.+?)\s*$/.exec(line);
    if (h) {
      current = { title: h[1], lines: [] };
      sections.push(current);
    } else if (current) current.lines.push(line);
    else if (line.trim()) sections.push({ title: null, lines: [line] }); // stray text
  }
  return sections;
}

const TURN_START = /^(\*\*(Interviewer|You):\*\*\s?|> \*\*Coach:\*\*\s?)/;

/** Splits a conversational section into turns. Returns { turns, stray } */
function splitTurns(lines) {
  const turns = [];
  const stray = [];
  let current = null;
  let inFence = false;
  for (const line of lines) {
    const fence = /^\s*(```|~~~)/.test(line);
    const start = !inFence && TURN_START.exec(line);
    if (start) {
      const speaker = start[2] ? start[2].toLowerCase() : 'coach';
      current = { speaker, lines: [line.slice(start[0].length)] };
      turns.push(current);
    } else if (current?.speaker === 'coach' && !inFence) {
      // A coach note is one contiguous blockquote; anything after it is stray.
      if (/^>\s?/.test(line)) current.lines.push(line.replace(/^>\s?/, ''));
      else if (line.trim()) {
        stray.push(line);
        current = null;
      }
    } else if (current) current.lines.push(line);
    else if (line.trim()) stray.push(line);
    if (fence) inFence = !inFence;
  }
  for (const t of turns) t.text = t.lines.join('\n').trim();
  return { turns, stray };
}

function wordCount(text) {
  return (text.replace(/```[\s\S]*?```/g, ' ').match(/[A-Za-z0-9][\w'’-]*/g) ?? []).length;
}

// ---------------------------------------------------------------- conversation

/** Parses and validates one conversation file. Returns { data, errors, warnings }. */
function parseConversation(text) {
  const errors = [];
  const warnings = [];
  const { meta, body } = parseFrontmatter(text.replace(/^\uFEFF/, ''));

  if (!meta) errors.push('missing --- frontmatter --- block');
  else {
    for (const k of ['title', 'summary', 'level', 'topics']) {
      if (!meta[k] || (Array.isArray(meta[k]) && !meta[k].length)) {
        errors.push(`frontmatter: "${k}" is required`);
      }
    }
    if (meta.level && !LEVELS.includes(meta.level)) {
      errors.push(`frontmatter: level must be one of ${LEVELS.join(', ')}`);
    }
    if (meta.topics && !Array.isArray(meta.topics)) errors.push('frontmatter: topics must be [a, b]');
    else if (meta.topics && (meta.topics.length < 2 || meta.topics.length > 6)) {
      warnings.push('frontmatter: use 2–6 topics');
    }
  }

  const raw = splitSections(body);
  if (raw.some((s) => s.title === null)) errors.push('text before the first "## " section');

  // Check section order against SECTIONS.
  const sections = [];
  let si = 0;
  let repeats = 0;
  for (const s of raw.filter((r) => r.title !== null)) {
    let spec = SECTIONS[si];
    while (spec && !spec.match.test(s.title)) {
      if (spec.repeat && repeats < spec.repeat[0]) {
        errors.push(`needs at least ${spec.repeat[0]} "## Deep dive: <topic>" section(s)`);
      } else if (!spec.repeat) {
        errors.push(`missing "## ${spec.match.source.replace(/^\^|\$$/g, '')}" before "## ${s.title}"`);
      }
      si++;
      repeats = 0;
      spec = SECTIONS[si];
    }
    if (!spec) {
      errors.push(`unexpected or out-of-order section "## ${s.title}"`);
      continue;
    }
    if (spec.repeat) {
      repeats++;
      if (repeats > spec.repeat[1]) warnings.push(`more than ${spec.repeat[1]} deep dives`);
    } else si++;
    sections.push({ kind: spec.kind, title: s.title, lines: s.lines });
  }
  for (; si < SECTIONS.length; si++) {
    const spec = SECTIONS[si];
    if (spec.repeat && repeats >= spec.repeat[0]) {
      repeats = 0;
      continue;
    }
    errors.push(`missing "## ${spec.match.source.replace(/^\^|\$$/g, '')}"`);
    repeats = 0;
  }

  // Turns.
  const out = [];
  let cheatSheetHtml = '';
  const speakers = new Set();
  for (const s of sections) {
    if (s.kind === 'cheat-sheet') {
      const text = s.lines.join('\n').trim();
      if (!/^\s*[-*] /m.test(text)) errors.push('"## Cheat sheet" needs a bullet list');
      cheatSheetHtml = md(text);
      continue;
    }
    const { turns, stray } = splitTurns(s.lines);
    if (stray.length) {
      errors.push(
        `"## ${s.title}": text outside a turn (start each paragraph with **Interviewer:**, ` +
          `**You:** or > **Coach:**): "${stray[0].trim().slice(0, 60)}"`,
      );
    }
    const spoken = turns.filter((t) => t.speaker !== 'coach');
    if (spoken.length < 2) errors.push(`"## ${s.title}": needs at least 2 spoken turns`);
    if (turns.some((t) => !t.text)) errors.push(`"## ${s.title}": empty turn`);
    for (const t of turns) speakers.add(t.speaker);
    if (s.kind === 'clarify') {
      const asks = turns.filter((t) => t.speaker === 'you' && t.text.includes('?')).length;
      if (asks < 3) errors.push('"## Clarify requirements": You should ask at least 3 questions');
    }
    if (s.kind === 'high-level' && !s.lines.some((l) => /^\s*```text/.test(l))) {
      warnings.push('"## High-level design": add an ASCII diagram in a ```text fence');
    }
    let fenced = false;
    for (const l of s.lines) {
      if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
      else if (fenced && l.length > 90) {
        warnings.push(`"## ${s.title}": code line is ${l.length} chars wide (max 90)`);
        break;
      }
    }
    out.push({
      kind: s.kind,
      title: s.title,
      turns: turns.map((t) => ({ speaker: t.speaker, html: md(t.text) })),
    });
  }
  for (const sp of ['interviewer', 'you', 'coach']) {
    if (!speakers.has(sp)) errors.push(`no ${sp} turns at all`);
  }

  const words = wordCount(body);
  if (words < WORDS.min || words > WORDS.max) {
    warnings.push(`${words} words (aim for ${WORDS.min}–${WORDS.max})`);
  }

  return {
    errors,
    warnings,
    data: meta && {
      title: meta.title,
      summary: meta.summary,
      level: meta.level,
      topics: Array.isArray(meta.topics) ? meta.topics : [],
      words,
      sections: out,
      cheatSheetHtml,
    },
  };
}

// ---------------------------------------------------------------- question lists

function parseCompanyReadme(text) {
  const lines = text.split(/\r?\n/);
  const h1 = lines.find((l) => l.startsWith('# ')) ?? '';
  const name = h1
    .replace(/^# /, '')
    .replace(/\s*[-—–]\s*System Design Interview Questions\s*$/i, '')
    .replace(/\s*System Design Questions\s*$/i, '')
    .trim();
  const questions = [];
  let category = null;
  let q = null;
  for (const line of lines) {
    const cat = /^## (.+?)\s*$/.exec(line);
    const head = /^### (\d+)\.\s+(.+?)\s*$/.exec(line);
    const bullet = /^- (?:\*\*(.+?):\*\*\s*)?(.+)$/.exec(line);
    if (cat) category = cat[1];
    else if (head) {
      q = { number: Number(head[1]), title: head[2], category, description: [], details: {} };
      questions.push(q);
    } else if (q && bullet) {
      if (bullet[1]) q.details[bullet[1].toLowerCase()] = bullet[2].trim();
      else q.description.push(bullet[2].trim());
    } else if (/^---\s*$/.test(line)) q = null;
  }
  return { name, questions };
}

const pad = (n) => String(n).padStart(2, '0');

function filesByNumber(dir) {
  const map = new Map();
  if (!existsSync(dir)) return map;
  for (const f of readdirSync(dir)) {
    const m = /^(\d+)-.+\.md$/.exec(f);
    if (m) map.set(Number(m[1]), join(dir, f));
  }
  return map;
}

/** Turns the generator's solution doc into display HTML (drops the LLM preamble line). */
function originalSolutionHtml(text) {
  const body = text
    .replace(/^# .*\r?\n/, '')
    .replace(/^\s*(Certainly|Sure|Absolutely|Of course)[^\n]*\n/i, '')
    .replace(/^\s*---\s*\n/, '');
  return md(body);
}

// ---------------------------------------------------------------- main

function check(files) {
  const targets = files.length
    ? files.map((f) => resolve(f))
    : COMPANY_ORDER.flatMap((c) => [...filesByNumber(join(CONTENT_DIR, c)).values()]);
  let failed = 0;
  for (const file of targets) {
    const { errors, warnings, data } = parseConversation(readFileSync(file, 'utf8'));
    const label = relative(ROOT, file);
    if (errors.length) {
      failed++;
      console.log(`✗ ${label}`);
      errors.forEach((e) => console.log(`    error: ${e}`));
    } else console.log(`✓ ${label} (${data.words} words)`);
    warnings.forEach((w) => console.log(`    warn:  ${w}`));
  }
  console.log(`\n${targets.length - failed}/${targets.length} valid`);
  process.exit(failed ? 1 : 0);
}

function build(sourceDir) {
  if (!existsSync(sourceDir)) {
    console.error(`Source folder not found: ${sourceDir}`);
    process.exit(1);
  }
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(join(OUT_DIR, 'q'), { recursive: true });

  const companies = [];
  const problems = [];
  let conversations = 0;
  let total = 0;

  for (const slug of COMPANY_ORDER) {
    const readme = join(sourceDir, slug, 'README.md');
    if (!existsSync(readme)) {
      problems.push(`${slug}: no README.md in source`);
      continue;
    }
    const parsed = parseCompanyReadme(readFileSync(readme, 'utf8'));
    const solutions = filesByNumber(join(sourceDir, 'solutions', slug));
    const convos = filesByNumber(join(CONTENT_DIR, slug));

    const questions = parsed.questions.map((q) => {
      total++;
      const id = `${slug}-${pad(q.number)}`;
      const entry = {
        id,
        number: q.number,
        title: q.title,
        category: q.category,
        description: q.description.join(' '),
        keyComponents: q.details['key components'] ?? null,
        challenges: q.details['challenges'] ?? null,
        focus: q.details['focus'] ?? null,
        hasConversation: false,
      };
      const detail = { ...entry, company: slug };

      const convoFile = convos.get(q.number);
      if (convoFile) {
        const { errors, data } = parseConversation(readFileSync(convoFile, 'utf8'));
        if (errors.length) {
          problems.push(`${relative(ROOT, convoFile)}: ${errors.length} error(s), run --check`);
        } else {
          conversations++;
          Object.assign(entry, {
            hasConversation: true,
            summary: data.summary,
            level: data.level,
            topics: data.topics,
          });
          Object.assign(detail, entry, { conversation: data });
        }
      }
      if (!detail.conversation) {
        const sol = solutions.get(q.number);
        detail.originalHtml = sol ? originalSolutionHtml(readFileSync(sol, 'utf8')) : null;
      }
      writeFileSync(join(OUT_DIR, 'q', `${id}.json`), JSON.stringify(detail));
      return entry;
    });

    companies.push({ slug, name: COMPANY_NAMES[slug] ?? parsed.name, questions });
  }

  // Conversation files that don't match any question.
  for (const slug of COMPANY_ORDER) {
    const known = new Set(companies.find((c) => c.slug === slug)?.questions.map((q) => q.number));
    for (const [n, file] of filesByNumber(join(CONTENT_DIR, slug))) {
      if (!known.has(n)) problems.push(`${relative(ROOT, file)}: no question #${n} for ${slug}`);
    }
  }

  writeFileSync(
    join(OUT_DIR, 'index.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), companies }),
  );
  console.log(
    `Wrote ${relative(ROOT, OUT_DIR)}: ${companies.length} companies, ${total} questions, ` +
      `${conversations} conversations (${total - conversations} using the original solution)`,
  );
  if (problems.length) {
    console.log('\nProblems:');
    problems.forEach((p) => console.log(`  - ${p}`));
    process.exit(1);
  }
}

const args = process.argv.slice(2);
if (args[0] === '--check') check(args.slice(1));
else {
  const i = args.indexOf('--source');
  build(resolve(i >= 0 ? args[i + 1] : (process.env.SD_SOURCE_DIR ?? DEFAULT_SOURCE)));
}

