// The links of an element the reading layer writes (design 2026-12-22-spec-rewrite §5.4): it owns
// the element from then on, so every import leaves it alone. Runs inside the caller's transaction.
import 'server-only';
import type { PrismaTx } from '@/lib/prisma';
import { linkColumn, type ElementRef } from '@/lib/source/links';

export type OwnedSource = { pieces: { id: string; hash: string }[] } | { added: string };
/**
 * An element whose stale `rewritten` links a write moved to the pieces' current text (`pieces`: their
 * keys): it is no longer stale, whether or not its text changed. A write result lists them so a
 * carried-forward element that was stale does not go current unseen.
 */
export type RefreshedStale = { kind: string; key: string; pieces: string[] };

/**
 * The pieces the call names become the element's `rewritten` links (at the given hashes), or it
 * gets one `added` link with the reason. Its `verbatim` links to pieces the call does not name
 * stay, refreshed to the piece's current hash: the element still shows them only as the file had
 * them, so they count as not rewritten yet (design §5.3: a partly covered element keeps its
 * pieces; an import never relinks an owned element). Its other `rewritten` links and every
 * `added` one (also a part-1 `KEPT_BEFORE_TRACKING` one) go. A link that already is what is wanted
 * keeps its row. Returns the keys of the pieces whose stale `rewritten` link it moved to the
 * current hash (`RefreshedStale`).
 */
export async function writeOwnedLinks(
  tx: PrismaTx,
  args: { projectId: string; syncId: string; el: ElementRef; src: OwnedSource },
): Promise<string[]> {
  const { projectId, syncId, el, src } = args;
  const column = linkColumn(el.kind);
  const have = await tx.sourceLink.findMany({
    where: { [column]: el.id },
    select: { id: true, pieceId: true, mode: true, hashAtWrite: true, note: true, piece: { select: { key: true, kind: true, hash: true } } },
  });
  const kept = new Set<string>();

  const named = new Set('pieces' in src ? src.pieces.map((p) => p.id) : []);
  for (const l of have) {
    if (l.mode !== 'verbatim' || !l.piece || named.has(l.pieceId!)) continue;
    kept.add(l.id);
    if (l.hashAtWrite !== l.piece.hash) await tx.sourceLink.update({ where: { id: l.id }, data: { hashAtWrite: l.piece.hash, syncId } });
  }

  const refreshed: string[] = [];
  if ('pieces' in src) {
    const creates: { pieceId: string; hashAtWrite: string }[] = [];
    for (const p of src.pieces) {
      const l = have.find((x) => x.pieceId === p.id);
      if (!l) {
        creates.push({ pieceId: p.id, hashAtWrite: p.hash });
        continue;
      }
      kept.add(l.id);
      if (l.mode === 'rewritten' && l.piece && l.hashAtWrite !== l.piece.hash) refreshed.push(l.piece.key);
      if (l.mode !== 'rewritten' || l.hashAtWrite !== p.hash || l.note !== null) {
        await tx.sourceLink.update({ where: { id: l.id }, data: { mode: 'rewritten', hashAtWrite: p.hash, note: null, syncId } });
      }
    }
    if (creates.length) await tx.sourceLink.createMany({ data: creates.map((c) => ({ projectId, ...c, mode: 'rewritten', syncId, [column]: el.id })) });
  } else {
    const same = have.find((x) => x.mode === 'added' && x.note === src.added);
    if (same) kept.add(same.id);
    else await tx.sourceLink.create({ data: { projectId, pieceId: null, mode: 'added', hashAtWrite: null, note: src.added, syncId, [column]: el.id } });
  }

  // A `dropped` link names no element, so none is in `have`.
  const gone = have.filter((l) => !kept.has(l.id)).map((l) => l.id);
  if (gone.length) await tx.sourceLink.deleteMany({ where: { id: { in: gone } } });
  return refreshed;
}

/**
 * The opposite, for an element the reading layer gives back to the file without deleting it (the
 * screen's fields under `replace: true`): its `rewritten` links become `verbatim` at the piece's
 * current hash and its `added` links go. The caller resets the row's import hash.
 */
export async function releaseOwnedLinks(tx: PrismaTx, args: { syncId: string; el: ElementRef }): Promise<void> {
  const column = linkColumn(args.el.kind);
  const have = await tx.sourceLink.findMany({
    where: { [column]: args.el.id, mode: { in: ['rewritten', 'added'] } },
    select: { id: true, mode: true, piece: { select: { hash: true } } },
  });
  for (const l of have) {
    if (l.mode === 'rewritten' && l.piece) await tx.sourceLink.update({ where: { id: l.id }, data: { mode: 'verbatim', hashAtWrite: l.piece.hash, note: null, syncId: args.syncId } });
  }
  const added = have.filter((l) => l.mode === 'added' || !l.piece).map((l) => l.id);
  if (added.length) await tx.sourceLink.deleteMany({ where: { id: { in: added } } });
}

/**
 * The `dropped` links of these pieces (no element; `note` = the reason, at the piece's current
 * hash), one per piece: created, or brought to the new reason and hash. In a few queries: a real
 * screen drops up to a couple of thousand pieces.
 */
export async function writeDroppedLinks(
  tx: PrismaTx,
  args: { projectId: string; syncId: string; dropped: { piece: { id: string; hash: string }; reason: string }[] },
): Promise<void> {
  const { projectId, syncId, dropped } = args;
  if (!dropped.length) return;
  const now = new Map(
    (await tx.sourceLink.findMany({ where: { mode: 'dropped', pieceId: { in: dropped.map((d) => d.piece.id) } }, select: { id: true, pieceId: true, note: true, hashAtWrite: true } })).map(
      (l) => [l.pieceId!, l],
    ),
  );
  const fresh = dropped.filter((d) => !now.has(d.piece.id));
  if (fresh.length) {
    await tx.sourceLink.createMany({ data: fresh.map((d) => ({ projectId, pieceId: d.piece.id, mode: 'dropped', hashAtWrite: d.piece.hash, note: d.reason, syncId })) });
  }
  for (const d of dropped) {
    const link = now.get(d.piece.id);
    if (link && (link.note !== d.reason || link.hashAtWrite !== d.piece.hash)) {
      await tx.sourceLink.update({ where: { id: link.id }, data: { note: d.reason, hashAtWrite: d.piece.hash, syncId } });
    }
  }
}

/** The pieces a write names as sources are dropped no longer (an earlier call may have dropped them). */
export async function undropSources(tx: PrismaTx, pieceIds: string[]): Promise<void> {
  if (pieceIds.length) await tx.sourceLink.deleteMany({ where: { mode: 'dropped', pieceId: { in: pieceIds } } });
}

/**
 * Under `replace: true`: deletes the scope's `dropped` links on pieces the call does not list
 * (`keep`: piece ids), in file order; returns the pieces' keys.
 */
export async function removeUnlistedDropped(tx: PrismaTx, args: { projectId: string; scope: string; keep: ReadonlySet<string> }): Promise<string[]> {
  const { projectId, scope, keep } = args;
  const links = await tx.sourceLink.findMany({
    where: { projectId, mode: 'dropped', piece: { projectId, scope } },
    select: { id: true, pieceId: true, piece: { select: { key: true } } },
    orderBy: { piece: { lineStart: 'asc' } },
  });
  const gone = links.filter((l) => !keep.has(l.pieceId!));
  if (gone.length) await tx.sourceLink.deleteMany({ where: { id: { in: gone.map((l) => l.id) } } });
  return gone.map((l) => l.piece!.key);
}
