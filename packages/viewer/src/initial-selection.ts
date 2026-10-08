import type { SpecBundle } from '@screen-spec/shared';

// What the viewer should open on when the host passes an item id (a `?item=` deep-link from an
// agent's answer, 2026-09-28-spec-search-mcp). Kept out of App so it is testable in this package's
// node-only test environment (see logic.ts for why there is no DOM harness here). An id the bundle
// does not carry -- deleted, another screen's, not exported -- opens the viewer as if none was given.
export type InitialSelection = { kind: 'node'; designId: string; nodeId: string } | { kind: 'logic'; nodeId: string } | null;

export function resolveInitialSelection(bundle: SpecBundle, nodeId: string | null | undefined): InitialSelection {
  if (!nodeId) return null;
  const node = bundle.nodes.find((n) => n.id === nodeId);
  if (node) {
    return bundle.designs.some((d) => d.id === node.designId) ? { kind: 'node', designId: node.designId, nodeId } : null;
  }
  return (bundle.logic ?? []).some((item) => item.id === nodeId) ? { kind: 'logic', nodeId } : null;
}
