// Anchors the spec items an HTML upload names with data-spec-id (suggested, to be confirmed by a
// person). The plan is shared and pure (planAutoAnchor); this applies it inside the upload's
// transaction. The caller announces the change (one nodes.bulk event) if anything anchored.
import 'server-only';
import { planAutoAnchor, type AutoAnchorSkipReason } from '@screen-spec/shared';
import type { PrismaTx } from '@/lib/prisma';
import { applyAnchorInTx } from '@/lib/spec-write/spec-items-core';

export interface AutoAnchorResult {
  anchored: { nodeId: string; designId: string }[];
  skipped: { nodeId: string; reason: AutoAnchorSkipReason }[];
}

export async function autoAnchorInTx(
  tx: PrismaTx,
  screenId: string,
  designs: { designId: string; snapshotId: string; candidateIds: string[] }[],
  requestedIds: string[],
  skipNodeIds?: string[],
): Promise<AutoAnchorResult> {
  if (requestedIds.length === 0) return { anchored: [], skipped: [] };
  const nodes = await tx.node.findMany({ where: { screenId }, select: { id: true, specScope: true, designId: true } });
  const plan = planAutoAnchor({ nodes, designs, requestedIds, skipNodeIds });
  const snapshotOf = new Map(designs.map((d) => [d.designId, d.snapshotId]));
  for (const a of plan.anchor) {
    await applyAnchorInTx(tx, {
      nodeId: a.nodeId,
      designId: a.designId,
      snapshotId: snapshotOf.get(a.designId)!,
      figmaNodeId: a.figmaNodeId,
      anchorStatus: 'suggested',
    });
  }
  return { anchored: plan.anchor.map((a) => ({ nodeId: a.nodeId, designId: a.designId })), skipped: plan.skipped };
}
