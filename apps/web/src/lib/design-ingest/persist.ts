// Persistence shared by every way of creating a design (Figma frame, uploaded image, HTML file).
// insertDesignWithPool runs inside a transaction owned by the caller so several designs can be
// created atomically; the caller is also responsible for writing the PNG BEFORE the transaction
// and deleting it if the transaction rolls back.
import 'server-only';
import { randomUUID } from 'node:crypto';
import type { DesignSource, ExtractedNode, FrameHashes } from '@screen-spec/shared';
import { prisma, type PrismaTx } from '@/lib/prisma';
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
}

/** Computed inside the transaction so concurrent imports see each other's committed row -- worst
 * case under a true race is a duplicate order value (a sort-key tie), never an overwrite. */
export async function nextDesignOrder(tx: PrismaTx, screenId: string): Promise<number> {
  const max = await tx.design.aggregate({ where: { screenId }, _max: { order: true } });
  return (max._max.order ?? -1) + 1;
}

export async function insertDesignWithPool(tx: PrismaTx, row: DesignRow): Promise<void> {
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
  if (row.candidates === null) return;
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

/** In-transaction half of resolveTarget: lock check for an existing screen, create for a new one. */
export async function prepareScreenInTx(tx: PrismaTx, target: CreateDesignTarget, screenId: string): Promise<void> {
  if (target.kind === 'existing') {
    await assertScreenEditable(tx, screenId);
  } else {
    await tx.screen.create({ data: { id: screenId, projectId: target.projectId, screenId: target.code, name: target.name } });
  }
}
