// Which designs of a screen changed since its latest approval (spec §2 "Design đã đổi từ lần
// duyệt", §4 banner, readiness, MCP). The approval's set is the revisions it pinned
// (pinnedEventId = its ReviewEvent): a design still there whose newest revision is not its pinned
// one is 'changed'; a pinned revision whose design was deleted is 'removed'; a design with no
// revision in the set is 'added'. mapChangesToItems names the spec items a revision diff touches.
import 'server-only';
import {
  diffDesignRevisions,
  locTextOrAny,
  type DesignChange,
  type DesignChangeKind,
  type DesignRevisionDiff,
  type LocMap,
  type RevisionPoolElement,
} from '@screen-spec/shared';
import type { PrismaClientOrTx } from '@/lib/agent-spec/build-input';
import { prisma } from '@/lib/prisma';

export interface DesignChangeSinceApproval {
  status: 'changed' | 'removed' | 'added';
  /** Null for a removed design. */
  designId: string | null;
  label: string;
  /** The revision the approval pinned (changed, removed). */
  pinned?: { revisionId: string; number: number };
  /** The design's newest revision (changed, added); null for a design with no revision yet. */
  current?: { revisionId: string | null; number: number | null };
  /** changed: element changes from the pinned revision to the current one. */
  counts?: Record<DesignChangeKind, number>;
  uncomparable?: { from: number; to: number };
}

const HTML_NODE_PREFIX = 'html:node:';

const sideSelect = { id: true, number: true, width: true, height: true, pool: true } as const;

/** Null when the screen was never approved. */
export async function designChangesSinceApproval(
  screenId: string,
  client: PrismaClientOrTx = prisma,
): Promise<{ approvedAt: Date; changes: DesignChangeSinceApproval[] } | null> {
  const approval = await client.reviewEvent.findFirst({
    where: { screenId, action: 'approve' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, createdAt: true },
  });
  if (!approval) return null;

  const pinnedSet = await client.designRevision.findMany({
    where: { screenId, pinnedEventId: approval.id },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { ...sideSelect, designId: true, label: true },
  });
  const pinnedByDesign = new Map(pinnedSet.flatMap((r) => (r.designId ? [[r.designId, r] as const] : [])));
  const designs = await client.design.findMany({
    where: { screenId },
    orderBy: [{ order: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, label: true, revisions: { orderBy: { number: 'desc' }, take: 1, select: sideSelect } },
  });

  const changes: DesignChangeSinceApproval[] = [];
  for (const design of designs) {
    const pinned = pinnedByDesign.get(design.id);
    const newest = design.revisions[0] ?? null;
    if (!pinned) {
      changes.push({ status: 'added', designId: design.id, label: design.label, current: { revisionId: newest?.id ?? null, number: newest?.number ?? null } });
      continue;
    }
    // The pinned revision is the design's, so the design has a newest revision.
    if (!newest || newest.id === pinned.id) continue;
    const diff = diffDesignRevisions(sideOf(pinned), sideOf(newest));
    changes.push({
      status: 'changed',
      designId: design.id,
      label: design.label,
      pinned: { revisionId: pinned.id, number: pinned.number },
      current: { revisionId: newest.id, number: newest.number },
      counts: diff.counts,
      uncomparable: diff.uncomparable,
    });
  }
  for (const removed of pinnedSet) {
    if (removed.designId !== null) continue;
    changes.push({ status: 'removed', designId: null, label: removed.label, pinned: { revisionId: removed.id, number: removed.number } });
  }
  return { approvedAt: approval.createdAt, changes };
}

/** Attaches the spec item each change belongs to: `html:node:<id>` is item `<id>` when it is on
 * this screen; any other id is the item anchored on this design with that figmaNodeId.
 * `itemName` is in `locale`, else any locale with text. */
export async function mapChangesToItems(
  screenId: string,
  designId: string,
  diff: DesignRevisionDiff,
  locale: 'vi' | 'en' | 'ja',
): Promise<(DesignChange & { nodeId?: string; itemName?: string })[]> {
  const htmlIds = new Set<string>();
  const figmaIds = new Set<string>();
  for (const { figmaNodeId } of diff.changes) {
    if (figmaNodeId.startsWith(HTML_NODE_PREFIX)) htmlIds.add(figmaNodeId.slice(HTML_NODE_PREFIX.length));
    else figmaIds.add(figmaNodeId);
  }
  const select = { id: true, figmaNodeId: true, itemName: true } as const;
  const [byId, byFigmaId] = await Promise.all([
    htmlIds.size > 0 ? prisma.node.findMany({ where: { screenId, id: { in: [...htmlIds] } }, select }) : [],
    figmaIds.size > 0 ? prisma.node.findMany({ where: { screenId, designId, figmaNodeId: { in: [...figmaIds] } }, select }) : [],
  ]);
  const items = new Map<string, { id: string; itemName: unknown }>([
    ...byId.map((n) => [`${HTML_NODE_PREFIX}${n.id}`, n] as const),
    ...byFigmaId.map((n) => [n.figmaNodeId!, n] as const),
  ]);
  return diff.changes.map((change) => {
    const item = items.get(change.figmaNodeId);
    if (!item) return change;
    const itemName = locTextOrAny(item.itemName as LocMap, locale);
    return { ...change, nodeId: item.id, ...(itemName ? { itemName } : {}) };
  });
}

function sideOf(revision: { width: number; height: number; pool: unknown }) {
  return { width: revision.width, height: revision.height, pool: revision.pool as RevisionPoolElement[] };
}
