import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { persistedSignal } from '../../../core/persisted-signal';
import { CompanyWiseDataService } from '../data/company-wise-data.service';
import { DsaProgressService } from '../data/dsa-progress.service';
import { Company } from '../data/dsa.models';

type SortKey = 'questions' | 'name' | 'progress';

interface CompanyCard {
  company: Company;
  total: number;
  solved: number;
  percent: number;
  starred: boolean;
}

@Component({
  selector: 'app-company-list',
  imports: [FormsModule, RouterLink, NgTemplateOutlet],
  templateUrl: './company-list.html',
  styleUrl: './company-list.scss',
})
export class CompanyList {
  protected readonly dataService = inject(CompanyWiseDataService);
  protected readonly progress = inject(DsaProgressService);

  protected readonly search = signal('');
  protected readonly sort = persistedSignal<SortKey>('dsa.companySort', 'questions');
  protected readonly starredOnly = signal(false);

  private readonly cards = computed<CompanyCard[]>(() => {
    const data = this.dataService.data();
    if (!data) return [];
    const starred = this.progress.starredCompanies();
    return data.companies.map((company) => {
      const total = company.allQuestions.length;
      const solved = company.allQuestions.filter((q) => this.progress.isSolved(q.slug)).length;
      return {
        company,
        total,
        solved,
        percent: total ? Math.round((solved / total) * 100) : 0,
        starred: starred.has(company.slug),
      };
    });
  });

  protected readonly visible = computed(() => {
    const term = this.search().trim().toLowerCase();
    const list = this.cards().filter(
      (c) =>
        (!term || c.company.name.toLowerCase().includes(term)) &&
        (!this.starredOnly() || c.starred),
    );
    const byName = (a: CompanyCard, b: CompanyCard) => a.company.name.localeCompare(b.company.name);
    const sorters: Record<SortKey, (a: CompanyCard, b: CompanyCard) => number> = {
      name: byName,
      questions: (a, b) => b.total - a.total || byName(a, b),
      progress: (a, b) => b.percent - a.percent || b.solved - a.solved || byName(a, b),
    };
    return list.sort(sorters[this.sort()]);
  });

  protected readonly targets = computed(() => this.visible().filter((c) => c.starred));
  protected readonly others = computed(() => this.visible().filter((c) => !c.starred));

  constructor() {
    this.dataService.load();
  }

  protected toggleStar(slug: string): void {
    this.progress.toggleStar(slug);
  }
}
