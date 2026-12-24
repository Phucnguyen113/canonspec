// Write core for acceptance criteria and the per-screen fixture. Every write is one
// transaction that takes the Screen row lock first (so number/order allocation and the
// expectedUpdatedAt check are atomic) but deliberately does NOT refuse approved screens.
// No permission checks here -- the caller (action / MCP tool) authorizes.
import 'server-only';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { resolveOpenChangeRequestId } from '@/lib/change-request/members';
import { lockScreen } from '@/lib/screen-editable';
import { acCode, acCodeLabel } from '@canonspec/shared';
import { publishScreenChange } from '@/lib/realtime/publish-screen';
import type { ActionResult } from '@/lib/spec-write/action-result';
import { BusinessError, classifySpecWriteError, NOT_FOUND_ERROR } from '@/lib/spec-write/errors';
import {
  AC_BATCH_TOO_LARGE,
  AC_CONFIRMED_DELETE_UI_ONLY,
  AC_CONFLICT,
  AC_EMPTY_FIELD,
  AC_INVALID_INPUT,
  AC_TARGET_OUTSIDE_SCREEN,
} from './ac-errors';

export type AcAuthor = { actorId: string; via: 'ui' | 'agent' };
export type AcInput = {
  given: string;
  when: string;
  then: string;
  verify?: 'auto' | 'manual';
  sectionId?: string | null;
  targetIds: string[];
};
export type AcDTO = {
  id: string;
  code: string;
  number: number;
  sectionId: string | null;
  given: string;
  when: string;
  then: string;
  verify: string;
  status: string;
  order: number;
  updatedAt: string;
  targetIds: string[];
  title: string | null;
  /** The question this AC waits on. */
  waitQuestionId: string | null;
  /** Latest result QA imported from the test spec workbook; null = never run. */
  lastResult: { result: string; testedAt: string | null; tester: string | null; bugId: string | null; note: string | null } | null;
};

const MAX_BATCH = 50;
const MAX_FIELD = 4000;
const MAX_FIXTURE = 20000;

type AcRow = {
  id: string;
  number: number;
  externalKey?: string | null;
  sectionId: string | null;
  given: string;
  when: string;
  then: string;
  verify: string;
  status: string;
  order: number;
  updatedAt: Date;
  targets: { nodeId: string }[];
  title: string | null;
  waitQuestionId: string | null;
  lastResult?: string | null;
  lastTestedAt?: Date | null;
  lastTester?: string | null;
  lastBugId?: string | null;
  lastNote?: string | null;
};

export function toDTO(r: AcRow): AcDTO {
  return {
    id: r.id,
    code: acCodeLabel(r),
    number: r.number,
    sectionId: r.sectionId,
    given: r.given,
    when: r.when,
    then: r.then,
    verify: r.verify,
    status: r.status,
    order: r.order,
    updatedAt: r.updatedAt.toISOString(),
    targetIds: r.targets.map((t) => t.nodeId),
    title: r.title,
    waitQuestionId: r.waitQuestionId,
    lastResult: r.lastResult
      ? { result: r.lastResult, testedAt: r.lastTestedAt?.toISOString() ?? null, tester: r.lastTester ?? null, bugId: r.lastBugId ?? null, note: r.lastNote ?? null }
      : null,
  };
}

function assertVerify(verify: unknown) {
  if (verify !== undefined && verify !== 'auto' && verify !== 'manual') throw new BusinessError(AC_INVALID_INPUT);
}

// Exactly { direction: 'up'|'down' } or { sectionId: string|null }; the input crosses a trust
// boundary (client action args, MCP), so TypeScript's union is not enough.
function assertMove(move: unknown) {
  if (typeof move !== 'object' || move === null || Array.isArray(move)) throw new BusinessError(AC_INVALID_INPUT);
  const keys = Object.keys(move);
  const m = move as Record<string, unknown>;
  const dir = keys.length === 1 && keys[0] === 'direction' && (m.direction === 'up' || m.direction === 'down');
  const sec = keys.length === 1 && keys[0] === 'sectionId' && (m.sectionId === null || typeof m.sectionId === 'string');
  if (!dir && !sec) throw new BusinessError(AC_INVALID_INPUT);
}

function trimFields<T extends { given?: string; when?: string; then?: string }>(input: T): T {
  const out = { ...input };
  for (const k of ['given', 'when', 'then'] as const) {
    if (out[k] === undefined) continue;
    const v = out[k]!.trim();
    if (!v) throw new BusinessError(AC_EMPTY_FIELD);
    if (v.length > MAX_FIELD) throw new BusinessError(AC_INVALID_INPUT);
    out[k] = v as T[typeof k];
  }
  return out;
}

async function assertTargetsAndSection(tx: PrismaTx, screenId: string, targetIds: string[], sectionId: string | null | undefined) {
  if (targetIds.length > 0) {
    const n = await tx.node.count({ where: { id: { in: targetIds }, screenId } });
    if (n !== targetIds.length) throw new BusinessError(AC_TARGET_OUTSIDE_SCREEN);
  }
  if (sectionId) {
    const s = await tx.section.count({ where: { id: sectionId, screenId } });
    if (s !== 1) throw new BusinessError(NOT_FOUND_ERROR);
  }
}

type RevisionData = { given: string; when: string; then: string; verify: string; status: string; sectionId: string | null; targetIds: string[] };

async function writeRevision(tx: PrismaTx, author: AcAuthor, screenId: string, acId: string, data: RevisionData) {
  const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: screenId });
  await tx.acRevision.create({ data: { acId, actorId: author.actorId, changeRequestId, data } });
}

async function publishAc(tx: PrismaTx, screenId: string, author: AcAuthor) {
  await publishScreenChange(tx, screenId, 'ac.changed', { userId: author.actorId, via: author.via });
}

export const withTargets = { targets: { select: { nodeId: true } } } as const;

export async function createAcCore(
  author: AcAuthor,
  screenId: string,
  items: AcInput[],
): Promise<ActionResult<{ id: string; code: string }[]>> {
  try {
    if (items.length > MAX_BATCH) return { success: false, error: AC_BATCH_TOO_LARGE };
    for (const i of items) assertVerify(i.verify);
    const clean = items.map((i) => ({ ...trimFields(i), targetIds: [...new Set(i.targetIds)] }));
    const status = author.via === 'agent' ? 'suggested' : 'confirmed';

    const data = await prisma.$transaction(async (tx) => {
      await lockScreen(tx, screenId);
      for (const i of clean) await assertTargetsAndSection(tx, screenId, i.targetIds, i.sectionId);
      const agg = await tx.acceptanceCriterion.aggregate({ where: { screenId }, _max: { number: true, order: true } });
      let number = agg._max.number ?? 0;
      let order = agg._max.order ?? -1;
      const out: { id: string; code: string }[] = [];
      for (const i of clean) {
        number += 1;
        order += 1;
        const verify = i.verify ?? 'manual';
        const row = await tx.acceptanceCriterion.create({
          data: {
            screenId,
            number,
            order,
            sectionId: i.sectionId ?? null,
            given: i.given,
            when: i.when,
            then: i.then,
            verify,
            status,
            targets: { create: i.targetIds.map((nodeId) => ({ nodeId })) },
          },
        });
        await writeRevision(tx, author, row.screenId, row.id, {
          given: i.given, when: i.when, then: i.then, verify, status, sectionId: i.sectionId ?? null, targetIds: i.targetIds,
        });
        out.push({ id: row.id, code: acCode(number) });
      }
      await publishAc(tx, screenId, author);
      return out;
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'createAcCore') };
  }
}

export async function updateAcCore(
  author: AcAuthor,
  id: string,
  patch: Partial<AcInput>,
  expectedUpdatedAt: string,
): Promise<ActionResult<AcDTO>> {
  try {
    assertVerify(patch.verify);
    const p = trimFields(patch);
    const targetIds = p.targetIds ? [...new Set(p.targetIds)] : undefined;
    const data = await prisma.$transaction(async (tx) => {
      const probe = await tx.acceptanceCriterion.findUnique({ where: { id }, select: { screenId: true } });
      if (!probe) throw new BusinessError(NOT_FOUND_ERROR);
      await lockScreen(tx, probe.screenId);
      const cur = await tx.acceptanceCriterion.findUnique({ where: { id }, include: withTargets });
      if (!cur) throw new BusinessError(NOT_FOUND_ERROR);
      if (cur.updatedAt.toISOString() !== expectedUpdatedAt) throw new BusinessError(AC_CONFLICT);
      await assertTargetsAndSection(tx, cur.screenId, targetIds ?? [], p.sectionId);

      const status = author.via === 'agent' ? 'suggested' : cur.status;
      const next = {
        given: p.given ?? cur.given,
        when: p.when ?? cur.when,
        then: p.then ?? cur.then,
        verify: p.verify ?? cur.verify,
        sectionId: p.sectionId === undefined ? cur.sectionId : p.sectionId,
        status,
      };
      // A section change appends to the end of the screen's order, like moveAcCore.
      const sectionChanged = next.sectionId !== cur.sectionId;
      const order = sectionChanged
        ? ((await tx.acceptanceCriterion.aggregate({ where: { screenId: cur.screenId }, _max: { order: true } }))._max.order ?? -1) + 1
        : cur.order;
      const row = await tx.acceptanceCriterion.update({
        where: { id },
        data: {
          ...next,
          order,
          ...(targetIds ? { targets: { deleteMany: {}, create: targetIds.map((nodeId) => ({ nodeId })) } } : {}),
        },
        include: withTargets,
      });
      await writeRevision(tx, author, cur.screenId, id, { ...next, targetIds: row.targets.map((t) => t.nodeId) });
      await publishAc(tx, cur.screenId, author);
      return toDTO(row);
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'updateAcCore') };
  }
}

export async function confirmAcCore(
  author: AcAuthor,
  items: { id: string; expectedUpdatedAt: string }[],
): Promise<ActionResult<{ confirmed: number }>> {
  try {
    const data = await prisma.$transaction(async (tx) => {
      const probes = await tx.acceptanceCriterion.findMany({ where: { id: { in: items.map((i) => i.id) } }, select: { screenId: true } });
      // Sorted lock order so concurrent multi-screen confirms cannot deadlock.
      for (const sid of [...new Set(probes.map((p) => p.screenId))].sort()) await lockScreen(tx, sid);
      let confirmed = 0;
      for (const it of items) {
        const cur = await tx.acceptanceCriterion.findUnique({ where: { id: it.id }, include: withTargets });
        if (!cur) throw new BusinessError(NOT_FOUND_ERROR);
        if (cur.updatedAt.toISOString() !== it.expectedUpdatedAt) throw new BusinessError(AC_CONFLICT);
        const row = await tx.acceptanceCriterion.update({ where: { id: it.id }, data: { status: 'confirmed' }, include: withTargets });
        await writeRevision(tx, author, row.screenId, it.id, {
          given: row.given, when: row.when, then: row.then, verify: row.verify, status: 'confirmed',
          sectionId: row.sectionId, targetIds: row.targets.map((t) => t.nodeId),
        });
        confirmed += 1;
      }
      for (const sid of [...new Set(probes.map((p) => p.screenId))].sort()) await publishAc(tx, sid, author);
      return { confirmed };
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'confirmAcCore') };
  }
}

export async function deleteAcCore(author: AcAuthor, id: string): Promise<ActionResult<{ id: string }>> {
  try {
    await prisma.$transaction(async (tx) => {
      const probe = await tx.acceptanceCriterion.findUnique({ where: { id }, select: { screenId: true } });
      if (!probe) throw new BusinessError(NOT_FOUND_ERROR);
      await lockScreen(tx, probe.screenId);
      const cur = await tx.acceptanceCriterion.findUnique({ where: { id }, select: { status: true } });
      if (!cur) throw new BusinessError(NOT_FOUND_ERROR);
      if (author.via === 'agent' && cur.status === 'confirmed') throw new BusinessError(AC_CONFIRMED_DELETE_UI_ONLY);
      await tx.acceptanceCriterion.delete({ where: { id } });
      await publishAc(tx, probe.screenId, author);
    });
    return { success: true, data: { id } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'deleteAcCore') };
  }
}

export async function setFixtureCore(
  author: AcAuthor,
  screenId: string,
  body: string,
  // The fixture's updatedAt the caller last saw; null = "no fixture yet". Checked under the lock.
  expectedUpdatedAt: string | null,
): Promise<ActionResult<{ updatedAt: string }>> {
  try {
    if (body.length > MAX_FIXTURE) throw new BusinessError(AC_INVALID_INPUT);
    const row = await prisma.$transaction(async (tx) => {
      await lockScreen(tx, screenId);
      const cur = await tx.screenFixture.findUnique({ where: { screenId }, select: { updatedAt: true } });
      if ((cur?.updatedAt.toISOString() ?? null) !== expectedUpdatedAt) throw new BusinessError(AC_CONFLICT);
      const upserted = await tx.screenFixture.upsert({ where: { screenId }, create: { screenId, body }, update: { body } });
      await publishScreenChange(tx, screenId, 'fixture.changed', { userId: author.actorId, via: author.via });
      return upserted;
    });
    return { success: true, data: { updatedAt: row.updatedAt.toISOString() } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'setFixtureCore') };
  }
}

export async function moveAcCore(
  author: AcAuthor,
  id: string,
  move: { direction: 'up' | 'down' } | { sectionId: string | null },
  expectedUpdatedAt: string,
): Promise<ActionResult<AcDTO>> {
  try {
    assertMove(move);
    const data = await prisma.$transaction(async (tx) => {
      const probe = await tx.acceptanceCriterion.findUnique({ where: { id }, select: { screenId: true } });
      if (!probe) throw new BusinessError(NOT_FOUND_ERROR);
      await lockScreen(tx, probe.screenId);
      const cur = await tx.acceptanceCriterion.findUnique({ where: { id }, include: withTargets });
      if (!cur) throw new BusinessError(NOT_FOUND_ERROR);
      if (cur.updatedAt.toISOString() !== expectedUpdatedAt) throw new BusinessError(AC_CONFLICT);

      if ('direction' in move) {
        const up = move.direction === 'up';
        const neighbour = await tx.acceptanceCriterion.findFirst({
          where: { screenId: cur.screenId, sectionId: cur.sectionId, order: up ? { lt: cur.order } : { gt: cur.order } },
          orderBy: { order: up ? 'desc' : 'asc' },
        });
        if (!neighbour) return toDTO(cur);
        await tx.acceptanceCriterion.update({ where: { id: neighbour.id }, data: { order: cur.order, updatedAt: neighbour.updatedAt } });
        const row = await tx.acceptanceCriterion.update({ where: { id }, data: { order: neighbour.order }, include: withTargets });
        await publishAc(tx, cur.screenId, author);
        return toDTO(row);
      }

      if (move.sectionId === cur.sectionId) return toDTO(cur);
      await assertTargetsAndSection(tx, cur.screenId, [], move.sectionId);
      const agg = await tx.acceptanceCriterion.aggregate({ where: { screenId: cur.screenId }, _max: { order: true } });
      const row = await tx.acceptanceCriterion.update({
        where: { id },
        data: { sectionId: move.sectionId, order: (agg._max.order ?? -1) + 1 },
        include: withTargets,
      });
      await writeRevision(tx, author, cur.screenId, id, {
        given: row.given, when: row.when, then: row.then, verify: row.verify, status: row.status,
        sectionId: row.sectionId, targetIds: row.targets.map((t) => t.nodeId),
      });
      await publishAc(tx, cur.screenId, author);
      return toDTO(row);
    });
    return { success: true, data };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'moveAcCore') };
  }
}
