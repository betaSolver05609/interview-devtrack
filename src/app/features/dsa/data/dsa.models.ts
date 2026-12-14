export type Difficulty = 'Easy' | 'Medium' | 'Hard';

export type PeriodKey = 'd30' | 'm3' | 'm6' | 'gt6m' | 'all';

export interface Period {
  key: PeriodKey;
  label: string;
}

export interface Question {
  title: string;
  /** LeetCode slug; the stable id used for progress tracking. */
  slug: string;
  url: string;
  difficulty: Difficulty;
  /** 0–1, or null when unknown. */
  acceptance: number | null;
  topics: string[];
}

export interface CompanyQuestion {
  question: Question;
  /** How often the company asks it within the period, 0–100. */
  frequency: number;
}

export interface Company {
  name: string;
  slug: string;
  periods: Partial<Record<PeriodKey, CompanyQuestion[]>>;
  /** Every distinct question this company asks, across all periods. */
  allQuestions: Question[];
}

export interface CompanyWiseData {
  generatedAt: string;
  periods: Period[];
  topics: string[];
  companies: Company[];
}

/** Raw shape of public/data/dsa/company-wise.json (see scripts/build-dsa-data.mjs). */
export interface RawCompanyWiseData {
  generatedAt: string;
  periods: Period[];
  topics: string[];
  questions: [string, string, 'E' | 'M' | 'H', number | null, number[]][];
  companies: { n: string; s: string; p: Partial<Record<PeriodKey, [number, number][]>> }[];
}

export const DIFFICULTIES: Difficulty[] = ['Easy', 'Medium', 'Hard'];
