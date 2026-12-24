// Read helpers for change requests (plan 2): the annotation MCP read tools attach to a held
// subject, and the full detail behind get_change_request (members with their diff since the
// baseline, acceptance criteria to review, events). No access check: callers authorize first.
import 'server-only';
import {
  acCodeLabel, changeRequestCode, diffAgentSpecInputs, itemCodeLabel, OPEN_CHANGE_REQUEST_STATUSES,
  type AgentSpecContent, type ChangeRequestMemberKind, type ChangeRequestStatus,
} from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { buildAgentSpecInput, type PrismaClientOrTx } from '@/lib/agent-spec/build-input';
import { snapshotContentOf } from '@/lib/agent-spec/snapshots';
import { getChangeRequestCore, type ChangeRequestDTO } from './core';
import type { MemberTarget } from './members';

/** `planned`: the CR is still proposed, or this member waits for its scope expansion -- nothing
 * was reopened, the current content is still the approved one. Present only when true. */
export type ChangeRequestAnnotation = { code: string; status: ChangeRequestStatus; title: string; planned?: true };

export async function changeRequestAnnotations(
  client: PrismaClientOrTx,
  kind: ChangeRequestMemberKind,
  targetIds: string[],
): Promise<Map<string, ChangeRequestAnnotation>> {
  const out = new Map<string, ChangeRequestAnnotation>();
  if (targetIds.length === 0) return out;
  // The held rows: openLockKey is set while the CR is open (as resolveOpenChangeRequestIds reads it).
  const rows = await client.changeRequestMember.findMany({
    where: { kind, targetId: { in: targetIds }, openLockKey: { not: null }, changeRequest: { status: { in: [...OPEN_CHANGE_REQUEST_STATUSES] } } },
    select: { targetId: true, pending: true, changeRequest: { select: { number: true, status: true, title: true } } },
  });
  for (const { targetId, pending, changeRequest: cr } of rows) {
    const status = cr.status as ChangeRequestStatus;
    out.set(targetId, {
      code: changeRequestCode(cr.number),
      status,
      title: cr.title,
      ...(status === 'proposed' || pending ? { planned: true as const } : {}),
    });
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
  /** `targetItemCodes`: the AC's targets revised in the CR, then those removed in it.
   * `targetRemoved`: a target the AC had before the CR was deleted in it (present only when true). */
  acToReview: { screenCode: string; acCode: string; targetItemCodes: string[]; revisedInCr: boolean; targetRemoved?: true }[];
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

const EMPTY_SCREEN_DIFF = { added: [], removed: [], changed: [] };

/** Baseline -> the screen's current content (open CR), or -> the last version stamped with the CR
 * (closed CR: later CRs must not change its summary). A version's `data` is snapshot content. */
async function screenDiffFor(screenId: string, before: AgentSpecContent, closedCrId: string | null) {
  let after: AgentSpecContent;
  let primaryLanguage: string;
  if (closedCrId) {
    const version = await prisma.screenVersion.findFirst({
      where: { screenId, changeRequestId: closedCrId },
      orderBy: { number: 'desc' },
      select: { data: true },
    });
    if (!version) return EMPTY_SCREEN_DIFF;
    const screen = await prisma.screen.findUnique({ where: { id: screenId }, select: { project: { select: { primaryLanguage: true } } } });
    if (!screen) return undefined;
    after = version.data as unknown as AgentSpecContent;
    primaryLanguage = screen.project.primaryLanguage;
  } else {
    const current = await buildAgentSpecInput(screenId);
    if (!current) return undefined;
    after = snapshotContentOf(current);
    primaryLanguage = current.project.primaryLanguage;
  }
  const diff = diffAgentSpecInputs(before, after, primaryLanguage);
  const code = (items: AgentSpecContent['items'], id: string, badge: number) => {
    const it = items.find((i) => i.id === id);
    return itemCodeLabel({ specScope: it?.specScope ?? 'node', badge: it?.badge ?? badge, ruleNumber: it?.ruleNumber, externalKey: it?.externalKey });
  };
  return {
    added: diff.items.addedIds.map((id) => code(after.items, id, 0)),
    removed: diff.items.removed.map((r) => code(before.items, r.id, r.badge)),
    changed: diff.items.changed.map((c) => code(after.items, c.id, c.badge)),
  };
}

/** Baseline items whose node no longer exists (deleted since the member joined), id -> item code. */
async function deletedBaselineItems(before: AgentSpecContent): Promise<Map<string, string>> {
  const ids = before.items.map((i) => i.id);
  if (ids.length === 0) return new Map();
  const alive = new Set((await prisma.node.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((n) => n.id));
  return new Map(
    before.items
      .filter((i) => !alive.has(i.id))
      .map((i) => [i.id, itemCodeLabel({ specScope: i.specScope ?? 'node', badge: i.badge, ruleNumber: i.ruleNumber, externalKey: i.externalKey })]),
  );
}

type AcRevisionData = { targetIds?: unknown };

/** The AC's targets before the CR: those of its latest revision written before the CR's first
 * revision of it (its latest revision, when the CR never revised it). Null with no such revision. */
function targetsBeforeChangeRequest(crId: string, revisions: { changeRequestId: string | null; data: unknown }[]): string[] | null {
  const firstOwn = revisions.findIndex((r) => r.changeRequestId === crId);
  const before = (firstOwn === -1 ? revisions : revisions.slice(0, firstOwn)).at(-1);
  if (!before) return null;
  const ids = (before.data as AcRevisionData | null)?.targetIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : null;
}

/** Acceptance criteria on member screens a reviewer should re-check: those aimed at an item revised
 * in this CR, and those that were aimed at an item deleted in it (the target link cascaded away,
 * so the pre-CR targets come from the AC's revisions; an AC older than the CR with no revision to
 * go by counts when it has no target left on a screen that lost items). */
async function acceptanceCriteriaToReview(
  crId: string,
  crCreatedAt: Date,
  screenIds: string[],
  removedByScreen: Map<string, Map<string, string>>,
): Promise<ChangeRequestDetail['acToReview']> {
  if (screenIds.length === 0) return [];
  const screens = await prisma.screen.findMany({ where: { id: { in: screenIds } }, select: { id: true, screenId: true } });
  const screenCode = new Map(screens.map((s) => [s.id, s.screenId]));
  const lostItems = screens.filter((s) => removedByScreen.has(s.id)).map((s) => s.id);
  const acs = await prisma.acceptanceCriterion.findMany({
    where: {
      screenId: { in: screens.map((s) => s.id) },
      OR: [
        { targets: { some: { node: { revisions: { some: { changeRequestId: crId } } } } } },
        ...(lostItems.length > 0 ? [{ screenId: { in: lostItems } }] : []),
      ],
    },
    orderBy: [{ screenId: 'asc' }, { number: 'asc' }],
    include: {
      targets: {
        include: {
          node: {
            select: {
              badgeNumber: true, specScope: true, ruleNumber: true, externalKey: true,
              revisions: { where: { changeRequestId: crId }, select: { id: true }, take: 1 },
            },
          },
        },
      },
      revisions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { changeRequestId: true, data: true } },
    },
  });
  const out: ChangeRequestDetail['acToReview'] = [];
  for (const ac of acs) {
    const revisedTargets = ac.targets
      .filter((t) => t.node.revisions.length > 0)
      .map((t) => itemCodeLabel({ specScope: t.node.specScope, badge: t.node.badgeNumber, ruleNumber: t.node.ruleNumber, externalKey: t.node.externalKey }));
    const removed = removedByScreen.get(ac.screenId);
    let removedCodes: string[] = [];
    let targetRemoved = false;
    if (removed) {
      const before = targetsBeforeChangeRequest(crId, ac.revisions);
      if (before) {
        removedCodes = before.filter((id) => removed.has(id)).map((id) => removed.get(id)!);
        targetRemoved = removedCodes.length > 0;
      } else if (ac.createdAt < crCreatedAt) {
        // Nothing records its earlier targets: it lost every target while the screen lost items.
        targetRemoved = ac.targets.length === 0;
      }
    }
    if (revisedTargets.length === 0 && !targetRemoved) continue;
    out.push({
      screenCode: screenCode.get(ac.screenId) ?? '',
      acCode: acCodeLabel(ac),
      targetItemCodes: [...revisedTargets, ...removedCodes],
      revisedInCr: ac.revisions.some((r) => r.changeRequestId === crId),
      ...(targetRemoved ? { targetRemoved: true as const } : {}),
    });
  }
  return out;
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
  const closed = cr.status === 'approved' || cr.status === 'cancelled';
  const rowById = new Map(cr.members.map((m) => [m.id, m]));

  const members: ChangeRequestMemberDetail[] = [];
  /** Per member screen: the baseline's items whose node is gone (deleted in the CR), id -> code. */
  const removedByScreen = new Map<string, Map<string, string>>();
  for (const m of dto.members) {
    const baseline = (rowById.get(m.id)?.baseline ?? null) as Baseline;
    const detail: ChangeRequestMemberDetail = {
      ...m,
      baseline: !baseline ? 'none' : baseline.kind === 'screen' ? 'snapshot' : 'inline',
    };
    if (m.kind === 'screen' && baseline) {
      const before = await baselineContent(baseline);
      if (before) {
        const diff = await screenDiffFor(m.targetId, before, closed ? crId : null);
        if (diff) detail.screenDiff = diff;
        const removed = await deletedBaselineItems(before);
        if (removed.size > 0) removedByScreen.set(m.targetId, removed);
      }
    }
    members.push(detail);
  }

  const acToReview = await acceptanceCriteriaToReview(crId, cr.createdAt, dto.members.filter((m) => m.kind === 'screen').map((m) => m.targetId), removedByScreen);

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

/** Every CR the target was a member of (member rows survive close), newest number first. */
export async function changeRequestsForTarget(
  kind: ChangeRequestMemberKind,
  targetId: string,
): Promise<{ number: number; code: string; title: string; status: ChangeRequestStatus }[]> {
  const rows = await prisma.changeRequestMember.findMany({
    where: { kind, targetId },
    select: { changeRequest: { select: { number: true, title: true, status: true } } },
  });
  return rows
    .map((r) => r.changeRequest)
    .sort((a, b) => b.number - a.number)
    .map((cr) => ({ number: cr.number, code: changeRequestCode(cr.number), title: cr.title, status: cr.status as ChangeRequestStatus }));
}
