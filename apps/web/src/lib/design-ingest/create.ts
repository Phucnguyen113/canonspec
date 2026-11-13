// Persist a new design from a frame already in hand (REST-fetched or plugin-sent). Moved out of
// lib/actions/figma-import.ts; the comments on ordering are the ones that lived there.
import 'server-only';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FrameHashes } from '@screen-spec/shared';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { publishScreenEvent } from '@/lib/realtime/publish';
import type { ActorRef } from '@/lib/realtime/protocol';
import { assertScreenEditable, ScreenLockedError } from '@/lib/screen-editable';
import { uploadsRoot } from '@/lib/uploads';
import { IngestError } from './errors';
import { candidateRows, type PreparedFrame } from './prepare';

export type CreateDesignTarget =
  | { kind: 'existing'; screenId: string }
  | { kind: 'new'; projectId: string; code: string; name: string };

export interface CreateDesignInput {
  /** Who is importing; attributed on the realtime events. */
  actor: ActorRef;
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
const CODE_TAKEN = 'That screen code is already used in this project.';

export async function createDesignFromFrame(input: CreateDesignInput): Promise<CreateDesignResult> {
  const { target, fileKey, prepared, image, hashes } = input;
  const { frame } = prepared;

  // Cheap refusals before the PNG write. They are not the guarantee -- assertScreenEditable inside
  // the transaction and the unique indexes still decide when two requests race -- they only keep
  // the common case from leaving an orphan file behind.
  let screenId: string;
  if (target.kind === 'existing') {
    const screen = await prisma.screen.findUniqueOrThrow({ where: { id: target.screenId }, select: { id: true, status: true } });
    if (screen.status === 'approved') throw new ScreenLockedError();
    const duplicate = await prisma.design.findFirst({
      where: { screenId: screen.id, figmaFileKey: fileKey, figmaNodeId: frame.id },
      select: { id: true },
    });
    if (duplicate) throw new IngestError('duplicate', DUPLICATE);
    screenId = screen.id;
  } else {
    const taken = await prisma.screen.findUnique({
      where: { projectId_screenId: { projectId: target.projectId, screenId: target.code } },
      select: { id: true },
    });
    if (taken) throw new IngestError('screen_code_taken', CODE_TAKEN);
    // Generated up front, like the design id: the PNG's directory is named after the screen.
    screenId = randomUUID();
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
      let projectId: string;
      if (target.kind === 'existing') {
        await assertScreenEditable(tx, screenId);
        projectId = (await tx.screen.findUniqueOrThrow({ where: { id: screenId }, select: { projectId: true } })).projectId;
      } else {
        await tx.screen.create({ data: { id: screenId, projectId: target.projectId, screenId: target.code, name: target.name } });
        projectId = target.projectId;
        await publishScreenEvent(tx, { projectId, screenId, kind: 'screen.changed', actor: input.actor });
      }

      // Computed inside the transaction so two concurrent imports on the same screen see each
      // other's committed row -- worst case under a true race is a duplicate order value (a
      // sort-key tie), never two designs overwriting each other's position.
      const maxOrder = await tx.design.aggregate({ where: { screenId }, _max: { order: true } });
      const order = (maxOrder._max.order ?? -1) + 1;

      await tx.design.create({
        data: {
          id: designId,
          screenId,
          label: input.label || frame.name,
          order,
          figmaFileKey: fileKey,
          figmaNodeId: frame.id,
          backgroundImage: `/api/screens/${screenId}/designs/${designId}/background`,
          width: prepared.width,
          height: prepared.height,
        },
      });
      const snapshot = await tx.figmaSnapshot.create({
        data: {
          designId,
          fileKey,
          frameNodeId: frame.id,
          structureHash: hashes?.structure ?? null,
          visualHash: hashes?.visual ?? null,
        },
      });
      await tx.figmaCandidate.createMany({
        data: candidateRows(prepared.candidates).map((row) => ({ ...row, snapshotId: snapshot.id })),
      });
      await publishScreenEvent(tx, { projectId, screenId, kind: 'design.changed', actor: input.actor });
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
