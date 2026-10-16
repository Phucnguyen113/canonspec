import { describe, expect, it } from 'vitest';
import { recordReturn, shouldClearReturn, type ReturnPoint } from '../return-point';

const point: ReturnPoint = { mode: 'table', designId: 'd1', nodeId: 'n1', scrollTop: 420 };

describe('return point', () => {
  it('keeps exactly the four fields and does not alias the input', () => {
    const input = { ...point, extra: 1 } as ReturnPoint;
    const r = recordReturn(input);
    expect(r).toEqual(point);
    expect(r).not.toBe(input);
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
