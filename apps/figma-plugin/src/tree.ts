// Plugin API node -> the PluginFrameNode the server's /api/plugin/* expects. Written against a
// minimal structural type rather than Figma's SceneNode so it runs (and is tested) outside Figma.
// The plugin reads everything and filters nothing: hidden layers are sent with visible:false and
// dropped by extractNodes on the server, the single place that rule lives.
import type { PluginFrameNode, PluginNodeVisual } from '@screen-spec/shared/frame-hash';

export interface SourceNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number } | null;
  characters?: string;
  children?: readonly SourceNode[];
  fills?: unknown;
  strokes?: unknown;
  effects?: unknown;
  opacity?: number;
  fontName?: unknown;
  fontSize?: unknown;
  getMainComponentAsync?: () => Promise<{ id: string } | null>;
}

const MIXED = 'mixed';

/** `figma.mixed` is a symbol, which JSON.stringify would silently drop. */
export function jsonSafe(value: unknown): unknown {
  if (typeof value === 'symbol') return MIXED;
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) out[key] = jsonSafe(inner);
    return out;
  }
  return value;
}

function readVisual(node: SourceNode): PluginNodeVisual | undefined {
  const visual: PluginNodeVisual = {};
  if (node.fills !== undefined) visual.fills = jsonSafe(node.fills);
  if (node.strokes !== undefined) visual.strokes = jsonSafe(node.strokes);
  if (node.effects !== undefined) visual.effects = jsonSafe(node.effects);
  if (typeof node.opacity === 'number') visual.opacity = node.opacity;
  if (node.type === 'TEXT') {
    if (node.fontName !== undefined) visual.fontName = jsonSafe(node.fontName);
    if (node.fontSize !== undefined) visual.fontSize = typeof node.fontSize === 'number' ? node.fontSize : MIXED;
  }
  return Object.keys(visual).length > 0 ? visual : undefined;
}

export interface BuildOptions {
  /** Called after every `every` nodes so a long read can hand the thread back to Figma -- plugin
   * code shares the editor's main thread, and reading a 2,500-layer frame in one go froze the
   * canvas for ~1.5 s (measured 2026-10-02). */
  pause?: () => Promise<void>;
  every?: number;
}

export async function buildFrameTree(node: SourceNode, options: BuildOptions = {}): Promise<PluginFrameNode> {
  return build(node, { pause: options.pause, every: options.every ?? 200, count: 0 });
}

async function build(node: SourceNode, ctx: { pause?: () => Promise<void>; every: number; count: number }): Promise<PluginFrameNode> {
  const out: PluginFrameNode = { id: node.id, name: node.name, type: node.type, visible: node.visible !== false };
  const box = node.absoluteBoundingBox;
  if (box) out.absoluteBoundingBox = { x: box.x, y: box.y, width: box.width, height: box.height };
  // REST sends `characters` on TEXT only and `componentId` on INSTANCE only -- matched here so a
  // frame yields the same candidate pool whichever path read it.
  if (node.type === 'TEXT' && typeof node.characters === 'string') out.characters = node.characters;
  if (node.type === 'INSTANCE' && node.getMainComponentAsync) {
    const main = await node.getMainComponentAsync();
    if (main) out.componentId = main.id;
  }
  const visual = readVisual(node);
  if (visual) out.visual = visual;
  if (ctx.pause && ++ctx.count % ctx.every === 0) await ctx.pause();
  if (node.children && node.children.length > 0) out.children = await Promise.all(node.children.map((child) => build(child, ctx)));
  return out;
}
