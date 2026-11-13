// Persist a new design from a frame already in hand (REST-fetched or plugin-sent). Moved out of
// lib/actions/figma-import.ts; the comments on ordering are the ones that lived there.
import 'server-only';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FrameHashes } from '@screen-spec/shared';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { uploadsRoot } from '@/lib/uploads';
import { IngestError } from './errors';
import { CODE_TAKEN, insertDesignWithPool, nextDesignOrder, prepareScreenInTx, resolveTarget, type CreateDesignTarget } from './persist';
import type { PreparedFrame } from './prepare';

export interface CreateDesignInput {
  target: CreateDesignTarget;
  fileKey: string;
  prepared: PreparedFrame;
  image: Buffer;
  /** Empty -> the frame's name. */
  label: string;
  hashes: FrameHashes | null;
}

export interface CreateDesignResult {
  designId: string;
  screenId: string;
  candidateCount: number;
  totalNodes: number;
}

const DUPLICATE = 'This frame is already a design of this screen.';

export async function createDesignFromFrame(input: CreateDesignInput): Promise<CreateDesignResult> {
  const { target, fileKey, prepared, image, hashes } = input;
  const { frame } = prepared;

  const { screenId } = await resolveTarget(target);
  if (target.kind === 'existing') {
    const duplicate = await prisma.design.findFirst({
      where: { screenId, figmaFileKey: fileKey, figmaNodeId: frame.id },
      select: { id: true },
    });
    if (duplicate) throw new IngestError('duplicate', DUPLICATE);
  }

  // Design id is generated up front (instead of letting Prisma assign one on insert) so the image
  // file can be written to its final per-design path BEFORE the transaction -- the DB row must
  // never claim a backgroundImage that doesn't exist on disk yet (a Design row committed with a
  // missing file can't be retried -- the duplicate guard would block the fixing re-attempt).
  const designId = randomUUID();
  const filePath = path.join(uploadsRoot(), screenId, `${designId}.png`);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, image);

  try {
    await prisma.$transaction(async (tx) => {
      await prepareScreenInTx(tx, target, screenId);
      await insertDesignWithPool(tx, {
        designId,
        screenId,
        label: input.label || frame.name,
        order: await nextDesignOrder(tx, screenId),
        source: 'figma',
        sourceHash: null,
        figma: { fileKey, frameNodeId: frame.id, hashes },
        width: prepared.width,
        height: prepared.height,
        candidates: prepared.candidates,
      });
    }, { timeout: 20_000 });
  } catch (err) {
    // Nothing references the file once the transaction rolled back.
    await unlink(filePath).catch(() => {});
    // Design @@unique([screenId, figmaFileKey, figmaNodeId]) / Screen @@unique([projectId, screenId])
    // -- the race the pre-checks above cannot close. A new screen cannot already hold the design,
    // so for that target a P2002 can only be the screen code.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw target.kind === 'existing' ? new IngestError('duplicate', DUPLICATE) : new IngestError('screen_code_taken', CODE_TAKEN);
    }
    throw err;
  }

  return { designId, screenId, candidateCount: prepared.candidates.length, totalNodes: prepared.totalNodes };
}
