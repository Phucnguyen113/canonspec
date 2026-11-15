// Persist a new design from a frame already in hand (REST-fetched or plugin-sent). Moved out of
// lib/actions/figma-import.ts; the comments on ordering are the ones that lived there.
import 'server-only';
import { randomUUID } from 'node:crypto';
import type { FrameHashes } from '@screen-spec/shared';
import { Prisma } from '@/generated/prisma/client';
import { settleRevisionImages, stageRevisionImage, type RevisionVia } from '@/lib/design-history/record';
import { prisma } from '@/lib/prisma';
import { publishScreenEvent } from '@/lib/realtime/publish';
import type { ActorRef } from '@/lib/realtime/protocol';
import { designImagePath } from '@/lib/uploads';
import { IngestError } from './errors';
import {
  CODE_TAKEN,
  insertDesignWithPool,
  nextDesignOrder,
  prepareScreenInTx,
  resolveTarget,
  writeFilesThenTransact,
  type CreateDesignTarget,
} from './persist';
import type { PreparedFrame } from './prepare';

export interface CreateDesignInput {
  /** Who is importing; attributed on the realtime events. */
  actor: ActorRef;
  /** Recorded on the design's revision; default actor.via (the plugin route passes 'plugin'). */
  via?: RevisionVia;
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
  const revisionImage = stageRevisionImage(screenId, image);
  try {
    const revision = await writeFilesThenTransact([{ path: designImagePath(screenId, designId), data: image }, revisionImage], async (tx) => {
      const { projectId } = await prepareScreenInTx(tx, target, screenId, input.actor);
      const { revision } = await insertDesignWithPool(tx, {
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
        revision: { image: revisionImage, via: input.via ?? input.actor.via, actorId: input.actor.userId, sectionLabel: null, renderWidth: null },
      });
      await publishScreenEvent(tx, { projectId, screenId, kind: 'design.changed', actor: input.actor });
      return revision;
    });
    await settleRevisionImages([revisionImage], [revision]);
  } catch (err) {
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
