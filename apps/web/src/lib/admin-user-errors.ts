// Kept out of lib/actions/admin-users.ts: a 'use server' module may only export async functions.
// Stable codes, not sentences: the admin users table maps them to translated labels.
export const ADMIN_USER_ERROR = {
  invalidLogin: 'invalid-login',
  alreadyExists: 'already-exists',
  /** The login belongs to a deactivated user: reactivate them from the list instead. */
  existsDeactivated: 'exists-deactivated',
  notFound: 'not-found',
  lastAdmin: 'last-admin',
  self: 'self',
  deactivated: 'deactivated',
  invalidRole: 'invalid-role',
} as const;

export type AdminUserErrorCode = (typeof ADMIN_USER_ERROR)[keyof typeof ADMIN_USER_ERROR];
