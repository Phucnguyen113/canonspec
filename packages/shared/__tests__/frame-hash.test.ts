import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  compareFrameHashes,
  computeFrameHashes,
  FRAME_HASH_VERSION,
  structureCanonical,
  visualCanonical,
  type PluginFrameNode,
} from '../frame-hash';

const sha = async (input: string) => createHash('sha256').update(input, 'utf8').digest('hex');

function frame(overrides: Partial<PluginFrameNode> = {}, childOverrides: Partial<PluginFrameNode> = {}): PluginFrameNode {
  return {
    id: '1:1', name: 'Login', type: 'FRAME', visible: true,
    absoluteBoundingBox: { x: 100, y: 200, width: 1440, height: 1024 },
    visual: { fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }] },
    children: [{
      id: '1:2', name: 'Title', type: 'TEXT', visible: true, characters: 'ログイン',
      absoluteBoundingBox: { x: 140, y: 240, width: 300, height: 40 },
      visual: { fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }], fontName: { family: 'Inter', style: 'Bold' }, fontSize: 24 },
      ...childOverrides,
    }],
    ...overrides,
  };
}

describe('computeFrameHashes', () => {
  it('prefixes both hashes with the algorithm version', async () => {
    const hashes = await computeFrameHashes(frame(), sha);
    expect(hashes.structure.startsWith(`${FRAME_HASH_VERSION}:`)).toBe(true);
    expect(hashes.visual.startsWith(`${FRAME_HASH_VERSION}:`)).toBe(true);
  });

  it('is deterministic, including when object keys arrive in another order', async () => {
    const reordered = frame({}, { visual: { fontSize: 24, fontName: { style: 'Bold', family: 'Inter' }, fills: [{ color: { b: 0, g: 0, r: 0 }, type: 'SOLID' }] } });
    expect(await computeFrameHashes(reordered, sha)).toEqual(await computeFrameHashes(frame(), sha));
  });

  it('moving the whole frame does not change either hash', async () => {
    const moved = frame({ absoluteBoundingBox: { x: 5100, y: -800, width: 1440, height: 1024 } }, { absoluteBoundingBox: { x: 5140, y: -760, width: 300, height: 40 } });
    expect(await computeFrameHashes(moved, sha)).toEqual(await computeFrameHashes(frame(), sha));
  });

  it('a colour change moves only the visual hash', async () => {
    const before = await computeFrameHashes(frame(), sha);
    const after = await computeFrameHashes(frame({}, { visual: { fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }], fontName: { family: 'Inter', style: 'Bold' }, fontSize: 24 } }), sha);
    expect(after.structure).toBe(before.structure);
    expect(after.visual).not.toBe(before.visual);
  });

  it('a text change, a hide, a move inside the frame and a resize all move the structure hash', async () => {
    const base = (await computeFrameHashes(frame(), sha)).structure;
    const variants = [
      frame({}, { characters: 'Sign in' }),
      frame({}, { visible: false }),
      frame({}, { absoluteBoundingBox: { x: 150, y: 240, width: 300, height: 40 } }),
      frame({ absoluteBoundingBox: { x: 100, y: 200, width: 1440, height: 1100 } }),
    ];
    for (const variant of variants) {
      expect((await computeFrameHashes(variant, sha)).structure).not.toBe(base);
    }
  });

  it('ignores sub-pixel jitter below the 0.5px rounding step', async () => {
    const jittered = frame({}, { absoluteBoundingBox: { x: 140.1, y: 240.2, width: 300.1, height: 40 } });
    expect(structureCanonical(jittered)).toBe(structureCanonical(frame()));
  });
});

describe('canonical strings', () => {
  it('are pinned: changing them silently invalidates every stored hash, so bump FRAME_HASH_VERSION with any change', () => {
    expect(structureCanonical(frame())).toBe('[[0,"1:1","Login","FRAME",null,null,true,[0,0,1440,1024]],[1,"1:2","Title","TEXT","ログイン",null,true,[40,40,300,40]]]');
    expect(visualCanonical(frame())).toBe('[["1:1",{"fills":[{"color":{"b":1,"g":1,"r":1},"type":"SOLID"}]}],["1:2",{"fills":[{"color":{"b":0,"g":0,"r":0},"type":"SOLID"}],"fontName":{"family":"Inter","style":"Bold"},"fontSize":24}]]');
  });
});

describe('compareFrameHashes', () => {
  const current = { structure: 'v1:aaa', visual: 'v1:bbb' };

  it('reports in_sync, visual_change and content_change', () => {
    expect(compareFrameHashes({ structureHash: 'v1:aaa', visualHash: 'v1:bbb' }, current)).toBe('in_sync');
    expect(compareFrameHashes({ structureHash: 'v1:aaa', visualHash: 'v1:old' }, current)).toBe('visual_change');
    expect(compareFrameHashes({ structureHash: 'v1:old', visualHash: 'v1:old' }, current)).toBe('content_change');
  });

  it('reports unknown for designs never hashed (REST path) or hashed by another algorithm version', () => {
    expect(compareFrameHashes({ structureHash: null, visualHash: null }, current)).toBe('unknown');
    expect(compareFrameHashes({ structureHash: 'v0:aaa', visualHash: 'v0:bbb' }, current)).toBe('unknown');
  });
});
