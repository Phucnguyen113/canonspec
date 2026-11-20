'use server';

import { revalidatePath } from 'next/cache';
import type { LocMap, ReviewAction } from '@canonspec/shared';
import { tryAuthorize } from '@/lib/project-access';
import { reopenNoteError } from '@/lib/reopen-note';
import { withUsage } from '@/lib/usage/with-usage';
import { createActorCore, deleteActorCore, ensureOverviewCore, moveActorCore, updateActorCore, updateOverviewCore } from '@/lib/spec-write/overview-core';
import { transitionOverviewStatusCore } from '@/lib/spec-write/narrative-review-core';
import type { OverviewDTO } from '@/lib/flow-dto';
import type { ReviewEventDTO } from '@/lib/review-dto';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

function done<T>(result: ActionResult<T>): ActionResult<T> {
  if (result.success) revalidatePath('/', 'layout');
  return result;
}

export const ensureOverview = withUsage('ensureOverview', async (projectId: string): Promise<ActionResult<OverviewDTO>> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await ensureOverviewCore(auth.user, { projectId }));
});

export const updateOverview = withUsage('updateOverview', async (projectId: string, body: LocMap): Promise<ActionResult<OverviewDTO>> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await updateOverviewCore(auth.user, { projectId, body }));
});

export const createActor = withUsage('createActor', async (projectId: string, name: LocMap, description?: LocMap): Promise<ActionResult<OverviewDTO>> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await createActorCore(auth.user, { projectId, name, description }));
});

export const updateActor = withUsage('updateActor', async (projectId: string, actorId: string, patch: { name?: LocMap; description?: LocMap }): Promise<ActionResult<OverviewDTO>> => {
    const auth = await tryAuthorize({ projectId }, ['editor']);
    if (!auth.ok) return { success: false, error: auth.error };
    return done(await updateActorCore(auth.user, { projectId, actorId, ...patch }));
  },
);

export const moveActor = withUsage('moveActor', async (projectId: string, actorId: string, direction: 'up' | 'down'): Promise<ActionResult<OverviewDTO>> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await moveActorCore(auth.user, { projectId, actorId, direction }));
});

export const deleteActor = withUsage('deleteActor', async (projectId: string, actorId: string): Promise<ActionResult<OverviewDTO>> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await deleteActorCore(auth.user, { projectId, actorId }));
});

export const transitionOverviewStatus = withUsage('transitionOverviewStatus', async (projectId: string, action: ReviewAction, note?: string, acknowledgeIncomplete?: boolean): Promise<ActionResult<{ status: string; event: ReviewEventDTO }>> => {
    const auth = await tryAuthorize({ projectId });
    if (!auth.ok) return { success: false, error: auth.error };
    const noteError = reopenNoteError(action, note);
    if (noteError) return { success: false, error: noteError };
    const result = await transitionOverviewStatusCore(auth.user, projectId, action, note, { acknowledgeIncomplete });
    if (!result.success) return result;
    revalidatePath('/', 'layout');
    return { success: true, data: { status: result.data.status, event: result.data.event } };
  },
);
