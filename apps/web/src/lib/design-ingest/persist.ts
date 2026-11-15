// Persistence shared by every way of creating a design (Figma frame, uploaded image, HTML file).
// insertDesignWithPool runs inside a transaction owned by the caller so several designs can be
// created atomically. writeFilesThenTransact is the ordering every creator follows: files on disk
// BEFORE the transaction, removed again if it rolls back.
import 'server-only';
import { randomUUID } from 'node:crypto';
import { link, mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DesignSource, ExtractedNode, FrameHashes } from '@screen-spec/shared';
import { poolOf, recordRevisionInTx, type RecordedRevision, type RevisionImage, type RevisionVia } from '@/lib/design-history/record';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { publishScreenEvent } from '@/lib/realtime/publish';
import type { ActorRef } from '@/lib/realtime/protocol';
import { assertScreenEditable, ScreenLockedError } from '@/lib/screen-editable';
import { IngestError } from './errors';
import { candidateRows } from './prepare';

export type CreateDesignTarget =
  | { kind: 'existing'; screenId: string }
  | { kind: 'new'; projectId: string; code: string; name: string };

export const CODE_TAKEN = 'That screen code is already used in this project.';

export interface DesignRow {
  designId: string;
  screenId: string;
  label: string;
  order: number;
  source: DesignSource;
  sourceHash: string | null;
  figma: { fileKey: string; frameNodeId: string; hashes: FrameHashes | null } | null;
  width: number;
  height: number;
  /** null = no snapshot; [] = an empty snapshot (HTML with zero suggestions is not a refusal). */
  candidates: ExtractedNode[] | null;
  /** The design's 'created' revision (design history). */
  revision: CreatedRevision;
}

export interface CreatedRevision {
  /** From stageRevisionImage, written with the design's other files before the transaction. */
  image: RevisionImage;
  via: RevisionVia;
  actorId: string | null;
  /** HTML only: the section's exact render label and the CSS width it was rendered at. */
  sectionLabel: string | null;
  renderWidth: number | null;
}

/** Computed inside the transaction so concurrent imports see each other's committed row -- worst
 * case under a true race is a duplicate order value (a sort-key tie), never an overwrite. */
export async function nextDesignOrder(tx: PrismaTx, screenId: string): Promise<number> {
  const max = await tx.design.aggregate({ where: { screenId }, _max: { order: true } });
  return (max._max.order ?? -1) + 1;
}

/** Inserts the design, its pool and its first revision. `snapshotId` is null when the row has no
 * candidates; pass `revision` to settleRevisionImages after commit. */
export async function insertDesignWithPool(tx: PrismaTx, row: DesignRow): Promise<{ snapshotId: string | null; revision: RecordedRevision | null }> {
  await tx.design.create({
    data: {
      id: row.designId,
      screenId: row.screenId,
      label: row.label,
      order: row.order,
      source: row.source,
      sourceHash: row.sourceHash,
      figmaFileKey: row.figma?.fileKey ?? null,
      figmaNodeId: row.figma?.frameNodeId ?? null,
      backgroundImage: `/api/screens/${row.screenId}/designs/${row.designId}/background`,
      width: row.width,
      height: row.height,
    },
  });
  const revision = await recordRevisionInTx(tx, {
    designId: row.designId,
    screenId: row.screenId,
    label: row.label,
    kind: 'created',
    via: row.revision.via,
    actorId: row.revision.actorId,
    width: row.width,
    height: row.height,
    sourceHash: row.sourceHash,
    sectionLabel: row.revision.sectionLabel,
    renderWidth: row.revision.renderWidth,
    pool: poolOf(row.candidates ?? []),
    image: row.revision.image,
  });
  if (row.candidates === null) return { snapshotId: null, revision };
  const snapshot = await tx.figmaSnapshot.create({
    data: {
      designId: row.designId,
      fileKey: row.figma?.fileKey ?? null,
      frameNodeId: row.figma?.frameNodeId ?? null,
      structureHash: row.figma?.hashes?.structure ?? null,
      visualHash: row.figma?.hashes?.visual ?? null,
    },
  });
  await tx.figmaCandidate.createMany({
    data: candidateRows(row.candidates).map((c) => ({ ...c, snapshotId: snapshot.id })),
  });
  return { snapshotId: snapshot.id, revision };
}

/** Cheap refusals before any file is written. They are not the guarantee -- assertScreenEditable
 * inside the transaction and the unique indexes still decide when requests race -- they only keep
 * the common case from leaving an orphan file behind. For a new screen the id is generated up
 * front because the PNG's directory is named after it. */
export async function resolveTarget(target: CreateDesignTarget): Promise<{ screenId: string; isNew: boolean }> {
  if (target.kind === 'existing') {
    const screen = await prisma.screen.findUniqueOrThrow({ where: { id: target.screenId }, select: { id: true, status: true } });
    if (screen.status === 'approved') throw new ScreenLockedError();
    return { screenId: screen.id, isNew: false };
  }
  const taken = await prisma.screen.findUnique({
    where: { projectId_screenId: { projectId: target.projectId, screenId: target.code } },
    select: { id: true },
  });
  if (taken) throw new IngestError('screen_code_taken', CODE_TAKEN);
  return { screenId: randomUUID(), isNew: true };
}

/** In-transaction half of resolveTarget: lock check for an existing screen, create (and announce)
 * a new one. Returns the screen's project for the caller's own realtime events. */
export async function prepareScreenInTx(tx: PrismaTx, target: CreateDesignTarget, screenId: string, actor: ActorRef): Promise<{ projectId: string }> {
  if (target.kind === 'existing') {
    await assertScreenEditable(tx, screenId);
    const { projectId } = await tx.screen.findUniqueOrThrow({ where: { id: screenId }, select: { projectId: true } });
    return { projectId };
  }
  await tx.screen.create({ data: { id: screenId, projectId: target.projectId, screenId: target.code, name: target.name } });
  await publishScreenEvent(tx, { projectId: target.projectId, screenId, kind: 'screen.changed', actor });
  return { projectId: target.projectId };
}

export interface StagedFile {
  path: string;
  data: Buffer;
  /** Content-addressed (its name is a hash of `data`): an existing file already holds these bytes,
   * so it is kept as is and never removed by this call. Written whole or not at all. */
  shared?: boolean;
}

/** Writes `files`, then runs `work` in one transaction. If a write or the transaction fails, every
 * file this call created is removed before the error is rethrown: the DB never claims a file that
 * is not on disk, and a failed attempt leaves no new file behind. */
export async function writeFilesThenTransact<T>(files: readonly StagedFile[], work: (tx: PrismaTx) => Promise<T>): Promise<T> {
  const created: string[] = [];
  try {
    for (const file of files) {
      await mkdir(path.dirname(file.path), { recursive: true });
      if (file.shared) {
        if (await writeIfAbsent(file.path, file.data)) created.push(file.path);
      } else {
        created.push(file.path); // a failed write can still leave a partial file
        await writeFile(file.path, file.data);
      }
    }
    return await prisma.$transaction(work, { timeout: 20_000 });
  } catch (err) {
    await Promise.all(created.map((filePath) => unlink(filePath).catch(() => {})));
    throw err;
  }
}

/** Writes to a temp file and hard-links it into place, so the final name never holds a partial
 * file and an existing one is never overwritten. False = it already existed. */
async function writeIfAbsent(filePath: string, data: Buffer): Promise<boolean> {
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, data);
    await link(tmp, filePath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  } finally {
    await unlink(tmp).catch(() => {});
  }
}
