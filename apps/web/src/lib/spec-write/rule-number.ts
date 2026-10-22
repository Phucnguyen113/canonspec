import type { PrismaTx } from '@/lib/prisma';

// Next BR number for a screen: max(ruleNumber over every node that still holds one) + 1.
// Nodes converted back to on-image items keep their number, so it is never reused.
// Must run inside a transaction that already called assertScreenEditable (Screen row lock),
// which serializes allocations per screen; the @@unique([screenId, ruleNumber]) index is
// only the safety net.
export async function nextRuleNumber(tx: PrismaTx, screenId: string): Promise<number> {
  const max = await tx.node.aggregate({ where: { screenId }, _max: { ruleNumber: true } });
  return (max._max.ruleNumber ?? 0) + 1;
}
