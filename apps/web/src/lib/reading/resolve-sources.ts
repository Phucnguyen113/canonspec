// The source pieces a reading write names, by key (design 2026-12-22-spec-rewrite §5.6). Runs inside
// the caller's transaction.
import 'server-only';
import type { PrismaTx } from '@/lib/prisma';
import { BusinessError } from '@/lib/spec-write/errors';

export type ResolvedPiece = { id: string; hash: string; scope: string };

/**
 * Pieces whose content the import always writes (a question's `Qn#state`, the screen's
 * `meta:version`): their links stay verbatim, a rewrite never names them.
 */
export const isAlwaysVerbatim = (p: { key: string; kind: string }) => p.kind === 'question-state' || /^Q\d+#state$/.test(p.key) || p.key === 'meta:version';

const short = (commit: string | null | undefined) => (commit ? commit.slice(0, 7) : null);

/**
 * Each key's piece: the screen's own first (`screenId` scope), then the project's (`''`); a piece
 * still in the file before a removed one. Refuses, naming the entry (`labelOf(key)`: the first
 * entry that names the key), an unknown key, a removed piece and an always-verbatim one. Keys are
 * checked in the order given.
 */
export async function resolveSources(
  tx: PrismaTx,
  projectId: string,
  screenId: string,
  keys: string[],
  labelOf: (key: string) => string = () => 'sources',
): Promise<Map<string, ResolvedPiece>> {
  const unique = [...new Set(keys)];
  const out = new Map<string, ResolvedPiece>();
  if (!unique.length) return out;
  const rows = await tx.sourcePiece.findMany({
    where: { projectId, scope: { in: [screenId, ''] }, key: { in: unique } },
    select: { id: true, key: true, kind: true, hash: true, scope: true, removedInSyncId: true, removedInSync: { select: { commit: true } } },
  });
  const rank = (r: (typeof rows)[number]) => (r.removedInSyncId ? 2 : 0) + (r.scope === screenId ? 0 : 1);
  for (const key of unique) {
    const piece = rows.filter((r) => r.key === key).sort((a, b) => rank(a) - rank(b))[0];
    if (!piece) throw new BusinessError(`${labelOf(key)}: unknown source piece "${key}"`);
    if (piece.removedInSyncId) {
      throw new BusinessError(`${labelOf(key)}: source piece "${key}" was removed in sync ${short(piece.removedInSync?.commit) ?? piece.removedInSyncId}`);
    }
    if (isAlwaysVerbatim(piece)) throw new BusinessError(`${labelOf(key)}: "${key}" always follows the file; do not name it`);
    out.set(key, { id: piece.id, hash: piece.hash, scope: piece.scope });
  }
  return out;
}
