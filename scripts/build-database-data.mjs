#!/usr/bin/env node
/**
 * Builds the Database section's data into public/data/database/.
 *
 *  - Markdown notes in content/database/*.md become "documents": sections with an outline,
 *    where interview questions are turned into question cards (answer hidden until revealed).
 *  - content/database/company-sql.mjs holds the company-wise SQL problems. Every setup and
 *    solution is executed with Node's built-in SQLite (the same engine as the codewithsql
 *    playground), and the solution's real result becomes the "expected output".
 *
 * Usage: node scripts/build-database-data.mjs
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { marked } from 'marked';
import { buildStudyDoc } from './lib/study-doc.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = join(ROOT, 'content/database');
const OUT = join(ROOT, 'public/data/database');
const PLAYGROUND = 'https://codewithsql.com/playground';

/** Documents, by id. `questions` docs turn numbered lists in question sections into cards. */
const DOCS = [
  { id: 'sql-refresher', file: 'sql_refresher.md' },
  { id: 'sql-practice', file: 'sql_interview_questions.md' },
  { id: 'nosql-refresher', file: 'mongodb_refresher.md' },
  { id: 'nosql-questions', file: 'mongodb_interview_questions.md' },
  { id: 'advanced-questions', file: 'advanced_db_engineering.md' },
  { id: 'special-db', file: 'special_databases_aurora_cassandra.md' },
];

const problems = [];

const buildDoc = ({ id, file }) => buildStudyDoc(id, readFileSync(join(CONTENT, file), 'utf8'));

// ------------------------------------------------------------------ company SQL

function runSql(db, sql, label) {
  try {
    db.exec(sql);
  } catch (err) {
    throw new Error(`${label}: ${err.message}`);
  }
}

/** Runs the final statement of `sql` and returns its columns and rows. */
function queryResult(db, sql, label) {
  const statements = sql
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s && !/^--[^\n]*$/.test(s));
  const last = statements.pop();
  if (statements.length) runSql(db, statements.join(';\n') + ';', label);
  try {
    const stmt = db.prepare(last);
    const columns = stmt.columns().map((c) => c.name);
    const rows = stmt.all().map((r) => columns.map((c) => r[c]));
    return { columns, rows };
  } catch (err) {
    throw new Error(`${label}: ${err.message}`);
  }
}

const sameResult = (a, b) =>
  JSON.stringify(a.rows.map((r) => r.map(String)).sort()) ===
  JSON.stringify(b.rows.map((r) => r.map(String)).sort());

async function buildCompanySql() {
  const mod = await import(pathToFileURL(join(CONTENT, 'company-sql.mjs')).href);
  const out = [];
  for (const q of mod.default) {
    const db = new DatabaseSync(':memory:');
    try {
      runSql(db, q.setup, `${q.id} setup`);
      const expected = queryResult(db, q.solution, `${q.id} solution`);
      if (!expected.rows.length) problems.push(`${q.id}: solution returned no rows`);
      for (const [i, alt] of (q.alternatives ?? []).entries()) {
        const fresh = new DatabaseSync(':memory:');
        runSql(fresh, q.setup, `${q.id} setup`);
        const res = queryResult(fresh, alt.sql, `${q.id} alternative ${i + 1}`);
        if (!sameResult(res, expected)) {
          problems.push(`${q.id}: alternative ${i + 1} gives a different result`);
        }
        fresh.close();
      }
      const starter = `${q.setup.trim()}\n\n-- ${q.title}\n-- Write your query below:\n\n`;
      out.push({
        id: q.id,
        company: q.company,
        title: q.title,
        level: q.level,
        topics: q.topics,
        problemHtml: marked.parse(q.problem),
        setup: q.setup.trim(),
        playgroundUrl: `${PLAYGROUND}#q=${encodeURIComponent(starter)}`,
        expected,
        hintsHtml: (q.hints ?? []).map((h) => marked.parseInline(h)),
        solution: q.solution.trim(),
        explanationHtml: marked.parse(q.explanation ?? ''),
        alternatives: (q.alternatives ?? []).map((a) => ({
          title: a.title,
          sql: a.sql.trim(),
        })),
        notesHtml: q.notes ? marked.parse(q.notes) : null,
      });
    } catch (err) {
      problems.push(err.message);
    } finally {
      db.close();
    }
  }
  return out;
}

function buildPracticeSeed() {
  const seed = readFileSync(join(CONTENT, 'sql_practice_seed.sql'), 'utf8');
  const db = new DatabaseSync(':memory:');
  try {
    runSql(db, seed, 'practice seed');
    const tables = db
      .prepare("select name from sqlite_master where type='table' order by name")
      .all()
      .map((r) => r.name);
    return {
      seed,
      tables,
      playgroundUrl: `${PLAYGROUND}#q=${encodeURIComponent(seed.trim() + '\n\n-- Your query here\n')}`,
    };
  } catch (err) {
    problems.push(err.message);
    return null;
  } finally {
    db.close();
  }
}

// ------------------------------------------------------------------ main

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

for (const doc of DOCS) {
  try {
    const built = buildDoc(doc);
    writeFileSync(join(OUT, `${doc.id}.json`), JSON.stringify(built));
    console.log(`  ${doc.id}: ${built.sections.length} sections, ${built.questionCount} questions`);
  } catch (err) {
    problems.push(`${doc.file}: ${err.message}`);
  }
}

const companySql = await buildCompanySql();
writeFileSync(
  join(OUT, 'company-sql.json'),
  JSON.stringify({ playground: PLAYGROUND, questions: companySql }),
);
console.log(
  `  company-sql: ${companySql.length} questions, ` +
    `${new Set(companySql.map((q) => q.company)).size} companies`,
);

const seed = buildPracticeSeed();
if (seed) {
  writeFileSync(join(OUT, 'sql-practice-seed.json'), JSON.stringify(seed));
  console.log(`  practice seed: ${seed.tables.length} tables`);
}

if (problems.length) {
  console.log('\nProblems:');
  problems.forEach((p) => console.log(`  - ${p}`));
  process.exit(1);
}
console.log(`Wrote ${OUT}`);
