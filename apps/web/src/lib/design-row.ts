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
  width: number;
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
    width: design.width,
    candidateCount: design.figmaSnapshot?._count.candidates ?? 0,
    anchoredCount: design._count.nodes,
    // Only a Figma-imported design can be diffed against Figma; HTML designs also carry a
    // snapshot (their candidate pool) but have nothing to check.
    canCheckDrift: design.source === 'figma' && !!design.figmaSnapshot,
    lastCheckedAt: design.figmaSnapshot?.lastCheckedAt?.toISOString() ?? null,
    driftSummary: (design.figmaSnapshot?.driftSummary as DriftSummary | null) ?? null,
  };
}

/** Reconciles the manager's local rows with a refreshed `incoming` list: rows that are gone are
 * dropped, new ones appended in incoming order, and every surviving row is kept as is (it may
 * hold a pending rename, reorder or drift result the server data does not know about). Returns
 * `current` itself when nothing changed. */
export function mergeDesignRows(current: DesignRow[], incoming: DesignRow[]): DesignRow[] {
  const incomingIds = new Set(incoming.map((d) => d.id));
  const currentIds = new Set(current.map((d) => d.id));
  const kept = current.filter((d) => incomingIds.has(d.id));
  const added = incoming.filter((d) => !currentIds.has(d.id));
  if (kept.length === current.length && added.length === 0) return current;
  return [...kept, ...added];
}
