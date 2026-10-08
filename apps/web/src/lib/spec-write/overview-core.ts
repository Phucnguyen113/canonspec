// Project overview + actor writes (2026-10-07-project-flows-overview). Actors belong to the
// overview's review unit: an approved overview locks its actors too, because actor names are
// printed in every approved flow of the export.
import 'server-only';
import { prisma, type PrismaTx } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { mergeLoc, trimLoc, type LocMap } from '@screen-spec/shared';
import { OVERVIEW_INCLUDE, toOverviewDTO, type OverviewDTO } from '@/lib/flow-dto';
import type { ActionResult } from './action-result';
import { BusinessError, NOT_FOUND_ERROR, classifySpecWriteError } from './errors';
import { assertOverviewEditable } from './narrative-lock';
import { swapInList } from './flows-core';
import { actorInUseMessage } from '@/lib/flows/actor-in-use';

const json = (loc: LocMap) => trimLoc(loc) as unknown as Prisma.InputJsonValue;

async function ensureOverviewId(tx: PrismaTx, projectId: string): Promise<string> {
  const row = await tx.projectOverview.upsert({ where: { projectId }, create: { projectId }, update: {}, select: { id: true } });
  return row.id;
}

async function loadOverview(tx: PrismaTx, projectId: string): Promise<OverviewDTO> {
  return toOverviewDTO(await tx.projectOverview.findUniqueOrThrow({ where: { projectId }, include: OVERVIEW_INCLUDE }));
}

async function assertActorOfOverview(tx: PrismaTx, actorId: string, overviewId: string): Promise<void> {
  const actor = await tx.actor.findUnique({ where: { id: actorId }, select: { overviewId: true } });
  if (actor?.overviewId !== overviewId) throw new BusinessError(NOT_FOUND_ERROR);
}

/** Runs `body` inside a transaction with the overview created (if needed) and locked. */
async function withEditableOverview(projectId: string, body: (tx: PrismaTx, overviewId: string) => Promise<void>): Promise<OverviewDTO> {
  const overviewId = await ensureOverviewId(prisma as unknown as PrismaTx, projectId);
  return prisma.$transaction(async (tx) => {
    await assertOverviewEditable(tx, overviewId);
    await body(tx, overviewId);
    return loadOverview(tx, projectId);
  });
}

export async function ensureOverviewCore(actor: SessionUser, input: { projectId: string }): Promise<ActionResult<OverviewDTO>> {
  void actor;
  try {
    await ensureOverviewId(prisma as unknown as PrismaTx, input.projectId);
    return { success: true, data: await loadOverview(prisma as unknown as PrismaTx, input.projectId) };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'ensureOverviewCore') };
  }
}

export async function updateOverviewCore(actor: SessionUser, input: { projectId: string; body: LocMap }): Promise<ActionResult<OverviewDTO>> {
  void actor;
  try {
    const data = await withEditableOverview(input.projectId, async (tx, overviewId) => {
      const current = await tx.projectOverview.findUniqueOrThrow({ where: { id: overviewId }, select: { body: true } });
      await tx.projectOverview.update({ where: { id: overviewId }, data: { body: json(mergeLoc(current.body as LocMap, input.body)) } });
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'updateOverviewCore') };
  }
}

/** Returns the overview plus `createdActorId`, so a caller that needs the new id (MCP upsert_actor)
 * does not have to guess it from the list. */
export async function createActorCore(
  actor: SessionUser,
  input: { projectId: string; name: LocMap; description?: LocMap },
): Promise<ActionResult<OverviewDTO & { createdActorId: string }>> {
  void actor;
  try {
    let createdActorId = '';
    const data = await withEditableOverview(input.projectId, async (tx, overviewId) => {
      const last = await tx.actor.aggregate({ where: { overviewId }, _max: { order: true } });
      const created = await tx.actor.create({
        data: { overviewId, name: json(input.name), description: json(input.description ?? {}), order: (last._max.order ?? -1) + 1 },
        select: { id: true },
      });
      createdActorId = created.id;
    });
    return { success: true, data: { ...data, createdActorId } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'createActorCore') };
  }
}

export async function updateActorCore(
  actor: SessionUser,
  input: { projectId: string; actorId: string; name?: LocMap; description?: LocMap },
): Promise<ActionResult<OverviewDTO>> {
  void actor;
  try {
    const data = await withEditableOverview(input.projectId, async (tx, overviewId) => {
      await assertActorOfOverview(tx, input.actorId, overviewId);
      const current = await tx.actor.findUniqueOrThrow({ where: { id: input.actorId }, select: { name: true, description: true } });
      await tx.actor.update({
        where: { id: input.actorId },
        data: {
          ...(input.name ? { name: json(mergeLoc(current.name as LocMap, input.name)) } : {}),
          ...(input.description ? { description: json(mergeLoc(current.description as LocMap, input.description)) } : {}),
        },
      });
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'updateActorCore') };
  }
}

export async function moveActorCore(actor: SessionUser, input: { projectId: string; actorId: string; direction: 'up' | 'down' }): Promise<ActionResult<OverviewDTO>> {
  void actor;
  try {
    const data = await withEditableOverview(input.projectId, async (tx, overviewId) => {
      await assertActorOfOverview(tx, input.actorId, overviewId);
      const actors = await tx.actor.findMany({ where: { overviewId }, orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true } });
      await swapInList(actors.map((a) => a.id), input.actorId, input.direction, (id, order) => tx.actor.update({ where: { id }, data: { order } }));
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'moveActorCore') };
  }
}

export async function deleteActorCore(actor: SessionUser, input: { projectId: string; actorId: string }): Promise<ActionResult<OverviewDTO>> {
  void actor;
  try {
    const data = await withEditableOverview(input.projectId, async (tx, overviewId) => {
      await assertActorOfOverview(tx, input.actorId, overviewId);
      const used = await tx.flowStepActor.count({ where: { actorId: input.actorId } });
      if (used > 0) throw new BusinessError(actorInUseMessage(used));
      await tx.actor.delete({ where: { id: input.actorId } });
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'deleteActorCore') };
  }
}
