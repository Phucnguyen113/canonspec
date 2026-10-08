import { describe, expect, it } from 'vitest';
import { reconcileDesign, type ReconcileAnchoredNode, type ReconcileInput, type ReconcilePoolCandidate } from '../reconcile';

function bbox(x: number, y: number, w = 0.1, h = 0.1) {
  return { x, y, w, h };
}

function candidate(figmaNodeId: string, overrides: Partial<ReconcilePoolCandidate> = {}): ReconcilePoolCandidate {
  return { figmaNodeId, bbox: bbox(0.1, 0.1), figmaName: `name-${figmaNodeId}`, textContent: null, ...overrides };
}

function anchored(nodeId: string, figmaNodeId: string | null, anchorStatus: string, overrides: Partial<ReconcileAnchoredNode> = {}): ReconcileAnchoredNode {
  return { nodeId, figmaNodeId, anchorStatus, ...overrides };
}

const FRAME = { width: 1000, height: 2000 };
const RESIZED_FRAME = { width: 1000, height: 2500 };

function baseInput(overrides: Partial<ReconcileInput> = {}): ReconcileInput {
  return { anchoredNodes: [], newPool: [], oldFrame: FRAME, newFrame: FRAME, ...overrides };
}

describe('reconcileDesign', () => {
  it('updates bbox unconditionally when a confirmed node still matches, even if bbox is unchanged', () => {
    const pool = [candidate('a', { bbox: bbox(0.1, 0.1) })];
    const [action] = reconcileDesign(baseInput({ anchoredNodes: [anchored('n1', 'a', 'confirmed')], newPool: pool }));
    expect(action).toMatchObject({ nodeId: 'n1', type: 'updateBbox', bbox: bbox(0.1, 0.1), figmaName: 'name-a' });
  });

  it('updates bbox when a confirmed node matches and moved', () => {
    const pool = [candidate('a', { bbox: bbox(0.5, 0.5) })];
    const [action] = reconcileDesign(baseInput({ anchoredNodes: [anchored('n1', 'a', 'confirmed')], newPool: pool }));
    expect(action).toMatchObject({ nodeId: 'n1', type: 'updateBbox', bbox: bbox(0.5, 0.5) });
  });

  it('updates bbox when a node matches and both text and position changed at once (not DriftReport-style exclusive grouping)', () => {
    const pool = [candidate('a', { bbox: bbox(0.6, 0.6), textContent: 'new text' })];
    const [action] = reconcileDesign(
      baseInput({ anchoredNodes: [anchored('n1', 'a', 'confirmed')], newPool: pool }),
    );
    expect(action).toMatchObject({ nodeId: 'n1', type: 'updateBbox', bbox: bbox(0.6, 0.6), textContent: 'new text' });
  });

  it('leaves a suggested node`s status alone when it still matches (reconciled the same as confirmed)', () => {
    const pool = [candidate('a', { bbox: bbox(0.2, 0.2) })];
    const [action] = reconcileDesign(baseInput({ anchoredNodes: [anchored('n1', 'a', 'suggested')], newPool: pool }));
    expect(action).toMatchObject({ nodeId: 'n1', type: 'updateBbox', bbox: bbox(0.2, 0.2) });
  });

  it('marks a confirmed node stale when its figmaNodeId disappears from the pool, without touching bbox', () => {
    const [action] = reconcileDesign(baseInput({ anchoredNodes: [anchored('n1', 'a', 'confirmed')], newPool: [] }));
    expect(action).toEqual({ nodeId: 'n1', type: 'markStale' });
  });

  it('marks a suggested node stale when its figmaNodeId disappears from the pool', () => {
    const [action] = reconcileDesign(baseInput({ anchoredNodes: [anchored('n1', 'a', 'suggested')], newPool: [] }));
    expect(action).toEqual({ nodeId: 'n1', type: 'markStale' });
  });

  it('rematches a stale node to suggested (with a fresh bbox) when its figmaNodeId returns to the pool', () => {
    const pool = [candidate('a', { bbox: bbox(0.3, 0.3) })];
    const [action] = reconcileDesign(baseInput({ anchoredNodes: [anchored('n1', 'a', 'stale')], newPool: pool }));
    expect(action).toMatchObject({ nodeId: 'n1', type: 'rematchToSuggested', bbox: bbox(0.3, 0.3) });
  });

  it('leaves an already-stale node untouched when it is still missing from the pool', () => {
    const [action] = reconcileDesign(baseInput({ anchoredNodes: [anchored('n1', 'a', 'stale')], newPool: [] }));
    expect(action).toEqual({ nodeId: 'n1', type: 'untouched' });
  });

  it('marks a hand-drawn anchor stale when the frame resizes', () => {
    const [action] = reconcileDesign(
      baseInput({ anchoredNodes: [anchored('n1', null, 'confirmed')], newFrame: RESIZED_FRAME }),
    );
    expect(action).toEqual({ nodeId: 'n1', type: 'markStale' });
  });

  it('leaves a hand-drawn anchor untouched when the frame keeps the same dims', () => {
    const [action] = reconcileDesign(baseInput({ anchoredNodes: [anchored('n1', null, 'confirmed')] }));
    expect(action).toEqual({ nodeId: 'n1', type: 'untouched' });
  });

  it('leaves an already-stale hand-drawn anchor untouched even if the frame resizes again', () => {
    const [action] = reconcileDesign(
      baseInput({ anchoredNodes: [anchored('n1', null, 'stale')], newFrame: RESIZED_FRAME }),
    );
    expect(action).toEqual({ nodeId: 'n1', type: 'untouched' });
  });

  it('reconciles a batch of mixed nodes independently', () => {
    const pool = [candidate('a'), candidate('c', { bbox: bbox(0.9, 0.9) })];
    const anchoredNodes = [
      anchored('n1', 'a', 'confirmed'), // matches -> updateBbox
      anchored('n2', 'b', 'confirmed'), // missing -> markStale
      anchored('n3', 'c', 'stale'), // back in pool -> rematchToSuggested
      anchored('n4', null, 'confirmed'), // manual, no resize -> untouched
    ];
    const actions = reconcileDesign(baseInput({ anchoredNodes, newPool: pool }));
    expect(actions.map((a) => [a.nodeId, a.type])).toEqual([
      ['n1', 'updateBbox'],
      ['n2', 'markStale'],
      ['n3', 'rematchToSuggested'],
      ['n4', 'untouched'],
    ]);
  });
});
