// Detect-only drift: diff a frame against the saved pool and persist the counts. Moved out of
// lib/actions/design-drift.ts; called by that action (REST frame) and by the plugin's preview
// endpoint (plugin frame). Never touches Node/Design/FigmaCandidate.
import 'server-only';
import {
  diffSnapshot,
  extractNodes,
  toDriftSummary,
  type BBoxPercent,
  type DriftAnchoredItem,
  type DriftPoolCandidate,
  type DriftReport,
  type DriftSummary,
  type FigmaNode,
  type LocMap,
} from '@screen-spec/shared';
import { Prisma } from '@/generated/prisma/client';
import { IMAGE_SCALE } from '@/lib/figma/client';
import { prisma } from '@/lib/prisma';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';
import { IngestError } from './errors';

export interface DriftPreview {
  report: DriftReport;
  summary: DriftSummary;
  checkedAt: Date;
  /** The pool version this preview was computed against -- the plugin sends it back as
   * expectedPoolVersion when the user confirms. */
  poolVersion: Date;
}

export async function previewResync(designId: string, frame: FigmaNode): Promise<DriftPreview> {
  const design = await prisma.design.findUniqueOrThrow({
    where: { id: designId },
    include: { figmaSnapshot: { include: { candidates: true } } },
  });
  if (design.source !== 'figma') throw new IngestError('not_figma', 'This design was not imported from Figma -- nothing to check.');
  const snapshot = design.figmaSnapshot;
  if (!snapshot) throw new IngestError('not_found', 'This design has no saved Figma snapshot -- nothing to check.');
  const frameBBox = frame.absoluteBoundingBox;
  if (!frameBBox) throw new IngestError('no_bbox', `Frame "${frame.name}" has no bounding box in Figma -- cannot check it.`);

  const { candidates: newCandidates } = extractNodes(frame);

  const oldCandidates: DriftPoolCandidate[] = snapshot.candidates.map((c) => ({
    figmaNodeId: c.figmaNodeId,
    bbox: c.bbox as unknown as BBoxPercent,
    textContent: c.textContent,
    itemType: c.itemType,
    nestedInFigmaId: c.nestedInFigmaId,
  }));

  // Every Node anchored on this design -- including anchorStatus 'suggested' (Excel auto-match not
  // yet confirmed), not just 'confirmed': a design that changes before the user confirms a
  // suggested anchor is exactly the case they need to hear about. Filtered on bbox explicitly
  // rather than asserting the anchor invariant, in case of bad data. Including 'suggested' is a
  // deliberate difference from buildBundle (publish contract, confirmed-only): this is an authoring tool.
  const nodeRows = await prisma.node.findMany({
    where: { designId },
    select: { id: true, figmaNodeId: true, itemName: true, bbox: true, textContent: true },
  });
  const primaryLanguage = await primaryLanguageFor(prisma, { designId });
  const anchoredItems: DriftAnchoredItem[] = nodeRows
    .filter((n) => n.bbox !== null)
    .map((n) => ({
      nodeId: n.id,
      figmaNodeId: n.figmaNodeId,
      // Shown to a human in the drift report, so it follows the project's primary language.
      itemLabel: (n.itemName as unknown as LocMap)[primaryLanguage] ?? '',
      bbox: n.bbox as unknown as BBoxPercent,
      textContent: n.textContent,
    }));

  const report = diffSnapshot({
    oldCandidates,
    newCandidates,
    oldFrame: { width: design.width, height: design.height },
    newFrame: { width: Math.round(frameBBox.width * IMAGE_SCALE), height: Math.round(frameBBox.height * IMAGE_SCALE) },
    anchoredItems,
  });

  const summary = toDriftSummary(report);
  const checkedAt = new Date();
  // The only write: 2 metadata columns, always both, every run -- including a clean report, so a
  // badge can never keep showing a stale drift count after the design goes back to matching.
  await prisma.figmaSnapshot.update({
    where: { id: snapshot.id },
    data: { lastCheckedAt: checkedAt, driftSummary: summary as unknown as Prisma.InputJsonValue },
  });

  return { report, summary, checkedAt, poolVersion: snapshot.poolVersion };
}
