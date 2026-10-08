import type { SpecNode } from '@screen-spec/shared';

// Sequential walk through one design's spec items. Both modes hand this the list they
// already sorted by badge, so "tour order" and "the order the badges read in" are the same
// thing by construction rather than by a second sort here that could disagree.
//
// Deliberately does NOT wrap and does NOT cross into another design: a reader working
// through a 75-item design needs to know when they have reached the end of it, and silently
// looping back to item 1 (or jumping the stage to a different design's image) hides that.

/** Position of the active node in the tour, or -1 when nothing is selected. */
export function tourIndex(nodes: SpecNode[], activeNodeId: string | null): number {
  if (!activeNodeId) return -1;
  return nodes.findIndex((n) => n.id === activeNodeId);
}

/**
 * The id to select one step from the active node, or `null` when there is nowhere to go.
 *
 * Callers use that same `null` as the button's disabled state, so "can I step?" and "where
 * does the step land?" are one question with one answer -- they cannot drift into a button
 * that looks enabled but does nothing, or vice versa.
 *
 * With nothing selected yet, a forward step enters at the first item and a backward step at
 * the last, so the tour is reachable without clicking the stage first.
 */
export function tourStep(nodes: SpecNode[], activeNodeId: string | null, dir: 1 | -1): string | null {
  if (nodes.length === 0) return null;
  const current = tourIndex(nodes, activeNodeId);
  // -1 covers both "nothing selected" and "the active node isn't in this list" (the active
  // node belongs to another design -- reachable in Table mode, whose rows span every design
  // while the stage shows one). Entering at the near end is right for both.
  if (current === -1) return (dir === 1 ? nodes[0] : nodes[nodes.length - 1]).id;
  const next = current + dir;
  if (next < 0 || next >= nodes.length) return null;
  return nodes[next].id;
}
