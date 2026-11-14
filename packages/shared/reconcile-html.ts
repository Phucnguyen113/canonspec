// Rule-B reconcile for html designs. Stable ids (html:node:<data-spec-id>) are matched across
// uploads; positional ids (html:<path>) never are. Confirmed anchors survive only while the
// candidate's content signature and item type are unchanged; bbox movement never demotes.
// A positional anchor that goes stale loses its figmaNodeId (the caller clears it: the path is
// reissued on every upload and would name an unrelated element), so a stale anchor with no
// figmaNodeId may still be upgraded onto html:node:<its id>.
import type { BBoxPercent } from './specbundle.schema';
import { htmlSigDisplayText, normHtmlText } from './html-extract';
import { reconcileDesign, type ReconcileAnchoredNode, type ReconcileFrameDims } from './reconcile';

export interface HtmlPoolCandidate {
  figmaNodeId: string;
  bbox: BBoxPercent;
  figmaName: string;
  textContent: string | null;
  itemType: string;
  contentSig: string | null;
}

export interface HtmlReconcileInput {
  anchoredNodes: ReconcileAnchoredNode[];
  oldPool: HtmlPoolCandidate[];
  newPool: HtmlPoolCandidate[];
  oldFrame: ReconcileFrameDims;
  newFrame: ReconcileFrameDims;
}

type Refreshed = { figmaNodeId: string; bbox: BBoxPercent; figmaName: string; textContent: string | null };

/** What changed on an element, as a person reads it. */
export interface HtmlItemFacts {
  text: string | null;
  itemType: string;
}

export type HtmlReconcileAction =
  | ({ nodeId: string; type: 'keep'; anchorStatus: 'confirmed' | 'suggested' } & Refreshed)
  | ({ nodeId: string; type: 'demote'; before: HtmlItemFacts; after: HtmlItemFacts } & Refreshed)
  | ({ nodeId: string; type: 'rematch' } & Refreshed)
  // before/after only when a confirmed anchor lands suggested because its old element differs
  // from (or cannot be compared with) the new one.
  | ({ nodeId: string; type: 'upgrade'; anchorStatus: 'confirmed' | 'suggested'; before?: HtmlItemFacts; after?: HtmlItemFacts } & Refreshed)
  | { nodeId: string; type: 'markStale' }
  | { nodeId: string; type: 'untouched' };

const STABLE_PREFIX = 'html:node:';

/** html:<path>: reissued on every upload, so never matched across uploads. */
export function isPositionalHtmlId(id: string): boolean {
  return id.startsWith('html:') && !id.startsWith(STABLE_PREFIX);
}

function refreshed(c: HtmlPoolCandidate): Refreshed {
  return { figmaNodeId: c.figmaNodeId, bbox: c.bbox, figmaName: c.figmaName, textContent: c.textContent };
}

function unchanged(oldC: HtmlPoolCandidate, newC: HtmlPoolCandidate): boolean {
  if (oldC.itemType !== newC.itemType) return false;
  if (oldC.contentSig !== null) return newC.contentSig !== null && oldC.contentSig === newC.contentSig;
  // No signature (a design made before them): only the direct text is known. With none, nested
  // text, placeholder or value may have changed unseen, so it cannot be compared.
  const oldText = normHtmlText(oldC.textContent);
  return oldText !== '' && oldText === normHtmlText(newC.textContent);
}

function facts(c: HtmlPoolCandidate | undefined): HtmlItemFacts {
  if (!c) return { text: null, itemType: '' };
  const text = c.contentSig !== null ? htmlSigDisplayText(c.contentSig) : c.textContent;
  return { text, itemType: c.itemType };
}

export function reconcileHtmlDesign(input: HtmlReconcileInput): HtmlReconcileAction[] {
  const { anchoredNodes, oldPool, newPool, oldFrame, newFrame } = input;
  const oldById = new Map(oldPool.map((c) => [c.figmaNodeId, c]));
  const newById = new Map(newPool.map((c) => [c.figmaNodeId, c]));

  return anchoredNodes.map((node): HtmlReconcileAction => {
    const { nodeId, figmaNodeId, anchorStatus } = node;
    const stableId = STABLE_PREFIX + nodeId;
    const stable = newById.get(stableId);
    // Upgrade onto html:node:<id>: a legacy positional anchor, or a stale one whose positional id
    // was cleared. A hand-drawn anchor (no figmaNodeId, not stale) is left to the Figma rules below.
    if (stable && figmaNodeId !== stableId && (figmaNodeId !== null || anchorStatus === 'stale')) {
      const oldC = figmaNodeId === null ? undefined : oldById.get(figmaNodeId);
      if (anchorStatus === 'confirmed' && oldC && unchanged(oldC, stable)) {
        return { nodeId, type: 'upgrade', anchorStatus: 'confirmed', ...refreshed(stable) };
      }
      const compared = anchorStatus === 'confirmed' && oldC ? { before: facts(oldC), after: facts(stable) } : {};
      return { nodeId, type: 'upgrade', anchorStatus: 'suggested', ...compared, ...refreshed(stable) };
    }
    if (figmaNodeId === null) {
      const [a] = reconcileDesign({ anchoredNodes: [node], newPool: [], oldFrame, newFrame });
      return a as HtmlReconcileAction;
    }

    const current = figmaNodeId.startsWith(STABLE_PREFIX) ? newById.get(figmaNodeId) : undefined;
    if (!current) {
      return { nodeId, type: anchorStatus === 'stale' ? 'untouched' : 'markStale' };
    }
    if (anchorStatus === 'stale') return { nodeId, type: 'rematch', ...refreshed(current) };
    if (anchorStatus === 'confirmed') {
      const oldC = oldById.get(figmaNodeId);
      if (oldC && unchanged(oldC, current)) {
        return { nodeId, type: 'keep', anchorStatus: 'confirmed', ...refreshed(current) };
      }
      return { nodeId, type: 'demote', before: facts(oldC), after: facts(current), ...refreshed(current) };
    }
    return { nodeId, type: 'keep', anchorStatus: 'suggested', ...refreshed(current) };
  });
}
