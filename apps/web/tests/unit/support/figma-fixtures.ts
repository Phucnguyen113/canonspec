// Real Figma REST subtree (frame "[Ad_L_001] Login_input", captured in Phase 1) plus the small
// tree surgeries the Figma tests need. Reads the shared package's fixture rather than copying it
// so there is exactly one captured tree to keep honest.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { FigmaNode, PluginFrameNode } from '@screen-spec/shared';

const RAW_NODES = path.resolve(__dirname, '../../../../../packages/shared/__tests__/fixtures/raw-nodes.json');
export const LOGIN_ROOT_ID = '239:3454';
export const FIGMA_FILE_KEY = 'XFSFILEKEY01';

type MutableNode = FigmaNode & { visible?: boolean };

export function loginFrame(): FigmaNode {
  const raw = JSON.parse(readFileSync(RAW_NODES, 'utf8'));
  return structuredClone(raw.nodes[LOGIN_ROOT_ID].document) as FigmaNode;
}

function mapTree(root: FigmaNode, fn: (node: MutableNode) => MutableNode | null): FigmaNode {
  const visit = (node: MutableNode): MutableNode | null => {
    const mapped = fn({ ...node });
    if (!mapped) return null;
    if (mapped.children) {
      mapped.children = mapped.children.map((c) => visit(c as MutableNode)).filter((c): c is MutableNode => c !== null);
    }
    return mapped;
  };
  return visit(structuredClone(root) as MutableNode)!;
}

/** The tree with `id` (and its subtree) deleted, as if the designer removed the layer. */
export function withoutNode(root: FigmaNode, id: string): FigmaNode {
  return mapTree(root, (node) => (node.id === id ? null : node));
}

/** The tree with `id` marked hidden, as if the designer toggled its eye icon off. */
export function withHidden(root: FigmaNode, id: string): FigmaNode {
  return mapTree(root, (node) => (node.id === id ? { ...node, visible: false } : node));
}

export function findByName(root: FigmaNode, name: string): FigmaNode {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.name === name) return node;
    stack.push(...(node.children ?? []));
  }
  throw new Error(`no node named ${name}`);
}

/** Design.width/height the import computes for this frame (bbox × IMAGE_SCALE, rounded). */
export function expectedDims(frame: FigmaNode): { width: number; height: number } {
  const box = frame.absoluteBoundingBox!;
  return { width: Math.round(box.width * 2), height: Math.round(box.height * 2) };
}

/** Smallest buffer `readPngSize` accepts: PNG signature + an IHDR chunk header with the given
 * dimensions. Not a decodable image -- nothing in the server decodes it. */
export function fakePng(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

/** A REST tree in the plugin's shape: every node states `visible` (REST omits it when true). */
export function toPluginTree(node: FigmaNode & { visible?: boolean }): PluginFrameNode {
  return {
    ...node,
    visible: node.visible !== false,
    children: node.children?.map((child) => toPluginTree(child)),
  };
}
