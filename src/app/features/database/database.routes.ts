import { Routes } from '@angular/router';
import { StudyProgress } from '../../shared/study/study-progress';
import { StudySubtab, StudySubtabs } from '../../shared/study/study-subtabs';
import { DbProgressService } from './data/db-progress.service';
import { DbShell } from './db-shell';

const viewer = () => import('../../shared/study/study-doc-viewer').then((m) => m.StudyDocViewer);

/** A document page: route data binds to the viewer's `src` input (withComponentInputBinding). */
function doc(path: string, title: string, file: string) {
  return {
    path,
    title: `${title} · DevTrack`,
    loadComponent: viewer,
    data: { src: `data/database/${file}.json` },
  };
}

function section(path: string, tabs: StudySubtab[], children: Routes) {
  return {
    path,
    component: StudySubtabs,
    data: { tabs },
    children: [{ path: '', pathMatch: 'full' as const, redirectTo: tabs[0].path }, ...children],
  };
}

export const DATABASE_ROUTES: Routes = [
  {
    path: '',
    component: DbShell,
    providers: [{ provide: StudyProgress, useExisting: DbProgressService }],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'sql' },
      section(
        'sql',
        [
          { path: 'refresher', label: 'Refresher', icon: 'bi-journal-text' },
          { path: 'practice', label: 'Practice', icon: 'bi-pencil-square' },
        ],
        [
          doc('refresher', 'SQL refresher', 'sql-refresher'),
          {
            path: 'practice',
            title: 'SQL practice · DevTrack',
            loadComponent: () =>
              import('./sql-practice/db-sql-practice').then((m) => m.DbSqlPractice),
          },
        ],
      ),
      section(
        'nosql',
        [
          { path: 'refresher', label: 'Refresher', icon: 'bi-journal-text' },
          { path: 'questions', label: 'Interview questions', icon: 'bi-question-circle' },
        ],
        [
          doc('refresher', 'MongoDB refresher', 'nosql-refresher'),
          doc('questions', 'MongoDB interview questions', 'nosql-questions'),
        ],
      ),
      section(
        'advanced',
        [
          { path: 'questions', label: 'Advanced questions', icon: 'bi-mortarboard' },
          { path: 'special-db', label: 'Special DBs', icon: 'bi-stars' },
        ],
        [
          doc('questions', 'Advanced DB engineering', 'advanced-questions'),
          doc('special-db', 'Aurora & Cassandra', 'special-db'),
        ],
      ),
      {
        path: 'companies',
        title: 'Company-wise SQL · DevTrack',
        loadComponent: () => import('./company-sql/db-company-sql').then((m) => m.DbCompanySql),
      },
    ],
  },
];
