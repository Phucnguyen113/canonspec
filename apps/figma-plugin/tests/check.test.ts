import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { computeFrameHashes } from '@screen-spec/shared/frame-hash';
import { hashFrame } from '../src/check';
import { buildFrameTree, type SourceNode } from '../src/tree';

const nodeSha = async (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

function frame(): SourceNode {
  return {
    id: '1:1', name: 'Screen', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }],
    children: Array.from({ length: 5 }, (_, i) => ({
      id: `1:${i + 2}`, name: `Label ${i}`, type: 'TEXT', characters: `ラベル ${i}`,
      absoluteBoundingBox: { x: 0, y: i * 10, width: 50, height: 10 }, fontSize: 12,
    })),
  };
}

describe('hashFrame (main-thread status check)', () => {
  it('gives the same hashes the server computes from the full tree with node:crypto', async () => {
    const expected = await computeFrameHashes(await buildFrameTree(frame()), nodeSha);

    expect(await hashFrame(frame())).toEqual(expected);
  });
});

describe('buildFrameTree pausing', () => {
  it('hands the thread back every `every` nodes without changing the tree', async () => {
    let pauses = 0;
    const paused = await buildFrameTree(frame(), { every: 2, pause: async () => { pauses++; } });

    expect(paused).toEqual(await buildFrameTree(frame()));
    expect(pauses).toBe(3); // 6 nodes, a pause after every 2nd
  });
});
