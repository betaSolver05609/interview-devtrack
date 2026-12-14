import { Injectable } from '@angular/core';
import { Routes } from '@angular/router';
import { StudyProgress } from '../../shared/study/study-progress';

/** A content-only section: a Refresher and a Practice tab, from content/sections/<id>/. */
export interface ContentSection {
  id: string;
  title: string;
  icon: string;
}

/** Keep the ids in sync with scripts/build-sections-data.mjs. The id is also the URL path. */
export const CONTENT_SECTIONS: ContentSection[] = [
  { id: 'core-java', title: 'Core Java', icon: 'bi-cup-hot' },
  { id: 'spring-boot', title: 'Spring Boot', icon: 'bi-flower1' },
  { id: 'kafka', title: 'Kafka', icon: 'bi-broadcast' },
  { id: 'aws', title: 'AWS', icon: 'bi-cloud' },
  { id: 'ai-engineer', title: 'AI Engineer', icon: 'bi-robot' },
  { id: 'python', title: 'Python', icon: 'bi-filetype-py' },
];

export const SECTION_TABS = [
  { kind: 'refresher', label: 'Refresher', icon: 'bi-journal-text' },
  { kind: 'practice', label: 'Practice', icon: 'bi-pencil-square' },
];

export interface SectionDocInfo {
  doc: string;
  sections: number;
  questions: number;
}

/** data/sections/index.json: section id → kind → document info (only for content that exists). */
export type SectionsIndex = Record<string, Partial<Record<string, SectionDocInfo>>>;

/** Loads data/sections/index.json once per session. */
@Injectable({ providedIn: 'root' })
export class SectionsDataService {
  private index_: Promise<SectionsIndex> | null = null;

  index(): Promise<SectionsIndex> {
    if (!this.index_) {
      this.index_ = fetch('data/sections/index.json').then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<SectionsIndex>;
      });
      this.index_.catch(() => (this.index_ = null));
    }
    return this.index_;
  }
}

/** Practiced questions of one content section, stored under `<id>.progress`. */
export class SectionProgress extends StudyProgress {
  constructor(sectionId: string) {
    super(`${sectionId}.progress`);
  }
}

/** Routes for one section, mounted at `/<id>` by app.routes.ts. */
export function sectionRoutes(section: ContentSection): Routes {
  return [
    {
      path: '',
      providers: [{ provide: StudyProgress, useFactory: () => new SectionProgress(section.id) }],
      children: [
        { path: '', pathMatch: 'full', redirectTo: 'refresher' },
        {
          path: ':kind',
          title: `${section.title} · DevTrack`,
          data: { sectionId: section.id },
          loadComponent: () => import('./section-page').then((m) => m.SectionPage),
        },
      ],
    },
  ];
}
