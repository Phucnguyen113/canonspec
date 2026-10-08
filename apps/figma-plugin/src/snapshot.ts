// Dev-only measurement (spec Component 5): how do node ids behave when a designer deletes a layer
// or copy-pastes a table row? The REST spike could not finish those two cases before the rate
// limit stopped it; the plugin can, at no cost. Geometry is relative to the frame so dragging the
// whole frame does not register as every node moving.
import type { PluginFrameNode } from '@screen-spec/shared/frame-hash';

export interface IdSnapshotEntry {
  id: string;
  name: string;
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface IdSnapshotDiff {
  kept: number;
  moved: IdSnapshotEntry[];
  renamed: Array<{ before: IdSnapshotEntry; after: IdSnapshotEntry }>;
  added: IdSnapshotEntry[];
  removed: IdSnapshotEntry[];
}

export function takeIdSnapshot(root: PluginFrameNode): IdSnapshotEntry[] {
  const origin = root.absoluteBoundingBox ?? { x: 0, y: 0, width: 0, height: 0 };
  const out: IdSnapshotEntry[] = [];
  const walk = (node: PluginFrameNode) => {
    const box = node.absoluteBoundingBox ?? { x: origin.x, y: origin.y, width: 0, height: 0 };
    out.push({ id: node.id, name: node.name, type: node.type, x: box.x - origin.x, y: box.y - origin.y, w: box.width, h: box.height });
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return out;
}

const MOVE_EPSILON = 0.5;

export function diffIdSnapshots(previous: IdSnapshotEntry[], next: IdSnapshotEntry[]): IdSnapshotDiff {
  const before = new Map(previous.map((e) => [e.id, e]));
  const after = new Map(next.map((e) => [e.id, e]));
  const diff: IdSnapshotDiff = { kept: 0, moved: [], renamed: [], added: [], removed: [] };
  for (const entry of next) {
    const old = before.get(entry.id);
    if (!old) {
      diff.added.push(entry);
      continue;
    }
    diff.kept++;
    if (old.name !== entry.name) diff.renamed.push({ before: old, after: entry });
    const moved = [old.x - entry.x, old.y - entry.y, old.w - entry.w, old.h - entry.h].some((d) => Math.abs(d) > MOVE_EPSILON);
    if (moved) diff.moved.push(entry);
  }
  for (const entry of previous) if (!after.has(entry.id)) diff.removed.push(entry);
  return diff;
}

export function formatIdSnapshotReport(diff: IdSnapshotDiff): string {
  const line = (e: IdSnapshotEntry) => `  ${e.id}  ${e.type}  ${e.name}`;
  return [
    `kept ${diff.kept} · moved ${diff.moved.length} · renamed ${diff.renamed.length} · added ${diff.added.length} · removed ${diff.removed.length}`,
    diff.removed.length ? `removed:\n${diff.removed.map(line).join('\n')}` : '',
    diff.added.length ? `added:\n${diff.added.map(line).join('\n')}` : '',
    diff.renamed.length ? `renamed:\n${diff.renamed.map((r) => `  ${r.after.id}  ${r.before.name} -> ${r.after.name}`).join('\n')}` : '',
    diff.moved.length ? `moved:\n${diff.moved.map(line).join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
}
