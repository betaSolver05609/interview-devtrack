import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { CompanyWiseDataService, decodeCompanyWiseData } from '../data/company-wise-data.service';
import { RawCompanyWiseData } from '../data/dsa.models';
import { CompanyDetail } from './company-detail';
import { CompanyList } from './company-list';

const raw: RawCompanyWiseData = {
  generatedAt: '2026-12-13T00:00:00.000Z',
  periods: [
    { key: 'd30', label: '30 days' },
    { key: 'all', label: 'All time' },
  ],
  topics: ['Array', 'Hash Table', 'Design'],
  questions: [
    ['Two Sum', 'two-sum', 'E', 0.55, [0, 1]],
    ['LRU Cache', 'lru-cache', 'M', 0.44, [1, 2]],
    ['Median of Two Sorted Arrays', 'median-of-two-sorted-arrays', 'H', 0.4, [0]],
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
          [2, 10],
        ],
      },
    },
    { n: 'Globex', s: 'globex', p: { all: [[1, 50]] } },
  ],
};

function setup() {
  localStorage.clear();
  TestBed.configureTestingModule({ providers: [provideRouter([])] });
  const data = TestBed.inject(CompanyWiseDataService);
  data.data.set(decodeCompanyWiseData(raw)); // skip the network fetch
}

describe('CompanyList', () => {
  beforeEach(setup);

  it('renders a card per company, most questions first, and pins starred ones', async () => {
    const fixture = TestBed.createComponent(CompanyList);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const names = () => [...el.querySelectorAll('.card-title')].map((n) => n.textContent?.trim());

    expect(names()).toEqual(['Acme', 'Globex']);

    (el.querySelector('[aria-label="Star Globex"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(el.textContent).toContain('Target companies');
    expect(names()).toEqual(['Globex', 'Acme']);
  });
});

describe('CompanyDetail', () => {
  beforeEach(setup);

  async function render(period?: string) {
    const fixture = TestBed.createComponent(CompanyDetail);
    fixture.componentRef.setInput('slug', 'acme');
    if (period) fixture.componentRef.setInput('period', period);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const titles = () =>
      [...el.querySelectorAll('tbody .question-link')].map((n) => n.textContent?.trim());
    return { fixture, el, titles };
  }

  it('lists the all-time questions by frequency', async () => {
    const { titles } = await render();
    expect(titles()).toEqual(['Two Sum', 'LRU Cache', 'Median of Two Sorted Arrays']);
  });

  it('honours the period query param', async () => {
    const { titles } = await render('d30');
    expect(titles()).toEqual(['Two Sum']);
  });

  it('marks questions solved and filters by status', async () => {
    const { fixture, el, titles } = await render();
    (el.querySelector('[aria-label="Mark LRU Cache as solved"]') as HTMLInputElement).click();
    await fixture.whenStable();
    expect(el.textContent).toContain('1 / 3');

    const status = el.querySelector('select[aria-label="Status"]') as HTMLSelectElement;
    status.value = 'unsolved';
    status.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(titles()).toEqual(['Two Sum', 'Median of Two Sorted Arrays']);
  });

  it('shows a message for an unknown company', async () => {
    const fixture = TestBed.createComponent(CompanyDetail);
    fixture.componentRef.setInput('slug', 'nope');
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('No company called');
  });
});
