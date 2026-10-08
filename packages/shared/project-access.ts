// Per-project roles (2026-10-02-organization-teams-design). Pure so the one rule every entry
// point depends on is unit-tested here, away from Prisma and Next.
//
// Additive, not ranked: a person's roles on a project are the UNION of every grant that reaches
// them (direct now, teams in phase 2). `editor` and `reviewer` stay separate roles (as the
// global roles were, rbac.ts), so a project CAN keep author and approver apart, but a
// maintainer may grant both to one person.
// `maintainer` (manage access + settings + reopen) implies neither.
// `viewer` is implied by having any grant at all and is never stored.

export const PROJECT_ROLES = ['viewer', 'editor', 'reviewer', 'maintainer'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

/** What a grant may store. `viewer` is never stored: an empty list already means viewer. */
export const GRANTABLE_ROLES = ['editor', 'reviewer', 'maintainer'] as const;
export type GrantableRole = (typeof GRANTABLE_ROLES)[number];

/** What a TEAM grant may store. Never `maintainer`: granting a team onto a project must not hand
 * that project's access control to everyone in the team (spec rule 6) -- maintainers stay named
 * people, which also keeps the last-maintainer rule a count of direct grants. */
export const TEAM_GRANTABLE_ROLES = ['editor', 'reviewer'] as const;
export type TeamGrantableRole = (typeof TEAM_GRANTABLE_ROLES)[number];

export function isProjectRole(value: string): value is ProjectRole {
  return (PROJECT_ROLES as readonly string[]).includes(value);
}

/**
 * The actor's role set on one project, or `null` for no access at all. Global `admin` holds
 * every role everywhere; any other global role grants nothing on a project by itself. Unknown
 * strings in a stored grant are ignored (fail-closed), never trusted.
 */
export function resolveProjectRoles(input: {
  globalRole: string;
  directGrant: readonly string[] | null;
  teamGrants?: readonly (readonly string[])[];
}): ReadonlySet<ProjectRole> | null {
  if (input.globalRole === 'admin') return new Set(PROJECT_ROLES);
  const grants = [...(input.directGrant ? [input.directGrant] : []), ...(input.teamGrants ?? [])];
  if (grants.length === 0) return null;
  const roles = new Set<ProjectRole>(['viewer']);
  for (const role of input.directGrant ?? []) if (isProjectRole(role)) roles.add(role);
  for (const grant of input.teamGrants ?? []) {
    // A stored team grant naming `maintainer` (tampering, or a future bug) must not grant it.
    for (const role of grant) if ((TEAM_GRANTABLE_ROLES as readonly string[]).includes(role)) roles.add(role as ProjectRole);
  }
  return roles;
}

/** `need` empty = any access (viewer). Otherwise any one of `need`. */
export function hasProjectRole(roles: ReadonlySet<ProjectRole>, need: readonly ProjectRole[]): boolean {
  return need.length === 0 || need.some((role) => roles.has(role));
}

/** Validates a grant's roles before they are stored: `null` when any entry is unknown. */
export function normalizeGrantRoles(input: readonly string[]): GrantableRole[] | null {
  const wanted = new Set<string>();
  for (const role of input) {
    if (role === 'viewer') continue;
    if (!(GRANTABLE_ROLES as readonly string[]).includes(role)) return null;
    wanted.add(role);
  }
  return GRANTABLE_ROLES.filter((role) => wanted.has(role));
}

/** Validates a TEAM grant's roles before they are stored: `null` when any entry is unknown or
 * not team-grantable (maintainer). */
export function normalizeTeamGrantRoles(input: readonly string[]): TeamGrantableRole[] | null {
  const wanted = new Set<string>();
  for (const role of input) {
    if (role === 'viewer') continue;
    if (!(TEAM_GRANTABLE_ROLES as readonly string[]).includes(role)) return null;
    wanted.add(role);
  }
  return TEAM_GRANTABLE_ROLES.filter((role) => wanted.has(role));
}
