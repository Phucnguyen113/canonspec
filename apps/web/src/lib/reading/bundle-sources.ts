// The source half of `SpecBundle.reading` (design 2026-12-22-spec-rewrite §5.4, §5.9): what each
// element of the block was written from, whether that source moved on since, what a person or an
// agent acknowledged, the cited pieces (each stored once) and the header's counts. Runs inside the
// caller's transaction, on the block `bundle-block.ts` built.
import 'server-only';
import { sourceUrl } from '@canonspec/shared';
import type { ReadingMeta, SpecBundleReading } from '@canonspec/shared';
import type { PrismaTx } from '@/lib/prisma';
import { runReadingChecks } from './checks';
import { isOwningLink, newestFinishedSync, readingStatus, scopeSource, type ScopePiece } from './status';

type Cited = { piece: ScopePiece; link: ScopePiece['links'][number] };

const pieceName = (p: { scope: string; key: string }) => `${p.scope}\u0000${p.key}`;

/**
 * Fills, in place, everything of the block that needs the source layer. An element is `removed` or
 * `stale` through its `rewritten` links; on an owned screen, one with no owning link of its own is
 * `notRewritten`.
 */
export async function attachSources(
  tx: PrismaTx,
  block: SpecBundleReading,
  args: { projectId: string; screenDbId: string; screenId: string },
): Promise<SpecBundleReading> {
  const { projectId, screenDbId, screenId } = args;
  const source = await scopeSource(tx, { projectId, scope: screenId });
  const status = await readingStatus(tx, { projectId, scope: screenId }, source);
  const sync = await newestFinishedSync(tx, projectId);
  const check = await runReadingChecks(tx, { projectId, screenDbId }, status);

  const acs = [...block.cards.flatMap((c) => c.acs), ...block.screenGroup.acs];
  const questions = [...block.cards.flatMap((c) => c.questions), ...block.screenGroup.questions];
  // Keyed as `elementName` names them (`<link kind>:<row id>`).
  const elements = new Map<string, ReadingMeta>([
    ...block.cards.map((c) => [`node:${c.id}`, c] as const),
    ...acs.map((a) => [`ac:${a.id}`, a] as const),
    ...questions.map((q) => [`question:${q.id}`, q] as const),
    [`screen:${screenDbId}`, block.screenMeta] as const,
  ]);

  // The links of the block's elements, each element's in file order.
  const allPieces = [...source.pieces, ...source.linked];
  const cited = new Map<string, Cited[]>();
  for (const piece of allPieces) {
    for (const link of piece.links) {
      if (!link.elementId || !elements.has(link.elementId)) continue;
      cited.set(link.elementId, [...(cited.get(link.elementId) ?? []), { piece, link }]);
    }
  }

  // `added` links have no piece, so the pieces above do not carry them.
  const addedRows = await tx.sourceLink.findMany({
    where: {
      projectId,
      pieceId: null,
      mode: 'added',
      OR: [{ nodeId: { in: block.cards.map((c) => c.id) } }, { acId: { in: acs.map((a) => a.id) } }, { questionId: { in: questions.map((q) => q.id) } }, { screenDbId }],
    },
    select: { note: true, mode: true, nodeId: true, acId: true, questionId: true, screenDbId: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const added = new Map<string, typeof addedRows>();
  for (const r of addedRows) {
    const id = r.nodeId ? `node:${r.nodeId}` : r.acId ? `ac:${r.acId}` : r.questionId ? `question:${r.questionId}` : `screen:${r.screenDbId}`;
    added.set(id, [...(added.get(id) ?? []), r]);
  }

  for (const [elementId, meta] of elements) {
    const links = cited.get(elementId) ?? [];
    const reasons = added.get(elementId) ?? [];
    for (const { piece, link } of links) {
      meta.sources.push({ piece: piece.id, mode: link.mode, current: link.current });
      block.pieces[piece.id] ??= {
        key: piece.key,
        scope: piece.scope,
        path: piece.path,
        // The lines at the commit the link points to.
        lineStart: piece.pin.lineStart,
        lineEnd: piece.pin.lineEnd,
        url: sourceUrl({ repoUrl: sync?.repoUrl ?? null, commit: piece.pin.commit, path: piece.path, lineStart: piece.pin.lineStart, lineEnd: piece.pin.lineEnd }),
        text: piece.text,
        removed: piece.removed,
      };
    }
    meta.added = reasons[0]?.note ?? null;

    const rewritten = links.filter((l) => l.link.mode === 'rewritten');
    const owning = links.some((l) => isOwningLink(l.link)) || reasons.some(isOwningLink);
    meta.state = rewritten.some((l) => l.piece.removed)
      ? 'removed'
      : rewritten.some((l) => !l.link.current)
        ? 'stale'
        : status.owned && !owning
          ? 'notRewritten'
          : 'current';
  }

  // A card the reading layer wrote may still show some of its pieces only verbatim.
  const notRewritten = new Set(status.notRewritten);
  for (const card of block.cards) {
    const links = cited.get(`node:${card.id}`) ?? [];
    if (!links.some((l) => isOwningLink(l.link)) && !(added.get(`node:${card.id}`) ?? []).some(isOwningLink)) continue;
    card.unrewritten = links
      .filter((l) => l.link.mode === 'verbatim' && l.piece.scope === screenId && notRewritten.has(l.piece.key))
      .map((l) => l.piece.id);
  }

  const pieceIds = new Map(allPieces.map((p) => [pieceName(p), p.id]));
  // Stale elements the block has no place for (a section, AC_CONTEXT, a node left out of the spec,
  // a closed question only counted on its card): a warning each, so none goes unsaid.
  const hidden: SpecBundleReading['warnings'] = [];
  for (const stale of status.stale) {
    const meta = elements.get(stale.elementId);
    if (!meta) {
      const what = stale.pieces.some((p) => p.removed) ? 'source removed' : 'source changed';
      hidden.push({ check: 'stale', key: stale.key, message: `${what} (shown nowhere in the viewer)` });
      continue;
    }
    meta.changes = stale.pieces.map(({ scope, key, removed, oldText, newText, oldCommit, newCommit }) => ({
      piece: pieceIds.get(pieceName({ scope, key }))!,
      removed,
      oldText,
      newText,
      oldCommit,
      newCommit,
    }));
  }

  // By row id: an ack names its element the way the call did (`item`, `rule`, `part` are all nodes).
  const byRow = new Map([...elements].map(([id, meta]) => [id.slice(id.indexOf(':') + 1), meta]));
  const acks = await tx.sourceAck.findMany({
    where: { projectId, elementKind: { not: 'dropped' }, elementId: { in: [...byRow.keys()] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  for (const a of acks) {
    byRow.get(a.elementId)!.acks.push({
      pieceKey: a.pieceKey,
      note: a.note,
      via: a.via as 'agent' | 'ui',
      at: a.createdAt.toISOString(),
      reviewed: a.reviewedAt !== null,
    });
  }

  block.owned = status.owned;
  // A dirty sync read files that differ from its HEAD commit: no commit (the viewer says `chưa commit`).
  block.source = sync && { ref: sync.ref, commit: sync.dirty ? null : sync.commit, syncedAt: sync.finishedAt!.toISOString(), repoUrl: sync.repoUrl };
  // Stale and not rewritten count what the reader can find in the block (the viewer's filters).
  const metas = [...elements.values()];
  block.counts.stale = metas.filter((m) => m.state === 'stale' || m.state === 'removed').length;
  block.counts.notRewritten =
    metas.filter((m) => m.state === 'notRewritten').length + block.cards.filter((c) => c.state !== 'notRewritten' && c.unrewritten.length > 0).length;
  const { notShown, acksWaitingReview } = check.counts;
  Object.assign(block.counts, { notShown, acksWaitingReview });
  block.warnings = [...check.warnings.map((w) => ({ check: w.check, key: w.key, message: w.message })), ...hidden];
  return block;
}
