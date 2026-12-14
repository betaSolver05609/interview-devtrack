import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { StudyDocService } from '../../shared/study/study-doc.service';
import { CONTENT_SECTIONS, sectionRoutes, SectionsDataService } from './sections';

async function open(url: string) {
  localStorage.clear();
  TestBed.configureTestingModule({
    providers: [
      provideRouter(
        CONTENT_SECTIONS.map((s) => ({ path: s.id, children: sectionRoutes(s) })),
        withComponentInputBinding(),
      ),
    ],
  });
  TestBed.inject(SectionsDataService).index = () =>
    Promise.resolve({ kafka: { practice: { doc: 'kafka-practice', sections: 1, questions: 1 } } });
  TestBed.inject(StudyDocService).doc = () =>
    Promise.resolve({
      id: 'kafka-practice',
      title: 'Kafka practice',
      introHtml: '',
      questionCount: 1,
      sections: [
        {
          id: 'rapid-fire',
          title: 'Rapid-fire',
          level: 2,
          blocks: [
            {
              t: 'q',
              id: 'kafka-practice:rapid-fire-1',
              label: '1',
              stars: 0,
              html: 'What is a partition?',
              answerLabel: 'Answer',
              answerHtml: '<p>The unit of ordering and parallelism.</p>',
            },
          ],
        },
      ],
    });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  await harness.fixture.whenStable();
  return { harness, el: harness.fixture.nativeElement as HTMLElement };
}

describe('Content sections', () => {
  it('registers Core Java, Spring Boot, Kafka, AWS, AI Engineer and Python', () => {
    expect(CONTENT_SECTIONS.map((s) => s.title)).toEqual([
      'Core Java',
      'Spring Boot',
      'Kafka',
      'AWS',
      'AI Engineer',
      'Python',
    ]);
  });

  it('opens at the refresher and says when content is coming', async () => {
    const { el } = await open('/core-java');
    expect(TestBed.inject(Router).url).toBe('/core-java/refresher');
    expect(el.querySelector('h1')?.textContent).toContain('Core Java');
    expect(el.textContent).toContain('The Core Java refresher is coming soon.');
  });

  it('renders content that exists, with its question count on the tab', async () => {
    const { el } = await open('/kafka/practice');
    expect(el.querySelector('.nav-link.active')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Practice 1',
    );
    expect(el.textContent).toContain('What is a partition?');
    expect(el.textContent).not.toContain('coming soon');
  });
});
