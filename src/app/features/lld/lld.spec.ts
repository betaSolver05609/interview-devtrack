import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { StudyDocViewer } from '../../shared/study/study-doc-viewer';
import { StudyDocService } from '../../shared/study/study-doc.service';
import { StudyProgress } from '../../shared/study/study-progress';
import { StudyDoc } from '../../shared/study/study.models';
import { LldDataService } from './data/lld-data.service';
import { LldProgressService } from './data/lld-progress.service';
import { LldIndex, LldProblem as LldProblemData } from './data/lld.models';
import { LldProblem } from './problems/lld-problem';
import { LldListFilters, LldProblemList } from './problems/lld-problem-list';

const index: LldIndex = {
  problems: [
    {
      id: 'q01-parking-lot',
      number: 1,
      title: 'Design a Parking Lot',
      range: '1-100',
      kind: 'design',
      summary: 'Floors, spots and strategies.',
      languages: ['Java', 'Python'],
      top: true,
    },
    {
      id: '101-maximum-calories',
      number: 101,
      title: 'Maximum Calories within Budget',
      range: '101-300',
      kind: 'dsa',
      summary: 'Unbounded knapsack.',
      languages: ['Python'],
      top: false,
    },
  ],
};

const parkingLot: LldProblemData = {
  ...index.problems[0],
  solutions: [
    {
      language: 'Java',
      label: 'Java',
      html:
        '<p>Java tutorial</p><div class="st-codeblock"><div class="st-codebar"><span>Java</span>' +
        '<button type="button" class="st-copy">Copy</button></div><pre><code class="hljs">' +
        '<span class="st-line"><span class="hljs-keyword">class</span> A {}</span></code></pre></div>',
    },
    {
      language: 'Python',
      label: 'Python',
      html: '<p>Python tutorial, see <a href="/lld/questions/all/101-maximum-calories">101</a></p>',
    },
  ],
};

const practice: StudyDoc = {
  id: 'lld-practice',
  title: 'LLD Practice',
  introHtml: '',
  questionCount: 1,
  sections: [
    {
      id: 'problem-1-parking-lot',
      title: 'Problem 1: Parking Lot',
      level: 2,
      blocks: [
        {
          t: 'q',
          id: 'lld-practice:p1',
          label: 'P1',
          stars: 2,
          html: 'Parking Lot',
          promptHtml: '<p><strong>Requirements:</strong> park and unpark.</p>',
          answerLabel: 'Model solution',
          answerHtml: '<p>Use a Strategy for allocation.</p>',
        },
      ],
    },
  ],
};

function setup() {
  localStorage.clear();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: '**', children: [] }]),
      { provide: StudyProgress, useExisting: LldProgressService },
    ],
  });
  TestBed.inject(LldListFilters).reset();
  const data = TestBed.inject(LldDataService);
  data.index = () => Promise.resolve(index);
  data.problem = () => Promise.resolve(parkingLot);
  TestBed.inject(StudyDocService).doc = () => Promise.resolve(practice);
}

describe('LldProblemList', () => {
  beforeEach(setup);

  it('filters by type, top-2026 and search', async () => {
    const fixture = TestBed.createComponent(LldProblemList);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const rows = () => [...el.querySelectorAll('.lld-title')].map((a) => a.textContent?.trim());
    expect(rows()).toEqual(['Design a Parking Lot', 'Maximum Calories within Budget']);

    [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('DSA-style'))!.click();
    await fixture.whenStable();
    expect(rows()).toEqual(['Maximum Calories within Budget']);

    const filters = TestBed.inject(LldListFilters);
    filters.kind.set('');
    filters.topOnly.set(true);
    await fixture.whenStable();
    expect(rows()).toEqual(['Design a Parking Lot']);

    filters.topOnly.set(false);
    filters.search.set('knapsack');
    await fixture.whenStable();
    expect(rows()).toEqual(['Maximum Calories within Budget']);
  });
});

describe('LldProblem', () => {
  beforeEach(setup);

  async function render() {
    const fixture = TestBed.createComponent(LldProblem);
    fixture.componentRef.setInput('problemId', 'q01-parking-lot');
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('opens the preferred language and remembers a switch', async () => {
    const { fixture, el } = await render();
    expect(el.querySelector('.lld-tutorial')?.textContent).toContain('Python tutorial');
    expect(el.textContent).not.toMatch(/codezym/i);

    [...el.querySelectorAll('.nav-link')]
      .find((b) => b.textContent?.includes('Java'))!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await fixture.whenStable();
    expect(el.querySelector('.lld-tutorial')?.textContent).toContain('Java tutorial');
    expect(TestBed.inject(LldProgressService).language()).toBe('Java');
  });

  it('copies a code block from its Copy button', async () => {
    const { fixture, el } = await render();
    TestBed.inject(LldProgressService).language.set('Java');
    fixture.componentInstance['select'](parkingLot.solutions[0]);
    await fixture.whenStable();
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (t: string) => ((copied = t), Promise.resolve()) },
    });
    el.querySelector<HTMLButtonElement>('.st-copy')!.click();
    await Promise.resolve();
    expect(copied).toBe('class A {}');
    expect(el.querySelector('.hljs-keyword')).not.toBeNull();
  });

  it('marks the problem practiced', async () => {
    const { fixture, el } = await render();
    [...el.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Mark as practiced'))!
      .click();
    await fixture.whenStable();
    expect(TestBed.inject(LldProgressService).isPracticed('problem:q01-parking-lot')).toBe(true);
  });

  it('follows in-app links in tutorials with the router', async () => {
    const { el } = await render();
    const router = TestBed.inject(Router);
    let navigated = '';
    router.navigateByUrl = ((url: string) => {
      navigated = url;
      return Promise.resolve(true);
    }) as Router['navigateByUrl'];
    const link = el.querySelector<HTMLAnchorElement>('.lld-tutorial a')!;
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(navigated).toBe('/lld/questions/all/101-maximum-calories');
  });
});

describe('Practice set design problems', () => {
  beforeEach(setup);

  it('shows requirements but hides the model solution', async () => {
    const fixture = TestBed.createComponent(StudyDocViewer);
    fixture.componentRef.setInput('src', 'data/lld/lld-practice.json');
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;

    expect(el.querySelector('.st-q-prompt')?.textContent).toContain('park and unpark');
    expect(el.textContent).not.toContain('Strategy for allocation');
    expect(el.textContent).not.toContain('On this page');

    [...el.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Show model solution'))!
      .click();
    await fixture.whenStable();
    expect(el.querySelector('.st-answer')?.textContent).toContain('Strategy for allocation');
  });
});
