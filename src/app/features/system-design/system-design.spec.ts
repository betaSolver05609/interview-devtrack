import { TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { StudyDocService } from '../../shared/study/study-doc.service';
import { SdCompanyDetail } from './company-wise/sd-company-detail';
import { SdDataService } from './data/sd-data.service';
import { SdIndex, SdQuestionDetail } from './data/sd.models';
import { SdQuestion } from './question/sd-question';
import { SYSTEM_DESIGN_ROUTES } from './system-design.routes';

const index: SdIndex = {
  generatedAt: '2026-12-13T00:00:00.000Z',
  companies: [
    {
      slug: 'acme',
      name: 'Acme',
      questions: [
        {
          id: 'acme-01',
          number: 1,
          title: 'Design a URL Shortener',
          category: 'Easy',
          description: 'Short links',
          keyComponents: null,
          challenges: null,
          focus: 'Hashing',
          hasConversation: true,
          summary: 'Short codes at high read volume.',
          level: 'Easy',
          topics: ['Caching'],
        },
        {
          id: 'acme-02',
          number: 2,
          title: 'Design a Chat System',
          category: 'Medium',
          description: 'Realtime chat',
          keyComponents: 'WebSockets',
          challenges: 'Ordering',
          focus: null,
          hasConversation: false,
        },
      ],
    },
  ],
};

const withConversation: SdQuestionDetail = {
  ...index.companies[0].questions[0],
  company: 'acme',
  conversation: {
    title: 'Design a URL Shortener',
    summary: 'Short codes at high read volume.',
    level: 'Easy',
    topics: ['Caching'],
    words: 100,
    sections: [
      {
        kind: 'clarify',
        title: 'Clarify requirements',
        turns: [
          { speaker: 'interviewer', html: '<p>Design bit.ly.</p>' },
          { speaker: 'you', html: '<p>Do we need <strong>custom aliases</strong>?</p>' },
          { speaker: 'coach', html: '<p>Scope first.</p>' },
        ],
      },
    ],
    cheatSheetHtml: '<ul><li>Use a cache</li></ul>',
  },
};

const writeUpOnly: SdQuestionDetail = {
  ...index.companies[0].questions[1],
  company: 'acme',
  originalHtml: '<h2>Requirements</h2><p>Original text</p>',
};

function setup() {
  localStorage.clear();
  TestBed.configureTestingModule({ providers: [provideRouter([])] });
  const data = TestBed.inject(SdDataService);
  data.index.set(index);
  data.question = (id: string) =>
    Promise.resolve(id === 'acme-01' ? withConversation : writeUpOnly);
}

async function renderQuestion(id: string) {
  const fixture = TestBed.createComponent(SdQuestion);
  fixture.componentRef.setInput('company', 'acme');
  fixture.componentRef.setInput('questionId', id);
  await fixture.whenStable();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

describe('SdQuestion', () => {
  beforeEach(setup);

  it('renders the conversation with speakers, coach notes and cheat sheet', async () => {
    const { el } = await renderQuestion('acme-01');
    expect(el.querySelector('.sd-turn-interviewer')?.textContent).toContain('Design bit.ly.');
    expect(el.querySelector('.sd-turn-you strong')?.textContent).toBe('custom aliases');
    expect(el.querySelector('.sd-coach')?.textContent).toContain('Scope first.');
    expect(el.querySelector('#sd-cheat-sheet')?.textContent).toContain('Use a cache');
    expect(el.textContent).toContain('1 / 2'); // prev/next position
  });

  it('hides your answers in practice mode until revealed', async () => {
    const { fixture, el } = await renderQuestion('acme-01');
    (el.querySelector('#practiceMode') as HTMLInputElement).click();
    await fixture.whenStable();

    expect(el.querySelector('.sd-turn-you .sd-prose')).toBeNull();
    expect(el.querySelector('.sd-turn-interviewer .sd-prose')).not.toBeNull();
    expect(el.textContent).toContain('0 / 1 answers revealed');

    (el.querySelector('.sd-reveal') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(el.querySelector('.sd-turn-you .sd-prose')?.textContent).toContain('custom aliases');
    expect(el.textContent).toContain('1 / 1 answers revealed');
  });

  it('falls back to the original write-up when there is no conversation', async () => {
    const { el } = await renderQuestion('acme-02');
    expect(el.textContent).toContain("isn't written yet");
    expect(el.querySelector('article.sd-prose h2')?.textContent).toBe('Requirements');
  });

  it('marks a question practiced', async () => {
    const { fixture, el } = await renderQuestion('acme-01');
    const btn = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Mark as practiced'),
    )!;
    btn.click();
    await fixture.whenStable();
    expect(btn.textContent).toContain('Practiced');
  });
});

describe('SdCompanyDetail', () => {
  beforeEach(setup);

  it('groups questions by category and filters by level', async () => {
    const fixture = TestBed.createComponent(SdCompanyDetail);
    fixture.componentRef.setInput('company', 'acme');
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;

    const headings = [...el.querySelectorAll('h3')].map((h) => h.textContent?.trim());
    expect(headings).toEqual(['Easy', 'Medium']);
    expect(el.textContent).toContain('write-up only');

    const level = el.querySelector('select[aria-label="Level"]') as HTMLSelectElement;
    level.value = 'Easy';
    level.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(el.querySelectorAll('.sd-question').length).toBe(1);
  });
});

describe('Topic-wise refresher', () => {
  it('renders the refresher and scrolls to a section from the table of contents', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [{ path: 'system-design', children: SYSTEM_DESIGN_ROUTES }],
          withComponentInputBinding(),
        ),
      ],
    });
    let requested = '';
    TestBed.inject(StudyDocService).doc = (src: string) => {
      requested = src;
      return Promise.resolve({
        id: 'sd-topics',
        title: 'System Design Refresher',
        introHtml: '',
        questionCount: 0,
        sections: [
          {
            id: 'table-of-contents',
            title: 'Table of Contents',
            level: 2,
            blocks: [
              { t: 'html', html: '<ol><li><a href="#st-sec-6-caching">Caching</a></li></ol>' },
            ],
          },
          {
            id: '6-caching',
            title: '6. Caching',
            level: 2,
            blocks: [{ t: 'html', html: '<p>Cache-aside is the most common strategy.</p>' }],
          },
        ],
      });
    };
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/system-design/topics');
    await harness.fixture.whenStable();
    const el = harness.fixture.nativeElement as HTMLElement;

    expect(requested).toBe('data/system-design/topics.json');
    expect(el.textContent).toContain('Cache-aside is the most common strategy.');

    const target = el.querySelector<HTMLElement>('#st-sec-6-caching')!;
    const scrolled = vi.fn();
    target.scrollIntoView = scrolled;
    const link = el.querySelector<HTMLAnchorElement>('a[href="#st-sec-6-caching"]')!;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(scrolled).toHaveBeenCalled();
  });
});
