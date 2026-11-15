// What the "replace with new HTML" panel counts and lists from a replace (or its dry run).
import { describe, expect, it } from 'vitest';
import { summarizeReplace, type ReplaceReport } from '@/lib/html-replace-summary';

const facts = (text: string) => ({ text, itemType: 'Button' });
const empty = { kept: [], demoted: [], stale: [], rematched: [], upgraded: [] };

function report(reconcile: Partial<ReplaceReport['reconcile'][number]>[], anchored = 0): ReplaceReport {
  return {
    reconcile: reconcile.map((r) => ({ ...empty, ...r })),
    anchoring: { anchored: Array.from({ length: anchored }, (_, i) => ({ nodeId: `n${i}` })) },
  };
}

describe('summarizeReplace', () => {
  it('nothing needs review when every anchor was kept or stayed confirmed', () => {
    const s = summarizeReplace(report([{ kept: ['a', 'b'], upgraded: [{ nodeId: 'c', anchorStatus: 'confirmed' }] }]));
    expect(s).toMatchObject({ kept: 2, upgradedConfirmed: 1, stale: 0, rematched: 0, anchored: 0, review: [], needsReview: false });
  });

  it('counts across designs', () => {
    const s = summarizeReplace(report([{ kept: ['a'] }, { kept: ['b'], stale: ['c'] }]));
    expect(s).toMatchObject({ kept: 2, stale: 1, needsReview: true });
  });

  it.each([
    ['a demoted item', report([{ demoted: [{ nodeId: 'a', before: facts('Pay'), after: facts('Pay now') }] }])],
    ['a stale item', report([{ stale: ['a'] }])],
    ['a rematched item', report([{ rematched: ['a'] }])],
    ['an item upgraded to suggested', report([{ upgraded: [{ nodeId: 'a', anchorStatus: 'suggested' }] }])],
    ['a newly anchored item', report([], 1)],
  ])('%s needs review', (_name, r) => {
    expect(summarizeReplace(r).needsReview).toBe(true);
  });

  it('lists demoted and upgraded-to-suggested items for review, old -> new when known', () => {
    const s = summarizeReplace(
      report([
        {
          demoted: [{ nodeId: 'a', before: facts('Pay'), after: facts('Pay now') }],
          upgraded: [
            { nodeId: 'b', anchorStatus: 'suggested', before: facts('Email'), after: facts('Phone') },
            { nodeId: 'c', anchorStatus: 'suggested' },
            { nodeId: 'd', anchorStatus: 'confirmed' },
          ],
        },
      ]),
    );
    expect(s.review).toEqual([
      { nodeId: 'a', before: 'Pay', after: 'Pay now' },
      { nodeId: 'b', before: 'Email', after: 'Phone' },
      { nodeId: 'c' },
    ]);
    expect(s.upgradedConfirmed).toBe(1);
  });

  it('counts the newly anchored items and the rematched ones', () => {
    const s = summarizeReplace(report([{ rematched: ['a', 'b'] }], 3));
    expect(s).toMatchObject({ rematched: 2, anchored: 3 });
  });

  it('an empty text shows as a dash', () => {
    const s = summarizeReplace(report([{ demoted: [{ nodeId: 'a', before: { text: null, itemType: '' }, after: facts('Pay') }] }]));
    expect(s.review).toEqual([{ nodeId: 'a', before: '—', after: 'Pay' }]);
  });
});

describe('summarizeReplace pendingReview', () => {
  it('carries the server count, 0 by default', () => {
    expect(summarizeReplace(report([{ kept: ['a'] }])).pendingReview).toBe(0);
    expect(summarizeReplace(report([{ kept: ['a'] }]), 3).pendingReview).toBe(3);
  });
});
