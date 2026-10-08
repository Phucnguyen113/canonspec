import type { SpecNode } from '@screen-spec/shared';

// How many spec items a reader has to check ON EACH DESIGN. Derived purely from the bundle's
// node list -- buildBundle has already dropped excluded, unanchored and not-yet-confirmed
// items, so every NODE reaching the viewer counts, and the same number is correct whether the
// viewer is mounted in the app or running offline inside a self-contained export.
//
// Business-logic items (bundle.logic) are deliberately NOT counted here and must never be
// folded in: they sit on no design, so adding them would send a reader hunting the image for
// a badge that is not on it. Table mode reports them as their own figure instead.
//
// Deliberately NOT packages/shared/completeness.ts: that answers an authoring question
// ("which items still need work") from fields (anchorStatus, per-locale gaps, section
// assignment) the viewer never receives. Same word, different question.
//
// A design with no items has NO key here -- there is nothing to group under it. Every caller
// must read through `?? 0`, which is exactly the case that renders a dimmed "0" tab.
export function countByDesign(nodes: SpecNode[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    counts.set(node.designId, (counts.get(node.designId) ?? 0) + 1);
  }
  return counts;
}
