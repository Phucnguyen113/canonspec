// Canonical snapshots of a screen's agent-spec content, keyed by (screenId, contentFingerprint)
// (2026-11-13-mcp-lookup-partial-diff): lets diff_screen_spec compare "the version the agent
// saw" against the current one. Unpinned rows are pruned to the newest SNAPSHOT_KEEP per
// screen; pinned rows (captured at approve) are never pruned.
import 'server-only';
import { canonicalizeAgentSpecInput, type AgentSpecContent, type AgentSpecInput } from '@screen-spec/shared';
import type { PrismaClientOrTx } from './build-input';

export const SNAPSHOT_KEEP = 30;

/** Canonicalized input without the volatile `generatedAt` / `contentFingerprint` fields. */
export function snapshotContentOf(input: AgentSpecInput): AgentSpecContent {
  const { generatedAt: _generatedAt, contentFingerprint: _contentFingerprint, ...content } = canonicalizeAgentSpecInput(input);
  return content;
}

export async function recordScreenSnapshot(
  client: PrismaClientOrTx,
  input: AgentSpecInput,
  opts: { pinned?: boolean } = {},
): Promise<void> {
  const screenId = input.screen.id;
  const fingerprint = input.contentFingerprint;
  const data = snapshotContentOf(input) as object;

  // An approved screen is write-locked, so its current content IS the approved version: pin it
  // even when the caller did not ask (lazy backfill for screens approved before snapshots existed).
  if (opts.pinned || input.screen.status === 'approved') {
    // Re-pinning bumps createdAt so latestPinned returns the most recent approval.
    await client.screenSnapshot.upsert({
      where: { screenId_fingerprint: { screenId, fingerprint } },
      create: { screenId, fingerprint, data, pinned: true },
      update: { pinned: true, createdAt: new Date() },
    });
    return;
  }

  const { count } = await client.screenSnapshot.createMany({
    data: [{ screenId, fingerprint, data, pinned: false }],
    skipDuplicates: true,
  });
  if (count === 1) {
    await client.$executeRaw`
      DELETE FROM "ScreenSnapshot" WHERE "screenId" = ${screenId} AND pinned = false AND id NOT IN (
        SELECT id FROM "ScreenSnapshot" WHERE "screenId" = ${screenId} AND pinned = false
        ORDER BY "createdAt" DESC, id DESC LIMIT ${SNAPSHOT_KEEP})`;
  }
}

export interface StoredSnapshot {
  fingerprint: string;
  createdAt: Date;
  pinned: boolean;
  data: AgentSpecContent;
}

export async function findScreenSnapshot(
  client: PrismaClientOrTx,
  screenId: string,
  by: { fingerprint: string } | { latestPinned: true },
): Promise<StoredSnapshot | null> {
  const row =
    'fingerprint' in by
      ? await client.screenSnapshot.findUnique({ where: { screenId_fingerprint: { screenId, fingerprint: by.fingerprint } } })
      : await client.screenSnapshot.findFirst({
          where: { screenId, pinned: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
  if (!row) return null;
  return { fingerprint: row.fingerprint, createdAt: row.createdAt, pinned: row.pinned, data: row.data as unknown as AgentSpecContent };
}
