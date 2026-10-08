// Who may sign in, decided from the database (2026-10-02-organization-teams-design, phase 3).
// Replaces the old env-var login allowlist. Fail-closed: no active row, no sign-in.
import type { Adapter, AdapterAccount, AdapterUser } from 'next-auth/adapters';
import { isGithubLoginAllowed } from '@screen-spec/shared';
import { findUserByLogin, type OrgDb } from '@/lib/org-users-core';

// Structural, like org-users-core's OrgDb (and for the same reason): the app's `$extends`-built
// singleton and a plain PrismaClient are different nominal types, and both must fit. Only the
// calls this file makes are listed.
export interface SignInDb extends OrgDb {
  account: {
    findUnique(args: {
      where: { provider_providerAccountId: { provider: string; providerAccountId: string } };
      select: { user: { select: { deactivatedAt: true } } };
    }): Promise<{ user: { deactivatedAt: Date | null } } | null>;
    count(args: { where: { userId: string } }): Promise<number>;
  };
}

export interface ClaimDb extends OrgDb {
  user: OrgDb['user'] & {
    update(args: {
      where: { id: string };
      data: { name?: string | null; email: string; image?: string | null; emailVerified: Date | null; githubLogin: string };
    }): Promise<unknown>;
  };
  account: {
    count(args: { where: { userId: string; provider?: string } }): Promise<number>;
  };
}

/** Thrown by withPreAddedClaim; the message says which refusal it was. */
export class PreAddedClaimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreAddedClaimError';
  }
}

let warnedAboutRetiredAllowlist = false;

/**
 * ALLOWED_GITHUB_LOGINS is not read for sign-in any more (phase 3). A deployment that still has it
 * set has probably not run the one-off import yet, so say so once per process. The caller passes
 * the env value in; this reads no env itself.
 */
export function warnIfRetiredAllowlistSet(rawAllowlist: string | null | undefined): void {
  if (warnedAboutRetiredAllowlist || !rawAllowlist?.trim()) return;
  warnedAboutRetiredAllowlist = true;
  console.warn(
    '[auth] ALLOWED_GITHUB_LOGINS is set but is no longer read: sign-in is decided by active User rows. ' +
      'Make sure apps/web/scripts/import-allowed-logins.ts --apply has been run against this database, ' +
      'then remove ALLOWED_GITHUB_LOGINS from the environment.',
  );
}

/**
 * Order matters:
 * 1. A GitHub account already linked to a row decides by that row alone. This is how a user who
 *    renamed themselves on GitHub keeps signing in.
 * 2. Otherwise a row with this login (any case) admits only if it is active AND has no linked
 *    account yet -- i.e. it is a pre-added row waiting to be claimed. A row that is linked to a
 *    different GitHub account belongs to someone else (a recycled username) and is refused.
 * 3. No row at all: only the ADMIN_GITHUB_LOGINS first-admin bootstrap gets in.
 */
export async function mayUserSignIn(
  db: SignInDb,
  input: { login: string | null | undefined; providerAccountId: string | null | undefined; adminLogins: string | null | undefined },
): Promise<boolean> {
  if (input.providerAccountId) {
    const account = await db.account.findUnique({
      where: { provider_providerAccountId: { provider: 'github', providerAccountId: input.providerAccountId } },
      select: { user: { select: { deactivatedAt: true } } },
    });
    if (account) return account.user.deactivatedAt == null;
  }
  if (!input.login) return false;
  const row = await findUserByLogin(db, input.login);
  if (row) {
    if (row.deactivatedAt) return false;
    return (await db.account.count({ where: { userId: row.id } })) === 0;
  }
  return isGithubLoginAllowed(input.login, input.adminLogins);
}

/**
 * PrismaAdapter's createUser would hit githubLogin @unique against a row the admin pre-added.
 * This makes the first sign-in claim that row instead: fill in the profile fields, keep the role
 * the admin chose, return it, and let next-auth's linkAccount attach the GitHub account to it.
 *
 * Only an active row with no account is claimable. A row that matches the login (any case) but
 * is deactivated or already linked throws -- mayUserSignIn has already refused both, so reaching
 * here means something raced or bypassed it. It must throw rather than fall through to
 * base.createUser: the @unique index is case-sensitive, so a case-variant login ("carol" vs a
 * deactivated "Carol") would sail past it and create a second row for the same person. Only a
 * login with no row at all (the ADMIN_GITHUB_LOGINS bootstrap) creates a fresh one.
 *
 * linkAccount refuses a second GitHub account on a row that already has one. next-auth links a
 * new OAuth account to whoever is CURRENTLY signed in (core/lib/callback-handler.js, the
 * `if (user)` branch), so a signed-in member signing in again as another GitHub identity would
 * otherwise end up with two identities on one row.
 */
export function withPreAddedClaim(base: Adapter, db: ClaimDb): Adapter {
  return {
    ...base,
    // Annotated: next-auth types createUser as a union with @auth/core's signature, which gives
    // no contextual parameter type.
    async createUser(data: Omit<AdapterUser, 'id'>) {
      const login = data.githubLogin;
      if (login) {
        const row = await findUserByLogin(db, login);
        if (row) {
          if (row.deactivatedAt) {
            throw new PreAddedClaimError(`The row for GitHub login "${login}" is deactivated and cannot be claimed.`);
          }
          if ((await db.account.count({ where: { userId: row.id } })) > 0) {
            throw new PreAddedClaimError(
              `The row for GitHub login "${login}" is already linked to another account and cannot be claimed.`,
            );
          }
          const claimed = await db.user.update({
            where: { id: row.id },
            data: { name: data.name, email: data.email, image: data.image, emailVerified: data.emailVerified, githubLogin: login },
          });
          return claimed as AdapterUser;
        }
      }
      return base.createUser!(data);
    },
    // Same annotation reason as createUser.
    async linkAccount(account: AdapterAccount) {
      const githubLinks = account.provider === 'github' ? await db.account.count({ where: { userId: account.userId, provider: 'github' } }) : 0;
      if (githubLinks > 0) {
        throw new PreAddedClaimError('This user already has a GitHub account linked; a second one cannot be added.');
      }
      return base.linkAccount!(account);
    },
  };
}
