import { describe, expect, it } from 'vitest';
import { toDesignRow, type DesignWithCounts } from '@/lib/design-row';

const base = (over: Partial<DesignWithCounts>): DesignWithCounts => ({
  id: 'd1',
  label: 'Main',
  order: 0,
  backgroundImage: '/x.png',
  source: 'figma',
  figmaSnapshot: null,
  _count: { nodes: 2 },
  ...over,
});
const snapshot = (candidates: number) => ({
  _count: { candidates },
  lastCheckedAt: new Date('2026-01-02T03:04:05Z'),
  driftSummary: null,
});

describe('toDesignRow', () => {
  it('keeps the Figma behaviour: drift check on, snapshot data carried over', () => {
    const row = toDesignRow(base({ figmaSnapshot: snapshot(7) }));
    expect(row).toMatchObject({ source: 'figma', canCheckDrift: true, candidateCount: 7, anchoredCount: 2, lastCheckedAt: '2026-01-02T03:04:05.000Z' });
  });

  it('html with a snapshot: counts candidates but cannot check drift', () => {
    const row = toDesignRow(base({ source: 'html', figmaSnapshot: snapshot(5) }));
    expect(row).toMatchObject({ source: 'html', canCheckDrift: false, candidateCount: 5 });
  });

  it('image: no suggestions, no drift check', () => {
    const row = toDesignRow(base({ source: 'image' }));
    expect(row).toMatchObject({ source: 'image', canCheckDrift: false, candidateCount: 0, lastCheckedAt: null, driftSummary: null });
  });

  it('figma without a snapshot cannot check drift', () => {
    expect(toDesignRow(base({})).canCheckDrift).toBe(false);
  });
});
