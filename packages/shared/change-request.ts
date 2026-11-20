// Change Request (CR) pure rules. Pure so it can be unit-tested here, same rationale as
// review-transition.ts: this module only decides which role and which current status an action
// needs and which status results; the DB-level enforcement (conditional updateMany + affected-rows
// check) lives with the callers. Admins hold every project role, so no special case.
import type { ProjectRole } from './project-access';

export const CHANGE_REQUEST_STATUSES = ['proposed', 'open', 'in_review', 'approved', 'cancelled'] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];

export const OPEN_CHANGE_REQUEST_STATUSES: readonly ChangeRequestStatus[] = ['proposed', 'open', 'in_review'];

export type ChangeRequestMemberKind = 'screen' | 'flow' | 'overview' | 'shared_spec';

export type ChangeRequestAction =
  | 'create'
  | 'add_members'
  | 'remove_member'
  | 'edit_text'
  | 'approve_scope'
  | 'approve_expansion'
  | 'submit'
  | 'approve'
  | 'reject'
  | 'cancel';

export function changeRequestCode(number: number): string {
  return `CR-${number}`;
}

/** 'cr-12' -> 12; anything that is not CR-<positive integer> -> null. */
export function parseChangeRequestCode(code: string): number | null {
  const m = /^CR-(\d+)$/i.exec(code.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function memberLockKey(kind: ChangeRequestMemberKind, targetId: string): string {
  return `${kind}:${targetId}`;
}

interface ActionRule {
  role: ProjectRole;
  from: readonly ChangeRequestStatus[] | 'any';
  to?: ChangeRequestStatus;
}

const RULES: Record<ChangeRequestAction, ActionRule> = {
  create: { role: 'editor', from: 'any' },
  add_members: { role: 'editor', from: ['proposed', 'open'] },
  remove_member: { role: 'editor', from: ['proposed', 'open'] },
  edit_text: { role: 'editor', from: OPEN_CHANGE_REQUEST_STATUSES },
  approve_scope: { role: 'maintainer', from: ['proposed'], to: 'open' },
  approve_expansion: { role: 'maintainer', from: ['open'] },
  submit: { role: 'editor', from: ['open'], to: 'in_review' },
  approve: { role: 'reviewer', from: ['in_review'], to: 'approved' },
  reject: { role: 'reviewer', from: ['in_review'], to: 'open' },
  cancel: { role: 'maintainer', from: ['proposed', 'open'], to: 'cancelled' },
};

/** Role is checked first (403-shaped), then status (409-shaped). */
export function resolveChangeRequestAction(
  action: ChangeRequestAction,
  roles: Iterable<string>,
  status: ChangeRequestStatus,
): { allowed: true; to?: ChangeRequestStatus } | { allowed: false; reason: 'role' | 'status' } {
  const rule = RULES[action];
  if (![...roles].includes(rule.role)) return { allowed: false, reason: 'role' };
  if (rule.from !== 'any' && !rule.from.includes(status)) return { allowed: false, reason: 'status' };
  return rule.to ? { allowed: true, to: rule.to } : { allowed: true };
}

/** Matches the MemberOfChangeRequestError text (also behind a batch entry's `create[3]: ` prefix)
 * and captures the CR code. Client-safe: the review panel uses it to localize the refusal. */
export const MEMBER_OF_CHANGE_REQUEST_PATTERN = /This is part of (CR-\d+) -- change its status from the change request\.$/;
