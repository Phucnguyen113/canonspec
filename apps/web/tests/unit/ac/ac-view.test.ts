import { describe, expect, it } from 'vitest';
import { acErrorMessage, expectedStamp, latestFixture, targetOptions, acPermissions, applyAcFilter, groupAcBySection, insertRefAt, parseAcFilter, pinEditingRow } from '@/lib/ac/ac-view';

const item = (id: string, over: Partial<{ sectionId: string | null; status: string; verify: string; targetIds: string[] }> = {}) => ({
  id,
  sectionId: null as string | null,
  status: 'confirmed',
  verify: 'manual',
  targetIds: [] as string[],
  ...over,
});

describe('acPermissions', () => {
  it('lets only editors edit', () => {
    expect(acPermissions(new Set(['editor']))).toEqual({ canEdit: true });
    expect(acPermissions(new Set(['reviewer']))).toEqual({ canEdit: false });
    expect(acPermissions(new Set())).toEqual({ canEdit: false });
  });
  it('takes no screen status, so an approved screen stays editable', () => {
    expect(acPermissions.length).toBe(1);
  });
});

describe('parseAcFilter', () => {
  it('reads the four params', () => {
    const f = parseAcFilter(new URLSearchParams('section=s1&nodeId=n1&status=suggested&verify=auto'));
    expect(f).toEqual({ sectionId: 's1', nodeId: 'n1', status: 'suggested', verify: 'auto' });
  });
  it('drops unknown values and empty strings', () => {
    expect(parseAcFilter(new URLSearchParams('status=bogus&verify=x&section=&nodeId='))).toEqual({});
  });
  it('accepts a plain object too', () => {
    expect(parseAcFilter({ status: 'confirmed', section: ['a', 'b'] })).toEqual({ status: 'confirmed', sectionId: 'a' });
  });
});

describe('applyAcFilter', () => {
  const items = [
    item('a', { sectionId: 's1', targetIds: ['n1'] }),
    item('b', { status: 'suggested', verify: 'auto', targetIds: ['n1', 'n2'] }),
    item('c', { sectionId: 's1', status: 'suggested' }),
  ];
  it('returns everything without a filter', () => expect(applyAcFilter(items, {})).toHaveLength(3));
  it('combines criteria', () => {
    expect(applyAcFilter(items, { sectionId: 's1', status: 'suggested' }).map((i) => i.id)).toEqual(['c']);
    expect(applyAcFilter(items, { nodeId: 'n1' }).map((i) => i.id)).toEqual(['a', 'b']);
    expect(applyAcFilter(items, { verify: 'auto' }).map((i) => i.id)).toEqual(['b']);
  });
  it('filters to the no-section group with sectionId "none"', () => {
    expect(applyAcFilter(items, { sectionId: 'none' }).map((i) => i.id)).toEqual(['b']);
  });
});

describe('groupAcBySection', () => {
  const sections = [
    { id: 's1', label: 'One' },
    { id: 's2', label: 'Two' },
  ];
  it('keeps section order, skips empty sections, puts null last', () => {
    const g = groupAcBySection([item('x'), item('y', { sectionId: 's2' }), item('z', { sectionId: 's2' })], sections, 'None');
    expect(g.map((x) => [x.sectionId, x.label, x.items.map((i) => i.id)])).toEqual([
      ['s2', 'Two', ['y', 'z']],
      [null, 'None', ['x']],
    ]);
  });
  it('treats an unknown section id as no section', () => {
    const g = groupAcBySection([item('x', { sectionId: 'gone' })], sections, 'None');
    expect(g).toEqual([{ sectionId: null, label: 'None', items: [expect.objectContaining({ id: 'x' })] }]);
  });
});

describe('insertRefAt', () => {
  const ref = '[@X](spec:node/x)';
  it('inserts at the caret and moves the caret after the ref', () => {
    expect(insertRefAt('ab', 1, ref)).toEqual({ text: `a${ref}b`, caret: 1 + ref.length });
  });
  it('clamps a caret outside the text', () => {
    expect(insertRefAt('ab', -5, ref)).toEqual({ text: `${ref}ab`, caret: ref.length });
    expect(insertRefAt('ab', 99, ref)).toEqual({ text: `ab${ref}`, caret: 2 + ref.length });
  });
  it('works on empty text', () => {
    expect(insertRefAt('', 0, ref)).toEqual({ text: ref, caret: ref.length });
  });
});

describe('acErrorMessage', () => {
  const msgs = { conflict: 'c', target: 't', empty: 'e', invalid: 'i', generic: 'g' };
  it('maps known tokens and falls back to generic', () => {
    expect(acErrorMessage('AC_CONFLICT', msgs)).toBe('c');
    expect(acErrorMessage('AC_TARGET_OUTSIDE_SCREEN', msgs)).toBe('t');
    expect(acErrorMessage('AC_EMPTY_FIELD', msgs)).toBe('e');
    expect(acErrorMessage('AC_INVALID_INPUT', msgs)).toBe('i');
    expect(acErrorMessage('boom', msgs)).toBe('g');
  });
});

describe('expectedStamp', () => {
  it('prefers the stamp captured when the form opened over the current one', () => {
    expect(expectedStamp('t1', 't2')).toBe('t1');
  });
  it('falls back to the current stamp when none was captured', () => {
    expect(expectedStamp(undefined, 't2')).toBe('t2');
  });
});

describe('targetOptions', () => {
  const nodes = [
    { id: 'i1', code: '#3', name: 'Submit button', isRule: false },
    { id: 'r1', code: 'BR-6', name: 'Email format', isRule: true },
    { id: 'r2', code: 'BR-7', name: 'Password length', isRule: true },
    { id: 'i2', code: '#1', name: 'Email field', isRule: false },
  ];
  it('lists rules before items, keeping order inside each group', () => {
    expect(targetOptions(nodes, '').map((o) => o.id)).toEqual(['r1', 'r2', 'i1', 'i2']);
  });
  it('labels name first, then code', () => {
    expect(targetOptions(nodes, '')[0]!.label).toBe('Email format BR-6');
  });
  it('matches name or code, case-insensitively', () => {
    expect(targetOptions(nodes, 'br-6').map((o) => o.id)).toEqual(['r1']);
    expect(targetOptions(nodes, 'EMAIL').map((o) => o.id)).toEqual(['r1', 'i2']);
    expect(targetOptions(nodes, '  zzz ')).toEqual([]);
  });
});

describe('latestFixture', () => {
  const older = { body: 'old', updatedAt: '2026-10-16T01:00:00.000Z' };
  const newer = { body: 'new', updatedAt: '2026-10-16T02:00:00.000Z' };
  it('prefers the just-saved copy until the refreshed prop catches up', () => {
    expect(latestFixture(older, newer)).toEqual(newer);
  });
  it('prefers the prop once it is newer than what this editor saved', () => {
    expect(latestFixture(newer, older)).toEqual(newer);
  });
  it('handles a missing side', () => {
    expect(latestFixture(null, newer)).toEqual(newer);
    expect(latestFixture(older, null)).toEqual(older);
    expect(latestFixture(null, null)).toBeNull();
  });
});

describe('pinEditingRow', () => {
  it('leaves the list alone when nothing is being edited', () => {
    const items = [item('a'), item('b')];
    expect(pinEditingRow(items, null)).toBe(items);
  });

  it('keeps the edited row in the group it was opened in after a refresh moved it', () => {
    const rows = pinEditingRow([item('a', { sectionId: 's1' }), item('b', { sectionId: 's2' })], { row: item('b', { sectionId: 's1' }), sectionId: 's1' });
    expect(rows.map((r) => [r.id, r.sectionId])).toEqual([
      ['a', 's1'],
      ['b', 's1'],
    ]);
  });

  it('keeps the live copy of the row (newer stamp) in its place', () => {
    const live = { ...item('b', { sectionId: 's1' }), status: 'suggested' };
    const rows = pinEditingRow([item('a'), live], { row: item('b', { sectionId: 's1' }), sectionId: 's1' });
    expect(rows[1]).toEqual({ ...live, sectionId: 's1' });
  });

  it('keeps a row that left the filter or was deleted, from the snapshot, at the end', () => {
    const snapshot = item('gone', { sectionId: 's1' });
    const rows = pinEditingRow([item('a')], { row: snapshot, sectionId: 's1' });
    expect(rows.map((r) => r.id)).toEqual(['a', 'gone']);
    expect(rows[1]).toEqual(snapshot);
  });
});
