import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { Overview, OverviewTotals } from './overview';

const totals: OverviewTotals = {
  dsa: { questions: 1923, companies: 469, topics: 71 },
  systemDesign: { questions: 149, conversations: 64, companies: 10 },
  database: { questions: 280, companySql: 25 },
  lld: { problems: 403, designProblems: 99, top2026: 36, questions: 55 },
  frontend: { tracks: 7, areas: 14, questions: 217, prompts: 2910 },
};

describe('Overview', () => {
  beforeEach(() => {
    localStorage.clear();
    globalThis.fetch = (() =>
      Promise.resolve(new Response(JSON.stringify(totals)))) as typeof fetch;
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
  });

  async function render() {
    const fixture = TestBed.createComponent(Overview);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('greets the member and describes the library from content totals', async () => {
    await TestBed.inject(AuthService).signIn('betaSolver05609', 'Password@123');
    const el = await render();

    expect(el.querySelector('h1')?.textContent).toContain('betaSolver05609');
    // 1923 + 149 + 280 + 25 + 403 + 55 + 217 + 2910
    expect(el.querySelector('.ov-hero')?.textContent).toContain('5,962 questions and problems');

    const cards = [...el.querySelectorAll('.ov-section')].map((c) =>
      c.textContent?.replace(/\s+/g, ' '),
    );
    expect(cards.length).toBe(5);
    expect(cards[0]).toContain('1,923 coding questions');
    expect(cards[2]).toContain('305 questions & problems');
    expect(cards[3]).toContain('403 design problems');
    expect(cards[4]).toContain('3,127 questions & prompts');
  });

  it('shows no progress, streak or activity tracking', async () => {
    TestBed.inject(AuthService).continueAsGuest();
    const text = ((await render()).textContent ?? '').toLowerCase();
    for (const word of ['practiced', 'streak', 'activity', 'revisit']) {
      expect(text).not.toContain(word);
    }
    expect(text).toContain('a suggested way to prepare');
  });
});
