// Change request membership: which open CR (if any) holds a target, and claiming/releasing.
// "Held" is enforced by ChangeRequestMember.openLockKey @unique -- set while the CR is open,
// nulled on release -- so two CRs can never hold the same target, even under a race.
import 'server-only';
import { Prisma } from '@/generated/prisma/client';
import {
  OPEN_CHANGE_REQUEST_STATUSES, changeRequestCode, locTextOrAny, memberLockKey,
  type ChangeRequestMemberKind, type ChangeRequestStatus, type LocMap,
} from '@canonspec/shared';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { captureBaseline } from './baseline';
import { BusinessError } from '@/lib/spec-write/errors';
import { ChangeRequestConflictError } from './errors';

export type MemberTarget = { kind: ChangeRequestMemberKind; targetId: string };

const OPEN = [...OPEN_CHANGE_REQUEST_STATUSES];

export async function resolveOpenChangeRequestIds(
  tx: PrismaTx,
  kind: ChangeRequestMemberKind,
  targetIds: string[],
): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>(targetIds.map((id) => [id, null]));
  if (targetIds.length === 0) return result;
  const rows = await tx.changeRequestMember.findMany({
    where: { kind, targetId: { in: targetIds }, openLockKey: { not: null }, changeRequest: { status: { in: OPEN } } },
    select: { targetId: true, changeRequestId: true },
  });
  for (const r of rows) result.set(r.targetId, r.changeRequestId);
  return result;
}

export async function resolveOpenChangeRequestId(tx: PrismaTx, target: MemberTarget): Promise<string | null> {
  return (await resolveOpenChangeRequestIds(tx, target.kind, [target.targetId])).get(target.targetId) ?? null;
}

export async function openMembershipFor(
  tx: PrismaTx,
  target: MemberTarget,
): Promise<{ changeRequestId: string; code: string; status: ChangeRequestStatus; memberCount: number; transitionCount: number } | null> {
  const member = await tx.changeRequestMember.findFirst({
    where: { ...target, openLockKey: { not: null }, changeRequest: { status: { in: OPEN } } },
    select: { changeRequest: { select: { id: true, number: true, status: true, _count: { select: { members: true } } } } },
  });
  if (!member) return null;
  const cr = member.changeRequest;
  // shared_spec members never transition: only screen / flow / overview members count for mirroring.
  const transitionCount = await tx.changeRequestMember.count({
    where: { changeRequestId: cr.id, kind: { in: ['screen', 'flow', 'overview'] } },
  });
  return {
    changeRequestId: cr.id,
    code: changeRequestCode(cr.number),
    status: cr.status as ChangeRequestStatus,
    memberCount: cr._count.members,
    transitionCount,
  };
}

export async function describeTarget(tx: PrismaTx, kind: ChangeRequestMemberKind, targetId: string): Promise<{ code: string; name: string }> {
  if (kind === 'screen') {
    const s = await tx.screen.findUniqueOrThrow({ where: { id: targetId }, select: { screenId: true, name: true } });
    return { code: s.screenId, name: s.name };
  }
  if (kind === 'flow') {
    const f = await tx.flow.findUniqueOrThrow({
      where: { id: targetId },
      select: { code: true, name: true, project: { select: { primaryLanguage: true } } },
    });
    return { code: f.code, name: locTextOrAny(f.name as unknown as LocMap, f.project.primaryLanguage) };
  }
  if (kind === 'overview') {
    const o = await tx.projectOverview.findUniqueOrThrow({ where: { id: targetId }, select: { project: { select: { name: true } } } });
    return { code: 'OVERVIEW', name: o.project.name };
  }
  const s = await tx.sharedSpec.findUniqueOrThrow({ where: { id: targetId }, select: { code: true, name: true } });
  return { code: s.code, name: s.name };
}

async function expandSharedSpec(tx: PrismaTx, sharedSpecId: string): Promise<MemberTarget[]> {
  const specs = await tx.spec.findMany({ where: { sharedSpecId }, select: { node: { select: { screenId: true } } } });
  const ids = [...new Set(specs.map((s) => s.node.screenId))].sort();
  if (ids.length === 0) return [];
  // Lock the consumer screens (sorted ids, like shared-spec-core) before reading their status,
  // so a concurrent submit/reopen cannot change it between this read and the insert.
  await tx.$queryRaw`SELECT id FROM "Screen" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  const approved = await tx.screen.findMany({ where: { id: { in: ids }, status: 'approved' }, select: { id: true } });
  return approved.map((s) => ({ kind: 'screen' as const, targetId: s.id }));
}

const keyOf = (t: MemberTarget) => memberLockKey(t.kind, t.targetId);

async function conflictsFor(db: PrismaTx | typeof prisma, lockKeys: string[]): Promise<{ targetName: string; code: string }[]> {
  const holders = await db.changeRequestMember.findMany({
    where: { openLockKey: { in: lockKeys } },
    select: { targetName: true, changeRequest: { select: { number: true } } },
  });
  return holders.map((h) => ({ targetName: h.targetName, code: changeRequestCode(h.changeRequest.number) }));
}

async function subjectStatus(tx: PrismaTx, t: MemberTarget): Promise<string | null> {
  const where = { where: { id: t.targetId }, select: { status: true } } as const;
  if (t.kind === 'screen') return (await tx.screen.findUnique(where))?.status ?? null;
  if (t.kind === 'flow') return (await tx.flow.findUnique(where))?.status ?? null;
  if (t.kind === 'overview') return (await tx.projectOverview.findUnique(where))?.status ?? null;
  return null;
}

/** A shared spec is new only while nothing uses it and it was created after the CR. */
async function sharedSpecNotNew(tx: PrismaTx, changeRequestId: string, sharedSpecId: string): Promise<boolean> {
  if ((await tx.spec.count({ where: { sharedSpecId } })) > 0) return true;
  // One at a time: `tx` is an interactive transaction, which runs one query at a time.
  const spec = await tx.sharedSpec.findUnique({ where: { id: sharedSpecId }, select: { createdAt: true } });
  const cr = await tx.changeRequest.findUnique({ where: { id: changeRequestId }, select: { createdAt: true } });
  return !!spec && !!cr && spec.createdAt < cr.createdAt;
}

/** Refuses, naming every offender: a target in review (spec §7.2 -- its review is settled first,
 * while it is not held yet and still can be), and `isNew` on a target that is not a never-approved
 * draft (isNew members are never reopened nor re-approved, so the flag must be true). */
async function assertClaimable(tx: PrismaTx, changeRequestId: string, targets: (MemberTarget & { isNew?: boolean })[]): Promise<void> {
  const inReview: string[] = [];
  const notNew: string[] = [];
  for (const t of targets) {
    if (t.kind === 'shared_spec') {
      if (t.isNew && (await sharedSpecNotNew(tx, changeRequestId, t.targetId))) {
        const { code, name } = await describeTarget(tx, t.kind, t.targetId);
        notNew.push(`${name} (${code})`);
      }
      continue;
    }
    const status = await subjectStatus(tx, t);
    if (status === null) continue; // a missing target fails on describeTarget below
    const label = async () => {
      const { code, name } = await describeTarget(tx, t.kind, t.targetId);
      return `${name} (${code})`;
    };
    if (status === 'review') inReview.push(await label());
    else if (t.isNew && (status !== 'draft' || (await everApproved(tx, t)))) notNew.push(await label());
  }
  if (inReview.length > 0) {
    throw new BusinessError(`Still in review -- approve or reject that review first, then add it: ${inReview.join(', ')}`);
  }
  if (notNew.length > 0) {
    throw new BusinessError(`Not new -- approved before or not a draft; add it without isNew: ${notNew.join(', ')}`);
  }
}

/** Inserts member rows (with baseline + openLockKey). A shared_spec target also claims every
 *  consumer screen whose status is 'approved' (those screens are locked here). Screen/flow/overview
 *  targets passed directly are expected to be locked by the caller already. Rows are inserted in
 *  sorted lock-key order so concurrent claims over overlapping sets cannot deadlock.
 *  Returns every row inserted (incl. expansions). */
export async function claimMembers(
  tx: PrismaTx,
  changeRequestId: string,
  targets: (MemberTarget & { isNew?: boolean })[],
  opts: { actorId: string; via: 'ui' | 'agent'; pending: boolean },
): Promise<{ id: string; kind: string; targetId: string; pending: boolean }[]> {
  const wanted = new Map<string, MemberTarget & { isNew?: boolean }>();
  const add = (t: MemberTarget & { isNew?: boolean }) => {
    if (!wanted.has(keyOf(t))) wanted.set(keyOf(t), t);
  };
  for (const t of targets) add(t);
  for (const t of targets) {
    if (t.kind === 'shared_spec') for (const s of await expandSharedSpec(tx, t.targetId)) add(s);
  }

  const existing = await tx.changeRequestMember.findMany({
    where: { changeRequestId },
    select: { kind: true, targetId: true },
  });
  for (const e of existing) wanted.delete(memberLockKey(e.kind as ChangeRequestMemberKind, e.targetId));
  if (wanted.size === 0) return [];

  // One query up front so the error names every conflicting target, not just the first. Before the
  // in-review check: a target held by another CR reports `already in CR-n` whatever its status.
  const conflicts = await conflictsFor(tx, [...wanted.keys()]);
  if (conflicts.length > 0) throw new ChangeRequestConflictError(conflicts);

  await assertClaimable(tx, changeRequestId, [...wanted.values()]);

  const inserted: { id: string; kind: string; targetId: string; pending: boolean }[] = [];
  for (const [lockKey, t] of [...wanted].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const { code, name } = await describeTarget(tx, t.kind, t.targetId);
    let row: { id: string; kind: string; targetId: string; pending: boolean };
    try {
      // Insert first (taking the unique lock), baseline after: a racing claimer blocks here
      // until the winner commits, so it never reaches the baseline/snapshot writes.
      row = await tx.changeRequestMember.create({
        data: {
          changeRequestId, kind: t.kind, targetId: t.targetId, targetCode: code, targetName: name,
          // A new target was never approved: nothing to reopen, so never pending scope expansion.
          isNew: t.isNew ?? false, pending: opts.pending && !t.isNew, openLockKey: lockKey,
          addedById: opts.actorId, addedVia: opts.via,
        },
        select: { id: true, kind: true, targetId: true, pending: true },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        // The surrounding transaction is aborted by now, so look the holders up on the plain client.
        const holders = await conflictsFor(prisma, [...wanted.keys()]);
        throw new ChangeRequestConflictError(holders.length > 0 ? holders : [{ targetName: name, code: 'another change request' }]);
      }
      throw e;
    }
    const baseline = await captureBaseline(tx, t.kind, t.targetId);
    await tx.changeRequestMember.update({
      where: { id: row.id },
      data: { baseline: baseline as unknown as Prisma.InputJsonValue },
    });
    inserted.push(row);
  }
  return inserted;
}

export async function releaseMembers(tx: PrismaTx, changeRequestId: string): Promise<void> {
  await tx.changeRequestMember.updateMany({ where: { changeRequestId }, data: { openLockKey: null } });
}

export async function everApproved(tx: PrismaTx, target: MemberTarget): Promise<boolean> {
  if (target.kind === 'shared_spec') return false;
  if (target.kind === 'screen') {
    return (await tx.reviewEvent.count({ where: { screenId: target.targetId, action: 'approve' } })) > 0;
  }
  const where = target.kind === 'flow' ? { flowId: target.targetId } : { overviewId: target.targetId };
  return (await tx.narrativeReviewEvent.count({ where: { ...where, action: 'approve' } })) > 0;
}
