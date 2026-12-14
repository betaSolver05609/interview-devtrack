import { TestBed } from '@angular/core/testing';
import { decodeCompanyWiseData } from './company-wise-data.service';
import { DsaProgressService } from './dsa-progress.service';
import { RawCompanyWiseData } from './dsa.models';

const raw: RawCompanyWiseData = {
  generatedAt: '2026-12-13T00:00:00.000Z',
  periods: [
    { key: 'd30', label: '30 days' },
    { key: 'all', label: 'All time' },
  ],
  topics: ['Array', 'Hash Table'],
  questions: [
    ['Two Sum', 'two-sum', 'E', 0.55, [0, 1]],
    ['LRU Cache', 'lru-cache', 'M', null, [1]],
  ],
  companies: [
    {
      n: 'Acme',
      s: 'acme',
      p: {
        d30: [[0, 90]],
        all: [
          [0, 100],
          [1, 42.5],
        ],
      },
    },
  ],
};

describe('decodeCompanyWiseData', () => {
  it('expands questions and companies', () => {
    const data = decodeCompanyWiseData(raw);
    const acme = data.companies[0];

    expect(acme.name).toBe('Acme');
    expect(acme.periods.d30?.map((r) => r.question.slug)).toEqual(['two-sum']);
    expect(acme.periods.all?.[1]).toMatchObject({
      frequency: 42.5,
      question: {
        title: 'LRU Cache',
        difficulty: 'Medium',
        acceptance: null,
        topics: ['Hash Table'],
      },
    });
    expect(acme.periods.all?.[0].question.url).toBe('https://leetcode.com/problems/two-sum/');
  });

  it('dedupes allQuestions across periods', () => {
    const acme = decodeCompanyWiseData(raw).companies[0];
    expect(acme.allQuestions.map((q) => q.slug)).toEqual(['two-sum', 'lru-cache']);
  });
});

describe('DsaProgressService', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it('toggles solved and revisit independently', () => {
    const svc = TestBed.inject(DsaProgressService);
    svc.toggleSolved('two-sum');
    svc.toggleRevisit('two-sum');
    expect(svc.isSolved('two-sum')).toBe(true);
    expect(svc.isRevisit('two-sum')).toBe(true);
    expect(svc.solvedCount()).toBe(1);

    svc.toggleSolved('two-sum');
    expect(svc.isSolved('two-sum')).toBe(false);
    expect(svc.isRevisit('two-sum')).toBe(true);
  });

  it('persists to localStorage', () => {
    const svc = TestBed.inject(DsaProgressService);
    svc.toggleSolved('two-sum');
    svc.toggleStar('acme');
    TestBed.tick(); // flush the persisting effects

    TestBed.resetTestingModule();
    const reloaded = TestBed.inject(DsaProgressService);
    expect(reloaded.isSolved('two-sum')).toBe(true);
    expect(reloaded.isStarred('acme')).toBe(true);
  });
});
