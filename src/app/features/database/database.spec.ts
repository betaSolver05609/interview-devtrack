import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { DbCompanySql } from './company-sql/db-company-sql';
import { DbDataService } from './data/db-data.service';
import { DbProgressService } from './data/db-progress.service';
import { CompanySqlData, PracticeSeed } from './data/db.models';
import { DbSqlPractice } from './sql-practice/db-sql-practice';
import { StudyDocViewer } from '../../shared/study/study-doc-viewer';
import { StudyDocService } from '../../shared/study/study-doc.service';
import { StudyProgress } from '../../shared/study/study-progress';
import { StudyDoc } from '../../shared/study/study.models';

const doc: StudyDoc = {
  id: 'sql-practice',
  title: 'SQL Practice',
  introHtml: '<p>Intro text</p>',
  questionCount: 2,
  sections: [
    {
      id: 'a',
      title: 'Section A',
      level: 2,
      blocks: [
        { t: 'html', html: '<p>Some <code>notes</code></p>' },
        {
          t: 'q',
          id: 'sql-practice:A1',
          label: 'A1',
          stars: 2,
          html: 'Top 3 salaries?',
          answerLabel: 'Hint',
          answerHtml: '<p>Use DENSE_RANK</p>',
        },
        {
          t: 'q',
          id: 'sql-practice:H1',
          label: '1',
          stars: 0,
          html: 'Tell me about a slow query.',
        },
      ],
    },
  ],
};

const seed: PracticeSeed = {
  seed: 'CREATE TABLE t(x);',
  tables: ['customers', 'orders'],
  playgroundUrl: 'https://codewithsql.com/playground#q=CREATE',
};

const companySql: CompanySqlData = {
  playground: 'https://codewithsql.com/playground',
  questions: [
    {
      id: 'acme-dupes',
      company: 'Acme',
      title: 'Find duplicate emails',
      level: 'Easy',
      topics: ['GROUP BY'],
      problemHtml: '<p>Find dupes.</p>',
      setup: 'CREATE TABLE e(x);',
      playgroundUrl: 'https://codewithsql.com/playground#q=acme',
      expected: { columns: ['email'], rows: [['a@x.com'], [null]] },
      hintsHtml: ['First hint', 'Second hint'],
      solution: 'SELECT email FROM e;',
      explanationHtml: '<p>Because.</p>',
      alternatives: [{ title: 'Window', sql: 'SELECT 1;' }],
      notesHtml: '<p>Was T-SQL.</p>',
    },
    {
      id: 'globex-hard',
      company: 'Globex',
      title: 'Gaps and islands',
      level: 'Hard',
      topics: ['Window functions'],
      problemHtml: '<p>Streaks.</p>',
      setup: '',
      playgroundUrl: 'https://codewithsql.com/playground#q=globex',
      expected: { columns: ['n'], rows: [] },
      hintsHtml: [],
      solution: 'SELECT 1;',
      explanationHtml: '',
      alternatives: [],
      notesHtml: null,
    },
  ],
};

function setup() {
  localStorage.clear();
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: StudyProgress, useExisting: DbProgressService }],
  });
  TestBed.inject(StudyDocService).doc = () => Promise.resolve(doc);
  const data = TestBed.inject(DbDataService);
  data.practiceSeed = () => Promise.resolve(seed);
  data.companySql = () => Promise.resolve(companySql);
}

const buttonWith = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text));

describe('Database study pages', () => {
  beforeEach(setup);

  async function render(playground: boolean) {
    const fixture = playground
      ? TestBed.createComponent(DbSqlPractice)
      : TestBed.createComponent(StudyDocViewer);
    if (!playground) fixture.componentRef.setInput('src', 'data/database/sql-practice.json');
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('shows the playground banner before any question', async () => {
    const { el } = await render(true);
    const banner = el.querySelector('.db-playground')!;
    const firstQuestion = el.querySelector('.st-q')!;
    expect(banner.textContent).toContain('https://codewithsql.com/playground');
    expect(
      banner.compareDocumentPosition(firstQuestion) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(el.querySelector<HTMLAnchorElement>('.db-playground a[href*="#q="]')?.href).toBe(
      seed.playgroundUrl,
    );
    expect(banner.textContent).toContain('customers, orders');
  });

  it('has no playground banner on other pages', async () => {
    const { el } = await render(false);
    expect(el.querySelector('.db-playground')).toBeNull();
  });

  it('hides answers until revealed, and supports reveal-all', async () => {
    const { fixture, el } = await render(false);
    expect(el.querySelector('.st-answer')).toBeNull();
    expect(el.textContent).toContain('No model answer');

    buttonWith(el, 'Show hint')!.click();
    await fixture.whenStable();
    expect(el.querySelector('.st-answer')?.textContent).toContain('DENSE_RANK');

    buttonWith(el, 'Hide all answers')!.click(); // the only answerable question is open
    await fixture.whenStable();
    expect(el.querySelector('.st-answer')).toBeNull();
  });

  it('persists practiced questions and can hide them', async () => {
    const { fixture, el } = await render(false);
    el.querySelector<HTMLInputElement>('#st-p-sql-practice\\:A1')!.click();
    await fixture.whenStable();

    expect(TestBed.inject(DbProgressService).isPracticed('sql-practice:A1')).toBe(true);
    expect(el.textContent).toContain('1 of 2 questions practiced');

    el.querySelector<HTMLInputElement>('#st-hide-practiced')!.click();
    await fixture.whenStable();
    expect(el.querySelectorAll('.st-q').length).toBe(1);
  });
});

describe('DbCompanySql', () => {
  beforeEach(setup);

  async function render() {
    const fixture = TestBed.createComponent(DbCompanySql);
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('lists questions under the playground banner and filters by company', async () => {
    const { fixture, el } = await render();
    expect(el.firstElementChild?.classList).toContain('db-playground');
    expect(el.querySelectorAll('.db-co-q').length).toBe(2);

    const select = el.querySelector<HTMLSelectElement>('select[aria-label="Company"]')!;
    select.value = 'Globex';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(el.querySelectorAll('.db-co-q').length).toBe(1);
    expect(el.textContent).toContain('Gaps and islands');
  });

  it('expands a question with expected output, progressive hints and a hidden solution', async () => {
    const { fixture, el } = await render();
    el.querySelector<HTMLButtonElement>('.db-co-toggle')!.click();
    await fixture.whenStable();

    expect(el.querySelector<HTMLAnchorElement>('a[href$="#q=acme"]')).not.toBeNull();
    const cells = [...el.querySelectorAll('.db-co-result td')].map((td) => td.textContent?.trim());
    expect(cells).toEqual(['a@x.com', 'NULL']);

    expect(el.textContent).not.toContain('First hint');
    buttonWith(el, 'Show hint 1 of 2')!.click();
    await fixture.whenStable();
    expect(el.textContent).toContain('First hint');
    expect(el.textContent).not.toContain('Second hint');

    expect(el.textContent).not.toContain('SELECT email FROM e;');
    buttonWith(el, 'Show solution')!.click();
    await fixture.whenStable();
    expect(el.textContent).toContain('SELECT email FROM e;');
    expect(el.textContent).toContain('Alternative: Window');
    expect(el.textContent).toContain('Was T-SQL.');
  });
});
