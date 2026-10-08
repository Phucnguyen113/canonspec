import type { BadgePlacement } from '@screen-spec/shared';
import type { StageSize } from './use-badge-layout';

export interface BadgeLeadersProps {
  placements: BadgePlacement[];
  stageSize: StageSize | null;
  /** Node whose leader is brought to full opacity -- the hovered or active hotspot. */
  highlightId: string | null;
  /** Per-node hue (badge-hues.ts), so each line matches its own chip and box. */
  hueById: Map<string, number>;
}

/**
 * Hairlines tethering de-collided chips back to the bbox corner they belong to. Without
 * them a chip that moved is just a number floating near two candidate boxes.
 *
 * Rendered BEFORE the hotspot buttons on purpose: the chips live inside those buttons, so
 * later DOM paints on top and each opaque chip covers the end of its own line. That is also
 * why the line runs all the way to the chip centre rather than stopping at its edge.
 *
 * The viewBox is the stage's measured pixel size, the same space `layoutBadges` worked in,
 * so no coordinate conversion happens here at all.
 */
export function BadgeLeaders({ placements, stageSize, highlightId, hueById }: BadgeLeadersProps) {
  if (!stageSize || placements.length === 0) return null;
  return (
    <svg
      className="sv-badge-leaders"
      viewBox={`0 0 ${stageSize.width} ${stageSize.height}`}
      aria-hidden="true"
    >
      {placements.map((p) => (
        <line
          key={p.id}
          className={`sv-hue-${hueById.get(p.id) ?? 0}${p.id === highlightId ? ' hover' : ''}`}
          x1={p.anchorX}
          y1={p.anchorY}
          x2={p.cx}
          y2={p.cy}
        />
      ))}
    </svg>
  );
}
