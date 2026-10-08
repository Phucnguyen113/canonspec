// Screen-level review-gate transition matrix (Phase 5, 2026-08-13-audit-collaboration).
// Pure so it can be unit-tested here -- apps/web has no test runner (see rbac.ts/
// auth-allowlist.ts for the same rationale). The DB-level enforcement (conditional
// `updateMany({ where: { status: expectedFrom } })` + affected-rows check, so 2 reviewers
// racing to approve can't both win) lives in apps/web/src/lib/actions/review.ts -- this
// module only decides, given an action and the actor's role, which `from` status is
// required and which `to` status results; it never touches a Screen row.
import type { ProjectRole } from './project-access';

export const SCREEN_STATUSES = ['draft', 'review', 'approved'] as const;
export type ScreenStatus = (typeof SCREEN_STATUSES)[number];

export const REVIEW_ACTIONS = ['submit', 'approve', 'reject', 'reopen'] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export interface ReviewTransitionRule {
  from: ScreenStatus;
  to: ScreenStatus;
  roles: ProjectRole[];
  // reject is the one action that must carry a reason back to the editor -- enforced by
  // the caller (review.ts), not by this pure matrix, since "is this string non-empty"
  // isn't a transition-shape concern.
  noteRequired: boolean;
}

// Keyed on PROJECT roles (2026-10-02-organization-teams-design). submit: an editor hands off for
// review. approve/reject: a reviewer's call, reject bounces back to draft with a note. reopen:
// the maintainer's escape hatch off `approved` -- the one transition allowed to start FROM the
// locked state. Admins hold every project role, so they pass every rule without a special case.
const TRANSITIONS: Record<ReviewAction, ReviewTransitionRule> = {
  submit: { from: 'draft', to: 'review', roles: ['editor'], noteRequired: false },
  approve: { from: 'review', to: 'approved', roles: ['reviewer'], noteRequired: false },
  reject: { from: 'review', to: 'draft', roles: ['reviewer'], noteRequired: true },
  reopen: { from: 'approved', to: 'draft', roles: ['maintainer'], noteRequired: false },
};

/**
 * Resolves an action against the actor's role set ON THIS SCREEN'S PROJECT. Returns `null` when
 * none of those roles may perform the action (a 403-shaped failure) -- the caller still checks
 * the Screen's current status separately (a 409-shaped "already changed" failure).
 */
export function resolveReviewTransition(action: ReviewAction, roles: Iterable<string>): ReviewTransitionRule | null {
  const rule = TRANSITIONS[action];
  if (!rule) return null;
  const held = new Set(roles);
  if (!rule.roles.some((role) => held.has(role))) return null;
  return rule;
}
