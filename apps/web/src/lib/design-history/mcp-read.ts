// Reads behind the MCP revision tools (list_design_revisions, diff_design_revisions and the
// `revision` parameter of get_design_html / get_design_image / get_design_image_annotated).
// Revisions are addressed by number within a design; a design with none yet (made before design
// history and never overwritten) is one synthetic entry `{ number: null, kind: 'current' }`.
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

/** Newest first. */
export async function listRevisionsFor(designId: string): Promise<RevisionListEntry[] | null> {
  const design = await prisma.design.findUnique({ where: { id: designId }, select: { createdAt: true, width: true, height: true, sourceHash: true } });
  if (!design) return null;
  const revisions = await prisma.designRevision.findMany({
    where: { designId },
    orderBy: { number: 'desc' },
    select: { number: true, kind: true, revertedFrom: true, note: true, via: true, actorId: true, createdAt: true, pinned: true, pinnedAt: true, width: true, height: true, sourceHash: true },
  });
  if (revisions.length === 0) {
    return [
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
    ];
  }
  const actorIds = [...new Set(revisions.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
  const users = actorIds.length > 0 ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, githubLogin: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name || u.githubLogin || null]));
  return revisions.map((r) => ({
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
  }));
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

/** The design's revision `number`, or the sentence naming the numbers that exist. */
export async function findRevision(designId: string, number: number): Promise<{ ok: true; revision: RevisionRow } | { ok: false; message: string }> {
  const found = await prisma.designRevision.findUnique({ where: { designId_number: { designId, number } }, select: revisionSelect });
  if (found) return { ok: true, revision: toRow(found) };
  const all = await prisma.designRevision.findMany({ where: { designId }, orderBy: { number: 'asc' }, select: { number: true } });
  const available = all.length === 0 ? 'This design has no recorded revisions yet.' : `Available revisions: ${all.map((r) => r.number).join(', ')}.`;
  return { ok: false, message: `Unknown revision ${number}. ${available}` };
}

export type DiffResult =
  | { ok: false; message: string }
  | { ok: true; out: { designId: string; from: number; to: number } & Pick<ReturnType<typeof diffDesignRevisions>, 'counts' | 'uncomparable'> & { changes: Awaited<ReturnType<typeof mapChangesToItems>> } };

/** Default pair: from = the design's revision in the latest approval set, else the one before the
 * newest; to = the newest. Either side can be given by number. */
export async function diffRevisionsFor(
  screenId: string,
  designId: string,
  locale: string,
  opts: { from?: number; to?: number },
): Promise<DiffResult> {
  const newest = await prisma.designRevision.findFirst({ where: { designId }, orderBy: { number: 'desc' }, select: revisionSelect });

  let to: RevisionRow | null = null;
  if (opts.to !== undefined) {
    const r = await findRevision(designId, opts.to);
    if (!r.ok) return r;
    to = r.revision;
  } else if (newest) to = toRow(newest);

  let from: RevisionRow | null = null;
  if (opts.from !== undefined) {
    const r = await findRevision(designId, opts.from);
    if (!r.ok) return r;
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
  if (!from || !to) return { ok: false, message: ONLY_ONE_VERSION };

  const diff = diffDesignRevisions(from, to);
  const changes = await mapChangesToItems(screenId, designId, diff, locale as 'vi' | 'en' | 'ja');
  return { ok: true, out: { designId, from: from.number, to: to.number, changes, counts: diff.counts, uncomparable: diff.uncomparable } };
}
