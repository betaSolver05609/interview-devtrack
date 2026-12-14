import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';

/** Content totals written by scripts/build-overview-data.mjs. */
export interface OverviewTotals {
  dsa: { questions: number; companies: number; topics: number };
  systemDesign: { questions: number; conversations: number; companies: number };
  database: { questions: number; companySql: number };
  lld: { problems: number; designProblems: number; top2026: number; questions: number };
  frontend: { tracks: number; areas: number; questions: number; prompts: number };
}

interface SectionCard {
  name: string;
  icon: string;
  link: string;
  count: number;
  unit: string;
  blurb: string;
  inside: { label: string; path: string; note?: string }[];
}

interface Step {
  title: string;
  text: string;
  links: { label: string; path: string }[];
}

/**
 * The landing page: what the library contains and how to use it. Content only, nothing
 * here depends on recorded progress (the app has no backend).
 */
@Component({
  selector: 'app-overview',
  imports: [RouterLink, DecimalPipe],
  templateUrl: './overview.html',
  styleUrl: './overview.scss',
})
export class Overview {
  private readonly auth = inject(AuthService);

  protected readonly totals = resource({
    loader: async () => {
      const res = await fetch('data/overview.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as OverviewTotals;
    },
  });

  protected readonly greeting = greetingFor(new Date());
  protected readonly name = computed(() =>
    this.auth.isMember() ? (this.auth.session()?.name ?? '') : '',
  );

  protected readonly grandTotal = computed(() => {
    const t = this.totals.value();
    return t
      ? t.dsa.questions +
          t.systemDesign.questions +
          t.database.questions +
          t.database.companySql +
          t.lld.problems +
          t.lld.questions +
          t.frontend.questions +
          t.frontend.prompts
      : 0;
  });

  protected readonly sections = computed<SectionCard[]>(() => {
    const t = this.totals.value();
    if (!t) return [];
    return [
      {
        name: 'DSA',
        icon: 'bi-code-square',
        link: '/dsa',
        count: t.dsa.questions,
        unit: 'coding questions',
        blurb: `Asked at ${fmt(t.dsa.companies)} companies, tagged across ${t.dsa.topics} topics and filterable by how recently they were asked.`,
        inside: [
          {
            label: 'Company-wise',
            path: '/dsa/companies',
            note: `${fmt(t.dsa.companies)} companies`,
          },
          { label: 'Topic-wise', path: '/dsa/topics', note: 'coming soon' },
        ],
      },
      {
        name: 'System Design',
        icon: 'bi-diagram-2',
        link: '/system-design',
        count: t.systemDesign.questions,
        unit: 'design questions',
        blurb: `${t.systemDesign.conversations} are written as mock-interview conversations: what to ask, what to answer, and why.`,
        inside: [
          {
            label: 'Company-wise',
            path: '/system-design/companies',
            note: `${t.systemDesign.companies} groups`,
          },
          { label: 'Topic-wise', path: '/system-design/topics', note: '18-topic refresher' },
        ],
      },
      {
        name: 'Database',
        icon: 'bi-database',
        link: '/database',
        count: t.database.questions + t.database.companySql,
        unit: 'questions & problems',
        blurb:
          'SQL and MongoDB refreshers, interview questions with model answers, DB internals, and company SQL problems you can run in a browser playground.',
        inside: [
          { label: 'SQL', path: '/database/sql', note: 'refresher · practice' },
          { label: 'NoSQL', path: '/database/nosql', note: 'refresher · questions' },
          {
            label: 'Advanced DB',
            path: '/database/advanced',
            note: 'internals · Aurora, Cassandra',
          },
          {
            label: 'Company-wise SQL',
            path: '/database/companies',
            note: `${t.database.companySql} problems`,
          },
        ],
      },
      {
        name: 'LLD',
        icon: 'bi-boxes',
        link: '/lld',
        count: t.lld.problems,
        unit: 'design problems',
        blurb: `${t.lld.designProblems} object-oriented designs plus DSA-style design questions, each with Python and/or Java walkthroughs.`,
        inside: [
          { label: 'Refresher', path: '/lld/refresher', note: 'OOP · SOLID · patterns' },
          { label: 'Top 20 (2026)', path: '/lld/questions/top', note: `${t.lld.top2026} problems` },
          { label: 'All problems', path: '/lld/questions/all', note: `${t.lld.problems}` },
          { label: 'Practice set', path: '/lld/practice', note: 'with model solutions' },
        ],
      },
      {
        name: 'Frontend',
        icon: 'bi-window',
        link: '/frontend',
        count: t.frontend.questions + t.frontend.prompts,
        unit: 'questions & prompts',
        blurb: `HTML, CSS, JavaScript, TypeScript, React, Next.js and Angular, each with a refresher and practice set (${t.frontend.questions} with model answers), plus ${t.frontend.areas} Advanced Frontend areas.`,
        inside: [
          {
            label: 'HTML · CSS · JavaScript',
            path: '/frontend/html',
            note: 'refresher · practice',
          },
          { label: 'TypeScript', path: '/frontend/typescript' },
          {
            label: 'React · Next.js · Angular',
            path: '/frontend/react',
            note: 'refresher · practice · bank',
          },
          {
            label: 'Advanced Frontend',
            path: '/frontend/advanced',
            note: `${t.frontend.areas} areas`,
          },
        ],
      },
    ];
  });

  protected readonly steps: Step[] = [
    {
      title: 'Refresh the fundamentals',
      text: 'Skim the refreshers once so the vocabulary is fresh: joins and windows, indexes, OOP, SOLID and the common patterns.',
      links: [
        { label: 'SQL refresher', path: '/database/sql/refresher' },
        { label: 'MongoDB refresher', path: '/database/nosql/refresher' },
        { label: 'LLD refresher', path: '/lld/refresher' },
        { label: 'JavaScript refresher', path: '/frontend/javascript/refresher' },
      ],
    },
    {
      title: 'Code every day',
      text: 'Open your target company in DSA and work through questions asked in the last 30 days and 3 months first.',
      links: [{ label: 'DSA by company', path: '/dsa/companies' }],
    },
    {
      title: 'Practice design rounds out loud',
      text: 'Do the LLD Top 20, then the practice set: write the classes before revealing the model solution. For HLD, read conversations with answers hidden.',
      links: [
        { label: 'LLD Top 20', path: '/lld/questions/top' },
        { label: 'LLD practice set', path: '/lld/practice' },
        { label: 'Frontend system design', path: '/frontend/advanced/system-design' },
        { label: 'System Design', path: '/system-design/companies' },
      ],
    },
    {
      title: 'Before each interview',
      text: 'Run the company SQL problems in the playground, read recent interview experiences, and go through the rapid-fire questions.',
      links: [
        { label: 'Company SQL', path: '/database/companies' },
        { label: 'Interview experiences', path: '/lld/questions/experiences' },
        { label: 'SQL rapid-fire', path: '/database/sql/practice' },
      ],
    },
  ];

  protected readonly quickRefs = [
    {
      label: 'SQL ↔ MongoDB translation',
      path: '/database/nosql/refresher',
      icon: 'bi-arrow-left-right',
    },
    {
      label: 'Indexes, locks & partitioning',
      path: '/database/advanced/questions',
      icon: 'bi-cpu',
    },
    { label: 'Aurora & Cassandra', path: '/database/advanced/special-db', icon: 'bi-stars' },
    {
      label: 'URL shortener, as a mock interview',
      path: '/system-design/companies/common/common-01',
      icon: 'bi-chat-left-text',
    },
    { label: 'Top LLD questions of 2026', path: '/lld/questions/top', icon: 'bi-fire' },
    {
      label: 'Frontend machine coding',
      path: '/frontend/advanced/machine-coding/problems',
      icon: 'bi-code-slash',
    },
  ];
}

function greetingFor(date: Date): string {
  const h = date.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

const fmt = (n: number) => n.toLocaleString();
