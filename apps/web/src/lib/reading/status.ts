// Where a scope's reading layer stands against its source (design 2026-12-22-spec-rewrite §5.4,
// §5.6, §11): which elements are stale (with the source text at the link's sync and now), which
// pieces nothing shows, which are still only shown verbatim, and what was dropped. Read by
// `get_source`, the checks and the import report (`importSourceReport`). Runs inside the caller's
// transaction.
import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import type { PrismaTx } from '@/lib/prisma';
import { compareStale, elementName, elementNameSelect, KEPT_BEFORE_TRACKING, type LinkMode, type StaleRef } from '@/lib/source/links';
import { isAlwaysVerbatim } from './resolve-sources';

export type StalePiece = {
  /** The piece's scope: the screen's own, or `''` for a project piece a screen element was written from. */
  scope: string;
  key: string;
  removed: boolean;
  /** The piece's text when the link was written (the revision with the link's hash); null when unknown. */
  oldText: string | null;
  /** The piece's text now; null when it is removed from the file. */
  newText: string | null;
  oldCommit: string | null;
  newCommit: string | null;
};
/**
 * A rewritten element whose source moved on, with the pieces that changed. `screen`: the screen
 * id of the element (null for a project element), so a project piece's stale list names the
 * screens whose elements it feeds. `elementId`: the element's row (`<link kind>:<row id>`).
 */
export type StaleDetail = { kind: string; key: string; screen: string | null; elementId: string; pieces: StalePiece[] };

export type ReadingStatus = {
  /**
   * The reading layer was written here: a screen has a version with source `rewrite`
   * (write_reading_screen or revert_to_verbatim ran on it; Ruling 20: a person's edit kept as
   * rewritten by an import does not count); the project parts have an element with a `rewritten`
   * or `added` link (not a part-1 kept row's alone).
   */
  owned: boolean;
  stale: StaleDetail[];
  /** Pieces still in the file with no link at all. */
  notShown: string[];
  /** When owned: pieces still in the file shown only verbatim (reading kinds only); else empty. */
  notRewritten: string[];
  dropped: { key: string; reason: string; stale: boolean }[];
};

export type PieceLink = { kind: string; key: string; mode: LinkMode; current: boolean };
/** A piece with the links on it (a `dropped` link has kind `none` and an empty key). */
export type ScopePiece = {
  id: string;
  /** The piece's own scope: a screen id, or `''` for the project files. */
  scope: string;
  key: string;
  kind: string;
  path: string;
  lineStart: number;
  lineEnd: number;
  text: string;
  hash: string;
  removed: boolean;
  links: (PieceLink & { elementId: string | null; screen: string | null; hashAtWrite: string | null; note: string | null })[];
  /** Where the piece's current text is in git (`piecePins`). */
  pin: PiecePin;
};
/**
 * The pieces of a scope (`pieces`), and the pieces of other scopes the scope's own elements are
 * linked to as `rewritten` (`linked`: a screen part written from a `_common` piece).
 */
export type ScopeSource = { pieces: ScopePiece[]; linked: ScopePiece[] };

/**
 * Piece kinds a rewrite is expected to show in its own words. The frontmatter (`meta`) counts: the
 * screen's fields are written from it; the always-verbatim pieces (`Qn#state`, `meta:version`) never do.
 */
const REWRITE_KINDS: ReadonlySet<string> = new Set(['item', 'data', 'display', 'rule', 'msg', 'state', 'ac', 'question', 'area', 'intro', 'shared', 'meta']);
const rewritable = (p: { key: string; kind: string }) => REWRITE_KINDS.has(p.kind) && !isAlwaysVerbatim(p);

/**
 * A link that makes its element the reading layer's: `rewritten`, or `added` with a reason. A
 * part-1 `KEPT_BEFORE_TRACKING` link alone does not (that row holds a person's edit the file no
 * longer has; no rewrite wrote it).
 */
export const OWNING_LINK: Prisma.SourceLinkWhereInput = {
  OR: [{ mode: 'rewritten' }, { mode: 'added', OR: [{ note: null }, { note: { not: KEPT_BEFORE_TRACKING } }] }],
};
/** The same rule on a loaded link. */
export const isOwningLink = (l: { mode: string; note: string | null }) => l.mode === 'rewritten' || (l.mode === 'added' && l.note !== KEPT_BEFORE_TRACKING);

/**
 * Where a piece's current text is in git: the commit of the import that wrote it (the piece's
 * `lastChangedSyncId`, not the newest import, which may not have read the piece's file), and its
 * lines at that import. `commit` is null when that import read uncommitted files (`dirty`) or ran
 * outside git: no commit holds the text then.
 */
export type PiecePin = { commit: string | null; lineStart: number; lineEnd: number };

/** The pins of these pieces, by id. */
export async function piecePins(tx: PrismaTx, pieceIds: string[]): Promise<Map<string, PiecePin>> {
  const out = new Map<string, PiecePin>();
  if (!pieceIds.length) return out;
  const pieces = await tx.sourcePiece.findMany({
    where: { id: { in: pieceIds } },
    select: { id: true, lineStart: true, lineEnd: true, lastChangedSyncId: true, lastChangedSync: { select: { commit: true, dirty: true } } },
  });
  // The lines at the import that wrote the text: a later import may have moved the piece without changing it.
  const revisions = await tx.sourcePieceRevision.findMany({
    where: { pieceId: { in: pieceIds }, removed: false, lineStart: { not: null } },
    select: { pieceId: true, syncId: true, lineStart: true, lineEnd: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const linesAt = new Map(revisions.map((r) => [`${r.pieceId}\u0000${r.syncId}`, r]));
  for (const p of pieces) {
    const at = linesAt.get(`${p.id}\u0000${p.lastChangedSyncId}`);
    out.set(p.id, {
      commit: p.lastChangedSync.dirty ? null : p.lastChangedSync.commit,
      lineStart: at?.lineStart ?? p.lineStart,
      lineEnd: at?.lineEnd ?? p.lineEnd,
    });
  }
  return out;
}

/** The project's newest finished import, or null when none finished. */
/** Whether a screen (scope = its screen id) has a source layer: the reading block and the dev/QA copy exist only then. */
export async function hasSourcePieces(tx: PrismaTx, projectId: string, scope: string): Promise<boolean> {
  return (await tx.sourcePiece.findFirst({ where: { projectId, scope }, select: { id: true } })) !== null;
}

export async function newestFinishedSync(tx: PrismaTx, projectId: string) {
  return tx.sourceSync.findFirst({
    where: { projectId, finishedAt: { not: null } },
    orderBy: [{ finishedAt: 'desc' }, { createdAt: 'desc' }],
    select: { id: true, commit: true, dirty: true, ref: true, repoUrl: true, folderPath: true, finishedAt: true },
  });
}

const screenIdOf = { select: { screen: { select: { screenId: true } } } } as const;
/** `elementNameSelect` plus the screen of a screen element. */
const linkSelect = {
  mode: true,
  hashAtWrite: true,
  note: true,
  ...elementNameSelect,
  node: { select: { externalKey: true, specScope: true, ...screenIdOf.select } },
  ac: { select: { externalKey: true, ...screenIdOf.select } },
  question: { select: { externalKey: true, ...screenIdOf.select } },
  section: { select: { code: true, ...screenIdOf.select } },
} as const;

/**
 * The pieces of the scope (removed ones too) and the other scopes' pieces its elements are
 * rewritten from, in file order, with their links.
 */
export async function scopeSource(tx: PrismaTx, args: { projectId: string; scope: string }): Promise<ScopeSource> {
  const { projectId, scope } = args;
  const [pieces, linked] = await Promise.all([
    piecesWhere(tx, { projectId, scope }),
    piecesWhere(tx, { projectId, scope: { not: scope }, links: { some: { mode: 'rewritten', OR: scopeElements(projectId, scope) } } }),
  ]);
  return { pieces, linked };
}

async function piecesWhere(tx: PrismaTx, where: Prisma.SourcePieceWhereInput): Promise<ScopePiece[]> {
  const rows = await tx.sourcePiece.findMany({
    where,
    select: {
      id: true,
      scope: true,
      key: true,
      kind: true,
      path: true,
      lineStart: true,
      lineEnd: true,
      text: true,
      hash: true,
      removedInSyncId: true,
      links: { select: linkSelect, orderBy: { createdAt: 'asc' } },
    },
    orderBy: [{ path: 'asc' }, { lineStart: 'asc' }, { key: 'asc' }],
  });
  const pins = await piecePins(tx, rows.map((r) => r.id));
  return rows.map(({ removedInSyncId, links, ...p }) => {
    const removed = removedInSyncId !== null;
    return {
      ...p,
      removed,
      pin: pins.get(p.id)!,
      links: links.map((l) => {
        const name = elementName(l);
        return {
          kind: name?.kind ?? 'none',
          key: name?.key ?? '',
          elementId: name?.id ?? null,
          screen: l.screen?.screenId ?? l.node?.screen.screenId ?? l.ac?.screen.screenId ?? l.question?.screen?.screenId ?? l.section?.screen.screenId ?? null,
          mode: l.mode as LinkMode,
          hashAtWrite: l.hashAtWrite,
          note: l.note,
          current: !removed && l.hashAtWrite !== null && l.hashAtWrite === p.hash,
        };
      }),
    };
  });
}

/** Links of elements that belong to the scope: a screen's sections, items, rules, ACs, questions and itself; the project's shared specs, overview, actors and flows. */
function scopeElements(projectId: string, scope: string): Prisma.SourceLinkWhereInput[] {
  if (scope === '') return [{ sharedSpecId: { not: null } }, { overviewId: { not: null } }, { actorId: { not: null } }, { flowId: { not: null } }];
  const screen = { projectId, screenId: scope };
  return [{ node: { screen } }, { ac: { screen } }, { question: { screen } }, { section: { screen } }, { screen }];
}

/**
 * `stale` lists every element linked to a piece of the scope (a project piece names the screens
 * whose elements it feeds), and also the scope's own elements stale through a piece of another
 * scope (`linked`).
 */
export async function readingStatus(
  tx: PrismaTx,
  args: { projectId: string; scope: string; rewriting?: boolean },
  loaded?: ScopeSource,
): Promise<ReadingStatus> {
  const { projectId, scope } = args;
  const { pieces, linked } = loaded ?? (await scopeSource(tx, { projectId, scope }));
  const owned = await isOwned(tx, args);

  const ownElement = (l: ScopePiece['links'][number]) => l.screen === (scope === '' ? null : scope);
  const staleOn = (p: ScopePiece, mine: boolean) =>
    p.links.filter((l) => l.mode === 'rewritten' && !l.current && l.elementId && (!mine || ownElement(l))).map((l) => ({ piece: p, link: l }));
  const staleLinks = [...pieces.flatMap((p) => staleOn(p, false)), ...linked.flatMap((p) => staleOn(p, true))];
  const texts = await revisionTexts(tx, [...new Set(staleLinks.map((s) => s.piece.id))]);
  const byElement = new Map<string, StaleDetail>();
  for (const { piece, link } of staleLinks) {
    const history = texts.get(piece.id) ?? [];
    const old = link.hashAtWrite === null ? undefined : history.findLast((r) => !r.removed && r.hash === link.hashAtWrite);
    const now = history.at(-1);
    const detail = byElement.get(link.elementId!) ?? { kind: link.kind, key: link.key, screen: link.screen, elementId: link.elementId!, pieces: [] };
    detail.pieces.push({
      scope: piece.scope,
      key: piece.key,
      removed: piece.removed,
      oldText: old?.text ?? null,
      newText: piece.removed ? null : piece.text,
      oldCommit: old?.commit ?? null,
      newCommit: now?.commit ?? null,
    });
    byElement.set(link.elementId!, detail);
  }

  const inFile = pieces.filter((p) => !p.removed);
  return {
    owned,
    stale: [...byElement.values()].sort((a, b) => compareStale(a, b) || (a.screen ?? '').localeCompare(b.screen ?? '')),
    notShown: inFile.filter((p) => p.links.length === 0).map((p) => p.key),
    notRewritten: owned
      ? inFile.filter((p) => rewritable(p) && p.links.length > 0 && p.links.every((l) => l.mode === 'verbatim')).map((p) => p.key)
      : [],
    dropped: pieces.flatMap((p) => p.links.filter((l) => l.mode === 'dropped').map((l) => ({ key: p.key, reason: l.note ?? '', stale: !l.current }))),
  };
}

/**
 * Whether the scope's reading layer was written (`ReadingStatus.owned`). `rewriting`: the caller is
 * a reading write on this screen, whose version is recorded only once it returns.
 */
async function isOwned(tx: PrismaTx, args: { projectId: string; scope: string; rewriting?: boolean }): Promise<boolean> {
  const { projectId, scope } = args;
  if (scope === '') {
    return (await tx.sourceLink.findFirst({ where: { projectId, AND: [OWNING_LINK, { OR: scopeElements(projectId, scope) }] }, select: { id: true } })) !== null;
  }
  if (args.rewriting) return true;
  return (await tx.screenVersion.findFirst({ where: { screen: { projectId, screenId: scope }, source: 'rewrite' }, select: { id: true } })) !== null;
}

/**
 * The revisions of these pieces, oldest first, with the commit of each one's sync: null when that
 * sync read uncommitted files (`dirty`), whose text is not the text at its HEAD commit (as piecePins).
 */
async function revisionTexts(tx: PrismaTx, pieceIds: string[]) {
  const out = new Map<string, { hash: string | null; text: string | null; removed: boolean; commit: string | null }[]>();
  if (!pieceIds.length) return out;
  const rows = await tx.sourcePieceRevision.findMany({
    where: { pieceId: { in: pieceIds } },
    select: { pieceId: true, hash: true, text: true, removed: true, sync: { select: { commit: true, dirty: true } } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  for (const r of rows) out.set(r.pieceId, [...(out.get(r.pieceId) ?? []), { hash: r.hash, text: r.text, removed: r.removed, commit: r.sync.dirty ? null : r.sync.commit }]);
  return out;
}

/**
 * What an import reports about a scope's reading layer (design 2026-12-22-spec-rewrite §5.10), as
 * `get_source` sees it: `stale` elements with their changed pieces, `uncovered` pieces (not shown
 * anywhere, then shown only verbatim in an owned scope; `notRewritten` names the latter), and
 * `staleDropped`: dropped pieces whose text changed since they were dropped, or that left the file.
 */
export async function importSourceReport(
  tx: PrismaTx,
  args: { projectId: string; scope: string },
): Promise<{ stale: StaleRef[]; uncovered: string[]; notRewritten: string[]; staleDropped: string[] }> {
  const status = await readingStatus(tx, args);
  return {
    stale: status.stale.map((s) => ({ kind: s.kind, key: s.key, pieces: s.pieces.map((p) => ({ key: p.key, removed: p.removed })) })),
    uncovered: [...status.notShown, ...status.notRewritten],
    notRewritten: status.notRewritten,
    staleDropped: status.dropped.filter((d) => d.stale).map((d) => d.key),
  };
}
