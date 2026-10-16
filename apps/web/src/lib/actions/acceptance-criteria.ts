'use server';

import { revalidatePath } from 'next/cache';
import { tryAuthorize } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { NOT_FOUND_ERROR } from '@/lib/spec-write/errors';
import type { ActionResult } from '@/lib/spec-write/action-result';
import {
  confirmAcCore,
  createAcCore,
  deleteAcCore,
  moveAcCore,
  setFixtureCore,
  updateAcCore,
  type AcInput,
} from '@/lib/ac/ac-write-core';
import { AC_INVALID_INPUT } from '@/lib/ac/ac-errors';
import { listAcCore } from '@/lib/ac/ac-read-core';
import { withUsage } from '@/lib/usage/with-usage';

type Move = { direction: 'up' | 'down' } | { sectionId: string | null };
type ListResult = Awaited<ReturnType<typeof listAcCore>>;

export const listAcceptanceCriteria = withUsage('listAcceptanceCriteria', async (
  screenId: string,
  filter?: { nodeId?: string; status?: 'suggested' | 'confirmed' },
): Promise<ActionResult<ListResult>> => {
  const auth = await tryAuthorize({ screenId });
  if (!auth.ok) return { success: false, error: auth.error };
  // Client-supplied: keep only the known keys, reject a status outside the enum.
  const f = (filter ?? {}) as Record<string, unknown>;
  const status = f.status;
  if (status !== undefined && status !== 'suggested' && status !== 'confirmed') return { success: false, error: AC_INVALID_INPUT };
  if (f.nodeId !== undefined && typeof f.nodeId !== 'string') return { success: false, error: AC_INVALID_INPUT };
  const clean = {
    ...(f.nodeId !== undefined ? { nodeId: f.nodeId as string } : {}),
    ...(status !== undefined ? { status: status as 'suggested' | 'confirmed' } : {}),
  };
  return { success: true, data: await listAcCore(screenId, clean) };
});

// Writes need the project `editor` role; the screen's approval state is deliberately not checked
// (an approved screen still takes AC edits), the core still locks the Screen row.
export const createAcceptanceCriterion = withUsage('createAcceptanceCriterion', async (
  screenId: string,
  input: AcInput,
) => {
  const auth = await tryAuthorize({ screenId }, ['editor']);
  if (!auth.ok) return { success: false as const, error: auth.error };
  const result = await createAcCore({ actorId: auth.user.id, via: 'ui' }, screenId, [input]);
  if (result.success) revalidatePath('/', 'layout');
  return result;
});

export const updateAcceptanceCriterion = withUsage('updateAcceptanceCriterion', async (
  id: string,
  patch: Partial<AcInput>,
  expectedUpdatedAt: string,
) => {
  const auth = await tryAuthorize({ acId: id }, ['editor']);
  if (!auth.ok) return { success: false as const, error: auth.error };
  const result = await updateAcCore({ actorId: auth.user.id, via: 'ui' }, id, patch, expectedUpdatedAt);
  if (result.success) revalidatePath('/', 'layout');
  return result;
});

// confirmAcCore accepts ids from any screen, so authorization on screenId alone is not enough:
// every id must belong to that screen or nothing is confirmed.
export const confirmAcceptanceCriteria = withUsage('confirmAcceptanceCriteria', async (
  screenId: string,
  items: { id: string; expectedUpdatedAt: string }[],
) => {
  const auth = await tryAuthorize({ screenId }, ['editor']);
  if (!auth.ok) return { success: false as const, error: auth.error };
  const ids = [...new Set(items.map((i) => i.id))];
  const owned = await prisma.acceptanceCriterion.count({ where: { id: { in: ids }, screenId } });
  if (owned !== ids.length) return { success: false as const, error: NOT_FOUND_ERROR };
  const result = await confirmAcCore({ actorId: auth.user.id, via: 'ui' }, items);
  if (result.success) revalidatePath('/', 'layout');
  return result;
});

export const deleteAcceptanceCriterion = withUsage('deleteAcceptanceCriterion', async (id: string) => {
  const auth = await tryAuthorize({ acId: id }, ['editor']);
  if (!auth.ok) return { success: false as const, error: auth.error };
  const result = await deleteAcCore({ actorId: auth.user.id, via: 'ui' }, id);
  if (result.success) revalidatePath('/', 'layout');
  return result;
});

export const moveAcceptanceCriterion = withUsage('moveAcceptanceCriterion', async (
  id: string,
  move: Move,
  expectedUpdatedAt: string,
) => {
  const auth = await tryAuthorize({ acId: id }, ['editor']);
  if (!auth.ok) return { success: false as const, error: auth.error };
  const result = await moveAcCore({ actorId: auth.user.id, via: 'ui' }, id, move, expectedUpdatedAt);
  if (result.success) revalidatePath('/', 'layout');
  return result;
});

export const saveScreenFixture = withUsage('saveScreenFixture', async (screenId: string, body: string, expectedUpdatedAt: string | null) => {
  const auth = await tryAuthorize({ screenId }, ['editor']);
  if (!auth.ok) return { success: false as const, error: auth.error };
  const result = await setFixtureCore({ actorId: auth.user.id, via: 'ui' }, screenId, body, expectedUpdatedAt);
  if (result.success) revalidatePath('/', 'layout');
  return result;
});
