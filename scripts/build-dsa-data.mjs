#!/usr/bin/env node
/**
 * Converts the company-wise LeetCode CSV folder into one compact JSON file
 * served from public/data/dsa/company-wise.json.
 *
 * Usage:
 *   node scripts/build-dsa-data.mjs [sourceDir]
 *
 * sourceDir defaults to $DSA_SOURCE_DIR, then to the folder below.
 * Expected layout: <sourceDir>/<Company>/{1. Thirty Days,2. Three Months,3. Six Months,
 *                  4. More Than Six Months,5. All}.csv
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_SOURCE = 'C:/Users/Sonurosu/Desktop/Learning/interview-company-wise-problems';
const sourceDir = resolve(process.argv[2] ?? process.env.DSA_SOURCE_DIR ?? DEFAULT_SOURCE);
const outFile = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../public/data/dsa/company-wise.json',
);

/** CSV file name -> period key used by the app (order matters for display). */
const PERIOD_FILES = [
  ['d30', '1. Thirty Days.csv'],
  ['m3', '2. Three Months.csv'],
  ['m6', '3. Six Months.csv'],
  ['gt6m', '4. More Than Six Months.csv'],
  ['all', '5. All.csv'],
];

const DIFFICULTY = { EASY: 'E', MEDIUM: 'M', HARD: 'H' };

/** RFC-4180-ish CSV parser: quoted fields, escaped quotes, CRLF. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  return rows;
}

function slugFromLink(link) {
  const m = /leetcode\.com\/problems\/([^/?#]+)/i.exec(link);
  return m ? m[1].toLowerCase() : null;
}

function companySlug(name) {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

if (!existsSync(sourceDir)) {
  console.error(`Source folder not found: ${sourceDir}`);
  process.exit(1);
}

/** slug -> { title, slug, difficulty, acceptance, topics } */
const questionsBySlug = new Map();
const companies = [];
let skippedRows = 0;

const companyDirs = readdirSync(sourceDir)
  .filter((d) => !d.startsWith('.') && statSync(join(sourceDir, d)).isDirectory())
  .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

for (const dir of companyDirs) {
  const periods = {};
  for (const [key, file] of PERIOD_FILES) {
    const path = join(sourceDir, dir, file);
    if (!existsSync(path)) continue;
    const [header, ...rows] = parseCsv(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    if (!header) continue;
    const col = Object.fromEntries(header.map((h, i) => [h.trim().toLowerCase(), i]));
    const entries = [];
    for (const r of rows) {
      const slug = slugFromLink(r[col['link']] ?? '');
      const difficulty = DIFFICULTY[(r[col['difficulty']] ?? '').trim().toUpperCase()];
      if (!slug || !difficulty) {
        skippedRows++;
        continue;
      }
      let acceptance = Number(r[col['acceptance rate']]);
      if (acceptance > 1) acceptance /= 100;
      const topics =
        col['topics'] === undefined
          ? []
          : (r[col['topics']] ?? '')
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean);

      const existing = questionsBySlug.get(slug);
      if (!existing) {
        questionsBySlug.set(slug, {
          title: r[col['title']].trim(),
          slug,
          difficulty,
          acceptance: Number.isFinite(acceptance) ? acceptance : null,
          topics,
        });
      } else if (existing.topics.length === 0 && topics.length > 0) {
        existing.topics = topics; // fill topics from a file that has the column
      }
      const freq = Number(r[col['frequency']]);
      entries.push([slug, Number.isFinite(freq) ? Math.round(freq * 10) / 10 : 0]);
    }
    if (entries.length) periods[key] = entries;
  }
  if (Object.keys(periods).length) companies.push({ name: dir, periods });
}

// Index questions and topics so companies can reference them by number.
const questions = [...questionsBySlug.values()].sort((a, b) => a.title.localeCompare(b.title));
const questionIndex = new Map(questions.map((q, i) => [q.slug, i]));
const topics = [...new Set(questions.flatMap((q) => q.topics))].sort();
const topicIndex = new Map(topics.map((t, i) => [t, i]));

const usedSlugs = new Set();
const output = {
  generatedAt: new Date().toISOString(),
  periods: [
    { key: 'd30', label: '30 days' },
    { key: 'm3', label: '3 months' },
    { key: 'm6', label: '6 months' },
    { key: 'gt6m', label: '6+ months' },
    { key: 'all', label: 'All time' },
  ],
  topics,
  // [title, slug, difficulty E|M|H, acceptance 0-1 | null, topic indexes]
  questions: questions.map((q) => [
    q.title,
    q.slug,
    q.difficulty,
    q.acceptance === null ? null : Math.round(q.acceptance * 1000) / 1000,
    q.topics.map((t) => topicIndex.get(t)),
  ]),
  // { n: name, s: slug, p: { periodKey: [[questionIndex, frequency], ...] } }
  companies: companies.map((c) => {
    let slug = companySlug(c.name) || 'company';
    while (usedSlugs.has(slug)) slug += '-x';
    usedSlugs.add(slug);
    return {
      n: c.name,
      s: slug,
      p: Object.fromEntries(
        Object.entries(c.periods).map(([k, list]) => [
          k,
          list.map(([qs, f]) => [questionIndex.get(qs), f]),
        ]),
      ),
    };
  }),
};

mkdirSync(dirname(outFile), { recursive: true });
const json = JSON.stringify(output);
writeFileSync(outFile, json);

console.log(
  `Wrote ${outFile}\n  companies: ${output.companies.length}, questions: ${questions.length}, ` +
    `topics: ${topics.length}, size: ${(json.length / 1024).toFixed(0)} KB` +
    (skippedRows ? `, skipped rows: ${skippedRows}` : ''),
);
const noTopics = questions.filter((q) => q.topics.length === 0).length;
if (noTopics) console.log(`  questions without topics: ${noTopics}`);
