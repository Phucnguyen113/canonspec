import { changeRequestCode, type ChangeRequestStatus } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';

export type ChangeRequestListRow = {
  number: number;
  code: string;
  title: string;
  status: ChangeRequestStatus;
  kind: string;
  memberCount: number;
  createdByName: string | null;
  createdAt: string;
};

/** The change request list page's rows, newest first. No access check: the page authorizes on the
 * project first. Reads the CR rows directly with a member count (listChangeRequestsCore builds every
 * member DTO, which a list does not need) plus one query for the creators' names. */
export async function loadChangeRequestList(projectId: string, status?: ChangeRequestStatus): Promise<ChangeRequestListRow[]> {
  const crs = await prisma.changeRequest.findMany({
    where: { projectId, ...(status ? { status } : {}) },
    orderBy: { number: 'desc' },
    select: { number: true, title: true, status: true, kind: true, createdById: true, createdAt: true, _count: { select: { members: true } } },
  });
  const ids = [...new Set(crs.map((c) => c.createdById))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return crs.map((c) => ({
    number: c.number,
    code: changeRequestCode(c.number),
    title: c.title,
    status: c.status as ChangeRequestStatus,
    kind: c.kind,
    memberCount: c._count.members,
    createdByName: names.get(c.createdById) ?? null,
    createdAt: c.createdAt.toISOString(),
  }));
}
