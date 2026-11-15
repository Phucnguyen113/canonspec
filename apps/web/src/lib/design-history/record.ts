// Design history (spec §1-§2): one DesignRevision row per real change of a design, written inside
// the transaction that makes the change. A revision's PNG follows the design-image rule: written
// to a tmp path BEFORE the transaction together with the caller's other files (so
// writeFilesThenTransact removes it on rollback) and renamed into place after commit.
//
//   before:  stageRevisionImage / stageBaselineImage -> pass the image to writeFilesThenTransact
//   in tx:   recordRevisionInTx / ensureBaselineRevisionInTx (null = nothing recorded)
//   after:   settleRevisionImages(staged, recorded) -- rename, drop unused tmps, unlink pruned
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, unlink } from 'node:fs/promises';
import type { BBoxPercent, RevisionPoolElement } from '@screen-spec/shared';
import type { Prisma } from '@/generated/prisma/client';
import type { StagedFile } from '@/lib/design-ingest/persist';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { designImagePath, designRevisionImagePath } from '@/lib/uploads';

/** Unpinned revisions kept per design. Pinned revisions and the newest one are never pruned. */
export const DESIGN_REVISION_KEEP = 20;

export type RevisionKind = 'created' | 'replaced' | 'resynced' | 'reverted';
export type RevisionVia = 'ui' | 'agent' | 'plugin' | 'backfill';

/** A revision PNG staged before the transaction: `path` is its tmp file (pass the whole object to
 * writeFilesThenTransact), `finalPath` where settleRevisionImages moves it after commit. The
 * revision row takes `revisionId` as its id. */
export interface RevisionImage extends StagedFile {
  revisionId: string;
  imageHash: string;
  finalPath: string;
}

export interface RevisionInput {
  designId: string;
  screenId: string;
  label: string;
  kind: RevisionKind;
  via: RevisionVia;
  actorId: string | null;
  width: number;
  height: number;
  sourceHash: string | null;
  /** HTML: the section's exact render label; null for figma/image. */
  sectionLabel: string | null;
  /** HTML: viewport width (CSS px) the section was rendered at; null for figma/image. */
  renderWidth: number | null;
  note?: string | null;
  revertedFrom?: number | null;
  pool: RevisionPoolElement[];
  image: RevisionImage;
}

export interface RecordedRevision {
  revisionId: string;
  number: number;
  /** Image files of the revisions pruned in the same transaction: unlinked after commit. */
  prunedImagePaths: string[];
}

interface PoolSource {
  figmaNodeId: string;
  figmaName: string;
  itemType: string;
  textContent?: string | null;
  contentSig?: string | null;
  bbox: unknown;
}

/** A revision pool from candidates (FigmaCandidate rows or freshly extracted nodes), sorted by
 * figmaNodeId so two pools compare by value. */
export function poolOf(candidates: readonly PoolSource[]): RevisionPoolElement[] {
  return candidates
    .map((c) => {
      const b = c.bbox as BBoxPercent;
      return {
        figmaNodeId: c.figmaNodeId,
        figmaName: c.figmaName,
        itemType: c.itemType,
        textContent: c.textContent ?? null,
        contentSig: c.contentSig ?? null,
        bbox: { x: b.x, y: b.y, w: b.w, h: b.h },
      };
    })
    .sort((a, b) => (a.figmaNodeId < b.figmaNodeId ? -1 : a.figmaNodeId > b.figmaNodeId ? 1 : 0));
}

export function stageRevisionImage(screenId: string, png: Buffer): RevisionImage {
  const revisionId = randomUUID();
  const finalPath = designRevisionImagePath(screenId, revisionId);
  return { path: `${finalPath}.tmp`, data: png, revisionId, imageHash: sha256(png), finalPath };
}

/** The current design image, staged as a baseline copy -- null when the design already has a
 * revision (nothing to backfill) or its image cannot be read (no row without its file). */
export async function stageBaselineImage(screenId: string, designId: string): Promise<RevisionImage | null> {
  if (await prisma.designRevision.findFirst({ where: { designId }, select: { id: true } })) return null;
  try {
    return stageRevisionImage(screenId, await readFile(designImagePath(screenId, designId)));
  } catch (err) {
    console.error(`[design-history] no baseline for design ${designId}: its image cannot be read`, err);
    return null;
  }
}

/** Writes the design's next revision and prunes old ones, unless width, height, image and pool all
 * equal its newest revision (then writes nothing and returns null). */
export async function recordRevisionInTx(tx: PrismaTx, input: RevisionInput): Promise<RecordedRevision | null> {
  const { image } = input;
  const pool = poolOf(input.pool);
  const newest = await tx.designRevision.findFirst({
    where: { designId: input.designId },
    orderBy: { number: 'desc' },
    select: { number: true, width: true, height: true, imageHash: true, pool: true },
  });
  if (
    newest &&
    newest.width === input.width &&
    newest.height === input.height &&
    newest.imageHash === image.imageHash &&
    JSON.stringify(poolOf(newest.pool as unknown as PoolSource[])) === JSON.stringify(pool)
  ) {
    return null;
  }
  const number = (newest?.number ?? 0) + 1;
  await tx.designRevision.create({
    data: {
      id: image.revisionId,
      designId: input.designId,
      screenId: input.screenId,
      label: input.label,
      sectionLabel: input.sectionLabel,
      renderWidth: input.renderWidth,
      number,
      kind: input.kind,
      revertedFrom: input.revertedFrom ?? null,
      note: input.note ?? null,
      actorId: input.actorId,
      via: input.via,
      width: input.width,
      height: input.height,
      sourceHash: input.sourceHash,
      imageHash: image.imageHash,
      pool: pool as unknown as Prisma.InputJsonValue,
    },
  });
  return { revisionId: image.revisionId, number, prunedImagePaths: await pruneInTx(tx, input.designId) };
}

/** Lazy backfill: a design with no revision gets revision 1 (via 'backfill') from its current
 * image (`image`, from stageBaselineImage) and candidate pool, pinned when the screen's latest
 * review event is an approve. Null when the design already has a revision or `image` is null. */
export async function ensureBaselineRevisionInTx(tx: PrismaTx, designId: string, image: RevisionImage | null): Promise<RecordedRevision | null> {
  if (!image) return null;
  if (await tx.designRevision.findFirst({ where: { designId }, select: { id: true } })) return null;
  const design = await tx.design.findUniqueOrThrow({
    where: { id: designId },
    include: { figmaSnapshot: { include: { candidates: true } } },
  });
  const latest = await tx.reviewEvent.findFirst({
    where: { screenId: design.screenId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, action: true, createdAt: true },
  });
  const approved = latest?.action === 'approve' ? latest : null;
  await tx.designRevision.create({
    data: {
      id: image.revisionId,
      designId,
      screenId: design.screenId,
      label: design.label,
      number: 1,
      kind: 'created',
      actorId: null,
      via: 'backfill',
      width: design.width,
      height: design.height,
      sourceHash: design.sourceHash,
      imageHash: image.imageHash,
      pool: poolOf(design.figmaSnapshot?.candidates ?? []) as unknown as Prisma.InputJsonValue,
      ...(approved ? { pinned: true, pinnedAt: approved.createdAt, pinnedEventId: approved.id } : {}),
    },
  });
  return { revisionId: image.revisionId, number: 1, prunedImagePaths: [] };
}

/** After commit: moves each recorded revision's image into place, removes the tmp of every staged
 * image that recorded nothing, and unlinks pruned images. Failures are logged, never thrown -- the
 * change they belong to has committed. A failed rename leaves the tmp file as the only copy. */
export async function settleRevisionImages(staged: readonly RevisionImage[], recorded: readonly (RecordedRevision | null)[]): Promise<void> {
  const kept = new Set(recorded.flatMap((r) => (r ? [r.revisionId] : [])));
  for (const image of staged) {
    if (kept.has(image.revisionId)) {
      await rename(image.path, image.finalPath).catch((err) => {
        console.error(`[design-history] moving the image of revision ${image.revisionId} into place failed`, err);
      });
    } else {
      await unlink(image.path).catch(() => {});
    }
  }
  for (const filePath of recorded.flatMap((r) => r?.prunedImagePaths ?? [])) {
    await unlink(filePath).catch((err) => {
      console.error(`[design-history] failed to unlink pruned revision image ${filePath}`, err);
    });
  }
}

/** Keeps the DESIGN_REVISION_KEEP newest unpinned revisions (the newest revision, just written,
 * is the first of them) and every pinned one. Returns the pruned revisions' image paths. */
async function pruneInTx(tx: PrismaTx, designId: string): Promise<string[]> {
  const unpinned = await tx.designRevision.findMany({
    where: { designId, pinned: false },
    orderBy: { number: 'desc' },
    select: { id: true, screenId: true },
  });
  const doomed = unpinned.slice(DESIGN_REVISION_KEEP);
  if (doomed.length === 0) return [];
  await tx.designRevision.deleteMany({ where: { id: { in: doomed.map((r) => r.id) } } });
  return doomed.map((r) => designRevisionImagePath(r.screenId, r.id));
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
