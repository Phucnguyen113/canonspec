import type { BBoxPercent, SpecNode } from '@canonspec/shared';

// The active item's frame is never smaller than this on screen, whatever its bbox. Every
// other focus cue (the sharp reveal, the frame, the pop-out lift) used to be bbox-sized, so a
// 9px icon got a 9px cue and the reader could not find what was open. See
// docs/archive/superpowers/specs/2026-10-02-viewer-focus-state-design.md.
export const FOCUS_MIN_PX = 32;
// Must match .sv-focus-tag's height and max-width in styles.ts. Placement is decided from
// these constants rather than from a measured tag, the same way hotspot-tip.tsx picks its
// side from the bbox alone -- nothing here touches the DOM.
export const FOCUS_TAG_HEIGHT_PX = 20;
export const FOCUS_TAG_MAX_WIDTH_PX = 200;
// Must match --sv-spot-scale in styles.ts: the frame grows by this about its own centre while
// a spotlight is open, so the room around it is that much smaller than the bbox suggests.
export const SPOT_SCALE = 1.05;

/** The stage's size ON SCREEN (layout size x zoom), in CSS px. */
export interface StagePx {
  width: number;
  height: number;
}

function expandAxis(start: number, size: number, minFrac: number): [number, number] {
  if (size >= minFrac) return [start, size];
  const want = Math.min(1, minFrac);
  const centre = start + size / 2;
  const s = Math.min(Math.max(centre - want / 2, 0), 1 - want);
  return [s, want];
}

/**
 * The rect the focus cues use for the active item: its bbox, grown on any axis that is under
 * `minPx` on screen, around the bbox centre, then shifted (not shrunk) back inside the stage.
 * Returns the input object itself when nothing needed growing, so memoised consumers keep a
 * stable identity for the common case of an already-large bbox.
 */
export function focusRect(bbox: BBoxPercent, stagePx: StagePx, minPx = FOCUS_MIN_PX): BBoxPercent {
  if (stagePx.width <= 0 || stagePx.height <= 0) return bbox;
  const [x, w] = expandAxis(bbox.x, bbox.w, minPx / stagePx.width);
  const [y, h] = expandAxis(bbox.y, bbox.h, minPx / stagePx.height);
  if (x === bbox.x && w === bbox.w && y === bbox.y && h === bbox.h) return bbox;
  return { x, y, w, h };
}

/** `node` with its bbox replaced by its focus rect; `node` itself when that changes nothing. */
export function withFocusRect(node: SpecNode | null, stagePx: StagePx | null): SpecNode | null {
  if (!node || !stagePx) return node;
  const bbox = focusRect(node.bbox, stagePx);
  return bbox === node.bbox ? node : { ...node, bbox };
}

export type FocusTagVertical = 'above' | 'below' | 'inside';
export type FocusTagHorizontal = 'left' | 'right';
export interface FocusTagPlacement {
  vertical: FocusTagVertical;
  horizontal: FocusTagHorizontal;
  /** Widest the tag may be on screen px: FOCUS_TAG_MAX_WIDTH_PX, or less where the chosen side is tight. */
  maxWidthPx: number;
}

/**
 * Which frame edge the name tag attaches to. Above-left by default; below when the stage has
 * no room above the (scaled) frame; inside the frame's top edge when it has room on neither
 * side (a container as tall as the design), since .sv-stage's overflow:hidden would otherwise
 * clip it. Right-aligned when a full-width tag starting at the frame's left edge would run
 * past the stage right edge AND the left side has more room; when neither side fits a full
 * tag the roomier one wins and `maxWidthPx` caps the tag to it (the name ellipsises, the number
 * pill at the tag's inner end stays on the stage).
 */
export function focusTagPlacement(rect: BBoxPercent, stagePx: StagePx): FocusTagPlacement {
  const growY = ((SPOT_SCALE - 1) / 2) * rect.h * stagePx.height;
  const growX = ((SPOT_SCALE - 1) / 2) * rect.w * stagePx.width;
  const roomAbove = rect.y * stagePx.height - growY;
  const roomBelow = (1 - rect.y - rect.h) * stagePx.height - growY;
  const vertical: FocusTagVertical =
    roomAbove >= FOCUS_TAG_HEIGHT_PX ? 'above' : roomBelow >= FOCUS_TAG_HEIGHT_PX ? 'below' : 'inside';
  const frameLeft = rect.x * stagePx.width - growX;
  const roomRight = stagePx.width - frameLeft;
  const roomLeft = rect.x * stagePx.width + rect.w * stagePx.width + growX;
  const horizontal: FocusTagHorizontal =
    roomRight >= FOCUS_TAG_MAX_WIDTH_PX ? 'left' : roomLeft >= FOCUS_TAG_MAX_WIDTH_PX ? 'right' : roomRight >= roomLeft ? 'left' : 'right';
  const room = horizontal === 'left' ? roomRight : roomLeft;
  return { vertical, horizontal, maxWidthPx: Math.max(0, Math.min(FOCUS_TAG_MAX_WIDTH_PX, room)) };
}
