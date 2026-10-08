// Role membership check for RBAC (Phase 4, 2026-08-13-audit-collaboration). Pure so it can be
// unit-tested here -- apps/web has no test runner (see auth-allowlist.ts for the same rationale).
//
// The global role is only 'admin' (bypasses every check) or 'member' (everything else).
// What a member may do inside a project comes from grants; see project-access.ts.

export const ROLES = ['member', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

/**
 * @param userRole The signed-in user's `role` column value.
 * @param allowed Roles a call site accepts, besides admin (which always passes).
 */
export function hasRole(userRole: string, allowed: Role[]): boolean {
  if (userRole === 'admin') return true;
  return allowed.includes(userRole as Role);
}
