'use server';

// Version history for a Node's spec content (Phase 6, 2026-08-13-audit-collaboration). Anyone
// with access to the project can view (read-only, like the review-gate timeline); restore needs
// the project editor role, same gate as saveSpecDetail (per-project tryAuthorize): restore
// literally IS a save.
import { authorize } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { toSpecRevisionDTO, type SpecRevisionDTO } from '@/lib/spec-revision-dto';
import { saveSpecDetail } from '@/lib/actions/spec-detail';
import { NODE_STATUSES, type NodeDTO, type NodeStatus, type SpecDetailDTO } from '@/lib/node-dto';
import { ITEM_TYPES, type ItemType, type SpecRevisionSnapshot } from '@screen-spec/shared';
import { withUsage } from '@/lib/usage/with-usage';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

export const listSpecRevisions = withUsage('listSpecRevisions', async (nodeId: string): Promise<ActionResult<SpecRevisionDTO[]>> => {
  try {
    await authorize({ nodeId });

    const revisions = await prisma.specRevision.findMany({
      where: { nodeId },
      orderBy: { createdAt: 'desc' },
      include: { actor: { select: { name: true, githubLogin: true } } },
    });
    return { success: true, data: revisions.map(toSpecRevisionDTO) };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to load revision history' };
  }
});

export interface RestoreSpecRevisionResult {
  node: NodeDTO;
  spec: SpecDetailDTO;
  // True when the revision's sectionId pointed at a Section that no longer belongs to this
  // screen (deleted, or moved) -- restore still succeeds, with sectionId degraded to null,
  // rather than hard-failing the one restore that's most likely to matter (an old revision
  // from before a section reorganization).
  sectionDegraded: boolean;
}

export const restoreSpecRevision = withUsage('restoreSpecRevision', async (nodeId: string, revisionId: string): Promise<ActionResult<RestoreSpecRevisionResult>> => {
  try {
    await authorize({ nodeId }, ['editor']);

    const revision = await prisma.specRevision.findUnique({ where: { id: revisionId } });
    if (!revision || revision.nodeId !== nodeId) {
      return { success: false, error: 'Revision not found for this item.' };
    }
    const snapshot = revision.data as unknown as SpecRevisionSnapshot;
    if (!ITEM_TYPES.includes(snapshot.itemType as ItemType) || !NODE_STATUSES.includes(snapshot.status as NodeStatus)) {
      // Not expected in practice (both enums have only ever grown), but a snapshot claiming a
      // value outside today's vocabulary shouldn't silently pass through saveSpecDetail's own
      // validation as something else.
      return { success: false, error: 'This revision is no longer valid to restore.' };
    }

    let sectionId = snapshot.sectionId;
    let sectionDegraded = false;
    if (sectionId) {
      const [section, node] = await Promise.all([
        prisma.section.findUnique({ where: { id: sectionId } }),
        prisma.node.findUnique({ where: { id: nodeId }, select: { screenId: true } }),
      ]);
      if (!section || !node || section.screenId !== node.screenId) {
        sectionId = null;
        sectionDegraded = true;
      }
    }

    const result = await saveSpecDetail(
      nodeId,
      {
        itemName: snapshot.itemName,
        itemType: snapshot.itemType as ItemType,
        sectionId,
        status: snapshot.status as NodeStatus,
        spec: {
          required: snapshot.spec.required,
          min: snapshot.spec.min ?? undefined,
          max: snapshot.spec.max ?? undefined,
          default: snapshot.spec.default ?? undefined,
          formatPlaceholder: snapshot.spec.formatPlaceholder ?? undefined,
          logic: snapshot.spec.logic,
        },
      },
      // Restoring an old revision means "this node goes back to its own content" -- a direct
      // conflict with "this node's content follows a shared spec" (2026-08-29-shared-spec-
      // reuse, phase 3). Unlinking here, atomically with the write (not as a separate earlier
      // step), is required -- see saveSpecDetailCore's unlinkSharedSpec doc comment for why a
      // separate pre-step would be check-then-act.
      { unlinkSharedSpec: true },
    );
    if (!result.success) return result;
    return { success: true, data: { ...result.data, sectionDegraded } };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to restore revision' };
  }
});
