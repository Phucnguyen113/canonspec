// Which designs of a screen changed since its latest approval (spec §2 "Design đã đổi từ lần
// duyệt", §4 banner, readiness, MCP). The approval's set is the revisions it pinned
// (pinnedEventId = its ReviewEvent): a design still there whose newest revision differs from its pinned
// one in content (image, size, pool; not by id, so restoring the approved version clears it) is 'changed'; a pinned revision whose design was deleted is 'removed'; a design with no
// revision in the set is 'added' when it was created after the approval, else 'unrecorded' (it
// existed then, but its approved version was not recorded: approved before design history, or
// its image was unreadable at approval). mapChangesToItems names the spec items a revision diff
// touches.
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
import { prisma, type PrismaClientExtended, type PrismaTx } from '@/lib/prisma';
import { sameContent } from './record';

type Client = PrismaTx | PrismaClientExtended;

export type DesignChangeStatus = 'changed' | 'removed' | 'added' | 'unrecorded';

export interface DesignChangeSinceApproval {
  status: DesignChangeStatus;
  /** Null for a removed design. */
  designId: string | null;
  label: string;
  /** The revision the approval pinned (changed, removed). */
  pinned?: { revisionId: string; number: number };
  /** The design's newest revision (changed, added, unrecorded); null for a design with no revision yet. */
  current?: { revisionId: string | null; number: number | null };
  /** changed, with diffs: element changes from the pinned revision to the current one. */
  counts?: Record<DesignChangeKind, number>;
  uncomparable?: { from: number; to: number };
}

/** The statuses that mean the design differs from what was approved ('unrecorded' is unknown). */
export const CHANGED_SINCE_APPROVAL: readonly DesignChangeStatus[] = ['changed', 'removed', 'added'];

const HTML_NODE_PREFIX = 'html:node:';

const revisionSelect = { id: true, number: true } as const;
const contentSelect = { width: true, height: true, imageHash: true, pool: true } as const;

// Both pools are stored already sorted (poolOf), so they compare as they are.
const contentOf = (r: { width: number; height: number; imageHash: string; pool: unknown }) => ({
  width: r.width,
  height: r.height,
  imageHash: r.imageHash,
  pool: r.pool as RevisionPoolElement[],
});

/** Null when the screen was never approved. `withDiffs: false` skips the element diff of changed
 * designs (no `counts` / `uncomparable`) for callers that only need the statuses. */
export async function designChangesSinceApproval(
  screenId: string,
  client: Client = prisma,
  options: { withDiffs?: boolean } = {},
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
    select: { ...revisionSelect, ...contentSelect, designId: true, label: true },
  });
  const pinnedByDesign = new Map(pinnedSet.flatMap((r) => (r.designId ? [[r.designId, r] as const] : [])));
  const designs = await client.design.findMany({
    where: { screenId },
    orderBy: [{ order: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, label: true, createdAt: true, revisions: { orderBy: { number: 'desc' }, take: 1, select: { ...revisionSelect, ...contentSelect } } },
  });

  const changes: DesignChangeSinceApproval[] = [];
  for (const design of designs) {
    const pinned = pinnedByDesign.get(design.id);
    const newest = design.revisions[0] ?? null;
    if (!pinned) {
      changes.push({
        status: design.createdAt <= approval.createdAt ? 'unrecorded' : 'added',
        designId: design.id,
        label: design.label,
        current: { revisionId: newest?.id ?? null, number: newest?.number ?? null },
      });
      continue;
    }
    // The pinned revision is the design's, so the design has a newest revision.
    // Content, not ids: restoring the approved version makes a new revision with the approved content.
    if (!newest || newest.id === pinned.id || sameContent(contentOf(newest), contentOf(pinned))) continue;
    changes.push({
      status: 'changed',
      designId: design.id,
      label: design.label,
      pinned: { revisionId: pinned.id, number: pinned.number },
      current: { revisionId: newest.id, number: newest.number },
    });
  }
  for (const removed of pinnedSet) {
    if (removed.designId !== null) continue;
    changes.push({ status: 'removed', designId: null, label: removed.label, pinned: { revisionId: removed.id, number: removed.number } });
  }
  if (options.withDiffs !== false) await attachDiffs(client, changes);
  return { approvedAt: approval.createdAt, changes };
}

/** Number of designs that differ from the screen's latest approval (changed, removed, added);
 * 0 when it was never approved. Runs no diff. */
export async function countDesignChangesSinceApproval(screenId: string, client: Client = prisma): Promise<number> {
  const result = await designChangesSinceApproval(screenId, client, { withDiffs: false });
  return result?.changes.filter((c) => CHANGED_SINCE_APPROVAL.includes(c.status)).length ?? 0;
}

/** Fills counts / uncomparable of the changed designs, reading only their two revisions' pools. */
async function attachDiffs(client: Client, changes: DesignChangeSinceApproval[]): Promise<void> {
  const changed = changes.filter((c) => c.status === 'changed');
  if (changed.length === 0) return;
  const ids = changed.flatMap((c) => [c.pinned!.revisionId, c.current!.revisionId!]);
  const sides = new Map(
    (await client.designRevision.findMany({ where: { id: { in: ids } }, select: { id: true, width: true, height: true, pool: true } })).map((r) => [
      r.id,
      { width: r.width, height: r.height, pool: r.pool as unknown as RevisionPoolElement[] },
    ]),
  );
  for (const change of changed) {
    const diff = diffDesignRevisions(sides.get(change.pinned!.revisionId)!, sides.get(change.current!.revisionId!)!);
    change.counts = diff.counts;
    change.uncomparable = diff.uncomparable;
  }
}

/** Attaches the spec item each change belongs to: `html:node:<id>` is item `<id>` when it is on
 * this screen; any other id is the item anchored on this design with that figmaNodeId.
 * `itemName` is in `locale`, else any locale with text. */
export async function mapChangesToItems(
  screenId: string,
  designId: string,
  diff: DesignRevisionDiff,
  locale: 'vi' | 'en' | 'ja',
  client: Client = prisma,
): Promise<(DesignChange & { nodeId?: string; itemName?: string })[]> {
  const htmlIds = new Set<string>();
  const figmaIds = new Set<string>();
  for (const { figmaNodeId } of diff.changes) {
    if (figmaNodeId.startsWith(HTML_NODE_PREFIX)) htmlIds.add(figmaNodeId.slice(HTML_NODE_PREFIX.length));
    else figmaIds.add(figmaNodeId);
  }
  const select = { id: true, figmaNodeId: true, itemName: true } as const;
  // Sequential: a transaction client runs one query at a time.
  const byId = htmlIds.size > 0 ? await client.node.findMany({ where: { screenId, id: { in: [...htmlIds] } }, select }) : [];
  const byFigmaId = figmaIds.size > 0 ? await client.node.findMany({ where: { screenId, designId, figmaNodeId: { in: [...figmaIds] } }, select }) : [];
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
