'use server';

// Admin-only user management (Phase 4, 2026-08-13-audit-collaboration).
import { revalidatePath } from 'next/cache';
import { isRole } from '@screen-spec/shared';
import { Prisma } from '@/generated/prisma/client';
import { ADMIN_USER_ERROR } from '@/lib/admin-user-errors';
import { DEV_FALLBACK_USER_ID, requireRole } from '@/lib/auth-guard';
import { deactivateUserCore, findUserByLogin, normalizeGithubLogin, reactivateUserCore } from '@/lib/org-users-core';
import { prisma } from '@/lib/prisma';
import { withUsage } from '@/lib/usage/with-usage';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

export type UserRow = {
  id: string;
  githubLogin: string | null;
  name: string | null;
  email: string | null;
  role: string;
  deactivated: boolean;
  /** false = pre-added by an admin, has never signed in (no GitHub account linked yet). */
  hasSignedIn: boolean;
  teams: { id: string; name: string; isLead: boolean }[];
};

async function loadUserRow(userId: string): Promise<UserRow> {
  const u = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      id: true, githubLogin: true, name: true, email: true, role: true, deactivatedAt: true,
      _count: { select: { accounts: true } },
      teamMemberships: { orderBy: { team: { name: 'asc' } }, select: { isLead: true, team: { select: { id: true, name: true } } } },
    },
  });
  return {
    id: u.id, githubLogin: u.githubLogin, name: u.name, email: u.email, role: u.role,
    deactivated: u.deactivatedAt != null,
    hasSignedIn: u._count.accounts > 0,
    teams: u.teamMemberships.map((m) => ({ id: m.team.id, name: m.team.name, isLead: m.isLead })),
  };
}

// Every admin->non-admin transition goes through here, including a self-demotion --
// `targetUserId === actingUser.id` isn't special-cased, it hits the exact same last-admin
// guard as any other target.
export const updateUserRole = withUsage('updateUserRole', async (targetUserId: string, newRole: string): Promise<ActionResult<UserRow>> => {
  const actingUser = await requireRole(['admin']);
  if (!isRole(newRole)) return { success: false, error: ADMIN_USER_ERROR.invalidRole };

  try {
    const updated = await prisma.$transaction(async (tx) => {
      // Locks every row currently holding 'admin' before deciding anything -- a plain
      // `WHERE ... AND (SELECT count(*) ...) >= 1` on just the target row does NOT stop two
      // admins demoting each other at the same time (they touch different rows, so neither
      // blocks the other under READ COMMITTED, and both would see "the other one's still
      // admin" and proceed -> zero admins). FOR UPDATE here forces the second transaction to
      // wait for the first to commit, then re-checks each locked row's current state -- so it
      // correctly sees the first demotion before deciding its own.
      // The dev fallback row is excluded: it re-promotes itself on every dev request, so it must
      // never be the "other admin" that lets the last real one go.
      const lockedAdmins = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE role = 'admin' AND id <> ${DEV_FALLBACK_USER_ID} FOR UPDATE`;

      const target = await tx.user.findUniqueOrThrow({ where: { id: targetUserId } });
      if (target.deactivatedAt) throw new DeactivatedError();
      const remainingAdminsAfter = lockedAdmins.filter((a) => a.id !== targetUserId).length;
      if (target.role === 'admin' && newRole !== 'admin' && remainingAdminsAfter === 0) {
        throw new LastAdminError();
      }

      return tx.user.update({
        where: { id: targetUserId },
        data: { role: newRole, roleSetBy: actingUser.id },
      });
    });

    revalidatePath('/', 'layout');
    return { success: true, data: await loadUserRow(updated.id) };
  } catch (err) {
    if (err instanceof LastAdminError) return { success: false, error: ADMIN_USER_ERROR.lastAdmin };
    if (err instanceof DeactivatedError) return { success: false, error: ADMIN_USER_ERROR.deactivated };
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') return { success: false, error: ADMIN_USER_ERROR.notFound };
    throw err;
  }
});

class LastAdminError extends Error {}
class DeactivatedError extends Error {}

// The admin types a GitHub username; that person can sign in from then on (lib/org-sign-in.ts
// claims this row on their first sign-in). name stays null until then.
export const addOrgUser = withUsage('addOrgUser', async (rawLogin: string): Promise<ActionResult<UserRow>> => {
  await requireRole(['admin']);
  const login = normalizeGithubLogin(rawLogin);
  if (!login) return { success: false, error: ADMIN_USER_ERROR.invalidLogin };
  const existing = await findUserByLogin(prisma, login);
  if (existing) return { success: false, error: existing.deactivatedAt ? ADMIN_USER_ERROR.existsDeactivated : ADMIN_USER_ERROR.alreadyExists };
  try {
    const created = await prisma.user.create({ data: { githubLogin: login, role: 'member' } });
    revalidatePath('/', 'layout');
    return { success: true, data: await loadUserRow(created.id) };
  } catch (err) {
    // Lost a race with another add of the same login (exact case) -- the unique index decides.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return { success: false, error: ADMIN_USER_ERROR.alreadyExists };
    throw err;
  }
});

export const deactivateUser = withUsage('deactivateUser', async (userId: string): Promise<ActionResult<UserRow>> => {
  const actor = await requireRole(['admin']);
  // Locking yourself out is never what an admin meant; another admin can do it.
  if (userId === actor.id) return { success: false, error: ADMIN_USER_ERROR.self };
  const outcome = await deactivateUserCore(prisma, userId, actor.id);
  if (outcome === 'not-found') return { success: false, error: ADMIN_USER_ERROR.notFound };
  if (outcome === 'last-admin') return { success: false, error: ADMIN_USER_ERROR.lastAdmin };
  revalidatePath('/', 'layout');
  return { success: true, data: await loadUserRow(userId) };
});

export const reactivateUser = withUsage('reactivateUser', async (userId: string): Promise<ActionResult<UserRow>> => {
  await requireRole(['admin']);
  if ((await reactivateUserCore(prisma, userId)) === 'not-found') return { success: false, error: ADMIN_USER_ERROR.notFound };
  revalidatePath('/', 'layout');
  return { success: true, data: await loadUserRow(userId) };
});
