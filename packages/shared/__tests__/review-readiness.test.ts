import { describe, expect, it } from 'vitest';
import { assessSubmitReadiness } from '../review-readiness';
import type { ScreenCompletenessCounts } from '../completeness';

function counts(overrides: Partial<ScreenCompletenessCounts>): ScreenCompletenessCounts {
  return {
    totalItems: 10,
    completeItems: 10,
    percentComplete: 100,
    notWritten: 0,
    missingSpec: 0,
    missingPrimaryText: 0,
    unassignedSection: 0,
    notAnchorConfirmed: 0,
    ...overrides,
  };
}

describe('assessSubmitReadiness', () => {
  it('is ready when every item is complete', () => {
    expect(assessSubmitReadiness(counts({})).verdict).toBe('ready');
  });

  it('blocks a screen with no items at all', () => {
    expect(assessSubmitReadiness(counts({ totalItems: 0, completeItems: 0, percentComplete: 0 })).verdict).toBe('blocked');
  });

  // The Ad_L_001 case from the 2026-09-18 eval: 20 items, nothing written, submit went through.
  it('blocks a screen where nothing is written yet', () => {
    const r = assessSubmitReadiness(counts({ totalItems: 20, completeItems: 0, percentComplete: 0, notWritten: 20, notAnchorConfirmed: 20 }));
    expect(r.verdict).toBe('blocked');
  });

  it('needs acknowledgement when some items are incomplete', () => {
    const r = assessSubmitReadiness(
      counts({ totalItems: 53, completeItems: 48, percentComplete: 91, notWritten: 3, notAnchorConfirmed: 2, unassignedSection: 1 }),
    );
    expect(r).toEqual({
      verdict: 'needs-ack',
      totalItems: 53,
      completeItems: 48,
      notWritten: 3,
      notAnchorConfirmed: 2,
      unassignedSection: 1,
      agentConfirmedAnchors: 0,
      designsChangedSinceApproval: 0,
    });
  });

  it('reports agent-confirmed anchors without changing the verdict', () => {
    expect(assessSubmitReadiness(counts({}), 3)).toMatchObject({ verdict: 'ready', agentConfirmedAnchors: 3 });
    expect(assessSubmitReadiness(counts({ completeItems: 9 }), 3)).toMatchObject({ verdict: 'needs-ack', agentConfirmedAnchors: 3 });
    expect(assessSubmitReadiness(counts({ totalItems: 0, completeItems: 0 }), 3)).toMatchObject({ verdict: 'blocked', agentConfirmedAnchors: 3 });
    expect(assessSubmitReadiness(counts({})).agentConfirmedAnchors).toBe(0);
  });

  it('reports designs changed since approval without changing the verdict', () => {
    expect(assessSubmitReadiness(counts({}), 0, 2)).toMatchObject({ verdict: 'ready', designsChangedSinceApproval: 2 });
    expect(assessSubmitReadiness(counts({ completeItems: 9 }), 0, 2)).toMatchObject({ verdict: 'needs-ack', designsChangedSinceApproval: 2 });
    expect(assessSubmitReadiness(counts({})).designsChangedSinceApproval).toBe(0);
  });

  it('needs acknowledgement even when only anchors are missing', () => {
    expect(assessSubmitReadiness(counts({ completeItems: 9, notAnchorConfirmed: 1 })).verdict).toBe('needs-ack');
  });

  it('carries unassignedSection through, for the ack message', () => {
    expect(assessSubmitReadiness(counts({ completeItems: 9, unassignedSection: 1 })).unassignedSection).toBe(1);
  });
});
