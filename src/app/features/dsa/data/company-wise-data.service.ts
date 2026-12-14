import { Injectable, signal } from '@angular/core';
import {
  Company,
  CompanyQuestion,
  CompanyWiseData,
  Difficulty,
  PeriodKey,
  Question,
  RawCompanyWiseData,
} from './dsa.models';

const DATA_URL = 'data/dsa/company-wise.json';
const DIFFICULTY: Record<'E' | 'M' | 'H', Difficulty> = { E: 'Easy', M: 'Medium', H: 'Hard' };

export function decodeCompanyWiseData(raw: RawCompanyWiseData): CompanyWiseData {
  const questions: Question[] = raw.questions.map(([title, slug, d, acceptance, topicIdx]) => ({
    title,
    slug,
    url: `https://leetcode.com/problems/${slug}/`,
    difficulty: DIFFICULTY[d],
    acceptance,
    topics: topicIdx.map((i) => raw.topics[i]),
  }));

  const companies: Company[] = raw.companies.map((c) => {
    const periods: Partial<Record<PeriodKey, CompanyQuestion[]>> = {};
    const all = new Map<string, Question>();
    for (const [key, list] of Object.entries(c.p) as [PeriodKey, [number, number][]][]) {
      periods[key] = list.map(([qi, frequency]) => {
        const question = questions[qi];
        all.set(question.slug, question);
        return { question, frequency };
      });
    }
    return { name: c.n, slug: c.s, periods, allQuestions: [...all.values()] };
  });

  return { generatedAt: raw.generatedAt, periods: raw.periods, topics: raw.topics, companies };
}

/** Loads the company-wise dataset once, the first time the DSA section needs it. */
@Injectable({ providedIn: 'root' })
export class CompanyWiseDataService {
  readonly data = signal<CompanyWiseData | null>(null);
  readonly error = signal<string | null>(null);
  readonly loading = signal(false);

  load(): void {
    if (this.data() || this.loading()) return;
    this.loading.set(true);
    this.error.set(null);
    fetch(DATA_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<RawCompanyWiseData>;
      })
      .then((raw) => this.data.set(decodeCompanyWiseData(raw)))
      .catch((err: unknown) =>
        this.error.set(`Could not load company-wise questions (${String(err)}).`),
      )
      .finally(() => this.loading.set(false));
  }

  company(slug: string): Company | undefined {
    return this.data()?.companies.find((c) => c.slug === slug);
  }
}
