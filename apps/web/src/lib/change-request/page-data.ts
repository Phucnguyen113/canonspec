import { changeRequestCode, type ChangeRequestStatus } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { changeRequestDetail, type ChangeRequestDetail, type ChangeRequestMemberDetail } from './read';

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

export type ChangeRequestPageData = Omit<ChangeRequestDetail, 'members'> & {
  members: ChangeRequestMemberDetail[];
  /** Locale-less link per member id; null when the target no longer exists. */
  memberHrefs: Record<string, string | null>;
  displayReason: string;
  isBackfill: boolean;
};

/** The change request page's data, or null for a malformed number or a CR of another project. No
 * access check: the page authorizes on the project first. */
export async function loadChangeRequestPage(projectId: string, numberParam: string): Promise<ChangeRequestPageData | null> {
  if (!/^[1-9]\d{0,8}$/.test(numberParam)) return null;
  const row = await prisma.changeRequest.findUnique({
    where: { projectId_number: { projectId, number: Number(numberParam) } },
    select: { id: true },
  });
  if (!row) return null;
  const detail = await changeRequestDetail(row.id);
  if (!detail || detail.projectId !== projectId) return null;

  const idsOf = (kind: string) => detail.members.filter((m) => m.kind === kind).map((m) => m.targetId);
  const [screens, flows, overviews, shared] = await Promise.all([
    prisma.screen.findMany({ where: { projectId, id: { in: idsOf('screen') } }, select: { id: true } }),
    prisma.flow.findMany({ where: { projectId, id: { in: idsOf('flow') } }, select: { id: true } }),
    prisma.projectOverview.findMany({ where: { projectId, id: { in: idsOf('overview') } }, select: { id: true } }),
    prisma.sharedSpec.findMany({ where: { projectId, id: { in: idsOf('shared_spec') } }, select: { id: true } }),
  ]);
  const exists = {
    screen: new Set(screens.map((r) => r.id)),
    flow: new Set(flows.map((r) => r.id)),
    overview: new Set(overviews.map((r) => r.id)),
    shared_spec: new Set(shared.map((r) => r.id)),
  };
  const base = `/projects/${projectId}`;
  const memberHrefs: Record<string, string | null> = {};
  for (const m of detail.members) {
    const alive = exists[m.kind].has(m.targetId);
    memberHrefs[m.id] = !alive
      ? null
      : m.kind === 'screen' ? `${base}/screens/${m.targetId}/view`
      : m.kind === 'flow' ? `${base}/flows/${m.targetId}`
      : m.kind === 'overview' ? `${base}/flows`
      : `${base}/shared-specs`;
  }

  const created = detail.events.find((e) => e.action === 'created');
  const isBackfill = (created?.data as { backfill?: unknown } | null | undefined)?.backfill === true;
  return { ...detail, memberHrefs, displayReason: detail.reason.trim() ? detail.reason : `Reopened ${detail.code}`, isBackfill };
}
