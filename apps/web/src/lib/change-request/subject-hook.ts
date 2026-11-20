// What a single screen / flow / overview review transition means for change requests (CR design
// §7.3). Called by runReviewTransitionInTx inside its transaction, after the subject's row lock
// and status check and BEFORE setStatus -- so a reopen captures its baseline while the subject is
// still approved. Lock order: subject row -> Project row (CR number) -> member row (claimMembers).
//   reopen                      -> a new one-member CR (kind 'reopen'), straight to 'open'
//   submit/approve/reject, held -> mirrored onto the CR when it has one screen/flow/overview member (shared_spec members
//                                 never transition), else refused; a mirrored submit is refused
//                                 while the CR has pending members, like a CR submit
//   submit, not held, approved before -> refused: such a subject only moves through a CR
import 'server-only';
import type { ReviewAction } from '@canonspec/shared';
import type { PrismaTx } from '@/lib/prisma';
import type { SessionUser } from '@/lib/auth-guard';
import { ChangeRequestSubmitError, MemberOfChangeRequestError, NeedsChangeRequestError } from './errors';
import { recordChangeRequestEvents } from './events';
import { claimMembers, describeTarget, everApproved, openMembershipFor, releaseMembers, type MemberTarget } from './members';

/** Set only by the CR core (multi-member transitions): the CR already decided, stamp its id. */
export type ChangeRequestContext = { changeRequestId: string };

type Via = 'ui' | 'agent';

const MIRROR = {
  submit: { from: 'open', to: 'in_review', event: 'submitted' },
  reject: { from: 'in_review', to: 'open', event: 'rejected' },
  approve: { from: 'in_review', to: 'approved', event: 'approved' },
} as const;

async function projectIdOf(tx: PrismaTx, target: MemberTarget): Promise<string> {
  if (target.kind === 'screen') return (await tx.screen.findUniqueOrThrow({ where: { id: target.targetId }, select: { projectId: true } })).projectId;
  if (target.kind === 'flow') return (await tx.flow.findUniqueOrThrow({ where: { id: target.targetId }, select: { projectId: true } })).projectId;
  if (target.kind === 'overview') {
    return (await tx.projectOverview.findUniqueOrThrow({ where: { id: target.targetId }, select: { projectId: true } })).projectId;
  }
  return (await tx.sharedSpec.findUniqueOrThrow({ where: { id: target.targetId }, select: { projectId: true } })).projectId;
}

/** Next CR number of the project. The row update serializes concurrent allocations. */
export async function allocateChangeRequestNumber(tx: PrismaTx, projectId: string): Promise<number> {
  const rows = await tx.$queryRaw<{ number: number }[]>`
    UPDATE "Project" SET "nextChangeRequestNumber" = "nextChangeRequestNumber" + 1
    WHERE id = ${projectId} RETURNING "nextChangeRequestNumber" - 1 AS number`;
  if (!rows[0]) throw new Error(`project ${projectId} not found`);
  return Number(rows[0].number);
}

async function openReopenChangeRequest(tx: PrismaTx, actor: SessionUser, target: MemberTarget, note: string | null, via: Via): Promise<string> {
  const projectId = await projectIdOf(tx, target);
  const { name } = await describeTarget(tx, target.kind, target.targetId);
  const number = await allocateChangeRequestNumber(tx, projectId);
  const now = new Date();
  const cr = await tx.changeRequest.create({
    data: {
      projectId, number, title: name, reason: note ?? '', status: 'open', kind: 'reopen',
      createdById: actor.id, createdVia: via, scopeApprovedById: actor.id, scopeApprovedAt: now,
    },
    select: { id: true },
  });
  await claimMembers(tx, cr.id, [target], { actorId: actor.id, via, pending: false });
  // The reopen is the maintainer's decision: created and scope-approved in one step.
  await recordChangeRequestEvents(tx, cr.id, [
    { action: 'created', note, actorId: actor.id, via },
    { action: 'scope_approved', actorId: actor.id, via },
  ]);
  return cr.id;
}

/** Returns the CR id to stamp on the subject's review event (null = none). Throws a BusinessError
 * (MemberOfChangeRequestError / NeedsChangeRequestError) when the transition must go through a CR. */
export async function beforeSubjectTransition(
  tx: PrismaTx,
  actor: SessionUser,
  target: MemberTarget,
  action: ReviewAction,
  note: string | null,
  via: Via,
  ctx?: ChangeRequestContext,
): Promise<string | null> {
  if (ctx) return ctx.changeRequestId;
  const membership = await openMembershipFor(tx, target);
  if (action === 'reopen') {
    // Held by an open CR: a proposed CR keeps it approved until its scope is approved there.
    if (membership) throw new MemberOfChangeRequestError(membership.code);
    return openReopenChangeRequest(tx, actor, target, note, via);
  }
  if (!membership) {
    if (action === 'submit' && (await everApproved(tx, target))) throw new NeedsChangeRequestError();
    return null;
  }
  if (membership.transitionCount > 1 || membership.status === 'proposed') throw new MemberOfChangeRequestError(membership.code);
  const mirror = MIRROR[action];
  const id = membership.changeRequestId;
  if (action === 'submit') {
    // Same rule as a CR submit: a scope expansion waiting for approval holds the whole CR back.
    const pending = await tx.changeRequestMember.findMany({
      where: { changeRequestId: id, pending: true },
      orderBy: [{ kind: 'asc' }, { targetId: 'asc' }],
      select: { targetName: true, targetCode: true },
    });
    if (pending.length > 0) throw new ChangeRequestSubmitError([], [], pending.map((m) => `${m.targetName} (${m.targetCode})`));
  }
  const closing = action === 'approve' ? { closedById: actor.id, closedAt: new Date() } : {};
  const moved = await tx.changeRequest.updateMany({ where: { id, status: mirror.from }, data: { status: mirror.to, ...closing } });
  // The CR is not where this subject's status says it should be: only the CR page can sort it out.
  if (moved.count !== 1) throw new MemberOfChangeRequestError(membership.code);
  if (action === 'approve') await releaseMembers(tx, id);
  await recordChangeRequestEvents(tx, id, [{ action: mirror.event, note, actorId: actor.id, via }]);
  return id;
}
