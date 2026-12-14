import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { StudyDocService } from '../../shared/study/study-doc.service';
import { StudyDoc } from '../../shared/study/study.models';
import { FeDataService, FeIndex, FeProgressService } from './data/fe-data';
import { FRONTEND_ROUTES } from './frontend.routes';

const ref = (kind: string, label: string, doc: string, questions = 0) => ({
  kind,
  label,
  icon: 'bi-journal-text',
  doc,
  sections: 1,
  questions,
});

const index: FeIndex = {
  tracks: [
    {
      id: 'html',
      title: 'HTML',
      icon: 'bi-filetype-html',
      docs: [
        ref('refresher', 'Refresher', 'html-refresher'),
        ref('practice', 'Practice', 'html-practice', 1),
      ],
    },
    {
      id: 'react',
      title: 'React',
      icon: 'bi-lightning-charge',
      docs: [
        ref('refresher', 'Refresher', 'react-refresher'),
        ref('practice', 'Practice', 'react-practice', 1),
        ref('bank', 'Question bank', 'react-bank', 75),
      ],
    },
  ],
  advanced: [
    {
      id: 'architecture',
      title: 'Architecture',
      icon: 'bi-diagram-3',
      docs: [ref('refresher', 'Refresher', 'adv-architecture-refresher')],
    },
    {
      id: 'testing',
      title: 'Testing',
      icon: 'bi-check2-square',
      docs: [
        ref('refresher', 'Refresher', 'adv-testing-refresher'),
        ref('bank', 'Question bank', 'adv-testing-bank', 28),
      ],
    },
  ],
};

/** Every document is a one-question doc titled after its file, so tests can tell them apart. */
const docFor = (src: string): StudyDoc => {
  const id = src.replace(/^.*\/|\.json$/g, '');
  return {
    id,
    title: id,
    introHtml: '',
    questionCount: 1,
    sections: [
      {
        id: 's',
        title: `Section of ${id}`,
        level: 2,
        blocks: [
          {
            t: 'q',
            id: `${id}:q1`,
            label: 'Q1',
            stars: 2,
            html: `Question in ${id}`,
            promptHtml: '<p><strong>Prompt:</strong> build it.</p>',
            answerLabel: 'Model solution',
            answerHtml: '<p>Solution.</p>',
          },
        ],
      },
    ],
  };
};

async function open(url: string) {
  localStorage.clear();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([{ path: 'frontend', children: FRONTEND_ROUTES }], withComponentInputBinding()),
    ],
  });
  TestBed.inject(FeDataService).index = () => Promise.resolve(index);
  TestBed.inject(StudyDocService).doc = (src: string) => Promise.resolve(docFor(src));
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  await harness.fixture.whenStable();
  return { harness, el: harness.routeNativeElement!.parentElement as HTMLElement };
}

const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('Frontend section', () => {
  it('opens a track at its refresher, with every tab including Advanced Frontend', async () => {
    const { el } = await open('/frontend/html');
    expect(TestBed.inject(Router).url).toBe('/frontend/html/refresher');
    const tabs = [...el.querySelectorAll('.nav-tabs .nav-link')].map(text);
    expect(tabs).toEqual([
      'HTML',
      'CSS',
      'JavaScript',
      'TypeScript',
      'React',
      'Next.js',
      'Angular',
      'Advanced Frontend',
    ]);
    expect(text(el.querySelector('.fe-subtabs .active'))).toBe('Refresher');
    expect(text(el)).toContain('Question in html-refresher');
  });

  it('switches documents with the pills and counts practiced questions', async () => {
    const { harness, el } = await open('/frontend/react/bank');
    expect(text(el.querySelector('.fe-subtabs .active'))).toBe('Question bank 75');
    expect(text(el)).toContain('Question in react-bank');

    await harness.navigateByUrl('/frontend/react/practice');
    await harness.fixture.whenStable();
    expect(text(el)).toContain('Question in react-practice');

    TestBed.inject(FeProgressService).toggle('react-practice:q1');
    await harness.fixture.whenStable();
    expect(text(el.querySelector('.badge'))).toBe('1 practiced');
  });

  it('lists Advanced Frontend areas and opens the first document of an area', async () => {
    const { harness, el } = await open('/frontend/advanced');
    expect(TestBed.inject(Router).url).toBe('/frontend/advanced/architecture');
    expect([...el.querySelectorAll('.fe-areas a')].map(text)).toEqual(['Architecture', 'Testing']);

    await harness.navigateByUrl('/frontend/advanced/testing');
    await harness.fixture.whenStable();
    expect(text(el.querySelector('h2'))).toBe('Testing');
    expect(text(el)).toContain('Question in adv-testing-refresher');

    await harness.navigateByUrl('/frontend/advanced/testing/bank');
    await harness.fixture.whenStable();
    expect(text(el)).toContain('Question in adv-testing-bank');
  });

  it('says so for an unknown document', async () => {
    const { el } = await open('/frontend/react/nope');
    expect(text(el)).toContain("This page doesn't exist.");
  });
});
