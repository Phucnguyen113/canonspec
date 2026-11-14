// The authoring board is behind GitHub OAuth and has no component harness, so these selectors
// are the one part of the bulk controls that can be exercised directly -- and they are the part
// most likely to be subtly wrong, because every mistake here is silent. An over-count promises
// work the server will refuse; an under-count quietly leaves rows behind while the button still
// reads as if it handled the selection.
import { describe, expect, it } from 'vitest';
import { idsForAgentAck, idsForAnchorConfirm, idsForStatusChange, type BulkSelectableItem } from '@/lib/board-bulk-selection';

function item(id: string, overrides: Partial<BulkSelectableItem> = {}): BulkSelectableItem {
  return { id, status: 'draft', specScope: 'node', anchorStatus: 'none', anchorConfirmedVia: null, ...overrides };
}

function lookup(...items: BulkSelectableItem[]) {
  return new Map(items.map((it) => [it.id, it]));
}

describe('idsForAnchorConfirm', () => {
  it('picks only suggested design items', () => {
    const items = lookup(
      item('a', { anchorStatus: 'suggested' }),
      item('b', { anchorStatus: 'confirmed' }),
      item('c', { anchorStatus: 'none' }),
      item('d', { anchorStatus: 'stale' }),
    );
    expect(idsForAnchorConfirm(['a', 'b', 'c', 'd'], items)).toEqual(['a']);
  });

  // Excluded from the count because the server rejects the whole batch over one of these -- a
  // count including it would promise work that cannot happen.
  it('excludes a screen-scoped item even when it somehow carries a suggested anchor', () => {
    const items = lookup(
      item('a', { anchorStatus: 'suggested' }),
      item('b', { anchorStatus: 'suggested', specScope: 'screen' }),
    );
    expect(idsForAnchorConfirm(['a', 'b'], items)).toEqual(['a']);
  });

  it('drops selected ids with no matching row', () => {
    const items = lookup(item('a', { anchorStatus: 'suggested' }));
    expect(idsForAnchorConfirm(['a', 'deleted-while-selected'], items)).toEqual(['a']);
  });

  it('returns nothing for an empty selection', () => {
    expect(idsForAnchorConfirm([], lookup(item('a', { anchorStatus: 'suggested' })))).toEqual([]);
  });

  it('preserves selection order', () => {
    const items = lookup(
      item('x', { anchorStatus: 'suggested' }),
      item('y', { anchorStatus: 'suggested' }),
      item('z', { anchorStatus: 'suggested' }),
    );
    expect(idsForAnchorConfirm(['z', 'x', 'y'], items)).toEqual(['z', 'x', 'y']);
  });
});

describe('idsForAgentAck', () => {
  it('keeps only selected agent-confirmed ready items', () => {
    const items = lookup(
      item('a', { anchorStatus: 'confirmed', anchorConfirmedVia: 'agent' }),
      item('b', { anchorStatus: 'confirmed', anchorConfirmedVia: 'human' }),
      item('c', { anchorStatus: 'confirmed', anchorConfirmedVia: null }),
      item('d', { anchorStatus: 'suggested', anchorConfirmedVia: 'agent' }),
      item('e', { anchorStatus: 'confirmed', anchorConfirmedVia: 'agent' }),
    );
    expect(idsForAgentAck(['d', 'a', 'b', 'c', 'gone'], items)).toEqual(['a']);
  });
});

describe('idsForStatusChange', () => {
  it('picks only rows not already at the target status', () => {
    const items = lookup(
      item('a', { status: 'draft' }),
      item('b', { status: 'review' }),
      item('c', { status: 'approved' }),
    );
    expect(idsForStatusChange(['a', 'b', 'c'], items, 'review')).toEqual(['a', 'c']);
  });

  it('returns nothing when every selected row is already at the target', () => {
    const items = lookup(item('a', { status: 'approved' }), item('b', { status: 'approved' }));
    expect(idsForStatusChange(['a', 'b'], items, 'approved')).toEqual([]);
  });

  // Status is scope-independent: a business-logic item is exactly the case where this control
  // matters most, since status is that item's publish gate and MCP cannot open it.
  it('includes screen-scoped items', () => {
    const items = lookup(item('a', { specScope: 'screen', status: 'draft' }));
    expect(idsForStatusChange(['a'], items, 'approved')).toEqual(['a']);
  });

  it('drops selected ids with no matching row', () => {
    const items = lookup(item('a', { status: 'draft' }));
    expect(idsForStatusChange(['a', 'ghost'], items, 'review')).toEqual(['a']);
  });
});
