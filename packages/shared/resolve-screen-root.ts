// Which Figma node can serve as a design's root ("screen")? Historically only FRAME, but
// real files also place whole designs as top-level component INSTANCEs -- e.g. one sample
// project's modals live as "Modal Dialog/..." instances directly inside SECTIONs, with no FRAME
// anywhere above them. Pure and network-free so it's usable from both the app's import
// service (apps/web/src/lib/figma/client.ts fetches the trees) and unit tests -- same
// split as extract.ts.
import type { FigmaNode } from './extract';

// FRAME, INSTANCE and COMPONENT are all frame-like in Figma's model: a rendered box with
// an absoluteBoundingBox and children, which is everything extractNodes and the image
// render need from a root. SECTION/GROUP/TEXT/vector types are not importable roots.
export function isScreenRootType(type: string): boolean {
  return type === 'FRAME' || type === 'INSTANCE' || type === 'COMPONENT';
}

/** Ancestor chain (root -> direct parent) of `targetId` inside an already-fetched tree,
 * or null when the target isn't in the tree (e.g. a depth-limited fetch cut it off). */
export function ancestorsOf(root: FigmaNode, targetId: string): FigmaNode[] | null {
  function walk(node: FigmaNode, ancestors: FigmaNode[]): FigmaNode[] | null {
    if (node.id === targetId) return ancestors;
    for (const child of node.children ?? []) {
      const found = walk(child, [...ancestors, node]);
      if (found) return found;
    }
    return null;
  }
  return walk(root, []);
}

/**
 * Pick the enclosing screen root from an ancestor chain (root -> direct parent):
 * the nearest FRAME anywhere in the chain, falling back to the nearest
 * INSTANCE/COMPONENT only when the chain has no FRAME at all.
 *
 * FRAME keeps absolute priority (not "nearest frame-like wins") so links copied on a
 * layer inside a screen frame keep resolving to that frame exactly as before -- the
 * instance fallback only kicks in for the no-FRAME layouts described in the header
 * (a link copied on a layer inside a section-hosted modal resolves to the modal).
 */
export function pickEnclosingRoot(ancestors: FigmaNode[]): FigmaNode | null {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    if (ancestors[i].type === 'FRAME') return ancestors[i];
  }
  for (let i = ancestors.length - 1; i >= 0; i--) {
    if (isScreenRootType(ancestors[i].type)) return ancestors[i];
  }
  return null;
}
