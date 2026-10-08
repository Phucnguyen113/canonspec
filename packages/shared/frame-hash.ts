// Frame fingerprints for the Figma plugin's drift check (2026-10-02-figma-plugin-sync). The plugin
// hashes the frame it reads from the document; the server recomputes the same hashes from the tree
// it receives and stores them on FigmaSnapshot. Comparing the two tells the plugin, without asking
// the server to re-extract anything, whether a synced frame changed and in which way:
//
//   structure -- everything extractNodes reads (ids, names, types, text, component ids, visibility,
//                geometry relative to the frame). A change here can move or stale anchors, so the
//                update goes through a preview.
//   visual    -- paint/typography only. A change here leaves the candidate pool as it was; only the
//                background PNG is out of date.
//
// Pure and dependency-free: the SHA-256 function is injected because the plugin UI uses Web Crypto
// and the server uses node:crypto, while the canonical strings fed to them must be identical.
import type { FigmaNode } from './extract';

export const FRAME_HASH_VERSION = 'v1';

/** Paint/typography the plugin reads per node, already JSON-safe (`figma.mixed` -> 'mixed').
 * Hash input only -- extractNodes never reads it. */
export interface PluginNodeVisual {
  fills?: unknown;
  strokes?: unknown;
  effects?: unknown;
  opacity?: number;
  fontName?: unknown;
  fontSize?: number | 'mixed';
}

/** The tree the plugin sends: a FigmaNode that always states `visible` and may carry visuals. */
export interface PluginFrameNode extends FigmaNode {
  visible: boolean;
  visual?: PluginNodeVisual;
  children?: PluginFrameNode[];
}

export interface FrameHashes {
  structure: string;
  visual: string;
}

export type Sha256Hex = (input: string) => Promise<string>;

export type FrameSyncStatus = 'in_sync' | 'visual_change' | 'content_change' | 'unknown';

// JSON with sorted object keys, so two reads of the same document produce the same string no
// matter what order the Plugin API happened to enumerate properties in.
function canonical(value: unknown): string {
  if (value === null || value === undefined || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}

// 0.5px steps: below what a designer can see, above the float noise auto-layout produces.
const half = (n: number) => Math.round(n * 2) / 2;

/** Pre-order rows of [depth, id, name, type, text, componentId, visible, bbox-relative-to-frame].
 * Depth + pre-order encode the tree shape and child order; the root's row carries the frame size. */
export function structureCanonical(root: PluginFrameNode): string {
  const origin = root.absoluteBoundingBox ?? { x: 0, y: 0, width: 0, height: 0 };
  const rows: unknown[] = [];
  const walk = (node: PluginFrameNode, depth: number) => {
    const box = node.absoluteBoundingBox;
    rows.push([
      depth,
      node.id,
      node.name,
      node.type,
      node.characters ?? null,
      node.componentId ?? null,
      node.visible !== false,
      box ? [half(box.x - origin.x), half(box.y - origin.y), half(box.width), half(box.height)] : null,
    ]);
    for (const child of node.children ?? []) walk(child, depth + 1);
  };
  walk(root, 0);
  return canonical(rows);
}

/** Pre-order rows of [id, visual]. */
export function visualCanonical(root: PluginFrameNode): string {
  const rows: unknown[] = [];
  const walk = (node: PluginFrameNode) => {
    rows.push([node.id, node.visual ?? null]);
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return canonical(rows);
}

export async function computeFrameHashes(root: PluginFrameNode, sha256Hex: Sha256Hex): Promise<FrameHashes> {
  const [structure, visual] = await Promise.all([sha256Hex(structureCanonical(root)), sha256Hex(visualCanonical(root))]);
  return { structure: `${FRAME_HASH_VERSION}:${structure}`, visual: `${FRAME_HASH_VERSION}:${visual}` };
}

export function compareFrameHashes(
  stored: { structureHash: string | null; visualHash: string | null },
  current: FrameHashes,
): FrameSyncStatus {
  const prefix = `${FRAME_HASH_VERSION}:`;
  if (!stored.structureHash?.startsWith(prefix) || !stored.visualHash?.startsWith(prefix)) return 'unknown';
  if (stored.structureHash !== current.structure) return 'content_change';
  if (stored.visualHash !== current.visual) return 'visual_change';
  return 'in_sync';
}
