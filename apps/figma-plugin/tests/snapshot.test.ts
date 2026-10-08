import { describe, expect, it } from 'vitest';
import type { PluginFrameNode } from '@screen-spec/shared/frame-hash';
import { diffIdSnapshots, formatIdSnapshotReport, takeIdSnapshot } from '../src/snapshot';

const node = (id: string, name: string, x: number, children?: PluginFrameNode[]): PluginFrameNode => ({
  id, name, type: children ? 'FRAME' : 'TEXT', visible: true, absoluteBoundingBox: { x, y: 0, width: 10, height: 10 }, children,
});

describe('id snapshots', () => {
  it('reports kept, moved, renamed, added and removed ids relative to the frame', () => {
    const before = takeIdSnapshot(node('1:1', 'Screen', 100, [node('1:2', 'A', 110), node('1:3', 'B', 120), node('1:4', 'C', 130)]));
    // Frame dragged by +500 (must not count as moves), 1:3 moved, 1:4 renamed, 1:2 deleted, 1:5 pasted.
    const after = takeIdSnapshot(node('1:1', 'Screen', 600, [node('1:3', 'B', 625), node('1:4', 'C copy', 630), node('1:5', 'A', 610)]));

    const diff = diffIdSnapshots(before, after);

    expect(diff.kept).toBe(3);
    expect(diff.moved.map((e) => e.id)).toEqual(['1:3']);
    expect(diff.renamed.map((r) => r.after.name)).toEqual(['C copy']);
    expect(diff.removed.map((e) => e.id)).toEqual(['1:2']);
    expect(diff.added.map((e) => e.id)).toEqual(['1:5']);
    expect(formatIdSnapshotReport(diff)).toContain('removed 1');
  });
});
