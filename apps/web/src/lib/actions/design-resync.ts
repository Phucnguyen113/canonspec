'use server';

// Re-sync APPLY (2026-08-13-audit-collaboration, phase 1) -- the "Update from Figma" action
// that ends the destroy-and-reimport-only path. Re-fetches the design's frame, replaces the
// candidate pool + background image + dims, and reconciles every anchored Node against the
// new pool via packages/shared/reconcile.ts (never against DriftReport -- see that module's
// doc comment for why the two structures can't be swapped). The apply logic now lives in
// lib/design-ingest/resync.ts so the Figma plugin API can reuse it; this action keeps the fetch
// and the user-facing messages.
import { revalidatePath } from 'next/cache';
import { resolveScreenFrame, getImage, IMAGE_SCALE } from '@/lib/figma/client';
import { decryptFigmaToken } from '@/lib/figma/token';
import { authorize } from '@/lib/project-access';
import { IngestError, prepareFrame, resyncDesignFromFrame } from '@/lib/design-ingest';
import { prisma } from '@/lib/prisma';
import { withUsage } from '@/lib/usage/with-usage';

export type ResyncResult =
  | {
      status: 'ok';
      bboxUpdated: number;
      rematchedToSuggested: number;
      stale: number;
      candidateCount: number;
      checkedAt: string;
    }
  | { status: 'error'; message: string };

export const resyncDesign = withUsage('resyncDesign', async (designId: string): Promise<ResyncResult> => {
  try {
    // First statement in the action, before any lookup: an unauthenticated caller must not be
    // able to probe which design ids exist by comparing error messages.
    const { user: { id: userId } } = await authorize({ designId }, ['editor']);

    const design = await prisma.design.findUniqueOrThrow({
      where: { id: designId },
      include: { figmaSnapshot: true },
    });
    if (design.source !== 'figma' || !design.figmaFileKey || !design.figmaSnapshot?.frameNodeId) {
      return { status: 'error', message: 'This design was not imported from Figma -- nothing to resync.' };
    }

    const credential = await prisma.figmaCredential.findUnique({ where: { userId } });
    if (!credential) {
      return { status: 'error', message: 'Save a Figma access token first.' };
    }
    const token = decryptFigmaToken(credential.encryptedToken);

    // frameNodeId (not design.figmaNodeId) is the root actually resolved at import time, and
    // trustedRoot skips the redundant enclosing-root walk-up, same rationale as checkDesignDrift.
    const { frame } = await resolveScreenFrame(design.figmaFileKey, design.figmaSnapshot.frameNodeId, token, { trustedRoot: true });
    if (!frame.absoluteBoundingBox) {
      return { status: 'error', message: `Frame "${frame.name}" has no bounding box in Figma -- cannot resync.` };
    }
    const prepared = prepareFrame(frame);
    const image = await getImage(design.figmaFileKey, frame.id, token, IMAGE_SCALE);

    const result = await resyncDesignFromFrame({ actor: { userId, via: 'ui' }, designId, prepared, image, hashes: null });

    revalidatePath('/', 'layout');
    return {
      status: 'ok',
      bboxUpdated: result.bboxUpdated,
      rematchedToSuggested: result.rematchedToSuggested,
      stale: result.stale,
      candidateCount: result.candidateCount,
      checkedAt: result.checkedAt.toISOString(),
    };
  } catch (err) {
    if (err instanceof IngestError && err.code === 'busy') {
      return { status: 'error', message: 'A resync for this design is already running. Try again shortly.' };
    }
    if (err instanceof IngestError && err.code === 'image_swap_failed') {
      return { status: 'error', message: 'Resync saved, but swapping in the new background image failed. Try resyncing again -- it will not need to re-fetch Figma.' };
    }
    return { status: 'error', message: err instanceof Error ? err.message : 'Resync failed' };
  }
});
