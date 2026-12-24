// Storing the source pieces one import sends (design 2026-12-22-spec-rewrite §5.1-5.3): one
// `SourceSync` per CLI run, the latest state of every piece, and a revision for each sync that
// added, changed, removed or restored one. Runs inside the caller's transaction.
import 'server-only';
import type { PrismaTx } from '@/lib/prisma';
import { sourcePieceHash } from '@/lib/source/hash';
import type { PieceInput, SyncInput } from '@/lib/spec-import/bundle-schema';

export type AppliedPieces = {
  /** The pieces sent, by key. */
  byKey: Map<string, { id: string; hash: string }>;
  added: string[];
  changed: string[];
  removed: string[];
  restored: string[];
  unchanged: number;
};

export async function upsertSync(tx: PrismaTx, projectId: string, sync: SyncInput): Promise<{ id: string; previousCommit: string | null }> {
  const { runId, ref, commit, dirty, repoUrl, folderPath } = sync;
  const { id } = await tx.sourceSync.upsert({
    where: { projectId_runId: { projectId, runId } },
    create: { projectId, runId, ref, commit, dirty, repoUrl, folderPath },
    update: {},
    select: { id: true },
  });
  return { id, previousCommit: await previousCommit(tx, projectId, id) };
}

/** The commit of the latest finished run other than this one. */
export async function previousCommit(tx: PrismaTx, projectId: string, syncId: string): Promise<string | null> {
  const previous = await tx.sourceSync.findFirst({
    where: { projectId, id: { not: syncId }, finishedAt: { not: null }, commit: { not: null } },
    orderBy: { createdAt: 'desc' },
    select: { commit: true },
  });
  return previous?.commit ?? null;
}

export async function applyPieces(
  tx: PrismaTx,
  args: {
    projectId: string;
    scope: string;
    screenDbId: string | null;
    syncId: string;
    pieces: PieceInput[];
    /** Which stored pieces count as gone when not sent: all of the scope, or those of the files read. */
    remove: { kind: 'scope' } | { kind: 'files'; files: string[] };
  },
): Promise<AppliedPieces> {
  const { projectId, scope, screenDbId, syncId, remove } = args;
  const result: AppliedPieces = { byKey: new Map(), added: [], changed: [], removed: [], restored: [], unchanged: 0 };
  const stored = await tx.sourcePiece.findMany({ where: { projectId, scope } });
  const byKey = new Map(stored.map((p) => [p.key, p]));
  const revisions: { pieceId: string; syncId: string; text?: string; hash?: string; lineStart?: number; lineEnd?: number; removed?: boolean }[] = [];
  const creates: (PieceInput & { hash: string })[] = [];

  for (const { key, kind, path, lineStart, lineEnd, text } of args.pieces) {
    const hash = sourcePieceHash(text);
    const row = byKey.get(key);
    if (!row) {
      creates.push({ key, kind, path, lineStart, lineEnd, text, hash });
      continue;
    }
    result.byKey.set(key, { id: row.id, hash });
    const restored = row.removedInSyncId !== null;
    const changed = row.hash !== hash;
    const moved = row.lineStart !== lineStart || row.lineEnd !== lineEnd || row.path !== path || row.kind !== kind || row.screenDbId !== screenDbId;
    if (restored) result.restored.push(key);
    else if (changed) result.changed.push(key);
    else result.unchanged++;
    if (!restored && !changed && !moved) continue;
    await tx.sourcePiece.update({
      where: { id: row.id },
      data: {
        kind,
        path,
        lineStart,
        lineEnd,
        screenDbId,
        ...(changed ? { text, hash } : {}),
        ...(restored || changed ? { lastChangedSyncId: syncId, removedInSyncId: null } : {}),
      },
    });
    if (restored || changed) revisions.push({ pieceId: row.id, syncId, text, hash, lineStart, lineEnd });
  }

  if (creates.length) {
    const created = await tx.sourcePiece.createManyAndReturn({
      data: creates.map((p) => ({ ...p, projectId, scope, screenDbId, firstSyncId: syncId, lastChangedSyncId: syncId })),
      select: { id: true, key: true },
    });
    const idOf = new Map(created.map((c) => [c.key, c.id]));
    for (const { key, text, hash, lineStart, lineEnd } of creates) {
      const id = idOf.get(key)!;
      result.byKey.set(key, { id, hash });
      result.added.push(key);
      revisions.push({ pieceId: id, syncId, text, hash, lineStart, lineEnd });
    }
  }

  const files = remove.kind === 'files' ? new Set(remove.files) : null;
  const gone = stored.filter((p) => p.removedInSyncId === null && !result.byKey.has(p.key) && (!files || files.has(p.path)));
  if (gone.length) {
    await tx.sourcePiece.updateMany({ where: { id: { in: gone.map((p) => p.id) } }, data: { removedInSyncId: syncId } });
    for (const p of gone) {
      result.removed.push(p.key);
      revisions.push({ pieceId: p.id, syncId, removed: true });
    }
  }

  if (revisions.length) await tx.sourcePieceRevision.createMany({ data: revisions });
  return result;
}
