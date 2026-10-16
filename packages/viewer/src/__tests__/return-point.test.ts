import { describe, expect, it } from 'vitest';
import { recordReturn, restorePlan, shouldClearReturn, type ReturnPoint } from '../return-point';

const point: ReturnPoint = { mode: 'table', designId: 'd1', nodeId: 'n1', paneScrollTop: 420, windowScrollY: 90 };

describe('return point', () => {
  it('records both scroll positions, a pane-less page as null', () => {
    expect(recordReturn(point)).toMatchObject({ paneScrollTop: 420, windowScrollY: 90 });
    expect(recordReturn({ ...point, paneScrollTop: null })).toMatchObject({ paneScrollTop: null, windowScrollY: 90 });
  });

  it('restores both containers, so a chip on the page and one in the pane both come back', () => {
    expect(restorePlan(point)).toEqual({ pane: 420, window: 90 });
    expect(restorePlan({ ...point, paneScrollTop: null, windowScrollY: 0 })).toEqual({ pane: null, window: 0 });
  });

  it('clears when the reader selects another item than the one just opened', () => {
    expect(shouldClearReturn(point, 'n9', 'n2')).toBe(true);
    expect(shouldClearReturn(point, null, 'n2')).toBe(true);
  });

  it('keeps when the opened item is still the selected one, and has nothing to clear without a point', () => {
    expect(shouldClearReturn(point, 'n2', 'n2')).toBe(false);
    expect(shouldClearReturn(null, 'n9', 'n2')).toBe(false);
  });
});
