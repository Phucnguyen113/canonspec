// How many items anchored on the designs a replace / restore touches still wait for a person
// after it: anchorStatus suggested or stale (rule B never confirms an anchor on its own). The
// panel says "nothing needs review" only when this is 0. After an apply it reads the database;
// for a dry run it predicts each node's status from the plan.
import 'server-only';
import { prisma, type PrismaClientExtended, type PrismaTx } from '@/lib/prisma';
import type { ReplaceHtmlDesignsResult } from './replace';

const PENDING = ['suggested', 'stale'] as const;
const isPending = (status: string) => (PENDING as readonly string[]).includes(status);

export async function pendingReviewCount(
  result: Pick<ReplaceHtmlDesignsResult, 'designs' | 'reconcile' | 'anchoring'>,
  dryRun: boolean,
  client: PrismaTx | PrismaClientExtended = prisma,
): Promise<number> {
  if (!dryRun) {
    return client.node.count({ where: { designId: { in: result.designs.map((d) => d.id) }, anchorStatus: { in: [...PENDING] } } });
  }
  const nodes = await client.node.findMany({
    where: { designId: { in: result.reconcile.map((r) => r.designId) } },
    select: { id: true, anchorStatus: true },
  });
  const after = new Map(nodes.map((n) => [n.id, n.anchorStatus]));
  for (const r of result.reconcile) {
    for (const d of r.demoted) after.set(d.nodeId, 'suggested');
    for (const id of r.stale) after.set(id, 'stale');
    for (const id of r.rematched) after.set(id, 'suggested');
    for (const u of r.upgraded) after.set(u.nodeId, u.anchorStatus);
  }
  for (const { nodeId } of result.anchoring.anchored) after.set(nodeId, 'suggested');
  return [...after.values()].filter(isPending).length;
}
