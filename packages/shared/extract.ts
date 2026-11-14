// Figma subtree -> candidate spec-nodes: flatten, auto-filter by type, collapse repeated
// sibling structures (table rows / list items) to one representative each, compute bbox% +
// zOrder + badge. Pure and network-free so it's usable from both the app's import
// service (apps/web/src/lib/figma/client.ts fetches the tree) and unit tests.
//
// Ported from the Phase 1 spike (spike/filter.ts) after its code review fixes: the root
// frame is structurally excluded from candidacy (recursing into `root.children` rather
// than calling flatten on the root itself), not relying on its name accidentally matching
// FRAME_STOPWORDS.
import type { BBoxPercent, ItemType } from './specbundle.schema';

export interface FigmaNode {
  id: string;
  name: string;
  type: string;
  characters?: string;
  // Main-component id, present on INSTANCE nodes in /files/:key/nodes responses.
  // Grouping signal for repeated-structure collapse (identical siblings = same component).
  componentId?: string;
  // Figma's eye icon. REST omits the field when the layer is visible and sends `false` when it
  // is hidden; the plugin always sends it. Only `false` hides.
  visible?: boolean;
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
  children?: FigmaNode[];
}

export interface ExtractedNode {
  figmaNodeId: string;
  figmaName: string;
  bbox: BBoxPercent;
  // Document/paint order from the source tree -- hit-test tiebreaker, not layout.
  zOrder: number;
  badge: number;
  itemType: ItemType;
  // Raw Figma `characters` for TEXT nodes only -- reference/search aid, never a display value.
  textContent?: string;
  // Figma node id of the nearest enclosing candidate (smallest strictly-larger candidate
  // with >=85% overlap). The caller resolves this to a real Node.id once rows are
  // persisted -- a hint for curate to default the more-nested node to excluded, not an
  // error condition (legitimate nesting: card -> field -> label/input/icon all pass the
  // same type filter).
  nestedInFigmaId?: string;
  // HTML designs only, for candidates carrying data-spec-id: signature of the element's
  // visible content, compared when a design is replaced.
  contentSig?: string;
  // Figma main-component id (INSTANCE nodes only) -- kept for re-grouping/audit.
  figmaComponentId?: string;
  // True when this node is a non-representative member of a repeated sibling group
  // (table row / list item 2..N). Its subtree was not enumerated -- the representative's
  // subtree stands in for the whole group. The node itself is still emitted so nothing
  // is lost and it can be individually promoted back during curation.
  collapsed?: boolean;
  // The representative's figma id (only on collapsed nodes); caller resolves to the real
  // Node.id once rows are persisted, same pattern as nestedInFigmaId.
  collapsedIntoFigmaId?: string;
}

export interface ExtractResult {
  candidates: ExtractedNode[];
  // Every node visited in the subtree (including the root) -- for the noise-ratio sanity
  // check ("N candidates out of M total nodes") the Phase 1 spike logged.
  totalNodes: number;
}

// Layout wrapper names observed in real files ("Input", "Password", "CTA", "wrapper",
// "Icon") -- never meaningful to annotate directly, always structural. Exported for
// rank-candidates.ts, which reuses it as a "generic name" penalty signal beyond the FRAME
// case it originally gated here (an INSTANCE can be named "Wrapper" too).
export const FRAME_STOPWORDS = /input|wrapper|icon|cta|group|frame|container|content|body|background/i;
// This design system's icon components are named "<size>px/<IconName>" (e.g. "16px/InfoCircleOutlined").
const ICON_NAME_PATTERN = /^\d+px\//i;
const ICON_MAX_SIZE = 24;

// Repeated-sibling-group collapse (table rows / list items). A sibling group counts as
// "repeated" at >= this many identical members; below it, small legitimate repeats (two
// similar buttons, a pair of checkboxes) stay untouched. Not a data-loss knob: collapsed
// members are still emitted and individually promotable during curation.
const REPEAT_MIN = 3;
// Geometry tolerances (px) for the vertical-stack test below.
const ALIGN_TOL = 2;
const HEIGHT_TOL = 1;

interface Candidate {
  id: string;
  name: string;
  type: string;
  content?: string; // TEXT nodes only, from `characters` (NOT `name` -- see finding below)
  bbox: { x: number; y: number; width: number; height: number };
  docOrder: number;
  componentId?: string;
  collapsed?: boolean;
  collapsedIntoFigmaId?: string;
}

interface FlattenCounter {
  total: number;
  docOrder: number;
}

function isIconInstance(node: FigmaNode): boolean {
  const b = node.absoluteBoundingBox;
  const tiny = !!b && b.width <= ICON_MAX_SIZE && b.height <= ICON_MAX_SIZE;
  return ICON_NAME_PATTERN.test(node.name) || tiny;
}

// Same acceptance rules flatten() uses to push a non-TEXT candidate -- a child must be a
// candidate itself to participate in a repeat group (a collapsed member that wasn't
// emitted would make its dropped subtree unrecoverable).
function isGroupableCandidate(node: FigmaNode): boolean {
  if (!node.absoluteBoundingBox) return false;
  switch (node.type) {
    case 'FRAME':
      return !FRAME_STOPWORDS.test(node.name);
    case 'INSTANCE':
    case 'COMPONENT':
      return !isIconInstance(node);
    default:
      return false;
  }
}

// Identity key for "these siblings are the same thing repeated". INSTANCEs group by
// main-component id. FRAMEs group by name: real table rows are often detached
// components -- plain FRAMEs with an identical inherited name like "Table/Row" (observed
// in the Admin - Candidate list fixture, where every row is a FRAME and only the cells
// inside are INSTANCEs) -- so componentId alone would miss the single most important
// group on the screen.
function repeatGroupKey(node: FigmaNode): string | null {
  if (!isGroupableCandidate(node)) return null;
  if ((node.type === 'INSTANCE' || node.type === 'COMPONENT') && node.componentId) {
    return `cid:${node.componentId}`;
  }
  return `name:${node.type}:${node.name}`;
}

// Repeated *data records* (rows, list items, one column's cells) stack vertically:
// x-aligned, uniform height, non-overlapping top-to-bottom. Repeated components laid out
// horizontally are almost always distinct fields -- the 16 identical Table-Cell/Header
// instances across a head row are 16 different columns, and same-component cells within
// one row are different columns too. Collapsing those would merge real spec content, so
// horizontal runs are never collapsed (the make-or-break rule in the plan).
function isVerticalStack(members: FigmaNode[]): boolean {
  const boxes = members.map((m) => m.absoluteBoundingBox!);
  const first = boxes[0];
  const aligned = boxes.every(
    (b) => Math.abs(b.x - first.x) <= ALIGN_TOL && Math.abs(b.height - first.height) <= HEIGHT_TOL,
  );
  if (!aligned) return false;

  const sorted = [...boxes].sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].y < sorted[i - 1].y + sorted[i - 1].height - ALIGN_TOL) return false;
  }
  return true;
}

function countSubtree(node: FigmaNode): number {
  let n = 1;
  for (const child of node.children ?? []) n += countSubtree(child);
  return n;
}

function flatten(node: FigmaNode, out: Candidate[], counter: FlattenCounter, collapsedInto?: string) {
  counter.total++;
  const bbox = node.absoluteBoundingBox;

  let emitted = false;
  switch (node.type) {
    case 'VECTOR':
    case 'RECTANGLE':
    case 'ELLIPSE':
    case 'LINE':
      return; // pure decoration/shape, never a spec candidate, no meaningful children
    case 'GROUP':
      break; // layout-only, never itself a candidate; recurse below
    case 'FRAME':
      if (bbox && !FRAME_STOPWORDS.test(node.name)) {
        out.push({
          id: node.id, name: node.name, type: node.type, bbox, docOrder: counter.docOrder++,
          componentId: node.componentId, collapsed: !!collapsedInto, collapsedIntoFigmaId: collapsedInto,
        });
        emitted = true;
      }
      break;
    case 'INSTANCE':
    case 'COMPONENT':
      if (bbox && !isIconInstance(node)) {
        out.push({
          id: node.id, name: node.name, type: node.type, bbox, docOrder: counter.docOrder++,
          componentId: node.componentId, collapsed: !!collapsedInto, collapsedIntoFigmaId: collapsedInto,
        });
        emitted = true;
      }
      break;
    case 'TEXT': {
      // `characters` is the rendered text; `name` is the layer name and can go stale
      // relative to actual content (observed directly in Phase 1: a layer named for one
      // field rendering different text after the copy was edited without renaming the
      // layer). Never use `name` for TEXT content.
      const content = (node.characters ?? '').trim();
      if (content && bbox) {
        out.push({ id: node.id, name: node.name, type: node.type, content, bbox, docOrder: counter.docOrder++ });
      }
      return; // TEXT nodes have no meaningful children
    }
  }

  // A collapsed group member is emitted as a single promotable candidate above, but its
  // subtree is NOT enumerated -- the representative's subtree stands in for every member.
  // Its descendants still count toward totalNodes so the noise-ratio figure ("N of M
  // nodes") keeps describing the real tree.
  if (collapsedInto && emitted) {
    counter.total += countSubtree(node) - 1;
    return;
  }

  flattenChildren(node, out, counter);
}

// Detect repeated sibling groups among a parent's children before recursing: same
// repeat-group key, at least REPEAT_MIN members, stacked vertically. The top-most member
// (reading order) is the representative; the rest collapse into it. Shared by flatten()
// and extractNodes() so groups directly under the screen frame are detected too.
function flattenChildren(parent: FigmaNode, out: Candidate[], counter: FlattenCounter) {
  const kids = parent.children ?? [];
  const byKey = new Map<string, FigmaNode[]>();
  for (const child of kids) {
    const key = repeatGroupKey(child);
    if (!key) continue;
    const group = byKey.get(key);
    if (group) group.push(child);
    else byKey.set(key, [child]);
  }

  const collapseTarget = new Map<string, string>(); // child figma id -> representative figma id
  for (const members of byKey.values()) {
    if (members.length < REPEAT_MIN || !isVerticalStack(members)) continue;
    const ordered = [...members].sort(
      (a, b) => a.absoluteBoundingBox!.y - b.absoluteBoundingBox!.y || a.absoluteBoundingBox!.x - b.absoluteBoundingBox!.x,
    );
    for (let i = 1; i < ordered.length; i++) collapseTarget.set(ordered[i].id, ordered[0].id);
  }

  for (const child of kids) flatten(child, out, counter, collapseTarget.get(child.id));
}

function bboxPercent(
  frame: { x: number; y: number; width: number; height: number },
  node: { x: number; y: number; width: number; height: number },
): BBoxPercent {
  return {
    x: (node.x - frame.x) / frame.width,
    y: (node.y - frame.y) / frame.height,
    w: node.width / frame.width,
    h: node.height / frame.height,
  };
}

// Exported for reuse by the curate UI's overlap-warning display (same intersection math,
// not a separate concept from the nestedInFigmaId hint computed below).
export function area(bbox: { w: number; h: number }) {
  return bbox.w * bbox.h;
}

// A candidate nested almost entirely inside a larger candidate's area is likely the same
// visual field at a different granularity (e.g. a field vs. its inner placeholder text).
export function overlapRatio(inner: BBoxPercent, outer: BBoxPercent) {
  const ix0 = Math.max(inner.x, outer.x);
  const iy0 = Math.max(inner.y, outer.y);
  const ix1 = Math.min(inner.x + inner.w, outer.x + outer.w);
  const iy1 = Math.min(inner.y + inner.h, outer.y + outer.h);
  const iw = Math.max(0, ix1 - ix0);
  const ih = Math.max(0, iy1 - iy0);
  return area({ w: iw, h: ih }) / area(inner);
}

// Figma structural type -> curated ItemType default. Only a starting point for curation
// to correct; structural type alone can't tell a button from a dropdown from a card.
function defaultItemType(figmaType: string): ItemType {
  return figmaType === 'TEXT' ? 'Text' : 'Other';
}

// A hidden layer never renders into the design PNG, so a candidate for it would anchor to
// pixels that show something else (measured on the real fixtures: hidden "Info message" and
// "placeholder" texts made up 4 of 26 Login candidates and 153 of 446 table candidates). Its
// children don't render either, so the whole subtree goes. The root itself is never dropped:
// a hidden frame can still be imported on purpose.
function withoutHiddenLayers(node: FigmaNode): FigmaNode {
  if (!node.children) return node;
  return { ...node, children: node.children.filter((child) => child.visible !== false).map(withoutHiddenLayers) };
}

/**
 * Extract candidate spec-nodes from a Figma frame's already-fetched subtree.
 * `root` must be the screen frame itself (its own absoluteBoundingBox is the % normalization
 * reference) -- callers are responsible for resolving a pasted URL to the correct frame
 * (see apps/web/src/lib/figma/client.ts) before calling this.
 */
export function extractNodes(root: FigmaNode): ExtractResult {
  const frameBBox = root.absoluteBoundingBox;
  if (!frameBBox) {
    throw new Error(`Root node ${root.id} ("${root.name}") has no absoluteBoundingBox -- cannot compute bbox%.`);
  }

  const raw: Candidate[] = [];
  // Root itself counts toward totalNodes (for the noise-ratio figure) but is never a
  // candidate -- start children traversal directly rather than passing an isRoot flag.
  const counter: FlattenCounter = { total: 1, docOrder: 0 };
  flattenChildren(withoutHiddenLayers(root), raw, counter);

  const withPct = raw.map((c) => ({ ...c, pct: bboxPercent(frameBBox, c.bbox) }));

  // Reading order for badges: top-to-bottom, then left-to-right. Non-collapsed nodes are
  // numbered first (1..N) so the default-visible set has contiguous badges; collapsed
  // repeats follow (N+1..). On a screen with no repeat groups the second partition is
  // empty and this is exactly the pre-collapse ordering.
  const reading = [...withPct].sort((a, b) => a.pct.y - b.pct.y || a.pct.x - b.pct.x);
  const sorted = [...reading.filter((c) => !c.collapsed), ...reading.filter((c) => c.collapsed)];

  const candidates: ExtractedNode[] = sorted.map((c, i) => {
    // Nearest enclosing candidate only (smallest area that still contains this one) --
    // checking against ANY larger ancestor cascades to "contained in the outermost card".
    const enclosing = withPct
      .filter((other) => other.id !== c.id && area(other.pct) > area(c.pct) && overlapRatio(c.pct, other.pct) >= 0.85)
      .sort((a, b) => area(a.pct) - area(b.pct));

    return {
      figmaNodeId: c.id,
      figmaName: c.name,
      bbox: c.pct,
      zOrder: c.docOrder,
      badge: i + 1,
      itemType: defaultItemType(c.type),
      textContent: c.content,
      nestedInFigmaId: enclosing[0]?.id,
      figmaComponentId: c.componentId,
      collapsed: c.collapsed || undefined,
      collapsedIntoFigmaId: c.collapsedIntoFigmaId,
    };
  });

  return { candidates, totalNodes: counter.total };
}
