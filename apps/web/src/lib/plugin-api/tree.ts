// The plugin sends a whole frame subtree; this is the only thing standing between that JSON and
// extractNodes, so it checks shape, identity (the root must be the frame the request is about)
// and size before anything else touches it.
import 'server-only';
import { isScreenRootType, PLUGIN_MAX_TREE_NODES, type PluginFrameNode } from '@screen-spec/shared';
import { z } from 'zod';
import { PluginApiError } from './http';

const box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });

const visual = z.object({
  fills: z.unknown().optional(),
  strokes: z.unknown().optional(),
  effects: z.unknown().optional(),
  opacity: z.number().optional(),
  fontName: z.unknown().optional(),
  fontSize: z.union([z.number(), z.literal('mixed')]).optional(),
});

const pluginNode: z.ZodType<PluginFrameNode> = z.lazy(() =>
  z.object({
    id: z.string().min(1),
    name: z.string(),
    type: z.string().min(1),
    visible: z.boolean(),
    characters: z.string().optional(),
    componentId: z.string().optional(),
    absoluteBoundingBox: box.optional(),
    visual: visual.optional(),
    children: z.array(pluginNode).optional(),
  }),
);

function countNodes(node: PluginFrameNode): number {
  let n = 1;
  for (const child of node.children ?? []) n += countNodes(child);
  return n;
}

export function parsePluginTree(input: unknown, frameNodeId: string): PluginFrameNode {
  const tree = pluginNode.parse(input);
  if (tree.id !== frameNodeId) {
    throw new PluginApiError('invalid_request', `The tree root is ${tree.id}, but the request is about frame ${frameNodeId}.`);
  }
  if (!isScreenRootType(tree.type) || !tree.absoluteBoundingBox) {
    throw new PluginApiError('invalid_request', `Node ${tree.id} (${tree.type}) is not a frame with a bounding box.`);
  }
  const count = countNodes(tree);
  if (count > PLUGIN_MAX_TREE_NODES) {
    throw new PluginApiError('invalid_request', `The frame has ${count} layers; the limit is ${PLUGIN_MAX_TREE_NODES}.`);
  }
  return tree;
}
