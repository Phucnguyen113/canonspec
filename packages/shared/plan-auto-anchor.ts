// Which spec items an HTML upload anchors on its own: the ones named by a data-spec-id whose
// element became a candidate. Pure; the web layer loads the nodes and applies the plan.

export type AutoAnchorSkipReason = 'not_on_screen' | 'screen_scope' | 'already_anchored' | 'not_extracted';

export interface AutoAnchorNode {
  id: string;
  specScope: string;
  designId: string | null;
}

export interface AutoAnchorPlan {
  anchor: { nodeId: string; designId: string; figmaNodeId: string }[];
  skipped: { nodeId: string; reason: AutoAnchorSkipReason }[];
}

const HTML_NODE_PREFIX = 'html:node:';

export function planAutoAnchor(input: {
  /** Every node of the screen. */
  nodes: AutoAnchorNode[];
  /** Section order; candidateIds are figmaNodeIds (`html:node:<id>`). */
  designs: { designId: string; candidateIds: string[] }[];
  /** Ids the created sections asked for (data-spec-id values, kept or dropped). */
  requestedIds: string[];
  /** Handled elsewhere (reconcile replaces them). */
  skipNodeIds?: string[];
}): AutoAnchorPlan {
  const byId = new Map(input.nodes.map((n) => [n.id, n]));
  const skip = new Set(input.skipNodeIds ?? []);
  const plan: AutoAnchorPlan = { anchor: [], skipped: [] };
  for (const id of new Set(input.requestedIds)) {
    if (skip.has(id)) continue;
    const node = byId.get(id);
    // An unknown id and another screen's id look the same from here.
    if (!node) {
      plan.skipped.push({ nodeId: id, reason: 'not_on_screen' });
      continue;
    }
    if (node.specScope === 'screen') {
      plan.skipped.push({ nodeId: id, reason: 'screen_scope' });
      continue;
    }
    if (node.designId !== null) {
      plan.skipped.push({ nodeId: id, reason: 'already_anchored' });
      continue;
    }
    const figmaNodeId = `${HTML_NODE_PREFIX}${id}`;
    const design = input.designs.find((d) => d.candidateIds.includes(figmaNodeId));
    if (!design) {
      plan.skipped.push({ nodeId: id, reason: 'not_extracted' });
      continue;
    }
    plan.anchor.push({ nodeId: id, designId: design.designId, figmaNodeId });
  }
  return plan;
}
