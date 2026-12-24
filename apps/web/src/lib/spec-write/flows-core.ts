// Flow and step writes (2026-10-07-project-flows-overview). Every content write takes the flow's
// approved-lock first (narrative-lock.ts). Reordering flows is deliberately NOT locked: order is
// presentation, not committed content -- ADR 0001's "the lock guards content, not the row".
import { viaOf } from '@/lib/realtime/publish';
import 'server-only';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { locHasText, mergeLoc, nextFlowCode, specLanguageLabel, trimLoc, type LocMap } from '@canonspec/shared';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';
import { FLOW_INCLUDE, toFlowDTO, type FlowDTO } from '@/lib/flow-dto';
import type { ActionResult } from './action-result';
import { BusinessError, NOT_FOUND_ERROR, classifySpecWriteError } from './errors';
import { assertFlowEditable } from './narrative-lock';
import { joinCreatedMember, lockChangeRequestForCreate } from '@/lib/change-request/create-in';
import { openMembershipFor } from '@/lib/change-request/members';

const json = (loc: LocMap) => trimLoc(loc) as unknown as Prisma.InputJsonValue;
const MAX_CODE_RETRIES = 5;

async function loadFlow(tx: PrismaTx, flowId: string): Promise<FlowDTO> {
  return toFlowDTO(await tx.flow.findUniqueOrThrow({ where: { id: flowId }, include: FLOW_INCLUDE }));
}

async function projectOfFlow(tx: PrismaTx, flowId: string): Promise<string> {
  const flow = await tx.flow.findUnique({ where: { id: flowId }, select: { projectId: true } });
  if (!flow) throw new BusinessError(NOT_FOUND_ERROR);
  return flow.projectId;
}

/** Deduplicates a step's actor ids and checks every one belongs to the project's overview --
 * one foreign or unknown id refuses the whole write (NOT_FOUND), before anything is written. */
async function checkedActorIds(tx: PrismaTx, actorIds: readonly string[], projectId: string): Promise<string[]> {
  const ids = [...new Set(actorIds)];
  if (ids.length === 0) return ids;
  const found = await tx.actor.count({ where: { id: { in: ids }, overview: { projectId } } });
  if (found !== ids.length) throw new BusinessError(NOT_FOUND_ERROR);
  return ids;
}

async function assertStepInFlow(tx: PrismaTx, stepId: string, flowId: string): Promise<void> {
  const step = await tx.flowStep.findUnique({ where: { id: stepId }, select: { flowId: true } });
  if (step?.flowId !== flowId) throw new BusinessError(NOT_FOUND_ERROR);
}

export type StepTargetInput = { kind: 'screen'; screenId: string; designId?: string | null } | { kind: 'external'; title: LocMap };

/** Resolves a target into the step columns, checking it belongs to the flow's project. */
async function targetColumns(tx: PrismaTx, target: StepTargetInput, projectId: string) {
  if (target.kind === 'external') {
    return { screenId: null, designId: null, title: json(target.title), targetLabel: null };
  }
  const screen = await tx.screen.findUnique({ where: { id: target.screenId }, select: { projectId: true, screenId: true, name: true } });
  if (screen?.projectId !== projectId) throw new BusinessError(NOT_FOUND_ERROR);
  if (target.designId) {
    const design = await tx.design.findUnique({ where: { id: target.designId }, select: { screenId: true } });
    if (design?.screenId !== target.screenId) throw new BusinessError('Design does not belong to that screen');
  }
  return { screenId: target.screenId, designId: target.designId ?? null, title: Prisma.DbNull, targetLabel: `${screen.screenId} ${screen.name}` };
}

/** The flow row of `createFlowCore`, on the caller's transaction: the next free code, last in the
 * project's order. A code taken by a concurrent create fails the write (unique constraint); the
 * core retries, an in-transaction caller reports it. `externalKey`: the reading layer's key. */
export async function createFlowInTx(tx: PrismaTx, input: { projectId: string; name: LocMap; externalKey?: string }) {
  const rows = await tx.flow.findMany({ where: { projectId: input.projectId }, select: { code: true, order: true } });
  const code = nextFlowCode(rows.map((r) => r.code));
  const order = rows.reduce((max, r) => Math.max(max, r.order), -1) + 1;
  return tx.flow.create({
    data: { projectId: input.projectId, code, name: json(input.name), order, ...(input.externalKey ? { externalKey: input.externalKey } : {}) },
    include: FLOW_INCLUDE,
  });
}

export async function createFlowCore(
  actor: SessionUser,
  input: { projectId: string; name: LocMap },
  options: { via?: 'ui' | 'agent'; changeRequestId?: string } = {},
): Promise<ActionResult<FlowDTO>> {
  try {
    const primaryLanguage = await primaryLanguageFor(prisma, { projectId: input.projectId });
    if (!locHasText(input.name, primaryLanguage)) return { success: false, error: `Name is required in ${specLanguageLabel(primaryLanguage)}` };
    for (let attempt = 0; attempt < MAX_CODE_RETRIES; attempt++) {
      try {
        // One transaction per attempt: a refused CR join leaves no flow, a code clash retries cleanly.
        const created = await prisma.$transaction(async (tx) => {
          if (options.changeRequestId) await lockChangeRequestForCreate(tx, actor, options.changeRequestId, input.projectId);
          const flow = await createFlowInTx(tx, { projectId: input.projectId, name: input.name });
          if (options.changeRequestId) await joinCreatedMember(tx, actor, options.changeRequestId, { kind: 'flow', targetId: flow.id }, viaOf(options));
          return flow;
        });
        return { success: true, data: toFlowDTO(created) };
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') continue;
        throw err;
      }
    }
    return { success: false, error: 'Could not generate a unique code -- please retry' };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'createFlowCore') };
  }
}

export async function updateFlowCore(actor: SessionUser, input: { flowId: string; name?: LocMap; purpose?: LocMap }): Promise<ActionResult<FlowDTO>> {
  void actor;
  try {
    const data = await prisma.$transaction(async (tx) => {
      await assertFlowEditable(tx, input.flowId);
      const current = await tx.flow.findUniqueOrThrow({ where: { id: input.flowId }, select: { name: true, purpose: true } });
      await tx.flow.update({
        where: { id: input.flowId },
        data: {
          ...(input.name ? { name: json(mergeLoc(current.name as LocMap, input.name)) } : {}),
          ...(input.purpose ? { purpose: json(mergeLoc(current.purpose as LocMap, input.purpose)) } : {}),
        },
      });
      return loadFlow(tx, input.flowId);
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'updateFlowCore') };
  }
}

export async function deleteFlowCore(actor: SessionUser, input: { flowId: string }): Promise<ActionResult<{ id: string }>> {
  void actor;
  try {
    await prisma.$transaction(async (tx) => {
      await assertFlowEditable(tx, input.flowId);
      // A change request holding the flow would be left with a member it can neither review nor
      // restore. Checked under the flow's row lock, which claiming a flow also takes first.
      const held = await openMembershipFor(tx, { kind: 'flow', targetId: input.flowId });
      if (held) throw new BusinessError(`This flow is part of ${held.code} -- remove it from the change request (or finish ${held.code}) before deleting it.`);
      await tx.flow.delete({ where: { id: input.flowId } });
    });
    return { success: true, data: { id: input.flowId } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'deleteFlowCore') };
  }
}

export async function moveFlowCore(actor: SessionUser, input: { flowId: string; direction: 'up' | 'down' }): Promise<ActionResult<{ id: string }>> {
  void actor;
  try {
    await prisma.$transaction(async (tx) => {
      const projectId = await projectOfFlow(tx, input.flowId);
      await tx.$queryRaw`SELECT id FROM "Flow" WHERE "projectId" = ${projectId} ORDER BY id FOR UPDATE`;
      const flows = await tx.flow.findMany({ where: { projectId }, orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true } });
      await swapInList(flows.map((f) => f.id), input.flowId, input.direction, (id, order) => tx.flow.update({ where: { id }, data: { order } }));
    });
    return { success: true, data: { id: input.flowId } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'moveFlowCore') };
  }
}

/** Renumbers 0..n-1 after swapping `id` with its neighbour -- also heals any duplicate orders. */
export async function swapInList(ids: string[], id: string, direction: 'up' | 'down', write: (id: string, order: number) => Promise<unknown>): Promise<void> {
  const index = ids.indexOf(id);
  if (index < 0) throw new BusinessError(NOT_FOUND_ERROR);
  const other = direction === 'up' ? index - 1 : index + 1;
  if (other < 0 || other >= ids.length) return;
  [ids[index], ids[other]] = [ids[other], ids[index]];
  for (let i = 0; i < ids.length; i++) await write(ids[i], i);
}

export async function addFlowStepCore(
  actor: SessionUser,
  input: { flowId: string; target: StepTargetInput; actorIds?: string[]; note?: LocMap },
): Promise<ActionResult<FlowDTO>> {
  void actor;
  try {
    const data = await prisma.$transaction(async (tx) => {
      await assertFlowEditable(tx, input.flowId);
      const projectId = await projectOfFlow(tx, input.flowId);
      const columns = await targetColumns(tx, input.target, projectId);
      const actorIds = await checkedActorIds(tx, input.actorIds ?? [], projectId);
      const last = await tx.flowStep.aggregate({ where: { flowId: input.flowId }, _max: { order: true } });
      await tx.flowStep.create({
        data: {
          flowId: input.flowId,
          order: (last._max.order ?? -1) + 1,
          ...columns,
          note: json(input.note ?? {}),
          ...(actorIds.length ? { actors: { create: actorIds.map((actorId) => ({ actorId })) } } : {}),
        },
      });
      return loadFlow(tx, input.flowId);
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'addFlowStepCore') };
  }
}

export async function updateFlowStepCore(
  actor: SessionUser,
  /** `actorIds`, when given, replaces the step's whole actor set (`[]` clears it); omitted, the set is kept. */
  input: { flowId: string; stepId: string; target?: StepTargetInput; actorIds?: string[]; note?: LocMap },
): Promise<ActionResult<FlowDTO>> {
  void actor;
  try {
    const data = await prisma.$transaction(async (tx) => {
      await assertFlowEditable(tx, input.flowId);
      await assertStepInFlow(tx, input.stepId, input.flowId);
      const projectId = await projectOfFlow(tx, input.flowId);
      const current = await tx.flowStep.findUniqueOrThrow({
        where: { id: input.stepId },
        select: { note: true, title: true, screen: { select: { screenId: true, name: true } } },
      });
      const actorIds = input.actorIds !== undefined ? await checkedActorIds(tx, input.actorIds, projectId) : undefined;
      // Spec §5: targetLabel is rewritten on every save of a screen step, so a step that later
      // breaks keeps the screen's latest label -- not the one it had when the step was added.
      const refreshedLabel =
        !input.target && current.title == null && current.screen ? { targetLabel: `${current.screen.screenId} ${current.screen.name}` } : {};
      await tx.flowStep.update({
        where: { id: input.stepId },
        data: {
          ...(input.target ? await targetColumns(tx, input.target, projectId) : refreshedLabel),
          ...(input.note ? { note: json(mergeLoc(current.note as LocMap, input.note)) } : {}),
          ...(actorIds ? { actors: { deleteMany: {}, create: actorIds.map((actorId) => ({ actorId })) } } : {}),
        },
      });
      return loadFlow(tx, input.flowId);
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'updateFlowStepCore') };
  }
}

/** One entry of setFlowStepsCore's list. With `stepId` it edits that step in place: `target`
 * omitted keeps the current one (the only way to keep a broken step), `actorIds` omitted keeps
 * the current users, `title`/`note` are merged per language. A screen target naming the step's
 * current screen with `designId` omitted keeps its design (`null` clears it). Without `stepId`
 * it is a new step and `target` is required. `title` belongs to off-screen (external) steps only. */
export type FlowStepSync = {
  stepId?: string;
  target?: { kind: 'screen'; screenId: string; designId?: string | null } | { kind: 'external' };
  title?: LocMap;
  actorIds?: string[];
  note?: LocMap;
};

/** The refusal when the flow has steps the caller neither listed nor named for deletion -- most
 * likely a step someone added after the caller last read the flow. */
export function unlistedStepsMessage(stepIds: readonly string[]): string {
  return (
    `${stepIds.length} step(s) of this flow are neither listed nor in deleteStepIds: ${stepIds.join(', ')}. Nothing was ` +
    'written. Read the flow again with get_flow, list every step you keep by stepId, and put the ones to remove in deleteStepIds'
  );
}

type StepColumns = { screenId: string | null; designId: string | null; title: Prisma.InputJsonValue | typeof Prisma.DbNull; targetLabel: string | null };

/** Syncs a flow's step list to `steps` (MCP set_flow_steps): listed steps are updated in place and
 * reordered, new ones created, and the steps in `deleteStepIds` deleted. Every deletion is
 * explicit: an existing step that is neither listed nor in `deleteStepIds` (say, one a person
 * added after the caller's get_flow) refuses the whole call. One transaction, lock first, and
 * every entry is resolved and checked BEFORE anything is written -- one bad entry anywhere refuses
 * the call and the flow keeps exactly the steps it had. */
export async function setFlowStepsCore(
  actor: SessionUser,
  input: { flowId: string; steps: FlowStepSync[]; deleteStepIds?: string[] },
): Promise<ActionResult<FlowDTO>> {
  void actor;
  try {
    const data = await prisma.$transaction(async (tx) => {
      await setFlowStepsInTx(tx, input);
      return loadFlow(tx, input.flowId);
    }, { timeout: 20_000 });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'setFlowStepsCore') };
  }
}

/** The write of `setFlowStepsCore`, on the caller's transaction: the flow locked (an approved one
 * refused), every entry checked, then the steps written. */
export async function setFlowStepsInTx(tx: PrismaTx, input: { flowId: string; steps: FlowStepSync[]; deleteStepIds?: string[] }): Promise<void> {
  await assertFlowEditable(tx, input.flowId);
  const projectId = await projectOfFlow(tx, input.flowId);
  const primaryLanguage = await primaryLanguageFor(tx, { projectId });
  const existing = new Map(
    (
      await tx.flowStep.findMany({
        where: { flowId: input.flowId },
        select: { id: true, screenId: true, designId: true, title: true, note: true, screen: { select: { screenId: true, name: true } } },
      })
    ).map((s) => [s.id, s]),
  );

  const listed = new Set<string>();
  const plan: { stepId?: string; columns: Partial<StepColumns>; actorIds?: string[]; note: LocMap }[] = [];
  for (const step of input.steps) {
    const current = step.stepId ? existing.get(step.stepId) : undefined;
    if (step.stepId) {
      if (!current) throw new BusinessError(NOT_FOUND_ERROR);
      if (listed.has(step.stepId)) throw new BusinessError('A step is listed twice');
      listed.add(step.stepId);
    } else if (!step.target) {
      throw new BusinessError('A new step needs a kind: screen or external');
    }
    const currentTitle = current && current.title != null ? (current.title as LocMap) : null;
    const kind = step.target?.kind ?? (currentTitle ? 'external' : current?.screenId ? 'screen' : 'broken');
    if (step.title && kind !== 'external') throw new BusinessError('Only an off-screen step has a title');

    let columns: Partial<StepColumns>;
    if (kind === 'external') {
      const title = mergeLoc(currentTitle ?? {}, step.title ?? {});
      if (!locHasText(title, primaryLanguage)) throw new BusinessError(`An off-screen step needs a title in ${specLanguageLabel(primaryLanguage)}`);
      columns = { screenId: null, designId: null, title: json(title), targetLabel: null };
    } else if (step.target?.kind === 'screen') {
      // Re-sending the step's own screen without designId keeps the chosen design; null clears it.
      const keepDesign = step.target.designId === undefined && current?.screenId === step.target.screenId;
      columns = await targetColumns(tx, keepDesign ? { ...step.target, designId: current.designId } : step.target, projectId);
    } else if (kind === 'screen' && current?.screen) {
      // Same as updateFlowStepCore: a screen step saved without a new target refreshes its label.
      columns = { targetLabel: `${current.screen.screenId} ${current.screen.name}` };
    } else {
      columns = {}; // a broken step listed by id alone: kept exactly as it is
    }
    plan.push({
      stepId: step.stepId,
      columns,
      actorIds: step.actorIds !== undefined ? await checkedActorIds(tx, step.actorIds, projectId) : undefined,
      note: mergeLoc((current?.note as LocMap | undefined) ?? {}, step.note ?? {}),
    });
  }

  const deleted = [...new Set(input.deleteStepIds ?? [])];
  for (const id of deleted) {
    if (!existing.has(id)) throw new BusinessError(NOT_FOUND_ERROR);
    if (listed.has(id)) throw new BusinessError('A step is both listed and in deleteStepIds');
  }
  const unaccounted = [...existing.keys()].filter((id) => !listed.has(id) && !deleted.includes(id));
  if (unaccounted.length) throw new BusinessError(unlistedStepsMessage(unaccounted));

  if (deleted.length) await tx.flowStep.deleteMany({ where: { id: { in: deleted } } });
  for (const [order, row] of plan.entries()) {
    const actors = row.actorIds ? { actors: { deleteMany: {}, create: row.actorIds.map((actorId) => ({ actorId })) } } : {};
    if (row.stepId) {
      await tx.flowStep.update({ where: { id: row.stepId }, data: { order, ...row.columns, note: json(row.note), ...actors } });
    } else {
      await tx.flowStep.create({
        data: {
          flowId: input.flowId,
          order,
          ...row.columns,
          note: json(row.note),
          ...(row.actorIds?.length ? { actors: { create: row.actorIds.map((actorId) => ({ actorId })) } } : {}),
        },
      });
    }
  }
}

export async function moveFlowStepCore(actor: SessionUser, input: { flowId: string; stepId: string; direction: 'up' | 'down' }): Promise<ActionResult<FlowDTO>> {
  void actor;
  try {
    const data = await prisma.$transaction(async (tx) => {
      await assertFlowEditable(tx, input.flowId);
      await assertStepInFlow(tx, input.stepId, input.flowId);
      const steps = await tx.flowStep.findMany({ where: { flowId: input.flowId }, orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true } });
      await swapInList(steps.map((s) => s.id), input.stepId, input.direction, (id, order) => tx.flowStep.update({ where: { id }, data: { order } }));
      return loadFlow(tx, input.flowId);
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'moveFlowStepCore') };
  }
}

export async function deleteFlowStepCore(actor: SessionUser, input: { flowId: string; stepId: string }): Promise<ActionResult<FlowDTO>> {
  void actor;
  try {
    const data = await prisma.$transaction(async (tx) => {
      await assertFlowEditable(tx, input.flowId);
      await assertStepInFlow(tx, input.stepId, input.flowId);
      await tx.flowStep.delete({ where: { id: input.stepId } });
      return loadFlow(tx, input.flowId);
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'deleteFlowStepCore') };
  }
}
