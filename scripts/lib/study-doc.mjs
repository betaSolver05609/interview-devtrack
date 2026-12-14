/**
 * Turns a Markdown study note into a "study document": sections (from `#`/`##` headings)
 * made of HTML blocks and question cards whose answers the app hides until revealed.
 *
 * Recognised question formats:
 *  1. `**A1 ⭐⭐** Question` followed by a blockquote answer (optionally `*Hint:*`-labelled).
 *  2. `**Q1 ⭐ Question**` followed (same or later paragraph) by `**A:** answer`; anything
 *     between them (e.g. a code block to review) belongs to the question, and everything
 *     after `**A:**` up to the next question/heading/rule belongs to the answer.
 *  3. Numbered lists in sections titled like "questions / rapid-fire / scenario /
 *     behavioral", with an optional `*(answer)*` or `: *answer*` suffix per item.
 *  4. Design problems: a `##`/`###` heading such as `Problem 3: Rate Limiter ⭐⭐` or
 *     `A. Library Management System ⭐`. Its `**Requirements**` block is the prompt; the
 *     rest is the hidden model solution.
 */
import { marked } from 'marked';
import { renderCode } from './highlight.mjs';

// Shared by every build script that imports this module (marked is a singleton).
marked.setOptions({ gfm: true });
marked.use({ renderer: { code: renderCode } });

/** Sections whose numbered lists are questions (not steps). */
const QUESTION_SECTION = /question|rapid-fire|scenario|behavioral/i;
/** `**A1 ⭐⭐** text` → question header. */
const LABELLED_Q = /^\*\*([A-Z]{1,2}\d{1,3})\s*(⭐*)\*\*\s*([\s\S]*)$/u;
/** `**Q1 ⭐⭐ text**` (whole line bold), optionally followed by `\n**A:** answer`. */
const BOLD_Q =
  /^\*\*([A-Z]{1,2}\d{1,3})\s*(⭐*)(?:\s+([^\n]+?))?\*\*\s*(?:\n\*\*(A|Answer|Output):\*\*\s*([\s\S]*))?$/u;
const A_PARA = /^\*\*(A|Answer|Output):\*\*\s*([\s\S]*)$/;
/** Leading `*Hint:*` / `*Strong answer:*` / `**Answer:**` inside an answer blockquote. */
const ANSWER_LABEL = /^\s*(?:\*{1,2})([A-Za-z ]{2,20}):(?:\*{1,2})\s*/;
/** `Problem 3: Rate Limiter ⭐⭐ (State Pattern)` or `A. Library Management ⭐`. */
const PROBLEM_HEADING = /^(Problem\s+(\d+):|([A-Z])\.|Q(\d+):)\s+(.+?)\s*(⭐+)\s*(.*)$/u;
const DIFFICULTY = /^(🟢|🟡|🔴)\s*/u;
const DIFFICULTY_STARS = { '🟢': 1, '🟡': 2, '🔴': 3 };
const REQUIREMENTS = /^\*\*(Requirements|Prompt|Looks for)\b/;

export const slug = (s) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>|[`*_]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);

/** Heading text without markdown emphasis/code markers (keeps `#1`, `gc_grace_seconds`). */
export const plain = (md) =>
  md
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\s)\*([^*]+)\*(?=\s|$)/g, '$1$2')
    .trim();

const html = (tok) => marked.parser([tok]);

/**
 * @param {string} id   document id (prefix for question ids)
 * @param {string} text Markdown
 */
export function buildStudyDoc(id, text, { qaTables = false, bankLists = false } = {}) {
  text = text
    .replace(/^﻿/, '')
    .replace(/\r\n/g, '\n')
    // A list starting at e.g. "11." can't interrupt a paragraph in CommonMark, so a
    // "**Scenario**" label directly above one would swallow the list. Separate them.
    .replace(/^(\*\*[^*\n]+\*\*)\n(?=\d+\. )/gm, '$1\n\n');
  const tokens = marked.lexer(text);

  let title = null;
  const intro = [];
  const sections = [];
  let current = null;
  const sectionIds = new Set();
  let bankCount = 0; // bank cards are numbered across the whole doc
  let qCount = 0;
  /** Format 1: last card waiting for its blockquote answer. */
  let pending = null;
  /** Formats 2 and 4: card collecting following tokens. */
  let open = null; // { card, phase: 'q' | 'a', depth? }

  const push = (block) => {
    if (!current) {
      if (block.t === 'html') intro.push(block.html);
      return;
    }
    current.blocks.push(block);
  };
  const questionIds = new Set();
  const addQuestion = (card) => {
    // Two lists numbered from 1 in one section would otherwise collide.
    while (questionIds.has(card.id)) card.id += '-x';
    questionIds.add(card.id);
    push(card);
    qCount++;
    return card;
  };
  const closeOpen = () => {
    if (open && open.card.answerHtml === '') open.card.answerHtml = null;
    open = null;
  };

  for (const tok of tokens) {
    // ---- headings
    if (tok.type === 'heading') {
      if (tok.depth === 1 && title === null) {
        title = plain(tok.text);
        continue;
      }
      const pm = tok.depth <= 3 && PROBLEM_HEADING.exec(plain(tok.text));
      // A design problem's own sub-headings stay inside its solution.
      if (open?.depth && tok.depth > open.depth && !pm) {
        open.phase = 'a'; // a sub-heading starts the solution
        open.card[open.phase === 'q' ? 'promptHtml' : 'answerHtml'] += html(tok);
        continue;
      }
      closeOpen();
      pending = null;
      const heading = pm ? `${pm[1]} ${pm[5]}${pm[7] ? ` ${pm[7]}` : ''}` : plain(tok.text);
      if (tok.depth <= 2) {
        let sid = slug(heading) || `s${sections.length}`;
        while (sectionIds.has(sid)) sid += '-x';
        sectionIds.add(sid);
        current = { id: sid, title: heading, level: tok.depth, blocks: [] };
        sections.push(current);
      }
      if (pm && current) {
        const label = pm[2] ? `P${pm[2]}` : pm[4] ? `Q${pm[4]}` : pm[3];
        open = {
          depth: tok.depth,
          phase: 'q',
          card: addQuestion({
            t: 'q',
            id: `${id}:${slug(label)}`,
            label,
            stars: pm[6].length,
            html: marked.parseInline(pm[5] + (pm[7] ? ` ${pm[7]}` : '')),
            promptHtml: '',
            answerLabel: 'Model solution',
            answerHtml: '',
          }),
        };
      } else if (tok.depth > 2) {
        push({ t: 'html', html: html(tok) });
      }
      continue;
    }
    if (tok.type === 'space') continue;
    if (tok.type === 'hr') {
      if (!open?.depth) closeOpen();
      continue;
    }

    const isPara = tok.type === 'paragraph';

    // ---- format 2: `**Q1 ⭐ text**` (+ `**A:**`)
    const bq = isPara && current && BOLD_Q.exec(tok.text);
    if (bq && !open?.depth) {
      closeOpen();
      pending = null;
      const card = addQuestion({
        t: 'q',
        id: `${id}:${bq[1]}`,
        label: bq[1],
        stars: [...bq[2]].length,
        html: bq[3] ? marked.parseInline(bq[3].trim()) : '',
        promptHtml: '',
        answerLabel: bq[4] === 'Output' ? 'Output' : 'Answer',
        answerHtml: bq[5] !== undefined ? marked.parse(bq[5]) : '',
      });
      open = { card, phase: bq[5] !== undefined ? 'a' : 'q' };
      continue;
    }

    // ---- open card (formats 2 and 4) collects following tokens
    if (open) {
      const a = isPara && !open.depth && open.phase === 'q' && A_PARA.exec(tok.text);
      if (a) {
        open.phase = 'a';
        if (a[1] === 'Output') {
          open.card.answerLabel = 'Output';
          open.card.html ||= 'What does this print?';
        }
        open.card.answerHtml += marked.parse(a[2]);
        continue;
      }
      if (open.depth && open.phase === 'q') {
        // The prompt is the Requirements paragraph (plus a list under a bare label).
        const req = isPara && REQUIREMENTS.test(tok.text);
        const reqList = tok.type === 'list' && open.awaitList;
        open.awaitList = req && /\*\*\s*$/.test(tok.text);
        if (!req && !reqList) open.phase = 'a';
      }
      open.card[open.phase === 'q' ? 'promptHtml' : 'answerHtml'] += html(tok);
      continue;
    }

    // ---- format 1: labelled question + blockquote answer
    const lq = isPara && LABELLED_Q.exec(tok.text);
    if (lq && current) {
      pending = addQuestion({
        t: 'q',
        id: `${id}:${lq[1]}`,
        label: lq[1],
        stars: [...lq[2]].length,
        html: marked.parseInline(lq[3].trim()),
        answerLabel: null,
        answerHtml: null,
      });
      continue;
    }
    if (tok.type === 'blockquote' && pending && !pending.answerHtml) {
      let body = tok.text.trim();
      const m = ANSWER_LABEL.exec(body);
      if (m) body = body.slice(m[0].length);
      pending.answerLabel = m ? m[1].trim() : 'Answer';
      pending.answerHtml = marked.parse(body);
      continue;
    }
    pending = null;

    // ---- format 5: a 'Question | Answer' table in a question section → one card per row
    if (
      qaTables &&
      tok.type === 'table' &&
      current &&
      QUESTION_SECTION.test(current.title) &&
      tok.header.length >= 2 &&
      /question/i.test(tok.header[0].text)
    ) {
      tok.rows.forEach((row, i) => {
        addQuestion({
          t: 'q',
          id: `${id}:${current.id}-${i + 1}`,
          label: String(i + 1),
          stars: 0,
          html: marked.parseInline(row[0].text),
          answerLabel: 'Answer',
          answerHtml: marked.parse(row[1].text),
        });
      });
      continue;
    }

    // ---- format 6: a bullet list of '🟢/🟡/🔴 prompt' items → one card per item
    if (
      bankLists &&
      tok.type === 'list' &&
      !tok.ordered &&
      current &&
      tok.items.some((it) => DIFFICULTY.test(it.text))
    ) {
      for (const item of tok.items) {
        const d = DIFFICULTY.exec(item.text);
        if (!d) continue;
        const n = ++bankCount;
        addQuestion({
          t: 'q',
          id: `${id}:${current.id}-${n}`,
          label: String(n),
          stars: DIFFICULTY_STARS[d[1]],
          html: marked.parseInline(item.text.slice(d[0].length).trim()),
          answerLabel: null,
          answerHtml: null,
        });
      }
      continue;
    }

    // ---- format 3: numbered lists in question sections
    if (tok.type === 'list' && tok.ordered && current && QUESTION_SECTION.test(current.title)) {
      tok.items.forEach((item, i) => {
        let q = item.text.trim();
        let answer = null;
        const paren = /\s*\*\(([\s\S]+)\)\*\s*$/.exec(q); // "Question? *(answer)*"
        const colonAt = q.lastIndexOf(': *'); // "**Title** (details): *answer*"
        if (paren) {
          answer = paren[1];
          q = q.slice(0, paren.index);
        } else if (colonAt > 0 && /[^*]\*\s*$/.test(q)) {
          answer = q.slice(colonAt + 3).replace(/\*\s*$/, '');
          q = q.slice(0, colonAt);
        }
        const n = Number(tok.start ?? 1) + i;
        addQuestion({
          t: 'q',
          id: `${id}:${current.id}-${n}`,
          label: String(n),
          stars: 0,
          html: marked.parseInline(q.trim()),
          answerLabel: answer ? 'Answer' : null,
          answerHtml: answer ? marked.parse(answer.trim()) : null,
        });
      });
      continue;
    }

    push({ t: 'html', html: html(tok) });
  }
  closeOpen();

  // Top-level "# PART" headings group the "##" sections under them.
  let part = null;
  for (const s of sections) {
    if (s.level === 1) part = s.title;
    else if (part) s.part = part;
  }

  for (const s of sections) {
    const merged = [];
    for (const b of s.blocks) {
      if (b.t === 'q' && !b.promptHtml) delete b.promptHtml;
      const last = merged.at(-1);
      if (b.t === 'html' && last?.t === 'html') last.html += b.html;
      else merged.push(b);
    }
    s.blocks = merged;
  }

  return { id, title: title ?? id, introHtml: intro.join(''), questionCount: qCount, sections };
}
