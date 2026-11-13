import type { DesignSource } from '@screen-spec/shared';
import type { DesignRow } from '@/components/design-manager';
import type { DriftSummary } from '@/lib/actions/design-drift';

/** The Design columns and counts the import page selects (see its prisma include). */
export interface DesignWithCounts {
  id: string;
  label: string;
  order: number;
  backgroundImage: string;
  source: string;
  figmaSnapshot: { _count: { candidates: number }; lastCheckedAt: Date | null; driftSummary: unknown } | null;
  _count: { nodes: number };
}

export function toDesignRow(design: DesignWithCounts): DesignRow {
  return {
    id: design.id,
    label: design.label,
    order: design.order,
    backgroundImage: design.backgroundImage,
    source: design.source as DesignSource,
    candidateCount: design.figmaSnapshot?._count.candidates ?? 0,
    anchoredCount: design._count.nodes,
    // Only a Figma-imported design can be diffed against Figma; HTML designs also carry a
    // snapshot (their candidate pool) but have nothing to check.
    canCheckDrift: design.source === 'figma' && !!design.figmaSnapshot,
    lastCheckedAt: design.figmaSnapshot?.lastCheckedAt?.toISOString() ?? null,
    driftSummary: (design.figmaSnapshot?.driftSummary as DriftSummary | null) ?? null,
  };
}
