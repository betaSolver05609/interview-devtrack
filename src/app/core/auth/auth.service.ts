import { computed, Injectable } from '@angular/core';
import { persistedSignal } from '../persisted-signal';

export type SessionKind = 'guest' | 'member';

export interface Session {
  kind: SessionKind;
  /** Display name: the username for members, "Guest" for guests. */
  name: string;
  /** ISO time the session started. */
  since: string;
}

/**
 * Client-side only: there is no backend, so this gates the UI but is NOT real security.
 * Anyone can read the bundle or edit localStorage. Only a SHA-256 hash of the password
 * is shipped, so the plain password doesn't sit in the source.
 */
const MEMBER = {
  username: 'betaSolver05609',
  passwordSha256: 'ff7bd97b1a7789ddd2775122fd6817f3173672da9f802ceec57f284325bf589f',
};

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly state = persistedSignal<Session | null>('auth.session', null);

  readonly session = this.state.asReadonly();
  readonly isSignedIn = computed(() => this.state() !== null);
  readonly isMember = computed(() => this.state()?.kind === 'member');
  readonly isGuest = computed(() => this.state()?.kind === 'guest');

  continueAsGuest(): void {
    this.state.set({ kind: 'guest', name: 'Guest', since: new Date().toISOString() });
  }

  /** Resolves true and starts a member session when the credentials match. */
  async signIn(username: string, password: string): Promise<boolean> {
    const ok =
      username.trim() === MEMBER.username && (await sha256Hex(password)) === MEMBER.passwordSha256;
    if (ok) {
      this.state.set({ kind: 'member', name: MEMBER.username, since: new Date().toISOString() });
    }
    return ok;
  }

  signOut(): void {
    this.state.set(null);
  }
}
