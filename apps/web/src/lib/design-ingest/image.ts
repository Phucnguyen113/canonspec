// Plain PNG/JPEG upload as a design. Always re-encoded to PNG (EXIF rotation applied) so the
// stored file and the recorded width/height agree with what the background route serves.
import 'server-only';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { Prisma } from '@/generated/prisma/client';
import { settleRevisionImages, stageRevisionImage } from '@/lib/design-history/record';
import { publishScreenEvent } from '@/lib/realtime/publish';
import type { ActorRef } from '@/lib/realtime/protocol';
import { designImagePath } from '@/lib/uploads';
import { IngestError } from './errors';
import { capLabel, IMAGE_MAX_BYTES, IMAGE_MAX_EDGE } from './html/limits';
import {
  CODE_TAKEN,
  insertDesignWithPool,
  nextDesignOrder,
  prepareScreenInTx,
  resolveTarget,
  writeFilesThenTransact,
  type CreateDesignTarget,
} from './persist';

export interface CreateImageInput {
  /** Who is uploading; attributed on the realtime events. */
  actor: ActorRef;
  target: CreateDesignTarget;
  image: Buffer;
  label: string;
}

const TOO_LARGE = `Image must be at most ${IMAGE_MAX_BYTES / 1024 / 1024}MB and ${IMAGE_MAX_EDGE}px on its longest side.`;

export async function toPng(image: Buffer): Promise<{ png: Buffer; width: number; height: number }> {
  if (image.length > IMAGE_MAX_BYTES) throw new IngestError('image_too_large', TOO_LARGE);
  try {
    const meta = await sharp(image).metadata();
    if ((meta.format !== 'png' && meta.format !== 'jpeg') || !meta.width || !meta.height) throw new Error('unsupported');
    if (Math.max(meta.width, meta.height) > IMAGE_MAX_EDGE) throw new IngestError('image_too_large', TOO_LARGE);
    const { data, info } = await sharp(image).rotate().png().toBuffer({ resolveWithObject: true });
    return { png: data, width: info.width, height: info.height };
  } catch (err) {
    if (err instanceof IngestError) throw err;
    throw new IngestError('image_invalid', 'The file is not a valid PNG or JPEG image.');
  }
}

export async function createDesignFromImage(input: CreateImageInput): Promise<{ designId: string; screenId: string; width: number; height: number }> {
  const { target } = input;
  const { png, width, height } = await toPng(input.image);
  const { screenId } = await resolveTarget(target);

  // File first, row second -- same ordering rule as createDesignFromFrame.
  const designId = randomUUID();
  const revisionImage = stageRevisionImage(screenId, png);
  try {
    const revision = await writeFilesThenTransact([{ path: designImagePath(screenId, designId), data: png }, revisionImage], async (tx) => {
      const { projectId } = await prepareScreenInTx(tx, target, screenId, input.actor);
      const { revision } = await insertDesignWithPool(tx, {
        designId,
        screenId,
        label: capLabel(input.label.trim()) || 'Image',
        order: await nextDesignOrder(tx, screenId),
        source: 'image',
        sourceHash: null,
        figma: null,
        width,
        height,
        candidates: null,
        revision: { image: revisionImage, via: input.actor.via, actorId: input.actor.userId, sectionLabel: null, renderWidth: null },
      });
      await publishScreenEvent(tx, { projectId, screenId, kind: 'design.changed', actor: input.actor });
      return revision;
    });
    await settleRevisionImages([revisionImage], [revision]);
  } catch (err) {
    // An image design has no uniqueness constraint of its own, so a P2002 is the new screen's code.
    if (target.kind === 'new' && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new IngestError('screen_code_taken', CODE_TAKEN);
    }
    throw err;
  }
  return { designId, screenId, width, height };
}
