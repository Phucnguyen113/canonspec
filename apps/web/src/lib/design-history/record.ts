// Design history (spec §1-§2): one DesignRevision row per real change of a design, written inside
// the transaction that makes the change. A revision's PNG follows the design-image rule: written
// to a tmp path BEFORE the transaction together with the caller's other files (so
// writeFilesThenTransact removes it on rollback) and renamed into place after commit.
//
//   before:  stageRevisionImage / stageBaselineImage -> pass the image to writeFilesThenTransact
//   in tx:   recordRevisionInTx / ensureBaselineRevisionInTx (null = nothing recorded), or
//            recordOverwriteInTx for a change that overwrites an existing design
//   after:   settleRevisionImages(staged, recorded) -- rename, drop unused tmps, unlink pruned
//
// Approval runs inside the review core's own transaction, so its baselines are staged AND written
// to their tmp paths up front (stageApprovalBaselines), pinned in that transaction
// (pinApprovalInTx), and settled after it -- with no recorded revisions when it failed. Reopen
// does the same with backfillApprovedInTx, for designs approved before design history.
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BBoxPercent, RevisionPoolElement } from '@canonspec/shared';
import type { Prisma } from '@/generated/prisma/client';
import type { StagedFile } from '@/lib/design-ingest/persist';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { resolveOpenChangeRequestId } from '@/lib/change-request/members';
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
  /** HTML source hashes the pruned revisions referenced: their files may now be unused. */
  prunedSourceHashes: string[];
}

/** The cheap half of what a revision compares by: two states with equal image facts AND equal
 * pools (samePool) are one revision. Compare these first and read a pool only when they match. */
export interface RevisionImageFacts {
  width: number;
  height: number;
  imageHash: string;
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
    select: { id: true, number: true, width: true, height: true, imageHash: true },
  });
  // The pool is read only when size and image already match.
  if (newest && sameImage(newest, { ...input, imageHash: image.imageHash })) {
    const { pool: newestPool } = await tx.designRevision.findUniqueOrThrow({ where: { id: newest.id }, select: { pool: true } });
    if (samePool(poolOf(newestPool as unknown as PoolSource[]), pool)) return null;
  }
  const number = (newest?.number ?? 0) + 1;
  const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: input.screenId });
  await tx.designRevision.create({
    data: {
      changeRequestId,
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
  return { revisionId: image.revisionId, number, ...(await pruneInTx(tx, input.designId)) };
}

/** A change that overwrites an existing design (replace, resync): its lazy baseline (`baseline`,
 * from stageBaselineImage) then the new revision. Call it BEFORE the transaction overwrites the
 * design, so the baseline reads the pre-overwrite size and pool. Records nothing when the new
 * content equals the newest revision -- or, for a design with no revision yet, its current image,
 * size and pool. Pass the result to settleRevisionImages. */
export async function recordOverwriteInTx(tx: PrismaTx, input: RevisionInput, baseline: RevisionImage | null): Promise<RecordedRevision[]> {
  const hasRevision = (await tx.designRevision.findFirst({ where: { designId: input.designId }, select: { id: true } })) !== null;
  if (!hasRevision && baseline) {
    const current = await tx.design.findUniqueOrThrow({ where: { id: input.designId }, select: { width: true, height: true } });
    // The candidate pool is read only when size and image already match.
    if (sameImage({ ...current, imageHash: baseline.imageHash }, { width: input.width, height: input.height, imageHash: input.image.imageHash })) {
      const candidates = await tx.figmaCandidate.findMany({ where: { snapshot: { designId: input.designId } } });
      if (samePool(poolOf(candidates), poolOf(input.pool))) return [];
    }
  }
  const recorded = [await ensureBaselineRevisionInTx(tx, input.designId, hasRevision ? null : baseline), await recordRevisionInTx(tx, input)];
  return recorded.filter((r): r is RecordedRevision => r !== null);
}

/** Lazy backfill: a design with no revision gets revision 1 (via 'backfill') from its current
 * image (`image`, from stageBaselineImage) and candidate pool, pinned when the screen's latest
 * review event is an approve, with no change request id. Null when the design already has a revision or `image` is null. */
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
      // A backfill records content as it was before any change request (the approved or
      // pre-history design), not a change: never stamped, even when the screen is in an open CR.
      changeRequestId: null,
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
  return { revisionId: image.revisionId, number: 1, prunedImagePaths: [], prunedSourceHashes: [] };
}

/** Before the approve transaction: a baseline copy for each design of the screen with no revision
 * yet, written to its tmp path (by design id). A design whose copy cannot be written gets none
 * and is left unpinned. Pass the map to pinApprovalInTx, then its values to settleRevisionImages
 * -- with no recorded revisions when the approval failed, so the tmp files go. */
export async function stageApprovalBaselines(screenId: string): Promise<Map<string, RevisionImage>> {
  const designs = await prisma.design.findMany({ where: { screenId, revisions: { none: {} } }, select: { id: true } });
  const staged = new Map<string, RevisionImage>();
  try {
    for (const { id } of designs) {
      const image = await stageBaselineImage(screenId, id);
      if (!image) continue;
      try {
        await mkdir(path.dirname(image.path), { recursive: true });
        await writeFile(image.path, image.data);
        staged.set(id, image);
      } catch (err) {
        await unlink(image.path).catch(() => {});
        console.error(`[design-history] no baseline for design ${id}: writing its copy failed`, err);
      }
    }
  } catch (err) {
    await settleRevisionImages([...staged.values()], []);
    throw err;
  }
  return staged;
}

/** Approve (spec §2), in its transaction after the event is written: backfills each design of the
 * screen that has no revision (from `baselines`, see stageApprovalBaselines) and pins the newest
 * revision of every design to `event`. A revision pinned by an earlier approval that is still
 * the newest moves to this one. Returns the backfilled revisions for settleRevisionImages. */
export async function pinApprovalInTx(
  tx: PrismaTx,
  screenId: string,
  event: { id: string; createdAt: Date },
  baselines: ReadonlyMap<string, RevisionImage>,
): Promise<RecordedRevision[]> {
  const designs = await tx.design.findMany({ where: { screenId }, select: { id: true } });
  const recorded: RecordedRevision[] = [];
  for (const { id } of designs) {
    const baseline = await ensureBaselineRevisionInTx(tx, id, baselines.get(id) ?? null);
    if (baseline) recorded.push(baseline);
    const newest = await tx.designRevision.findFirst({ where: { designId: id }, orderBy: { number: 'desc' }, select: { id: true } });
    if (newest) {
      await tx.designRevision.update({ where: { id: newest.id }, data: { pinned: true, pinnedAt: event.createdAt, pinnedEventId: event.id } });
    }
  }
  return recorded;
}

/** Reopen, in its transaction BEFORE the reopen event is written: each design of the screen
 * with no revision gets its baseline (from `baselines`, see stageApprovalBaselines), pinned to the
 * approval being reopened -- the screen was locked since, so its current designs are the approved
 * versions. Without this, a screen approved before design history has nothing to compare its first
 * change with. A design that already has revisions is left as it is. Returns the backfilled
 * revisions for settleRevisionImages. */
export async function backfillApprovedInTx(tx: PrismaTx, screenId: string, baselines: ReadonlyMap<string, RevisionImage>): Promise<RecordedRevision[]> {
  const designs = await tx.design.findMany({ where: { screenId }, select: { id: true } });
  const recorded: RecordedRevision[] = [];
  for (const { id } of designs) {
    // The screen's latest event is still the approve: ensureBaselineRevisionInTx pins to it.
    const baseline = await ensureBaselineRevisionInTx(tx, id, baselines.get(id) ?? null);
    if (baseline) recorded.push(baseline);
  }
  return recorded;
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
 * is the first of them) and every pinned one. Returns what the pruned revisions leave behind. */
async function pruneInTx(tx: PrismaTx, designId: string): Promise<Pick<RecordedRevision, 'prunedImagePaths' | 'prunedSourceHashes'>> {
  const unpinned = await tx.designRevision.findMany({
    where: { designId, pinned: false },
    orderBy: { number: 'desc' },
    select: { id: true, screenId: true, sourceHash: true },
  });
  const doomed = unpinned.slice(DESIGN_REVISION_KEEP);
  if (doomed.length > 0) await tx.designRevision.deleteMany({ where: { id: { in: doomed.map((r) => r.id) } } });
  return {
    prunedImagePaths: doomed.map((r) => designRevisionImagePath(r.screenId, r.id)),
    prunedSourceHashes: [...new Set(doomed.flatMap((r) => (r.sourceHash ? [r.sourceHash] : [])))],
  };
}

export function sameImage(a: RevisionImageFacts, b: RevisionImageFacts): boolean {
  return a.width === b.width && a.height === b.height && a.imageHash === b.imageHash;
}

/** Both pools sorted by poolOf (stored pools already are). */
export function samePool(a: readonly RevisionPoolElement[], b: readonly RevisionPoolElement[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
