/** Shapes of the JSON written by scripts/build-lld-data.mjs. */

export type LldKind = 'design' | 'dsa';

export interface LldProblemMeta {
  /** Folder-based slug, e.g. `24-design-elevator-management-system-single-lift`. */
  id: string;
  number: number;
  title: string;
  /** Folder range in the source repo, e.g. `1-100`. */
  range: string;
  /** Pure object-oriented design vs. DSA-style design/coding question. */
  kind: LldKind;
  summary: string | null;
  languages: string[];
  /** Listed in the "Top LLD questions asked in 2026" list. */
  top: boolean;
}

export interface LldSolution {
  language: string;
  /** Tab label, e.g. `Python` or `Java: efficient java solution`. */
  label: string;
  html: string;
}

export interface LldProblem extends LldProblemMeta {
  solutions: LldSolution[];
}

export interface LldIndex {
  problems: LldProblemMeta[];
}
