// Frame -> what persisting needs: the extracted pool and the design's pixel size. Pure and cheap,
// so callers run it BEFORE paying for an image (REST render, or the plugin's upload check) and a
// frame with nothing to anchor is refused early.
import 'server-only';
import { extractNodes, type ExtractedNode, type FigmaNode } from '@screen-spec/shared';
import type { Prisma } from '@/generated/prisma/client';
import { IMAGE_SCALE } from '@/lib/figma/client';
import { IngestError } from './errors';

export interface PreparedFrame {
  frame: FigmaNode;
  candidates: ExtractedNode[];
  totalNodes: number;
  /** Design.width/height: frame bbox x IMAGE_SCALE, rounded -- Prisma silently truncates a
   * fractional number into an Int column, and absoluteBoundingBox can be fractional. */
  width: number;
  height: number;
}

export function prepareFrame(frame: FigmaNode): PreparedFrame {
  const box = frame.absoluteBoundingBox;
  if (!box) throw new IngestError('no_bbox', `Frame "${frame.name}" has no bounding box in Figma.`);
  const { candidates, totalNodes } = extractNodes(frame);
  if (candidates.length === 0) {
    throw new IngestError('no_candidates', `No spec-worthy nodes found in "${frame.name}" (0 of ${totalNodes} nodes matched).`);
  }
  return {
    frame,
    candidates,
    totalNodes,
    width: Math.round(box.width * IMAGE_SCALE),
    height: Math.round(box.height * IMAGE_SCALE),
  };
}

/** FigmaCandidate rows for a pool (without snapshotId). Candidates reference each other by raw
 * Figma id (nestedInFigmaId/collapsedIntoFigmaId), so no row-id resolution is needed here. */
export function candidateRows(candidates: ExtractedNode[]) {
  return candidates.map((c) => ({
    figmaNodeId: c.figmaNodeId,
    figmaName: c.figmaName,
    textContent: c.textContent,
    bbox: c.bbox as unknown as Prisma.InputJsonValue,
    zOrder: c.zOrder,
    badge: c.badge,
    itemType: c.itemType,
    figmaComponentId: c.figmaComponentId,
    nestedInFigmaId: c.nestedInFigmaId,
    collapsed: c.collapsed ?? false,
    collapsedIntoFigmaId: c.collapsedIntoFigmaId,
    contentSig: c.contentSig ?? null,
  }));
}
