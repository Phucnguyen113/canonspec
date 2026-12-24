// Design images of an imported screen bundle: staged before the transaction (prepareImport), then
// written as design rows inside it (applyDesigns).
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { poolOf, recordOverwriteInTx, stageBaselineImage, stageRevisionImage, type RecordedRevision, type RevisionImage } from '@/lib/design-history/record';
import { toPng } from '@/lib/design-ingest/image';
import { capLabel } from '@/lib/design-ingest/html/limits';
import { insertDesignWithPool, nextDesignOrder, type StagedFile } from '@/lib/design-ingest/persist';
import type { SessionUser } from '@/lib/auth-guard';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { designImagePath } from '@/lib/uploads';
import { ImportRefusedError, type ScreenImportResult } from './apply-screen';
import type { ScreenBundle } from './bundle-schema';

interface PreparedDesign {
  key: string;
  action: 'create' | 'replace' | 'keep';
  designId: string;
  label: string;
  sha256: string;
  width: number;
  height: number;
  revisionImage?: RevisionImage;
  baseline?: RevisionImage | null;
  /** Replace only: the new image, renamed over the design's file after commit. */
  tmpPath?: string;
  finalPath?: string;
}

export interface PreparedImport {
  screenDbId: string;
  designs: Map<string, PreparedDesign>;
  files: StagedFile[];
}

const sha256Hex = (data: Buffer) => createHash('sha256').update(data).digest('hex');

export async function prepareImport(projectId: string, bundle: ScreenBundle): Promise<PreparedImport> {
  const existing = await prisma.screen.findUnique({
    where: { projectId_screenId: { projectId, screenId: bundle.screen.screenId } },
    select: { id: true, designs: { where: { externalKey: { not: null } }, select: { id: true, externalKey: true, importHash: true } } },
  });
  const screenDbId = existing?.id ?? randomUUID();
  const byKey = new Map((existing?.designs ?? []).map((d) => [d.externalKey as string, d]));
  const designs = new Map<string, PreparedDesign>();
  const files: StagedFile[] = [];
  for (const d of bundle.designs) {
    const bytes = Buffer.from(d.imageBase64, 'base64');
    if (sha256Hex(bytes) !== d.sha256) throw new ImportRefusedError(`Design "${d.key}": the image does not match its sha256.`);
    const current = byKey.get(d.key);
    if (current?.importHash === d.sha256) {
      designs.set(d.key, { key: d.key, action: 'keep', designId: current.id, label: d.label, sha256: d.sha256, width: 0, height: 0 });
      continue;
    }
    const { png, width, height } = await toPng(bytes);
    const revisionImage = stageRevisionImage(screenDbId, png);
    if (current) {
      const finalPath = designImagePath(screenDbId, current.id);
      const tmpPath = `${finalPath}.${randomUUID()}.tmp.png`;
      const baseline = await stageBaselineImage(screenDbId, current.id);
      files.push({ path: tmpPath, data: png }, revisionImage, ...(baseline ? [baseline] : []));
      designs.set(d.key, { key: d.key, action: 'replace', designId: current.id, label: d.label, sha256: d.sha256, width, height, revisionImage, baseline, tmpPath, finalPath });
    } else {
      const designId = randomUUID();
      files.push({ path: designImagePath(screenDbId, designId), data: png }, revisionImage);
      designs.set(d.key, { key: d.key, action: 'create', designId, label: d.label, sha256: d.sha256, width, height, revisionImage });
    }
  }
  return { screenDbId, designs, files };
}

/** The design rows, by key. Returns every keyed design of the screen (in the file or kept). */
export async function applyDesigns(ctx: {
  tx: PrismaTx;
  actor: SessionUser;
  screenDbId: string;
  bundle: ScreenBundle;
  prepared: PreparedImport | undefined;
  recordedRevisions: RecordedRevision[];
  result: ScreenImportResult;
}): Promise<Map<string, { id: string; externalKey: string | null }>> {
  const { tx, actor, screenDbId, bundle, prepared, recordedRevisions, result } = ctx;
  const { counts } = result;
  const via = 'agent' as const;

  const designByKey = new Map<string, { id: string; externalKey: string | null }>();
  for (const d of bundle.designs) {
    const prep = prepared?.designs.get(d.key);
    if (!prep) throw new Error(`applyScreenBundle: design "${d.key}" was not prepared (use importScreenBundle)`);
    if (prep.action === 'keep') {
      const row = await tx.design.findUniqueOrThrow({ where: { id: prep.designId } });
      if (row.label !== capLabel(d.label.trim()) && d.label.trim()) {
        await tx.design.update({ where: { id: row.id }, data: { label: capLabel(d.label.trim()) } });
        counts.designs.updated++;
      } else counts.designs.unchanged++;
    } else if (prep.action === 'create') {
      const label = capLabel(d.label.trim()) || d.key;
      const { revision } = await insertDesignWithPool(tx, {
        designId: prep.designId,
        screenId: screenDbId,
        label,
        order: await nextDesignOrder(tx, screenDbId),
        source: 'image',
        sourceHash: null,
        figma: null,
        width: prep.width,
        height: prep.height,
        candidates: null,
        revision: { image: prep.revisionImage!, via, actorId: actor.id, sectionLabel: null, renderWidth: null },
      });
      if (revision) recordedRevisions.push(revision);
      await tx.design.update({ where: { id: prep.designId }, data: { externalKey: d.key, importHash: prep.sha256 } });
      counts.designs.created++;
    } else {
      const label = capLabel(d.label.trim()) || d.key;
      const revisions = await recordOverwriteInTx(
        tx,
        {
          designId: prep.designId,
          screenId: screenDbId,
          label,
          kind: 'replaced',
          via,
          actorId: actor.id,
          width: prep.width,
          height: prep.height,
          sourceHash: null,
          sectionLabel: null,
          renderWidth: null,
          pool: poolOf([]),
          image: prep.revisionImage!,
        },
        prep.baseline ?? null,
      );
      recordedRevisions.push(...revisions);
      await tx.design.update({ where: { id: prep.designId }, data: { label, width: prep.width, height: prep.height, importHash: prep.sha256 } });
      counts.designs.updated++;
      result.designsReplaced.push(d.key);
    }
    designByKey.set(d.key, { id: prep.designId, externalKey: d.key });
  }
  const inFileDesigns = new Set(bundle.designs.map((d) => d.key));
  for (const d of await tx.design.findMany({ where: { screenId: screenDbId, externalKey: { not: null } }, select: { id: true, externalKey: true } })) {
    if (!inFileDesigns.has(d.externalKey!)) {
      result.designsNotInFile.push(d.externalKey!);
      designByKey.set(d.externalKey!, d);
    }
  }
  return designByKey;
}
