import type { DefaultSession } from 'next-auth';

declare module 'next-auth' {
  interface Session {
    user: {
      id: string;
      role: string;
      // Surfaced so the UI can identify the signed-in user by the thing GitHub actually
      // guarantees -- `email` is nullable there (users can keep it private).
      githubLogin?: string | null;
      // Set from User.deactivatedAt by the session callback; auth-guard treats it as signed out.
      deactivated?: boolean;
    } & DefaultSession['user'];
  }

  // Augments both `User` (the provider `profile()` return shape) and, transitively,
  // `AdapterUser` (`interface AdapterUser extends User` in next-auth/adapters) -- which is
  // what the session callback and Phase 4's events.createUser bootstrap actually receive.
  interface User {
    role: string;
    // GitHub username. The app's identity key: sign-in membership and admin bootstrap both
    // match on it (see lib/auth.ts). Nullable because the dev fallback user has no GitHub
    // account behind it.
    githubLogin?: string | null;
    deactivatedAt?: Date | null;
  }
}
