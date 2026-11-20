// ChangeRequestEvent writes. One rule for every writer (lifecycle core, single-subject hook):
// createdAt strictly increases per CR -- at least 1 ms after the CR's latest event, then +1 ms per
// event in the call -- so reading back by createdAt gives the order the events happened in, also
// for several events in one transaction. Callers hold the CR row (locked, updated or created in
// their transaction), so two writers cannot interleave.
import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import type { PrismaTx } from '@/lib/prisma';

export type ChangeRequestEventInput = {
  action: string;
  note?: string | null;
  data?: Prisma.InputJsonValue;
  actorId: string;
  via: 'ui' | 'agent';
};

export async function recordChangeRequestEvents(tx: PrismaTx, changeRequestId: string, events: ChangeRequestEventInput[]): Promise<void> {
  if (events.length === 0) return;
  const latest = await tx.changeRequestEvent.findFirst({ where: { changeRequestId }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  const base = Math.max(Date.now(), (latest?.createdAt.getTime() ?? 0) + 1);
  await tx.changeRequestEvent.createMany({
    data: events.map((e, i) => ({
      changeRequestId,
      action: e.action,
      note: e.note ?? null,
      ...(e.data !== undefined ? { data: e.data } : {}),
      actorId: e.actorId,
      via: e.via,
      createdAt: new Date(base + i),
    })),
  });
}
