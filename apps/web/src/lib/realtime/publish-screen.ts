// Web-side wrapper around publishScreenEvent for write paths that know a screen id but not its
// project id. Always called inside the write's own transaction (`tx`), after the writes succeed.
import type { PrismaTx } from '@/lib/prisma';
import { publishScreenEvent } from './publish';
import type { EventKind } from './protocol';

export async function publishScreenChange(
  tx: PrismaTx,
  screenId: string,
  kind: EventKind,
  actor: { userId: string; via: 'ui' | 'agent' },
  nodeIds?: string[],
): Promise<void> {
  const { projectId } = await tx.screen.findUniqueOrThrow({ where: { id: screenId }, select: { projectId: true } });
  await publishScreenEvent(tx, { projectId, screenId, kind, ...(nodeIds ? { nodeIds } : {}), actor });
}
