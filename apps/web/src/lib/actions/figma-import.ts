'use server';

import { revalidatePath } from 'next/cache';
import { parseFigmaUrl, resolveScreenFrame, getImage, FigmaRateLimitError, IMAGE_SCALE } from '@/lib/figma/client';
import { decryptFigmaToken } from '@/lib/figma/token';
import { authorize } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { createDesignFromFrame, IngestError, prepareFrame } from '@/lib/design-ingest';
import { withUsage } from '@/lib/usage/with-usage';

export type ImportState =
  | { status: 'idle' }
  // `code` is set only for failures where the caller must change what it does next, not just
  // what it shows. 'rate_limited' means Figma is refusing on quota grounds: a caller importing
  // a queue of frames has to stop the queue, since every further request is both futile and
  // more quota spent against a limiter that already said no.
  | { status: 'error'; message: string; code?: 'rate_limited' }
  | { status: 'success'; candidateCount: number; totalNodes: number; correctedNotice?: string };

export const importFigmaFrame = withUsage('importFigmaFrame', async (
  screenId: string,
  _prevState: ImportState,
  formData: FormData,
): Promise<ImportState> => {
  const url = String(formData.get('figmaUrl') ?? '').trim();
  if (!url) {
    return { status: 'error', message: 'Figma frame URL is required' };
  }

  const label = String(formData.get('label') ?? '').trim();

  try {
    // First statement in the action, before any lookup: an unauthenticated caller must not
    // be able to probe which screen ids exist by comparing error messages.
    const { user: { id: userId } } = await authorize({ screenId }, ['editor']);

    const screen = await prisma.screen.findUniqueOrThrow({ where: { id: screenId } });

    const credential = await prisma.figmaCredential.findUnique({ where: { userId } });
    if (!credential) {
      return { status: 'error', message: 'Save a Figma access token first.' };
    }
    const token = decryptFigmaToken(credential.encryptedToken);

    const { fileKey, nodeId } = parseFigmaUrl(url);
    if (!nodeId) {
      return {
        status: 'error',
        message: 'That URL has no node-id. In Figma, select the frame and use "Copy link to selection", then paste that.',
      };
    }

    const tFrameStart = performance.now();
    const { frame, corrected, requested } = await resolveScreenFrame(fileKey, nodeId, token);
    const tFrameDone = performance.now();
    if (!frame.absoluteBoundingBox) {
      return { status: 'error', message: `Frame "${frame.name}" has no bounding box in Figma -- cannot import it.` };
    }

    // The image render depends only on the resolved frame id, not on extraction -- start it now
    // (but only after resolveScreenFrame: the corrected-URL path can change which frame gets rendered)
    // so Figma renders while we extract. The detached .catch marks an early rejection as handled
    // for every pre-await error path; `await imagePromise` below still rethrows.
    const imagePromise = getImage(fileKey, frame.id, token, IMAGE_SCALE);
    imagePromise.catch(() => {});

    const prepared = prepareFrame(frame);
    const tExtractDone = performance.now();

    const imageBuffer = await imagePromise;
    const tImageDone = performance.now();

    const result = await createDesignFromFrame({
      actor: { userId, via: 'ui' },
      target: { kind: 'existing', screenId: screen.id },
      fileKey,
      prepared,
      image: imageBuffer,
      label,
      hashes: null,
    });
    const tDbDone = performance.now();

    // Coarse phase timings so slow imports are attributable (Figma's API/render latency vs. our
    // own work) instead of guessed at.
    console.log(
      `[figma-import] screen=${screen.id} candidates=${result.candidateCount}/${result.totalNodes} ` +
        `frameFetch=${Math.round(tFrameDone - tFrameStart)}ms ` +
        `extract=${Math.round(tExtractDone - tFrameDone)}ms ` +
        `render+download=${Math.round(tImageDone - tExtractDone)}ms ` +
        `db=${Math.round(tDbDone - tImageDone)}ms`,
    );

    revalidatePath('/', 'layout');

    return {
      status: 'success',
      candidateCount: result.candidateCount,
      totalNodes: result.totalNodes,
      correctedNotice: corrected
        ? `The link pointed at "${requested.name}" (${requested.type}); imported its enclosing ` +
          `${frame.type === 'FRAME' ? 'frame' : 'component'} "${frame.name}" instead.`
        : undefined,
    };
  } catch (err) {
    // Importing the same frame into the same screen twice (including two concurrent submissions
    // of the same URL) is refused by the ingest service, before or at insert time.
    if (err instanceof IngestError && err.code === 'duplicate') {
      return {
        status: 'error',
        message:
          'This frame has already been imported as a design for this screen. Use "Check for updates" on that design below to see what changed in Figma -- deleting and re-importing loses all its anchors.',
      };
    }
    if (err instanceof FigmaRateLimitError) {
      return { status: 'error', message: err.message, code: 'rate_limited' };
    }
    return { status: 'error', message: err instanceof Error ? err.message : 'Import failed' };
  }
});
