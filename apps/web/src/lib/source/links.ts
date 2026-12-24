// Links between reading elements and the source pieces they came from (design
// 2026-12-22-spec-rewrite §5.4): storage, and the queries an import needs. Runs inside the
// caller's transaction.
import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import type { PrismaTx } from '@/lib/prisma';
import { isImportLink, linksForVerdict, sameLinks, unnamedVerbatimPieces, type RowVerdict } from '@/lib/spec-import/decide';

export type ElementKind = 'node' | 'ac' | 'question' | 'section' | 'screen' | 'shared' | 'overview' | 'actor' | 'flow';
export type ElementRef = { kind: ElementKind; id: string };
export type LinkMode = 'verbatim' | 'rewritten' | 'dropped' | 'added';
export type LinkRow = { id: string; pieceId: string | null; mode: LinkMode; hashAtWrite: string | null; note?: string | null };
/** A rewritten element whose source moved on: its pieces that changed (`removed`: gone from the file). */
export type StaleRef = { kind: string; key: string; pieces: { key: string; removed: boolean }[] };

const COLUMN = {
  node: 'nodeId',
  ac: 'acId',
  question: 'questionId',
  section: 'sectionId',
  screen: 'screenDbId',
  shared: 'sharedSpecId',
  overview: 'overviewId',
  actor: 'actorId',
  flow: 'flowId',
} as const satisfies Record<ElementKind, keyof Prisma.SourceLinkUncheckedCreateInput>;
const KINDS = Object.keys(COLUMN) as ElementKind[];
/** The `SourceLink` column that names an element of this kind. */
export const linkColumn = (kind: ElementKind) => COLUMN[kind];

type ElementColumns = { [K in (typeof COLUMN)[ElementKind]]: string | null };
const elementSelect = Object.fromEntries(KINDS.map((k) => [COLUMN[k], true])) as Record<(typeof COLUMN)[ElementKind], true>;

const whereElement = (el: ElementRef): Prisma.SourceLinkWhereInput => ({ [COLUMN[el.kind]]: el.id });
const elementKey = (el: ElementRef) => `${el.kind}:${el.id}`;
/** The element a link belongs to (null for a `dropped` link with none). */
function elementOf(row: ElementColumns): ElementRef | null {
  for (const kind of KINDS) {
    const id = row[COLUMN[kind]];
    if (id) return { kind, id };
  }
  return null;
}

const linkSelect = { id: true, pieceId: true, mode: true, hashAtWrite: true, note: true } as const;
const asLink = (l: { id: string; pieceId: string | null; mode: string; hashAtWrite: string | null; note: string | null }): LinkRow => ({ ...l, mode: l.mode as LinkMode });

export async function linksOf(tx: PrismaTx, el: ElementRef): Promise<LinkRow[]> {
  return (await tx.sourceLink.findMany({ where: whereElement(el), select: linkSelect })).map(asLink);
}

/**
 * The element's `verbatim` and `rewritten` links become exactly these: others of those modes
 * deleted, an unchanged link keeps its row. Its `dropped` and `added` links stay as they are.
 */
export async function setLinks(
  tx: PrismaTx,
  projectId: string,
  el: ElementRef,
  links: { pieceId: string; mode: 'verbatim' | 'rewritten'; hashAtWrite: string | null }[],
  syncId: string,
): Promise<void> {
  const have = (await linksOf(tx, el)).filter((l) => l.pieceId !== null && isImportLink(l));
  const want = new Map(links.map((l) => [l.pieceId, l]));
  const gone = have.filter((l) => !want.has(l.pieceId!)).map((l) => l.id);
  if (gone.length) await tx.sourceLink.deleteMany({ where: { id: { in: gone } } });
  for (const l of have) {
    const w = want.get(l.pieceId!);
    if (w && (w.mode !== l.mode || w.hashAtWrite !== l.hashAtWrite)) {
      await tx.sourceLink.update({ where: { id: l.id }, data: { mode: w.mode, hashAtWrite: w.hashAtWrite, syncId } });
    }
  }
  const haveIds = new Set(have.map((l) => l.pieceId));
  const creates = links.filter((l) => !haveIds.has(l.pieceId));
  if (creates.length) {
    await tx.sourceLink.createMany({ data: creates.map((l) => ({ projectId, ...l, syncId, [COLUMN[el.kind]]: el.id })) });
  }
}

/** The note of the `added` link a row kept from 1a data gets (it has no pieces to link to). */
export const KEPT_BEFORE_TRACKING = 'kept from before source tracking';

/** Marks an element the reading layer owns though no piece backs it: an `added` link with a note. */
export async function addOwnedLink(tx: PrismaTx, projectId: string, el: ElementRef, note: string, syncId: string): Promise<void> {
  await tx.sourceLink.create({ data: { projectId, pieceId: null, mode: 'added', hashAtWrite: null, note, syncId, [COLUMN[el.kind]]: el.id } });
}

/** The covering (`rewritten` or `dropped`) links on these pieces, with the element each belongs to. */
async function coveringLinks(tx: PrismaTx, projectId: string, pieceIds: string[]) {
  if (!pieceIds.length) return [];
  const rows = await tx.sourceLink.findMany({
    where: { projectId, pieceId: { in: pieceIds }, mode: { in: ['rewritten', 'dropped'] } },
    select: { pieceId: true, ...elementSelect },
  });
  return rows.map((r) => ({ pieceId: r.pieceId!, el: elementOf(r) }));
}

/** Pieces with a `rewritten` or `dropped` link from an element other than `self`. */
export async function coveredByOthers(tx: PrismaTx, projectId: string, pieceIds: string[], self: ElementRef | null): Promise<Set<string>> {
  const selfKey = self ? elementKey(self) : null;
  const out = new Set<string>();
  for (const l of await coveringLinks(tx, projectId, pieceIds)) {
    if (!l.el || elementKey(l.el) !== selfKey) out.add(l.pieceId);
  }
  return out;
}

/**
 * The links one import reads, loaded in two queries: every link of the given elements, and the
 * covering links on the given pieces.
 */
export class LinkIndex {
  private constructor(
    private readonly byElement: Map<string, LinkRow[]>,
    private readonly covering: { pieceId: string; key: string | null; kind: ElementKind | null }[],
  ) {}

  static async load(tx: PrismaTx, projectId: string, elements: ElementRef[], pieceIds: string[]): Promise<LinkIndex> {
    const byElement = new Map<string, LinkRow[]>();
    const ors: Prisma.SourceLinkWhereInput[] = [];
    for (const kind of KINDS) {
      const ids = elements.filter((e) => e.kind === kind).map((e) => e.id);
      if (ids.length) ors.push({ [COLUMN[kind]]: { in: ids } });
    }
    if (ors.length) {
      for (const r of await tx.sourceLink.findMany({ where: { OR: ors }, select: { ...linkSelect, ...elementSelect } })) {
        const el = elementOf(r);
        if (!el) continue;
        const k = elementKey(el);
        byElement.set(k, [...(byElement.get(k) ?? []), asLink(r)]);
      }
    }
    const covering = (await coveringLinks(tx, projectId, pieceIds)).map((l) => ({
      pieceId: l.pieceId,
      key: l.el ? elementKey(l.el) : null,
      kind: l.el?.kind ?? null,
    }));
    return new LinkIndex(byElement, covering);
  }

  of(el: ElementRef): LinkRow[] {
    return this.byElement.get(elementKey(el)) ?? [];
  }

  /** Whether the reading layer owns the element (a `rewritten` or `added` link): the import never touches it. */
  isOwned(el: ElementRef): boolean {
    return this.of(el).some((l) => l.mode === 'rewritten' || l.mode === 'added');
  }

  /**
   * Like `coveredByOthers`, from the loaded links. `ignoreKinds`: links of elements of these kinds
   * cover nothing (the overview and its actors share the roles piece without replacing each other).
   */
  coveredByOthers(self: ElementRef | null, ignoreKinds: ReadonlySet<ElementKind> = new Set()): Set<string> {
    const selfKey = self ? elementKey(self) : null;
    return new Set(
      this.covering.filter((l) => (l.key === null || l.key !== selfKey) && !(l.kind && ignoreKinds.has(l.kind))).map((l) => l.pieceId),
    );
  }

  /**
   * Gives the element the links its verdict calls for (`linksForVerdict`), writing only when they
   * differ from the loaded ones. Reads the links loaded at `load`: settle an element once per import.
   * An owned row whose only ownership is a `KEPT_BEFORE_TRACKING` link and whose pieces the file
   * names again gets `rewritten` links to them at a null hash instead (stale).
   */
  async settle(
    tx: PrismaTx,
    args: {
      projectId: string;
      syncId: string;
      el: ElementRef;
      verdict: RowVerdict;
      pieces: { id: string; hash: string }[];
      legacyFileUnchanged: boolean;
      alwaysVerbatim?: ReadonlySet<string>;
    },
  ): Promise<void> {
    const previous = this.of(args.el);
    const returned = args.verdict === 'rewritten' ? keptLinkToReplace(previous, args.pieces, args.alwaysVerbatim) : null;
    if (returned) {
      // A row kept from 1a data whose pieces are in the file again: linked to them, stale (a null
      // hash), so a person compares it with the source.
      await tx.sourceLink.delete({ where: { id: returned.id } });
      const fixed = args.alwaysVerbatim ?? new Set<string>();
      const links = args.pieces.map((p) =>
        fixed.has(p.id) ? { pieceId: p.id, mode: 'verbatim' as const, hashAtWrite: p.hash } : { pieceId: p.id, mode: 'rewritten' as const, hashAtWrite: null },
      );
      await setLinks(tx, args.projectId, args.el, links, args.syncId);
      return;
    }
    // An edited row keeps its link to a piece removed from the file (stale, source removed).
    const unnamed = args.verdict === 'edited' ? unnamedVerbatimPieces(previous, args.pieces) : [];
    const removed = unnamed.length
      ? new Set(
          (await tx.sourcePiece.findMany({ where: { id: { in: unnamed }, removedInSyncId: { not: null } }, select: { id: true } })).map((p) => p.id),
        )
      : undefined;
    const want = linksForVerdict(args.verdict, args.pieces, previous, args.legacyFileUnchanged, args.alwaysVerbatim, removed);
    if (!want || sameLinks(previous, want)) return;
    await setLinks(tx, args.projectId, args.el, want, args.syncId);
  }

  /**
   * Makes a kept row the file no longer has owned by the reading layer: its piece links become
   * rewritten at the hash each had (`alwaysVerbatim` pieces stay verbatim); with no piece links
   * (1a data), an `added` link (`KEPT_BEFORE_TRACKING`).
   */
  async own(tx: PrismaTx, args: { projectId: string; syncId: string; el: ElementRef; alwaysVerbatim?: ReadonlySet<string> }): Promise<void> {
    const pieces = this.of(args.el).flatMap((l) => (l.pieceId && isImportLink(l) ? [{ id: l.pieceId, hash: l.hashAtWrite ?? '' }] : []));
    if (pieces.length) await this.settle(tx, { ...args, verdict: 'edited', pieces, legacyFileUnchanged: false });
    else await addOwnedLink(tx, args.projectId, args.el, KEPT_BEFORE_TRACKING, args.syncId);
  }
}

/**
 * The `KEPT_BEFORE_TRACKING` link of an element that has no `rewritten` link yet, when the file
 * names pieces for it again (other than always-verbatim ones); else null.
 */
function keptLinkToReplace(previous: LinkRow[], pieces: { id: string }[], alwaysVerbatim: ReadonlySet<string> = new Set()): LinkRow | null {
  if (!pieces.some((p) => !alwaysVerbatim.has(p.id)) || previous.some((l) => l.mode === 'rewritten')) return null;
  return previous.find((l) => l.mode === 'added' && l.note === KEPT_BEFORE_TRACKING) ?? null;
}

const KIND_ORDER = ['screen', 'section', 'item', 'rule', 'ac', 'question', 'shared', 'overview', 'actor', 'flow'];

/** What `elementName` reads from a link row. */
export const elementNameSelect = {
  node: { select: { externalKey: true, specScope: true } },
  ac: { select: { externalKey: true } },
  question: { select: { externalKey: true } },
  section: { select: { code: true } },
  screen: { select: { screenId: true } },
  sharedSpec: { select: { externalKey: true } },
  actor: { select: { externalKey: true } },
  flow: { select: { externalKey: true } },
  ...elementSelect,
} as const;

type Keyed = { externalKey: string | null } | null;
type NamedRow = ElementColumns & {
  node: { externalKey: string | null; specScope: string } | null;
  ac: Keyed;
  question: Keyed;
  section: { code: string } | null;
  screen: { screenId: string } | null;
  sharedSpec: Keyed;
  actor: Keyed;
  flow: Keyed;
};

/**
 * The element a link belongs to, as a person names it: `kind` (`item`, `rule` for a screen-scope
 * node, `ac`, `question`, `section`, `screen`, `shared`, `overview`, `actor`, `flow`) and `key`
 * (its external key, code or screen id; the row id when it has none). Null for a link with no
 * element (`dropped`).
 */
export function elementName(l: NamedRow): { id: string; kind: string; key: string } | null {
  const el = elementOf(l);
  if (!el) return null;
  const [kind, key]: [string, string | null | undefined] =
    el.kind === 'node' ? [l.node?.specScope === 'screen' ? 'rule' : 'item', l.node?.externalKey]
    : el.kind === 'ac' ? ['ac', l.ac?.externalKey]
    : el.kind === 'question' ? ['question', l.question?.externalKey]
    : el.kind === 'section' ? ['section', l.section?.code]
    : el.kind === 'screen' ? ['screen', l.screen?.screenId]
    : el.kind === 'shared' ? ['shared', l.sharedSpec?.externalKey]
    : el.kind === 'overview' ? ['overview', 'overview']
    : el.kind === 'flow' ? ['flow', l.flow?.externalKey]
    : ['actor', l.actor?.externalKey];
  return { id: elementKey(el), kind, key: key ?? el.id };
}

/** The order stale elements are listed in: by kind (screen first), then key. */
export function compareStale(a: { kind: string; key: string }, b: { kind: string; key: string }): number {
  const rank = (k: string) => {
    const i = KIND_ORDER.indexOf(k);
    return i < 0 ? KIND_ORDER.length : i;
  };
  return rank(a.kind) - rank(b.kind) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}
