#!/usr/bin/env node
/**
 * Builds System Design → Topic-wise: content/system-design/topics_refresher.md becomes
 * public/data/system-design/topics.json (a study document, rendered by the shared viewer).
 * The Table of Contents' `#anchor` links are pointed at the viewer's section ids.
 *
 * Usage: node scripts/build-sd-topics-data.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStudyDoc, slug } from './lib/study-doc.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = join(ROOT, 'content/system-design/topics_refresher.md');
const OUT = join(ROOT, 'public/data/system-design');

const md = readFileSync(SOURCE, 'utf8')
  .replace(/\r\n/g, '\n')
  // "1. [Interview Framework](#1-interview-framework)" → link to the viewer's section id,
  // which is the slug of the heading "1. Interview Framework".
  .replace(
    /^(\d+)\. \[([^\]]+)\]\(#[^)]*\)/gm,
    (_, n, text) => `${n}. [${text}](#st-sec-${slug(`${n}. ${text}`)})`,
  );

const doc = buildStudyDoc('sd-topics', md);
const ids = new Set(doc.sections.map((s) => s.id));
for (const [, id] of md.matchAll(/\(#st-sec-([^)]+)\)/g)) {
  if (!ids.has(id)) throw new Error(`Table of Contents link has no section: ${id}`);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'topics.json'), JSON.stringify(doc));
console.log(`  system-design topics: ${doc.sections.length} sections`);
