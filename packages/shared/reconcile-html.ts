// Rule-B reconcile for html designs. Stable ids (html:node:<data-spec-id>) are matched across
// uploads; positional ids (html:<path>) never are. Confirmed anchors survive only while the
// candidate's content signature and item type are unchanged; bbox movement never demotes.
import type { BBoxPercent } from './specbundle.schema';
import { normHtmlText } from './html-extract';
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

export type HtmlReconcileAction =
  | ({ nodeId: string; type: 'keep'; anchorStatus: 'confirmed' | 'suggested' } & Refreshed)
  | ({
      nodeId: string;
      type: 'demote';
      before: { text: string | null; itemType: string };
      after: { text: string | null; itemType: string };
    } & Refreshed)
  | ({ nodeId: string; type: 'rematch' } & Refreshed)
  | ({ nodeId: string; type: 'upgrade'; anchorStatus: 'confirmed' | 'suggested' } & Refreshed)
  | { nodeId: string; type: 'markStale' }
  | { nodeId: string; type: 'untouched' };

const STABLE_PREFIX = 'html:node:';

function refreshed(c: HtmlPoolCandidate): Refreshed {
  return { figmaNodeId: c.figmaNodeId, bbox: c.bbox, figmaName: c.figmaName, textContent: c.textContent };
}

function unchanged(oldC: HtmlPoolCandidate, newC: HtmlPoolCandidate): boolean {
  if (oldC.itemType !== newC.itemType) return false;
  if (oldC.contentSig !== null) return newC.contentSig !== null && oldC.contentSig === newC.contentSig;
  return normHtmlText(oldC.textContent) === normHtmlText(newC.textContent);
}

export function reconcileHtmlDesign(input: HtmlReconcileInput): HtmlReconcileAction[] {
  const { anchoredNodes, oldPool, newPool, oldFrame, newFrame } = input;
  const oldById = new Map(oldPool.map((c) => [c.figmaNodeId, c]));
  const newById = new Map(newPool.map((c) => [c.figmaNodeId, c]));
  const frameResized = oldFrame.width !== newFrame.width || oldFrame.height !== newFrame.height;

  return anchoredNodes.map((node): HtmlReconcileAction => {
    const { nodeId, figmaNodeId, anchorStatus } = node;
    if (figmaNodeId === null) {
      const [a] = reconcileDesign({ anchoredNodes: [node], newPool: [], oldFrame, newFrame });
      return a as HtmlReconcileAction;
    }

    const stableId = STABLE_PREFIX + nodeId;
    const stable = newById.get(stableId);
    if (stable && figmaNodeId !== stableId) {
      const oldC = oldById.get(figmaNodeId);
      const confirmed = anchorStatus === 'confirmed' && !!oldC && unchanged(oldC, stable);
      return { nodeId, type: 'upgrade', anchorStatus: confirmed ? 'confirmed' : 'suggested', ...refreshed(stable) };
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
      return {
        nodeId,
        type: 'demote',
        before: { text: oldC ? (oldC.textContent ?? null) : null, itemType: oldC?.itemType ?? '' },
        after: { text: current.textContent, itemType: current.itemType },
        ...refreshed(current),
      };
    }
    return { nodeId, type: 'keep', anchorStatus: 'suggested', ...refreshed(current) };
  });
}
