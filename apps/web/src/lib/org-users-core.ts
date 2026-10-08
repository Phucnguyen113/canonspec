// Org membership (2026-10-02-organization-teams-design, phase 3). Who is in the org is the set of
// User rows with deactivatedAt = null. Deliberately NOT 'server-only' and with no '@/lib/prisma'
// import: scripts/import-allowed-logins.ts runs these same functions from the command line with
// its own client, so the CLI and the admin page can never disagree about what deactivation does.
// The core's own view of a database handle, structural on purpose: the app's `$extends`-built
// singleton (PrismaClientExtended / PrismaTx) and a plain PrismaClient from the CLI are different
// nominal types that Prisma does not make assignable to each other, but both satisfy this.
// Only the calls this file makes are listed.
type UserRow = { id: string; githubLogin: string | null; deactivatedAt: Date | null; role: string };
type Count = Promise<{ count: number }>;

export interface OrgDb {
  user: {
    findFirst(args: { where: { githubLogin: { equals: string; mode: 'insensitive' } }; select: { id: true; githubLogin: true; deactivatedAt: true; role: true } }): Promise<UserRow | null>;
  };
}

export interface OrgTx {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  user: {
    findUnique(args: { where: { id: string }; select: { role: true; deactivatedAt: true } }): Promise<{ role: string; deactivatedAt: Date | null } | null>;
    update(args: { where: { id: string }; data: { deactivatedAt: Date; role?: 'member'; roleSetBy?: string | null } }): Promise<unknown>;
  };
  session: { deleteMany(args: { where: { userId: string } }): Count };
  projectMemberGrant: { deleteMany(args: { where: { userId: string } }): Count };
  teamMember: { deleteMany(args: { where: { userId: string } }): Count };
  apiKey: { updateMany(args: { where: { userId: string; revokedAt: null }; data: { revokedAt: Date } }): Count };
}

export interface OrgClient {
  $transaction<T>(fn: (tx: OrgTx) => Promise<T>): Promise<T>;
  user: {
    findUnique(args: { where: { id: string }; select: { deactivatedAt: true } }): Promise<{ deactivatedAt: Date | null } | null>;
    update(args: { where: { id: string }; data: { deactivatedAt: null } }): Promise<unknown>;
  };
}

// Same value as DEV_FALLBACK_USER_ID in lib/auth-guard.ts. Inlined because this file must stay
// importable from the CLI script (no '@/' imports, no 'server-only'). That row is a local-dev
// convenience that re-promotes itself to admin on every request, so it never counts as "another
// admin" for the last-admin guard.
const DEV_FALLBACK_USER_ID = 'dev-fallback-user';

// GitHub's own rule: 1-39 chars, alphanumerics and single inner hyphens.
const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

/** The login as the admin typed it (case kept), or null when GitHub would never issue it. */
export function normalizeGithubLogin(raw: string): string | null {
  const login = raw.trim().replace(/^@/, '');
  return GITHUB_LOGIN.test(login) ? login : null;
}

/** GitHub logins are case-insensitive; the column is case-sensitive @unique, so never use findUnique. */
export async function findUserByLogin(db: OrgDb, login: string) {
  return db.user.findFirst({
    where: { githubLogin: { equals: login, mode: 'insensitive' } },
    select: { id: true, githubLogin: true, deactivatedAt: true, role: true },
  });
}

export type DeactivateOutcome = 'deactivated' | 'already' | 'last-admin' | 'not-found';

export async function deactivateUserCore(db: OrgClient, userId: string, actorId: string | null): Promise<DeactivateOutcome> {
  return db.$transaction(async (tx) => {
    // Same lock as updateUserRole's last-admin guard (lib/actions/admin-users.ts): lock every
    // active admin row first, so two admins deactivating each other serialize and the second
    // sees the first's result.
    const admins = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE role = 'admin' AND "deactivatedAt" IS NULL AND id <> ${DEV_FALLBACK_USER_ID} FOR UPDATE`;
    const target = await tx.user.findUnique({ where: { id: userId }, select: { role: true, deactivatedAt: true } });
    if (!target) return 'not-found';
    if (target.deactivatedAt) return 'already';
    if (target.role === 'admin' && admins.filter((a) => a.id !== userId).length === 0) return 'last-admin';

    const now = new Date();
    // An admin is demoted on the way out, so a later reactivation never silently restores admin.
    await tx.user.update({
      where: { id: userId },
      data: target.role === 'admin' ? { deactivatedAt: now, role: 'member', roleSetBy: actorId } : { deactivatedAt: now },
    });
    await tx.session.deleteMany({ where: { userId } });
    await tx.projectMemberGrant.deleteMany({ where: { userId } });
    await tx.teamMember.deleteMany({ where: { userId } });
    await tx.apiKey.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
    return 'deactivated';
  });
}

/** Back in the org with nothing: no grants, no teams, member role. Access is given again explicitly. */
export async function reactivateUserCore(db: OrgClient, userId: string): Promise<'reactivated' | 'already' | 'not-found'> {
  const target = await db.user.findUnique({ where: { id: userId }, select: { deactivatedAt: true } });
  if (!target) return 'not-found';
  if (!target.deactivatedAt) return 'already';
  await db.user.update({ where: { id: userId }, data: { deactivatedAt: null } });
  return 'reactivated';
}

/**
 * Inside a transaction that is about to give `userId` access (team membership, project grant):
 * true when the user is active, and holds a share lock on the row so a concurrent
 * deactivateUserCore (whose UPDATE needs an exclusive lock) waits until this grant commits and
 * then deletes it along with the rest.
 */
export async function lockActiveUser(tx: Pick<OrgTx, '$queryRaw'>, userId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE id = ${userId} AND "deactivatedAt" IS NULL FOR SHARE`;
  return rows.length === 1;
}

// What the allowlist import needs on top of OrgClient. Structural for the same reason as OrgDb.
export interface OrgImportDb extends OrgClient {
  user: OrgClient['user'] & {
    findMany(args: { where: { githubLogin: { not: null } }; select: { id: true; githubLogin: true; deactivatedAt: true } }): Promise<{ id: string; githubLogin: string | null; deactivatedAt: Date | null }[]>;
    create(args: { data: { githubLogin: string; role: 'member' } }): Promise<unknown>;
  };
}

export type AllowlistImportPlan = {
  create: string[];
  deactivate: { id: string; githubLogin: string }[];
  /**
   * Report only; apply never touches these. ADMIN_GITHUB_LOGINS entries with no User row that are
   * not on the allowlist: before phase 3 the allowlist kept them out, after it they sign in as
   * admin through the bootstrap.
   */
  adminOnly: string[];
};

/**
 * Phase 3 migration step. Before this phase the env list, not the database, decided who signs in,
 * so the database can be wrong both ways: a listed person who never signed in has no row (would
 * be locked out), and a person removed from the list still has an active row (would get back
 * in). The plan fixes both. Rows with no githubLogin (the dev fallback user) are never touched.
 */
export async function planAllowlistImport(
  db: OrgImportDb,
  rawAllowlist: string | null | undefined,
  rawAdminLogins?: string | null,
): Promise<AllowlistImportPlan> {
  const listed = new Map<string, string>(); // lowercased -> first spelling seen
  for (const entry of (rawAllowlist ?? '').split(',')) {
    const login = normalizeGithubLogin(entry);
    if (login && !listed.has(login.toLowerCase())) listed.set(login.toLowerCase(), login);
  }
  // Fail closed, like the old env check: an empty list must never mean "deactivate everyone".
  if (listed.size === 0) throw new Error('ALLOWED_GITHUB_LOGINS is empty -- refusing to import');

  const rows = await db.user.findMany({ where: { githubLogin: { not: null } }, select: { id: true, githubLogin: true, deactivatedAt: true } });
  const existing = new Set(rows.map((r) => r.githubLogin!.toLowerCase()));
  // Matched as isGithubLoginAllowed matches at sign-in (trimmed, case-insensitive, no '@'
  // stripping), so only entries that would really admit someone are reported.
  const adminOnly = new Map<string, string>();
  for (const entry of (rawAdminLogins ?? '').split(',')) {
    const login = entry.trim();
    const lower = login.toLowerCase();
    if (!GITHUB_LOGIN.test(login) || existing.has(lower) || listed.has(lower) || adminOnly.has(lower)) continue;
    adminOnly.set(lower, login);
  }
  return {
    create: [...listed.entries()].filter(([lower]) => !existing.has(lower)).map(([, login]) => login),
    deactivate: rows
      .filter((r) => r.deactivatedAt == null && !listed.has(r.githubLogin!.toLowerCase()))
      .map((r) => ({ id: r.id, githubLogin: r.githubLogin! }))
      .sort((a, b) => a.githubLogin.localeCompare(b.githubLogin)),
    adminOnly: [...adminOnly.values()].sort((a, b) => a.localeCompare(b)),
  };
}

export async function applyAllowlistImport(db: OrgImportDb, plan: AllowlistImportPlan) {
  const created: string[] = [];
  const deactivated: string[] = [];
  const skipped: { githubLogin: string; reason: string }[] = [];
  for (const login of plan.create) {
    await db.user.create({ data: { githubLogin: login, role: 'member' } });
    created.push(login);
  }
  for (const { id, githubLogin } of plan.deactivate) {
    const outcome = await deactivateUserCore(db, id, null);
    if (outcome === 'deactivated' || outcome === 'already') deactivated.push(githubLogin);
    else skipped.push({ githubLogin, reason: outcome });
  }
  return { created, deactivated, skipped };
}
