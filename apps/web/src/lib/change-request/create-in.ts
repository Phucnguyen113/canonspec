// Creating a screen, flow or shared spec directly inside a change request. The create cores call
// this inside their own transaction, BEFORE the create, so a refused join leaves nothing behind.
import 'server-only';
import { changeRequestCode, resolveChangeRequestAction, type ChangeRequestMemberKind, type ChangeRequestStatus } from '@canonspec/shared';
import type { PrismaTx } from '@/lib/prisma';
import type { SessionUser } from '@/lib/auth-guard';
import { getProjectAccess } from '@/lib/project-access';
import { BusinessError } from '@/lib/spec-write/errors';
import { ChangeRequestNotFoundError } from './errors';
import { recordChangeRequestEvents } from './events';
import { claimMembers } from './members';

/** Locks and checks the CR: same project, caller's role, and a status that still takes members. */
export async function lockChangeRequestForCreate(
  tx: PrismaTx,
  actor: SessionUser,
  changeRequestId: string,
  projectId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "ChangeRequest" WHERE id = ${changeRequestId} FOR UPDATE`;
  const cr = await tx.changeRequest.findUnique({ where: { id: changeRequestId }, select: { projectId: true, number: true, status: true } });
  if (!cr || cr.projectId !== projectId) throw new ChangeRequestNotFoundError();
  const access = await getProjectAccess(actor, projectId);
  if (!access) throw new ChangeRequestNotFoundError();
  const verdict = resolveChangeRequestAction('add_members', access.roles, cr.status as ChangeRequestStatus);
  if (verdict.allowed) return;
  if (verdict.reason === 'role') throw new BusinessError('Your role does not allow this change request action.');
  throw new BusinessError(`${changeRequestCode(cr.number)} is ${cr.status.replace('_', ' ')}: you cannot add members to it now.`);
}

/** Joins the just-created target to the (already locked) CR as a new, non-pending member. */
export async function joinCreatedMember(
  tx: PrismaTx,
  actor: SessionUser,
  changeRequestId: string,
  member: { kind: ChangeRequestMemberKind; targetId: string },
  via: 'ui' | 'agent',
): Promise<void> {
  const inserted = await claimMembers(tx, changeRequestId, [{ ...member, isNew: true }], { actorId: actor.id, via, pending: false });
  if (inserted.length === 0) return;
  await recordChangeRequestEvents(tx, changeRequestId, [{
    action: 'members_added',
    data: { members: inserted.map((m) => ({ id: m.id, kind: m.kind, targetId: m.targetId, pending: m.pending })) },
    actorId: actor.id,
    via,
  }]);
}
