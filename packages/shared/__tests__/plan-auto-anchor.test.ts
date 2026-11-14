import { describe, expect, it } from 'vitest';
import { planAutoAnchor } from '../plan-auto-anchor';

const node = (id: string, over: Partial<{ specScope: string; designId: string | null }> = {}) => ({ id, specScope: 'element', designId: null, ...over });

describe('planAutoAnchor', () => {
  it('anchors to the first design in section order that has the candidate', () => {
    const r = planAutoAnchor({
      nodes: [node('a')],
      designs: [{ designId: 'd1', candidateIds: ['html:node:a'] }, { designId: 'd2', candidateIds: ['html:node:a'] }],
      requestedIds: ['a'],
    });
    expect(r.anchor).toEqual([{ nodeId: 'a', designId: 'd1', figmaNodeId: 'html:node:a' }]);
    expect(r.skipped).toEqual([]);
  });

  it('reports each skip reason', () => {
    const r = planAutoAnchor({
      nodes: [node('s', { specScope: 'screen' }), node('h', { designId: 'x' }), node('n'), node('r')],
      designs: [{ designId: 'd1', candidateIds: ['html:node:s', 'html:node:h', 'html:node:r'] }],
      requestedIds: ['ghost', 's', 'h', 'n', 'r', 'r'],
      skipNodeIds: ['r'],
    });
    expect(r.anchor).toEqual([]);
    expect(r.skipped).toEqual([
      { nodeId: 'ghost', reason: 'not_on_screen' },
      { nodeId: 's', reason: 'screen_scope' },
      { nodeId: 'h', reason: 'already_anchored' },
      { nodeId: 'n', reason: 'not_extracted' },
    ]);
  });
});
