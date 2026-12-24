import { describe, expect, it } from 'vitest';
import { parseReadParams } from '@/lib/reading/read-params';

describe('parseReadParams', () => {
  it('reads mode and filter', () => {
    expect(parseReadParams({ mode: 'read', filter: 'stale' })).toEqual({ initialMode: 'table', readFilter: 'stale' });
    expect(parseReadParams({ mode: 'read', filter: 'notRewritten' })).toEqual({ initialMode: 'table', readFilter: 'notRewritten' });
  });

  it('drops an unknown filter', () => {
    expect(parseReadParams({ mode: 'read', filter: 'x' })).toEqual({ initialMode: 'table' });
    expect(parseReadParams({ mode: 'read' })).toEqual({ initialMode: 'table' });
  });

  it('takes mode=table the same way: old links say read, new ones table', () => {
    expect(parseReadParams({ mode: 'table', filter: 'stale' })).toEqual({ initialMode: 'table', readFilter: 'stale' });
    expect(parseReadParams({ mode: 'table' })).toEqual({ initialMode: 'table' });
  });

  it('gives nothing without a mode it knows', () => {
    expect(parseReadParams({ mode: 'explore' })).toEqual({});
    expect(parseReadParams({ filter: 'stale' })).toEqual({});
    expect(parseReadParams({})).toEqual({});
  });
});
