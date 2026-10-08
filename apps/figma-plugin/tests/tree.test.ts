import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractNodes, type FigmaNode } from '@screen-spec/shared';
import { buildFrameTree, jsonSafe, type SourceNode } from '../src/tree';

function restFixture(file: string): FigmaNode {
  const raw = JSON.parse(readFileSync(fileURLToPath(new URL(`../../../packages/shared/__tests__/fixtures/${file}`, import.meta.url)), 'utf8'));
  const id = Object.keys(raw.nodes)[0];
  return raw.nodes[id].document as FigmaNode;
}

// What the Plugin API would hand us for the same document the REST fixture describes.
function fromRest(node: FigmaNode & { visible?: boolean }): SourceNode {
  return {
    id: node.id,
    name: node.name,
    type: node.type,
    visible: node.visible,
    absoluteBoundingBox: node.absoluteBoundingBox ?? null,
    characters: node.characters,
    getMainComponentAsync: node.componentId ? async () => ({ id: node.componentId! }) : undefined,
    children: node.children?.map(fromRest),
  };
}

describe('buildFrameTree', () => {
  it.each(['raw-nodes.json', 'raw-nodes-table.json'])('yields the same candidate pool as the REST tree (%s)', async (file) => {
    const rest = restFixture(file);

    const tree = await buildFrameTree(fromRest(rest));

    expect(extractNodes(tree)).toEqual(extractNodes(rest));
  });

  it('always states visible, keeps hidden layers for the server to drop, and reads instance component ids', async () => {
    const tree = await buildFrameTree({
      id: '1:1', name: 'Screen', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
      children: [
        { id: '1:2', name: 'Hint', type: 'TEXT', visible: false, characters: 'hidden', absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 } },
        { id: '1:3', name: 'Button', type: 'INSTANCE', absoluteBoundingBox: { x: 0, y: 20, width: 10, height: 10 }, getMainComponentAsync: async () => ({ id: '9:9' }) },
      ],
    });

    expect(tree.visible).toBe(true);
    expect(tree.children?.[0]).toMatchObject({ id: '1:2', visible: false, characters: 'hidden' });
    expect(tree.children?.[1]).toMatchObject({ id: '1:3', componentId: '9:9' });
  });

  it('reads visuals, turning figma.mixed into "mixed"', async () => {
    const mixed = Symbol('figma.mixed');
    const tree = await buildFrameTree({
      id: '1:1', name: 'Title', type: 'TEXT', characters: 'Hi', absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 },
      fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }], opacity: 1, fontName: mixed, fontSize: mixed,
    });

    expect(tree.visual).toEqual({ fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }], opacity: 1, fontName: 'mixed', fontSize: 'mixed' });
  });
});

describe('jsonSafe', () => {
  it('replaces symbols at any depth and leaves plain data alone', () => {
    expect(jsonSafe({ a: [1, Symbol('x')], b: { c: 'd' } })).toEqual({ a: [1, 'mixed'], b: { c: 'd' } });
  });
});
