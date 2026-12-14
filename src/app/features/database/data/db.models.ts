/** Shapes of the JSON written by scripts/build-database-data.mjs. */

export interface DbResultSet {
  columns: string[];
  rows: (string | number | null)[][];
}

export interface CompanySqlQuestion {
  id: string;
  company: string;
  title: string;
  level: 'Easy' | 'Medium' | 'Hard';
  topics: string[];
  problemHtml: string;
  setup: string;
  playgroundUrl: string;
  expected: DbResultSet;
  hintsHtml: string[];
  solution: string;
  explanationHtml: string;
  alternatives: { title: string; sql: string }[];
  notesHtml: string | null;
}

export interface CompanySqlData {
  playground: string;
  questions: CompanySqlQuestion[];
}

export interface PracticeSeed {
  seed: string;
  tables: string[];
  playgroundUrl: string;
}
