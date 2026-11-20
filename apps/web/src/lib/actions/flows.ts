'use server';

import { revalidatePath } from 'next/cache';
import type { LocMap, ReviewAction } from '@canonspec/shared';
import { tryAuthorize } from '@/lib/project-access';
import { reopenNoteError } from '@/lib/reopen-note';
import { withUsage } from '@/lib/usage/with-usage';
import { prisma } from '@/lib/prisma';
import { withBasePath } from '@/lib/base-path';
import {
  addFlowStepCore,
  createFlowCore,
  deleteFlowCore,
  deleteFlowStepCore,
  moveFlowCore,
  moveFlowStepCore,
  updateFlowCore,
  updateFlowStepCore,
  type StepTargetInput,
} from '@/lib/spec-write/flows-core';
import { transitionFlowStatusCore } from '@/lib/spec-write/narrative-review-core';
import type { FlowDTO } from '@/lib/flow-dto';
import type { ReviewEventDTO } from '@/lib/review-dto';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

function done<T>(result: ActionResult<T>): ActionResult<T> {
  if (result.success) revalidatePath('/', 'layout');
  return result;
}

export const createFlow = withUsage('createFlow', async (projectId: string, name: LocMap): Promise<ActionResult<FlowDTO>> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await createFlowCore(auth.user, { projectId, name }));
});

export const updateFlow = withUsage('updateFlow', async (flowId: string, patch: { name?: LocMap; purpose?: LocMap }): Promise<ActionResult<FlowDTO>> => {
  const auth = await tryAuthorize({ flowId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await updateFlowCore(auth.user, { flowId, ...patch }));
});

export const deleteFlow = withUsage('deleteFlow', async (flowId: string): Promise<ActionResult<{ id: string }>> => {
  const auth = await tryAuthorize({ flowId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await deleteFlowCore(auth.user, { flowId }));
});

export const moveFlow = withUsage('moveFlow', async (flowId: string, direction: 'up' | 'down'): Promise<ActionResult<{ id: string }>> => {
  const auth = await tryAuthorize({ flowId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await moveFlowCore(auth.user, { flowId, direction }));
});

export const addFlowStep = withUsage('addFlowStep', async (flowId: string, target: StepTargetInput, actorIds?: string[], note?: LocMap): Promise<ActionResult<FlowDTO>> => {
    const auth = await tryAuthorize({ flowId }, ['editor']);
    if (!auth.ok) return { success: false, error: auth.error };
    return done(await addFlowStepCore(auth.user, { flowId, target, actorIds, note }));
  },
);

export const updateFlowStep = withUsage('updateFlowStep', async (flowId: string, stepId: string, patch: { target?: StepTargetInput; actorIds?: string[]; note?: LocMap }): Promise<ActionResult<FlowDTO>> => {
    const auth = await tryAuthorize({ flowId }, ['editor']);
    if (!auth.ok) return { success: false, error: auth.error };
    return done(await updateFlowStepCore(auth.user, { flowId, stepId, ...patch }));
  },
);

export const moveFlowStep = withUsage('moveFlowStep', async (flowId: string, stepId: string, direction: 'up' | 'down'): Promise<ActionResult<FlowDTO>> => {
  const auth = await tryAuthorize({ flowId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await moveFlowStepCore(auth.user, { flowId, stepId, direction }));
});

export const deleteFlowStep = withUsage('deleteFlowStep', async (flowId: string, stepId: string): Promise<ActionResult<FlowDTO>> => {
  const auth = await tryAuthorize({ flowId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  return done(await deleteFlowStepCore(auth.user, { flowId, stepId }));
});

export const transitionFlowStatus = withUsage('transitionFlowStatus', async (flowId: string, action: ReviewAction, note?: string, acknowledgeIncomplete?: boolean): Promise<ActionResult<{ status: string; event: ReviewEventDTO }>> => {
    const auth = await tryAuthorize({ flowId });
    if (!auth.ok) return { success: false, error: auth.error };
    const noteError = reopenNoteError(action, note);
    if (noteError) return { success: false, error: noteError };
    const result = await transitionFlowStatusCore(auth.user, flowId, action, note, { acknowledgeIncomplete });
    if (!result.success) return result;
    revalidatePath('/', 'layout');
    return { success: true, data: { status: result.data.status, event: result.data.event } };
  },
);

export interface FlowStepTargetScreen {
  id: string;
  screenId: string;
  name: string;
  thumbnail: string | null;
  designs: { id: string; name: string; thumbnail: string | null }[];
}

/** Screens (with their designs) a step may point at -- for the step picker. */
export const listFlowStepTargets = withUsage('listFlowStepTargets', async (projectId: string): Promise<ActionResult<{ screens: FlowStepTargetScreen[] }>> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const screens = await prisma.screen.findMany({
    where: { projectId },
    orderBy: { screenId: 'asc' },
    select: {
      id: true,
      screenId: true,
      name: true,
      designs: { orderBy: [{ order: 'asc' }, { createdAt: 'asc' }], select: { id: true, label: true, backgroundImage: true } },
    },
  });
  return {
    success: true,
    data: {
      screens: screens.map((s) => ({
        id: s.id,
        screenId: s.screenId,
        name: s.name,
        thumbnail: s.designs[0]?.backgroundImage ? withBasePath(s.designs[0].backgroundImage) : null,
        designs: s.designs.map((d) => ({ id: d.id, name: d.label, thumbnail: d.backgroundImage ? withBasePath(d.backgroundImage) : null })),
      })),
    },
  };
});
