// Revision reads shared by the MCP revision tools (list_design_revisions, diff_design_revisions
// and the `revision` parameter of get_design_html / get_design_image / get_design_image_annotated)
// and the web history list / compare page. Revisions are addressed by number within a design; a
// design with none yet (made before design history and never overwritten) is one synthetic entry
// `{ number: null, kind: 'current' }`. The English sentences are the MCP's; the web maps the
// structured results to its own strings.
import 'server-only';
import { diffDesignRevisions, type RevisionPoolElement } from '@screen-spec/shared';
import { prisma } from '@/lib/prisma';
import { mapChangesToItems } from './since-approval';

export const ONLY_ONE_VERSION = 'This design has only one version; there is nothing to compare.';

export interface RevisionListEntry {
  number: number | null;
  kind: string;
  revertedFrom: number | null;
  note: string | null;
  via: string | null;
  /** The user's name (else GitHub login); never an email. Null when the actor is unknown. */
  actorName: string | null;
  createdAt: string;
  pinned: boolean;
  pinnedAt: string | null;
  width: number;
  height: number;
  sourceHash: string | null;
}

const listSelect = { designId: true, number: true, kind: true, revertedFrom: true, note: true, via: true, actorId: true, createdAt: true, pinned: true, pinnedAt: true, width: true, height: true, sourceHash: true } as const;

/** Newest first. */
export async function listRevisionsFor(designId: string): Promise<RevisionListEntry[] | null> {
  const design = await prisma.design.findUnique({ where: { id: designId }, select: { id: true, createdAt: true, width: true, height: true, sourceHash: true } });
  if (!design) return null;
  return (await listRevisionsForDesigns([design])).get(design.id)!;
}

/** listRevisionsFor for several designs in two queries, keyed by design id. */
export async function listRevisionsForDesigns(
  designs: { id: string; createdAt: Date; width: number; height: number; sourceHash: string | null }[],
): Promise<Map<string, RevisionListEntry[]>> {
  const revisions = designs.length > 0
    ? await prisma.designRevision.findMany({ where: { designId: { in: designs.map((d) => d.id) } }, orderBy: { number: 'desc' }, select: listSelect })
    : [];
  const actorIds = [...new Set(revisions.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
  const users = actorIds.length > 0 ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, githubLogin: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name || u.githubLogin || null]));
  const out = new Map<string, RevisionListEntry[]>();
  for (const design of designs) {
    const own = revisions.filter((r) => r.designId === design.id);
    out.set(
      design.id,
      own.length === 0
        ? [
            {
              number: null,
              kind: 'current',
              revertedFrom: null,
              note: null,
              via: null,
              actorName: null,
              createdAt: design.createdAt.toISOString(),
              pinned: false,
              pinnedAt: null,
              width: design.width,
              height: design.height,
              sourceHash: design.sourceHash,
            },
          ]
        : own.map((r) => ({
            number: r.number,
            kind: r.kind,
            revertedFrom: r.revertedFrom,
            note: r.note,
            via: r.via,
            actorName: r.actorId ? (names.get(r.actorId) ?? null) : null,
            createdAt: r.createdAt.toISOString(),
            pinned: r.pinned,
            pinnedAt: r.pinnedAt?.toISOString() ?? null,
            width: r.width,
            height: r.height,
            sourceHash: r.sourceHash,
          })),
    );
  }
  return out;
}

export interface RevisionRow {
  id: string;
  number: number;
  screenId: string;
  width: number;
  height: number;
  sourceHash: string | null;
  pool: RevisionPoolElement[];
}

const revisionSelect = { id: true, number: true, screenId: true, width: true, height: true, sourceHash: true, pool: true } as const;
const toRow = (r: { id: string; number: number; screenId: string; width: number; height: number; sourceHash: string | null; pool: unknown }): RevisionRow => ({
  ...r,
  pool: r.pool as RevisionPoolElement[],
});

type Lookup = { ok: true; revision: RevisionRow } | { ok: false; unknown: number; available: number[] };

/** The design's revision `number`, or the numbers that exist. */
async function lookupRevision(designId: string, number: number): Promise<Lookup> {
  const found = await prisma.designRevision.findUnique({ where: { designId_number: { designId, number } }, select: revisionSelect });
  if (found) return { ok: true, revision: toRow(found) };
  const all = await prisma.designRevision.findMany({ where: { designId }, orderBy: { number: 'asc' }, select: { number: true } });
  return { ok: false, unknown: number, available: all.map((r) => r.number) };
}

function unknownRevisionMessage({ unknown, available }: { unknown: number; available: number[] }): string {
  const known = available.length === 0 ? 'This design has no recorded revisions yet.' : `Available revisions: ${available.join(', ')}.`;
  return `Unknown revision ${unknown}. ${known}`;
}

/** The design's revision `number`, or the sentence naming the numbers that exist. */
export async function findRevision(designId: string, number: number): Promise<{ ok: true; revision: RevisionRow } | { ok: false; message: string }> {
  const found = await lookupRevision(designId, number);
  return found.ok ? found : { ok: false, message: unknownRevisionMessage(found) };
}

export type RevisionPair =
  | { ok: true; from: RevisionRow; to: RevisionRow }
  | { ok: false; reason: 'unknown-revision'; unknown: number; available: number[] }
  | { ok: false; reason: 'only-one-version' };

/** Default pair: from = the design's revision in the latest approval set, else the one before the
 * newest; to = the newest. Either side can be given by number. The pair is not ordered: a `from`
 * newer than `to` comes back as given (see orderRevisionPair). */
export async function resolveRevisionPair(screenId: string, designId: string, opts: { from?: number; to?: number }): Promise<RevisionPair> {
  let to: RevisionRow | null = null;
  if (opts.to !== undefined) {
    const r = await lookupRevision(designId, opts.to);
    if (!r.ok) return { ok: false, reason: 'unknown-revision', unknown: r.unknown, available: r.available };
    to = r.revision;
  } else {
    const newest = await prisma.designRevision.findFirst({ where: { designId }, orderBy: { number: 'desc' }, select: revisionSelect });
    if (newest) to = toRow(newest);
  }

  let from: RevisionRow | null = null;
  if (opts.from !== undefined) {
    const r = await lookupRevision(designId, opts.from);
    if (!r.ok) return { ok: false, reason: 'unknown-revision', unknown: r.unknown, available: r.available };
    from = r.revision;
  } else if (to) {
    const approval = await prisma.reviewEvent.findFirst({ where: { screenId, action: 'approve' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    const pinned = approval ? await prisma.designRevision.findFirst({ where: { designId, pinnedEventId: approval.id }, select: revisionSelect }) : null;
    if (pinned) from = toRow(pinned);
    else {
      const before = await prisma.designRevision.findFirst({ where: { designId, number: { lt: to.number } }, orderBy: { number: 'desc' }, select: revisionSelect });
      if (before) from = toRow(before);
    }
  }
  if (!from || !to) return { ok: false, reason: 'only-one-version' };
  return { ok: true, from, to };
}

/** Older first: a `from` newer than `to` is swapped (and says so), so added / removed never come
 * out backwards. Shared by the web compare page and diff_design_revisions so the two agree. */
export function orderRevisionPair(from: RevisionRow, to: RevisionRow): { from: RevisionRow; to: RevisionRow; swapped: boolean } {
  return from.number > to.number ? { from: to, to: from, swapped: true } : { from, to, swapped: false };
}

export type DiffResult =
  | { ok: false; message: string }
  | { ok: true; out: { designId: string; from: number; to: number; swapped: boolean } & Pick<ReturnType<typeof diffDesignRevisions>, 'counts' | 'uncomparable'> & { changes: Awaited<ReturnType<typeof mapChangesToItems>> } };

/** diff_design_revisions: resolveRevisionPair's pair, put in order, diffed and mapped to spec items. */
export async function diffRevisionsFor(
  screenId: string,
  designId: string,
  locale: string,
  opts: { from?: number; to?: number },
): Promise<DiffResult> {
  const pair = await resolveRevisionPair(screenId, designId, opts);
  if (!pair.ok) return { ok: false, message: pair.reason === 'only-one-version' ? ONLY_ONE_VERSION : unknownRevisionMessage(pair) };
  const { from, to, swapped } = orderRevisionPair(pair.from, pair.to);
  const diff = diffDesignRevisions(from, to);
  const changes = await mapChangesToItems(screenId, designId, diff, locale as 'vi' | 'en' | 'ja');
  return { ok: true, out: { designId, from: from.number, to: to.number, swapped, changes, counts: diff.counts, uncomparable: diff.uncomparable } };
}
