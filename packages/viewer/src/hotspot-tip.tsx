import { nodeCode } from './node-code';
import type { UiLocale, SpecNode } from '@canonspec/shared';

export interface HotspotTipProps {
  nodes: SpecNode[];
  hoverId: string | null;
  activeNodeId: string | null;
  /** Per-node hue (badge-hues.ts), so the number here matches the chip on the stage. */
  hueById: Map<string, number>;
  // A content language of the project's, from SpecBundle.languages -- not one of the app's own.
  lang: string;
}

// Clearance above a node, in px. The badge chip is 18px centred on the node's top-left
// corner (see .sv-badge), so it sticks 9px above the node's top edge -- a tooltip flipped
// above has to clear that or it lands on the very number it is explaining.
const ABOVE_GAP_PX = 12;
const BELOW_GAP_PX = 6;
// Past this much of the stage height, a tooltip placed below would be cut off by
// .sv-stage's overflow:hidden, so it flips above instead.
const FLIP_ABOVE_BELOW = 0.85;

/**
 * The hovered node's number and name, shown on the stage so a reader can scan a design
 * without opening each item. Hover comes from hitTest (topmost-smallest) or the chip under the pointer, not CSS :hover,
 * so this follows the same `hoverId` the hotspot highlight does.
 *
 * Rendered as a SIBLING of the hotspot buttons, never a child: hotspots inside an open
 * spotlight carry the pop-out scale (.sv-hotspot.nested), and a tooltip parented to one
 * would be scaled along with it.
 *
 * Both flips are pure functions of the bbox, so nothing here measures the DOM -- the same
 * reason calloutLayout picks its side from the node's position rather than from a rendered
 * width. Anchoring to whichever edge faces the middle of the stage means the box always
 * grows inward and cannot be clipped, whatever the text turns out to be.
 */
export function HotspotTip({ nodes, hoverId, activeNodeId, hueById, lang }: HotspotTipProps) {
  // The active node already has its full spec open in the callout card (Explore) or its row
  // highlighted (Table); a tooltip there would only cover the reveal it duplicates.
  if (!hoverId || hoverId === activeNodeId) return null;
  const node = nodes.find((n) => n.id === hoverId);
  if (!node) return null;

  const { x, y, w, h } = node.bbox;
  const anchorRight = x + w / 2 > 0.5;
  const flipAbove = y + h > FLIP_ABOVE_BELOW;

  const style: Record<string, string> = anchorRight
    ? { right: `${(1 - (x + w)) * 100}%` }
    : { left: `${x * 100}%` };
  if (flipAbove) {
    style.bottom = `${(1 - y) * 100}%`;
    style.marginBottom = `${ABOVE_GAP_PX}px`;
  } else {
    style.top = `${(y + h) * 100}%`;
    style.marginTop = `${BELOW_GAP_PX}px`;
  }

  // aria-hidden: each hotspot button already carries `${badge}. ${name}` as its accessible
  // name, so announcing this too would just say everything twice.
  return (
    <div className="sv-tip" style={style} aria-hidden="true">
      <span className={`sv-tip-num sv-hue-${hueById.get(node.id) ?? 0}`}>{nodeCode(node)}</span>
      {node.name[lang]}
    </div>
  );
}
