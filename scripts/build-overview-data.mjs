#!/usr/bin/env node
/**
 * Writes public/data/overview.json: the content totals the Overview page shows, so it doesn't
 * have to download every section's data. Reads the other builds' output, so
 * each `data:*` script runs this last.
 *
 * Usage: node scripts/build-overview-data.mjs
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'public/data');
const load = (file) => {
  const path = join(DATA, file);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};
const docQuestions = (dir, ids) =>
  ids.reduce((sum, id) => sum + (load(`${dir}/${id}.json`)?.questionCount ?? 0), 0);

const dsa = load('dsa/company-wise.json');
const sd = load('system-design/index.json');
const companySql = load('database/company-sql.json');
const lld = load('lld/index.json');
const sdQuestions = sd?.companies.flatMap((c) => c.questions) ?? [];
const fe = load('frontend/index.json');
const feDocs = fe ? [...fe.tracks, ...fe.advanced].flatMap((g) => g.docs) : [];
const feCount = (kinds) =>
  feDocs.filter((d) => kinds.includes(d.kind)).reduce((n, d) => n + d.questions, 0);

const overview = {
  generatedAt: new Date().toISOString(),
  dsa: {
    questions: dsa?.questions.length ?? 0,
    companies: dsa?.companies.length ?? 0,
    topics: dsa?.topics.length ?? 0,
  },
  systemDesign: {
    questions: sdQuestions.length,
    conversations: sdQuestions.filter((q) => q.hasConversation).length,
    companies: sd?.companies.length ?? 0,
  },
  database: {
    questions: docQuestions('database', [
      'sql-practice',
      'nosql-questions',
      'advanced-questions',
      'special-db',
    ]),
    companySql: companySql?.questions.length ?? 0,
  },
  lld: {
    problems: lld?.problems.length ?? 0,
    designProblems: lld?.problems.filter((p) => p.kind === 'design').length ?? 0,
    top2026: lld?.problems.filter((p) => p.top).length ?? 0,
    questions: docQuestions('lld', ['lld-practice', 'lld-experiences']),
  },
  frontend: {
    tracks: fe?.tracks.length ?? 0,
    areas: fe?.advanced.length ?? 0,
    // Questions with model answers (practice, output questions, worked problems) vs prompt-only banks.
    questions: feCount(['practice', 'output', 'problems']),
    prompts: feCount(['bank']),
  },
};

writeFileSync(join(DATA, 'overview.json'), JSON.stringify(overview, null, 2));
console.log('  overview:', JSON.stringify(overview));
