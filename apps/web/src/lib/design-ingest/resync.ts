// Re-sync APPLY: replace a design's pool + background + dims from a frame already in hand, and
// reconcile every anchored Node against the new pool (packages/shared/reconcile.ts). A resync
// that changes the design records its lazy baseline and a 'resynced' revision (design history).
// Moved out of lib/actions/design-resync.ts.
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import {
  reconcileDesign,
  type FrameHashes,
  type ReconcileAnchoredNode,
  type ReconcilePoolCandidate,
} from '@screen-spec/shared';
import { Prisma } from '@/generated/prisma/client';
import { poolOf, recordOverwriteInTx, settleRevisionImages, stageBaselineImage, stageRevisionImage, type RecordedRevision, type RevisionVia } from '@/lib/design-history/record';
import { prisma } from '@/lib/prisma';
import { publishScreenEvent } from '@/lib/realtime/publish';
import type { ActorRef } from '@/lib/realtime/protocol';
import { assertScreenEditable } from '@/lib/screen-editable';
import { designImagePath } from '@/lib/uploads';
import { IngestError } from './errors';
import { writeFilesThenTransact } from './persist';
import { candidateRows, type PreparedFrame } from './prepare';

export interface ResyncDesignInput {
  /** Who is resyncing; attributed on the realtime events. */
  actor: ActorRef;
  /** Recorded on the design's revision; default actor.via (the plugin sync route passes 'plugin'). */
  via?: RevisionVia;
  designId: string;
  prepared: PreparedFrame;
  image: Buffer;
  /** null on the REST path: resetting them makes the plugin show "Unknown" rather than trusting
   * hashes that no longer describe the stored pool. */
  hashes: FrameHashes | null;
  /** The plugin's optimistic lock: the poolVersion its preview was computed against. */
  expectedPoolVersion?: Date;
}

export interface ResyncDesignResult {
  bboxUpdated: number;
  rematchedToSuggested: number;
  stale: number;
  candidateCount: number;
  checkedAt: Date;
}

const BUSY = 'A resync for this design is already running.';

// pg_advisory_xact_lock(int, int) needs two int4 keys, not a single bigint -- splitting a hash
// this way sidesteps BigInt parameter binding through the pg driver entirely.
export function advisoryLockKeys(designId: string): [number, number] {
  const hash = createHash('sha256').update(designId).digest();
  return [hash.readInt32BE(0), hash.readInt32BE(4)];
}

export async function resyncDesignFromFrame(input: ResyncDesignInput): Promise<ResyncDesignResult> {
  const { designId, prepared, image, hashes, expectedPoolVersion, actor } = input;
  const { frame, candidates } = prepared;

  const design = await prisma.design.findUniqueOrThrow({ where: { id: designId }, include: { figmaSnapshot: true } });
  if (design.source !== 'figma') throw new IngestError('not_figma', 'This design was not imported from Figma -- nothing to resync.');
  const snapshot = design.figmaSnapshot;
  if (!snapshot) throw new IngestError('not_found', 'This design was not imported from Figma -- nothing to resync.');

  // FILES (tmp) -- written BEFORE the transaction, removed again if it fails: a transaction
  // failure after this leaves nothing behind; the reverse order risks a committed design whose
  // width/height/candidates don't match what's on disk. The revision images (the new one, and the
  // current image as the lazy baseline) are staged with it.
  const finalPath = designImagePath(design.screenId, designId);
  const tmpPath = `${finalPath}.${randomUUID()}.tmp.png`;
  const revisionImage = stageRevisionImage(design.screenId, image);
  const baseline = await stageBaselineImage(design.screenId, designId);
  const staged = baseline ? [revisionImage, baseline] : [revisionImage];

  const newPool: ReconcilePoolCandidate[] = candidates.map((c) => ({
    figmaNodeId: c.figmaNodeId,
    bbox: c.bbox,
    figmaName: c.figmaName,
    textContent: c.textContent ?? null,
  }));

  const [lockKey1, lockKey2] = advisoryLockKeys(designId);
  let outcome: Omit<ResyncDesignResult, 'candidateCount'> & { revisions: RecordedRevision[] };
  try {
    outcome = await writeFilesThenTransact([{ path: tmpPath, data: image }, ...staged], async (tx) => {
      const [{ acquired }] = await tx.$queryRaw<[{ acquired: boolean }]>`
        SELECT pg_try_advisory_xact_lock(${lockKey1}, ${lockKey2}) AS acquired
      `;
      if (!acquired) throw new IngestError('busy', BUSY);

      await assertScreenEditable(tx, design.screenId);

      if (expectedPoolVersion) {
        // Re-read under the lock: the snapshot loaded above may predate a resync that committed
        // while this request was uploading.
        const current = await tx.figmaSnapshot.findUniqueOrThrow({ where: { id: snapshot.id }, select: { poolVersion: true } });
        if (current.poolVersion.getTime() !== expectedPoolVersion.getTime()) {
          throw new IngestError('pool_changed', 'This design was updated after the preview -- preview it again.');
        }
      }

      // Before the pool and size are overwritten: a baseline records the pre-resync state.
      const revisions = await recordOverwriteInTx(
        tx,
        {
          designId,
          screenId: design.screenId,
          label: design.label,
          kind: 'resynced',
          via: input.via ?? actor.via,
          actorId: actor.userId,
          width: prepared.width,
          height: prepared.height,
          sourceHash: null,
          sectionLabel: null,
          renderWidth: null,
          pool: poolOf(candidates),
          image: revisionImage,
        },
        baseline,
      );

      const anchoredNodeRows = await tx.node.findMany({
        where: { designId },
        select: { id: true, figmaNodeId: true, anchorStatus: true },
      });
      const anchoredNodes: ReconcileAnchoredNode[] = anchoredNodeRows.map((n) => ({
        nodeId: n.id,
        figmaNodeId: n.figmaNodeId,
        anchorStatus: n.anchorStatus,
      }));

      const actions = reconcileDesign({
        anchoredNodes,
        newPool,
        oldFrame: { width: design.width, height: design.height },
        newFrame: { width: prepared.width, height: prepared.height },
      });

      let bboxUpdated = 0;
      let rematchedToSuggested = 0;
      // markStale writes identical data to every affected row -- batched into one updateMany.
      const staleIds = actions.filter((a) => a.type === 'markStale').map((a) => a.nodeId);
      if (staleIds.length > 0) {
        await tx.node.updateMany({ where: { id: { in: staleIds } }, data: { anchorStatus: 'stale', anchorConfirmedVia: null, anchorReviewNote: null } });
      }
      for (const action of actions) {
        if (action.type === 'untouched' || action.type === 'markStale') continue;
        await tx.node.update({
          where: { id: action.nodeId },
          data: {
            bbox: action.bbox as unknown as Prisma.InputJsonValue,
            figmaName: action.figmaName,
            textContent: action.textContent,
            ...(action.type === 'rematchToSuggested' ? { anchorStatus: 'suggested', anchorConfirmedVia: null, anchorReviewNote: null } : {}),
          },
        });
        if (action.type === 'rematchToSuggested') rematchedToSuggested++;
        else bboxUpdated++;
      }

      await tx.figmaCandidate.deleteMany({ where: { snapshotId: snapshot.id } });
      await tx.figmaCandidate.createMany({
        data: candidateRows(candidates).map((row) => ({ ...row, snapshotId: snapshot.id })),
      });

      const checkedAt = new Date();
      await tx.figmaSnapshot.update({
        where: { id: snapshot.id },
        data: {
          frameNodeId: frame.id,
          lastCheckedAt: checkedAt,
          driftSummary: Prisma.DbNull,
          poolVersion: checkedAt,
          structureHash: hashes?.structure ?? null,
          visualHash: hashes?.visual ?? null,
        },
      });
      const { screen } = await tx.design.update({
        where: { id: designId },
        data: { width: prepared.width, height: prepared.height },
        select: { screen: { select: { projectId: true } } },
      });
      await publishScreenEvent(tx, { projectId: screen.projectId, screenId: design.screenId, kind: 'design.changed', actor });
      // Anchors move on a resync (bbox rewrite, rematch, stale): the board must refetch them, and
      // there can be hundreds, so no node list -- just the bulk signal.
      if (bboxUpdated + rematchedToSuggested + staleIds.length > 0) {
        await publishScreenEvent(tx, { projectId: screen.projectId, screenId: design.screenId, kind: 'nodes.bulk', actor });
      }

      return { bboxUpdated, rematchedToSuggested, stale: staleIds.length, checkedAt, revisions };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new IngestError('busy', BUSY);
    throw err;
  }

  const { revisions, ...counts } = outcome;
  await settleRevisionImages(staged, revisions);

  // FILE (final) -- rename only after commit. If it fails, the tmp file is the only place the new
  // image bytes exist (the DB already expects them at finalPath), so it is NOT deleted.
  try {
    await rename(tmpPath, finalPath);
  } catch (err) {
    console.error('[design-resync] swapping in the new background failed', err);
    throw new IngestError('image_swap_failed', 'Resync saved, but swapping in the new background image failed.');
  }

  return { ...counts, candidateCount: candidates.length };
}
