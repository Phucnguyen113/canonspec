// Read helpers for change requests (plan 2): the annotation MCP read tools attach to a held
// subject, and the full detail behind get_change_request (members with their diff since the
// baseline, acceptance criteria to review, events). No access check: callers authorize first.
import 'server-only';
import {
  acCode, changeRequestCode, diffAgentSpecInputs, itemCodeLabel,
  type AgentSpecContent, type ChangeRequestMemberKind, type ChangeRequestStatus,
} from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { buildAgentSpecInput, type PrismaClientOrTx } from '@/lib/agent-spec/build-input';
import { snapshotContentOf } from '@/lib/agent-spec/snapshots';
import { getChangeRequestCore, type ChangeRequestDTO } from './core';
import { resolveOpenChangeRequestIds, type MemberTarget } from './members';

export type ChangeRequestAnnotation = { code: string; status: ChangeRequestStatus; title: string };

export async function changeRequestAnnotations(
  client: PrismaClientOrTx,
  kind: ChangeRequestMemberKind,
  targetIds: string[],
): Promise<Map<string, ChangeRequestAnnotation>> {
  const out = new Map<string, ChangeRequestAnnotation>();
  if (targetIds.length === 0) return out;
  const held = await resolveOpenChangeRequestIds(client as never, kind, targetIds);
  const crIds = [...new Set([...held.values()].filter((v): v is string => !!v))];
  if (crIds.length === 0) return out;
  const crs = await client.changeRequest.findMany({
    where: { id: { in: crIds } },
    select: { id: true, number: true, status: true, title: true },
  });
  const byId = new Map(crs.map((c) => [c.id, c]));
  for (const [targetId, crId] of held) {
    const cr = crId ? byId.get(crId) : undefined;
    if (cr) out.set(targetId, { code: changeRequestCode(cr.number), status: cr.status as ChangeRequestStatus, title: cr.title });
  }
  return out;
}

export async function changeRequestAnnotation(client: PrismaClientOrTx, target: MemberTarget): Promise<ChangeRequestAnnotation | undefined> {
  return (await changeRequestAnnotations(client, target.kind, [target.targetId])).get(target.targetId);
}

export type ChangeRequestMemberDetail = {
  id: string; kind: ChangeRequestMemberKind; targetId: string; targetCode: string; targetName: string;
  isNew: boolean; pending: boolean; status: string | null; changed: boolean;
  baseline: 'snapshot' | 'inline' | 'none';
  screenDiff?: { added: string[]; removed: string[]; changed: string[] };
};
export type ChangeRequestDetail = ChangeRequestDTO & {
  createdAt: string; createdVia: string;
  members: ChangeRequestMemberDetail[];
  acToReview: { screenCode: string; acCode: string; targetItemCodes: string[]; revisedInCr: boolean }[];
  events: { action: string; note: string | null; actorName: string | null; via: string; createdAt: string; data: unknown }[];
};

type Baseline = { kind?: string; contentKey?: string; snapshotId?: string; content?: unknown } | null;

async function baselineContent(baseline: Baseline): Promise<AgentSpecContent | null> {
  if (!baseline) return null;
  if (baseline.kind === 'screen' && baseline.snapshotId) {
    const snap = await prisma.screenSnapshot.findUnique({ where: { id: baseline.snapshotId } });
    return snap ? (snap.data as unknown as AgentSpecContent) : null;
  }
  return baseline.content ? (baseline.content as AgentSpecContent) : null;
}

async function screenDiffFor(screenId: string, before: AgentSpecContent) {
  const current = await buildAgentSpecInput(screenId);
  if (!current) return undefined;
  const after = snapshotContentOf(current);
  const diff = diffAgentSpecInputs(before, after, current.project.primaryLanguage);
  const code = (items: AgentSpecContent['items'], id: string, badge: number) => {
    const it = items.find((i) => i.id === id);
    return itemCodeLabel({ specScope: it?.specScope ?? 'node', badge: it?.badge ?? badge, ruleNumber: it?.ruleNumber });
  };
  return {
    added: diff.items.addedIds.map((id) => code(after.items, id, 0)),
    removed: diff.items.removed.map((r) => code(before.items, r.id, r.badge)),
    changed: diff.items.changed.map((c) => code(after.items, c.id, c.badge)),
  };
}

export async function changeRequestDetail(crId: string): Promise<ChangeRequestDetail | null> {
  const cr = await prisma.changeRequest.findUnique({
    where: { id: crId },
    include: { members: true, events: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
  });
  if (!cr) return null;
  const dtoRes = await getChangeRequestCore(crId);
  if (!dtoRes.success) return null;
  const dto = dtoRes.data;
  const rowById = new Map(cr.members.map((m) => [m.id, m]));

  const members: ChangeRequestMemberDetail[] = [];
  for (const m of dto.members) {
    const baseline = (rowById.get(m.id)?.baseline ?? null) as Baseline;
    const detail: ChangeRequestMemberDetail = {
      ...m,
      baseline: !baseline ? 'none' : baseline.kind === 'screen' ? 'snapshot' : 'inline',
    };
    if (m.kind === 'screen' && baseline) {
      const before = await baselineContent(baseline);
      if (before) {
        const diff = await screenDiffFor(m.targetId, before);
        if (diff) detail.screenDiff = diff;
      }
    }
    members.push(detail);
  }

  // Acceptance criteria on member screens aimed at an item revised in this CR.
  const screens = await prisma.screen.findMany({
    where: { id: { in: dto.members.filter((m) => m.kind === 'screen').map((m) => m.targetId) } },
    select: { id: true, screenId: true },
  });
  const acs = screens.length === 0 ? [] : await prisma.acceptanceCriterion.findMany({
    where: {
      screenId: { in: screens.map((s) => s.id) },
      targets: { some: { node: { revisions: { some: { changeRequestId: crId } } } } },
    },
    orderBy: [{ screenId: 'asc' }, { number: 'asc' }],
    include: {
      targets: {
        include: {
          node: {
            select: {
              badgeNumber: true, specScope: true, ruleNumber: true,
              revisions: { where: { changeRequestId: crId }, select: { id: true }, take: 1 },
            },
          },
        },
      },
      revisions: { where: { changeRequestId: crId }, select: { id: true }, take: 1 },
    },
  });
  const screenCode = new Map(screens.map((s) => [s.id, s.screenId]));
  const acToReview = acs.map((ac) => ({
    screenCode: screenCode.get(ac.screenId) ?? '',
    acCode: acCode(ac.number),
    targetItemCodes: ac.targets
      .filter((t) => t.node.revisions.length > 0)
      .map((t) => itemCodeLabel({ specScope: t.node.specScope, badge: t.node.badgeNumber, ruleNumber: t.node.ruleNumber })),
    revisedInCr: ac.revisions.length > 0,
  }));

  const actorIds = [...new Set(cr.events.map((e) => e.actorId))];
  const users = await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } });
  const names = new Map(users.map((u) => [u.id, u.name]));

  return {
    ...dto,
    createdAt: cr.createdAt.toISOString(),
    createdVia: cr.createdVia,
    members,
    acToReview,
    events: cr.events.map((e) => ({
      action: e.action, note: e.note, actorName: names.get(e.actorId) ?? null, via: e.via, createdAt: e.createdAt.toISOString(), data: e.data,
    })),
  };
}
