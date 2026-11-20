// Merging reopen change requests (ruling R10). A shared spec content edit whose consumers are held
// by several CRs is refused (§7.4) -- except when every one of them is a plain reopen: kind
// 'reopen', status 'open', no pending member. Those are what a solo user gets from the reopen
// button, with no CR page to sort them out on, so they are folded into the oldest (lowest number)
// and the edit goes on in it.
//
// Lock order: the caller holds the consumer screen rows; the CR rows come next (sorted by id), the
// same subject -> ChangeRequest order every other CR writer uses.
import 'server-only';
import { Prisma } from '@/generated/prisma/client';
import { changeRequestCode } from '@canonspec/shared';
import type { PrismaTx } from '@/lib/prisma';
import { recordChangeRequestEvents } from './events';

/** Returns the surviving CR's id, or null when the CRs cannot be merged (nothing written then). */
export async function mergeReopenChangeRequests(
  tx: PrismaTx,
  actor: { id: string },
  crIds: string[],
  via: 'ui' | 'agent',
): Promise<string | null> {
  const ids = [...new Set(crIds)].sort();
  if (ids.length < 2) return ids[0] ?? null;
  await tx.$queryRaw`SELECT id FROM "ChangeRequest" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  const crs = await tx.changeRequest.findMany({
    where: { id: { in: ids } },
    orderBy: { number: 'asc' },
    include: { members: { orderBy: [{ kind: 'asc' }, { targetId: 'asc' }], select: { id: true, kind: true, targetId: true, pending: true } } },
  });
  if (crs.length !== ids.length) return null;
  if (crs.some((cr) => cr.kind !== 'reopen' || cr.status !== 'open' || cr.members.some((m) => m.pending))) return null;

  const [survivor, ...merged] = crs;
  const mergedIds = merged.map((cr) => cr.id);
  const survivorCode = changeRequestCode(survivor.number);

  // Moved, not copied: each row keeps its openLockKey, so the target stays held throughout.
  await tx.changeRequestMember.updateMany({ where: { changeRequestId: { in: mergedIds } }, data: { changeRequestId: survivor.id } });
  // Everything those CRs stamped is now the survivor's change.
  const restamp = { where: { changeRequestId: { in: mergedIds } }, data: { changeRequestId: survivor.id } };
  await tx.specRevision.updateMany(restamp);
  await tx.acRevision.updateMany(restamp);
  await tx.designRevision.updateMany(restamp);
  await tx.reviewEvent.updateMany(restamp);
  await tx.narrativeReviewEvent.updateMany(restamp);

  const now = new Date();
  await tx.changeRequest.updateMany({ where: { id: { in: mergedIds } }, data: { status: 'cancelled', closedById: actor.id, closedAt: now } });
  for (const cr of merged) {
    await recordChangeRequestEvents(tx, cr.id, [{ action: 'cancelled', data: { mergedInto: survivorCode }, actorId: actor.id, via }]);
  }
  await recordChangeRequestEvents(tx, survivor.id, [
    {
      action: 'members_added',
      data: {
        mergedFrom: merged.map((cr) => changeRequestCode(cr.number)),
        members: merged.flatMap((cr) => cr.members.map((m) => ({ id: m.id, kind: m.kind, targetId: m.targetId, pending: false }))),
      },
      actorId: actor.id,
      via,
    },
  ]);
  return survivor.id;
}
