import { Component, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';

@Component({
  selector: 'app-login',
  imports: [FormsModule],
  templateUrl: './login.html',
  styleUrl: './login.scss',
})
export class Login {
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  /** Query params. */
  readonly returnUrl = input<string>();
  readonly reason = input<string>();

  protected readonly username = signal('');
  protected readonly password = signal('');
  protected readonly showPassword = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);

  protected async signIn(): Promise<void> {
    if (this.busy()) return;
    if (!this.username().trim() || !this.password()) {
      this.error.set('Enter your username and password.');
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    const ok = await this.auth.signIn(this.username(), this.password());
    this.busy.set(false);
    if (ok) {
      void this.router.navigateByUrl(this.safeReturnUrl());
    } else {
      this.password.set('');
      this.error.set('Incorrect username or password.');
    }
  }

  protected continueAsGuest(): void {
    this.auth.continueAsGuest();
    // A members-only page would just bounce a guest back here, so go home instead.
    void this.router.navigateByUrl(this.reason() === 'members-only' ? '/' : this.safeReturnUrl());
  }

  /** Only same-app paths, never `//evil.com` or absolute URLs. */
  private safeReturnUrl(): string {
    const url = this.returnUrl();
    return url && url.startsWith('/') && !url.startsWith('//') && url !== '/login' ? url : '/';
  }
}
