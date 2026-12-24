import { nodeCode } from './node-code';
import { useMemo, useRef } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { SpecNode } from '@canonspec/shared';
import { focusTagPlacement, withFocusRect, type FocusTagPlacement, type StagePx } from './focus-rect';
import { toRectPercent } from './scale';
import type { StageSize } from './use-badge-layout';

const UNMEASURED_PLACEMENT: FocusTagPlacement = { vertical: 'above', horizontal: 'left', maxWidthPx: 200 };

/**
 * The active node with its bbox swapped for its focus rect (focus-rect.ts), plus the
 * on-screen stage size that rect was computed against. Every spotlight consumer -- the sharp
 * reveal's clip-path and origin, the frame, nestedHotspotOrigin, the callout connector --
 * takes this node instead of the raw active node, so they all agree on one rect.
 *
 * The stage's LAYOUT size comes from clientWidth/clientHeight (transform-independent) times
 * the zoom scale, not from `stageSize`: that one is a getBoundingClientRect reading, which
 * would already include the zoom if the ResizeObserver happened to fire while zoomed.
 * `stageSize` is still a dependency -- it is what changes when the stage is resized -- and
 * doubles as the "has been measured" gate, so before the first measurement this falls back
 * to the raw bbox exactly as badge de-collision does.
 */
export function useFocusNode(
  stageRef: RefObject<HTMLDivElement>,
  stageSize: StageSize | null,
  activeNode: SpecNode | null,
  zoomScale: number,
): { focusNode: SpecNode | null; stagePx: StagePx | null; placement: FocusTagPlacement | null } {
  return useMemo(() => {
    const el = stageRef.current;
    const stagePx =
      stageSize && el && el.clientWidth > 0 && el.clientHeight > 0
        ? { width: el.clientWidth * zoomScale, height: el.clientHeight * zoomScale }
        : null;
    const focusNode = withFocusRect(activeNode, stagePx);
    // Shared by the frame/tag (SpotFocus) and the reveal's corner radii (spotlightClipPath).
    const placement = focusNode ? (stagePx ? focusTagPlacement(focusNode.bbox, stagePx) : UNMEASURED_PLACEMENT) : null;
    return { focusNode, stagePx, placement };
  }, [stageRef, stageSize, activeNode, zoomScale]);
}

export interface SpotFocusProps {
  /** The focus node from useFocusNode -- NOT the raw active node. */
  node: SpecNode | null;
  /** From useFocusNode. */
  placement: FocusTagPlacement | null;
  /** The open node's anchor hue (badge-hues.ts), so it keeps the colour it had while browsing. */
  hue: number | undefined;
  // A content language of the project's, from SpecBundle.languages -- not one of the app's own.
  lang: string;
}

/**
 * The active item's frame and the name tag attached flush to it. Always rendered (the frame
 * fades in and out on .spotlight), the tag only while something is open.
 *
 * The tag is a CHILD of the frame on purpose: it rides the frame's left/top/width/height
 * transition for free when the reader steps to the next item, with no measuring. It undoes
 * the frame's 1.05 pop-out and the zoom in CSS (see .sv-focus-tag), so it keeps one screen size.
 *
 * aria-hidden: the hotspot button already carries `${badge}. ${name}` as its accessible name.
 */
export function SpotFocus({ node, placement, hue, lang }: SpotFocusProps) {
  const name = node?.name[lang]?.trim();
  // Kept after the item closes: the frame fades out over .3s, and dropping the hue class at
  // the same moment would flash it to the fallback accent on the way out.
  const lastHue = useRef<number | undefined>(undefined);
  if (hue !== undefined) lastHue.current = hue;
  const hueClass = lastHue.current !== undefined ? ` sv-hue-${lastHue.current}` : '';
  const frameClass = (placement ? ` tag-${placement.vertical}-${placement.horizontal}` : '') + hueClass;
  return (
    <div className={`sv-spot-frame${frameClass}`} style={node ? toRectPercent(node.bbox) : undefined}>
      {node && placement && (
        <span
          className={`sv-focus-tag ${placement.vertical} ${placement.horizontal}${name ? '' : ' num-only'}`}
          style={{ maxWidth: `${placement.maxWidthPx}px` }}
          aria-hidden="true"
        >
          <span className="sv-focus-tag-num">
            {/* Keyed on the node so stepping to another item remounts it and the pulse replays;
                a kept element would have finished its animation on the first item. */}
            <span key={node.id} className="sv-focus-ping" />
            {nodeCode(node)}
          </span>
          {name && <span className="sv-focus-tag-name">{name}</span>}
        </span>
      )}
    </div>
  );
}
