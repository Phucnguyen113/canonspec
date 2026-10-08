// Plain mapping helper for the hidden Figma candidate pool, same rationale as node-dto.ts:
// kept out of any 'use server' actions file so it can stay a synchronous mapper.
import type { BBoxPercent } from '@screen-spec/shared';

export interface CandidateDTO {
  id: string;
  figmaNodeId: string;
  figmaName: string;
  itemType: string;
  textContent: string | null;
  bbox: BBoxPercent;
  zOrder: number;
  badge: number;
  figmaComponentId: string | null;
  nestedInFigmaId: string | null;
  collapsed: boolean;
  collapsedIntoFigmaId: string | null;
}

export function toCandidateDTO(candidate: {
  id: string;
  figmaNodeId: string;
  figmaName: string;
  itemType: string;
  textContent: string | null;
  bbox: unknown;
  zOrder: number;
  badge: number;
  figmaComponentId: string | null;
  nestedInFigmaId: string | null;
  collapsed: boolean;
  collapsedIntoFigmaId: string | null;
}): CandidateDTO {
  return {
    id: candidate.id,
    figmaNodeId: candidate.figmaNodeId,
    figmaName: candidate.figmaName,
    itemType: candidate.itemType,
    textContent: candidate.textContent,
    bbox: candidate.bbox as BBoxPercent,
    zOrder: candidate.zOrder,
    badge: candidate.badge,
    figmaComponentId: candidate.figmaComponentId,
    nestedInFigmaId: candidate.nestedInFigmaId,
    collapsed: candidate.collapsed,
    collapsedIntoFigmaId: candidate.collapsedIntoFigmaId,
  };
}
