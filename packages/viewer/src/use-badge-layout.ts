import { useEffect, useMemo, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { layoutBadges, type BadgePlacement, type SpecNode } from '@screen-spec/shared';
import { assignBadgeHues } from './badge-hues';

// Must match .sv-badge's width/height in styles.ts. The chip's size is fixed in SCREEN
// pixels while the gap between two bbox corners shrinks with the stage, so collisions are a
// function of the rendered stage size -- which is why this is measured rather than derived
// from the design's intrinsic dimensions.
export const BADGE_DIAMETER_PX = 18;
const BADGE_GAP_PX = 2;

export interface StageSize {
  width: number;
  height: number;
}

/**
 * De-collides the badge chips for one stage's nodes, re-running whenever the stage resizes.
 *
 * Returns `null` placements (and an empty leader list) until the stage has been measured, or
 * where there is no ResizeObserver at all -- callers then fall back to drawing each chip on
 * its own corner, which is exactly the pre-de-collision behaviour rather than nothing.
 */
export function useBadgeLayout(stageRef: RefObject<HTMLDivElement>, nodes: SpecNode[]) {
  const [stageSize, setStageSize] = useState<StageSize | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const rect = stage.getBoundingClientRect();
      // Only commit a genuine change: ResizeObserver fires on sub-pixel reflows too, and an
      // unconditional setState on a fresh object would re-run every memo downstream (and the
      // callout's measure-then-position effect) on every one of them.
      setStageSize((prev) =>
        prev && Math.abs(prev.width - rect.width) < 0.5 && Math.abs(prev.height - rect.height) < 0.5
          ? prev
          : { width: rect.width, height: rect.height },
      );
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stageRef]);

  const placements = useMemo<BadgePlacement[]>(() => {
    if (!stageSize || stageSize.width === 0 || stageSize.height === 0) return [];
    return layoutBadges(
      nodes.map((n) => ({ id: n.id, badge: n.badge, bbox: n.bbox })),
      {
        width: stageSize.width,
        height: stageSize.height,
        chipDiameter: BADGE_DIAMETER_PX,
        gap: BADGE_GAP_PX,
      },
    );
  }, [nodes, stageSize]);

  const badgeById = useMemo(() => new Map(placements.map((p) => [p.id, p])), [placements]);
  const leaders = useMemo(() => placements.filter((p) => p.displaced), [placements]);
  // From the nodes alone, not the measured stage: a colour that changed on resize or zoom
  // would make the reader re-learn which box is which.
  const hueById = useMemo(() => assignBadgeHues(nodes), [nodes]);

  return { stageSize, badgeById, leaders, hueById };
}

/**
 * Inline style for a chip inside its hotspot. `.sv-badge` already centres itself on the
 * hotspot's top-left corner (its bbox corner), so the placement only has to contribute the
 * displacement on top of that.
 */
export function badgeStyle(placement: BadgePlacement | undefined, scale = 1) {
  const inv = 1 / scale;
  const hasOffset = placement && (placement.dx !== 0 || placement.dy !== 0);
  if (!hasOffset && scale === 1) return undefined;
  const translate = hasOffset ? `translate(${placement!.dx * inv}px, ${placement!.dy * inv}px) ` : '';
  return { transform: `${translate}scale(${inv})`, transformOrigin: 'center' };
}
