'use server';

import { revalidatePath } from 'next/cache';
import { NOT_FOUND_ERROR } from '@/lib/spec-write/errors';
import { tryAuthorize } from '@/lib/project-access';
import type { NodeDTO, SpecDetailDTO } from '@/lib/node-dto';
import type { LocMap } from '@canonspec/shared';
import {
  createSharedSpecCore,
  createSharedSpecFromGroupCore,
  deleteSharedSpecCore,
  getSharedSpecConsumersCore,
  linkManyToSharedCore,
  linkSpecToSharedCore,
  listSharedSpecsCore,
  unlinkAllConsumersCore,
  unlinkSpecCore,
  updateSharedSpecCore,
  type BulkLinkCoreData,
  type SharedSpecConsumersCoreData,
  type SharedSpecDTO,
  type UnlinkAllConsumersCoreData,
} from '@/lib/spec-write/shared-spec-core';
import { findDuplicateSpecs, type FindDuplicatesResult } from '@/lib/shared-spec/find-duplicates';
import { withUsage } from '@/lib/usage/with-usage';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

export const createSharedSpec = withUsage('createSharedSpec', async (projectId: string, name: string, logic: LocMap): Promise<ActionResult<SharedSpecDTO>> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await createSharedSpecCore(actor, { projectId, name, logic });
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: result.data.sharedSpec };
});

export const updateSharedSpec = withUsage('updateSharedSpec', async (
  sharedSpecId: string,
  patch: { name?: string; logic?: LocMap },
  // The screen whose spec form the edit came from, if any. Only a label for that screen's version
  // source: the core uses it just when it names one of this shared spec's consumer screens (same
  // project, already authorized above), and ignores it otherwise.
  editedScreenId?: string,
): Promise<ActionResult<{ sharedSpec: SharedSpecDTO; updatedNodeIds: string[] }>> => {
  const auth = await tryAuthorize({ sharedSpecId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await updateSharedSpecCore(actor, sharedSpecId, patch, { editedScreenId: editedScreenId ?? null });
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: result.data };
});

export const linkSpecToShared = withUsage('linkSpecToShared', async (nodeId: string, sharedSpecId: string): Promise<ActionResult<{ node: NodeDTO; spec: SpecDetailDTO }>> => {
  const auth = await tryAuthorize({ nodeId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  // A shared spec of a project the actor cannot see reads like a missing one: the core's
  // cross-project message would otherwise confirm that the id exists elsewhere.
  const ss = await tryAuthorize({ sharedSpecId });
  if (!ss.ok) return { success: false, error: ss.error === NOT_FOUND_ERROR ? 'Shared spec not found' : ss.error };
  const actor = auth.user;
  const result = await linkSpecToSharedCore(actor, nodeId, sharedSpecId);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: result.data };
});

export const unlinkSpec = withUsage('unlinkSpec', async (nodeId: string): Promise<ActionResult<{ node: NodeDTO; spec: SpecDetailDTO }>> => {
  const auth = await tryAuthorize({ nodeId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await unlinkSpecCore(actor, nodeId);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: result.data };
});

export const deleteSharedSpec = withUsage('deleteSharedSpec', async (sharedSpecId: string): Promise<ActionResult<{ id: string }>> => {
  const auth = await tryAuthorize({ sharedSpecId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await deleteSharedSpecCore(actor, sharedSpecId);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: result.data };
});

// Read-only: any project member (viewer and up) may look.
export const listSharedSpecs = withUsage('listSharedSpecs', async (projectId: string): Promise<ActionResult<SharedSpecDTO[]>> => {
  const auth = await tryAuthorize({ projectId });
  if (!auth.ok) return { success: false, error: auth.error };
  const result = await listSharedSpecsCore(projectId);
  if (!result.success) return result;
  return { success: true, data: result.data.sharedSpecs };
});

export const getSharedSpecConsumers = withUsage('getSharedSpecConsumers', async (sharedSpecId: string): Promise<ActionResult<SharedSpecConsumersCoreData>> => {
  const auth = await tryAuthorize({ sharedSpecId });
  if (!auth.ok) return { success: false, error: auth.error };
  return getSharedSpecConsumersCore(sharedSpecId);
});

export const unlinkAllConsumers = withUsage('unlinkAllConsumers', async (sharedSpecId: string): Promise<ActionResult<UnlinkAllConsumersCoreData>> => {
  const auth = await tryAuthorize({ sharedSpecId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await unlinkAllConsumersCore(actor, sharedSpecId);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return result;
});

// Read-only, project-level (Phase 6 duplicate-detection panel) -- same posture as
// listSharedSpecs: viewing candidates needs only project access.
export const findSharedSpecDuplicates = withUsage('findSharedSpecDuplicates', async (projectId: string): Promise<ActionResult<FindDuplicatesResult>> => {
  const auth = await tryAuthorize({ projectId });
  if (!auth.ok) return { success: false, error: auth.error };
  try {
    return { success: true, data: await findDuplicateSpecs(projectId) };
  } catch (err) {
    console.error('[actions:findSharedSpecDuplicates] unexpected error', err);
    return { success: false, error: 'unexpected' };
  }
});

export const createSharedSpecFromGroup = withUsage('createSharedSpecFromGroup', async (
  projectId: string,
  name: string,
  logic: LocMap,
  nodeIds: string[],
): Promise<ActionResult<BulkLinkCoreData>> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await createSharedSpecFromGroupCore(actor, projectId, name, logic, nodeIds);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return result;
});

export const linkManyToShared = withUsage('linkManyToShared', async (projectId: string, sharedSpecId: string, nodeIds: string[]): Promise<ActionResult<BulkLinkCoreData>> => {
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  // A shared spec of a project the actor cannot see reads like a missing one: the core's
  // cross-project message would otherwise confirm that the id exists elsewhere.
  const ss = await tryAuthorize({ sharedSpecId });
  if (!ss.ok) return { success: false, error: ss.error === NOT_FOUND_ERROR ? 'Shared spec not found' : ss.error };
  const actor = auth.user;
  const result = await linkManyToSharedCore(actor, projectId, sharedSpecId, nodeIds);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return result;
});
