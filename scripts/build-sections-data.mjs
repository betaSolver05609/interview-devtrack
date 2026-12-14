#!/usr/bin/env node
/**
 * Builds the content-only sections (Core Java, Spring Boot, Kafka, AWS, AI Engineer, Python)
 * into public/data/sections/.
 *
 * Each section reads its Markdown from content/sections/<id>/:
 *   refresher.md → the Refresher tab
 *   practice.md  → the Practice tab (question cards; "Question | Answer" tables become cards)
 * A missing file just leaves that tab as "coming soon". index.json lists what exists.
 *
 * Usage: node scripts/build-sections-data.mjs
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStudyDoc } from './lib/study-doc.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT = join(ROOT, 'content/sections');
const OUT = join(ROOT, 'public/data/sections');

/** Keep in sync with src/app/features/sections/sections.ts. */
const SECTIONS = ['core-java', 'spring-boot', 'kafka', 'aws', 'ai-engineer', 'python'];
const DOCS = [
  { kind: 'refresher', file: 'refresher.md', opts: {} },
  { kind: 'practice', file: 'practice.md', opts: { qaTables: true } },
];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const index = {};
for (const id of SECTIONS) {
  index[id] = {};
  for (const { kind, file, opts } of DOCS) {
    const path = join(CONTENT, id, file);
    if (!existsSync(path)) continue;
    const docId = `${id}-${kind}`;
    const doc = buildStudyDoc(docId, readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), opts);
    writeFileSync(join(OUT, `${docId}.json`), JSON.stringify(doc));
    const questions = doc.sections.reduce(
      (n, s) => n + s.blocks.filter((b) => b.t === 'q').length,
      0,
    );
    index[id][kind] = { doc: docId, sections: doc.sections.length, questions };
  }
}

writeFileSync(join(OUT, 'index.json'), JSON.stringify(index, null, 2));
for (const id of SECTIONS) {
  const kinds = Object.entries(index[id]).map(([k, v]) => `${k} ${v.sections}s/${v.questions}q`);
  console.log(`  ${id}: ${kinds.join(', ') || 'no content yet'}`);
}
