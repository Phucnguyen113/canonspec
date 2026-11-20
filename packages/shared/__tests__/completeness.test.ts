import { describe, expect, it } from 'vitest';
import { isWrittenIn, itemCompleteness, screenCompleteness, sumCompleteness, type CompletenessNodeInput, type CompletenessSpecInput } from '../completeness';

function node(overrides: Partial<CompletenessNodeInput> = {}): CompletenessNodeInput {
  return { id: 'n1', itemName: { vi: 'Nút gửi', ja: '送信' }, sectionId: 's1', anchorStatus: 'confirmed', specScope: 'node', ...overrides };
}
function spec(overrides: Partial<CompletenessSpecInput> = {}): CompletenessSpecInput {
  return { logic: { vi: 'Bấm để gửi', ja: '押して送信' }, ...overrides };
}

describe('itemCompleteness', () => {
  it('is complete on the primary language alone, with no translation anywhere', () => {
    const ic = itemCompleteness(node({ itemName: { vi: 'Nút gửi' } }), spec({ logic: { vi: 'Bấm để gửi' } }), 'vi');
    expect(ic.isComplete).toBe(true);
  });

  it('stays complete when a secondary language is blank', () => {
    // The whole point of the split: a missing translation is not unfinished authoring.
    const ic = itemCompleteness(node(), spec({ logic: { vi: 'Bấm để gửi', ja: '' } }), 'vi');
    expect(ic.isComplete).toBe(true);
  });

  it('is incomplete with no spec at all', () => {
    const ic = itemCompleteness(node(), null, 'vi');
    expect(ic).toMatchObject({ missingSpec: true, isComplete: false });
  });

  it('is incomplete when the primary language has no logic', () => {
    const ic = itemCompleteness(node(), spec({ logic: { ja: '押して送信' } }), 'vi');
    expect(ic).toMatchObject({ missingPrimaryLogic: true, isComplete: false });
  });

  it('is incomplete when the primary language has no name', () => {
    const ic = itemCompleteness(node({ itemName: { ja: '送信' } }), spec(), 'vi');
    expect(ic).toMatchObject({ missingPrimaryName: true, isComplete: false });
  });

  it('treats a primary language holding only whitespace as unwritten', () => {
    const ic = itemCompleteness(node(), spec({ logic: { vi: '   ' } }), 'vi');
    expect(ic.isComplete).toBe(false);
  });

  it('follows the project when the primary language is not Vietnamese', () => {
    const ic = itemCompleteness(node({ itemName: { ja: '送信' } }), spec({ logic: { ja: '押して送信' } }), 'ja');
    expect(ic.isComplete).toBe(true);
  });

  it('still requires a section and a confirmed anchor for a design item', () => {
    expect(itemCompleteness(node({ sectionId: null }), spec(), 'vi')).toMatchObject({ unassignedSection: true, isComplete: false });
    for (const anchorStatus of ['none', 'suggested', 'stale']) {
      expect(itemCompleteness(node({ anchorStatus }), spec(), 'vi').isComplete).toBe(false);
    }
  });

  it('exempts a screen-scoped item from both the anchor and the section', () => {
    const ic = itemCompleteness(node({ specScope: 'screen', anchorStatus: 'none', sectionId: null }), spec(), 'vi');
    expect(ic.isComplete).toBe(true);
  });

  it('still requires content of a screen-scoped item', () => {
    expect(itemCompleteness(node({ specScope: 'screen', anchorStatus: 'none' }), null, 'vi').isComplete).toBe(false);
  });
});

describe('isWrittenIn', () => {
  it('is the shared definition of "there is something here to translate"', () => {
    expect(isWrittenIn(node({ itemName: { vi: 'x' } }), spec({ logic: { vi: 'y' } }), 'vi')).toBe(true);
    expect(isWrittenIn(node({ itemName: { vi: 'x' } }), spec({ logic: {} }), 'vi')).toBe(false);
    expect(isWrittenIn(node({ itemName: {} }), spec({ logic: { vi: 'y' } }), 'vi')).toBe(false);
    expect(isWrittenIn(node(), null, 'vi')).toBe(false);
  });
});

describe('screenCompleteness', () => {
  const complete = { node: node(), spec: spec() };

  it('reports 0 rather than NaN for a screen with no items', () => {
    expect(screenCompleteness([], 'vi')).toMatchObject({ totalItems: 0, completeItems: 0, percentComplete: 0 });
  });

  it('counts an item missing only its translations as complete', () => {
    const untranslated = { node: node({ itemName: { vi: 'Nút gửi' } }), spec: spec({ logic: { vi: 'Bấm để gửi' } }) };
    expect(screenCompleteness([complete, untranslated], 'vi')).toMatchObject({ completeItems: 2, percentComplete: 100 });
  });

  it('counts each kind of authoring debt separately', () => {
    const counts = screenCompleteness(
      [
        complete,
        { node: node(), spec: null },
        { node: node({ sectionId: null }), spec: spec() },
        { node: node({ anchorStatus: 'suggested' }), spec: spec() },
      ],
      'vi',
    );
    expect(counts).toMatchObject({ totalItems: 4, completeItems: 1, missingSpec: 1, unassignedSection: 1, notAnchorConfirmed: 1 });
  });

  it('never charges a screen-scoped item with a missing section or anchor', () => {
    // Debt a screen has no way to pay off would leave an amber chip on a screen reporting 100%.
    const counts = screenCompleteness([{ node: node({ specScope: 'screen', anchorStatus: 'none', sectionId: null }), spec: spec() }], 'vi');
    expect(counts).toMatchObject({ completeItems: 1, unassignedSection: 0, notAnchorConfirmed: 0, percentComplete: 100 });
  });

  it('reports both halves of "not written" separately and as one total', () => {
    const counts = screenCompleteness(
      [{ node: node(), spec: spec({ logic: { ja: '押して送信' } }) }, { node: node(), spec: null }],
      'vi',
    );
    expect(counts).toMatchObject({ missingSpec: 1, missingPrimaryText: 1, notWritten: 2, completeItems: 0 });
  });

  it('never counts the same item under both halves', () => {
    const counts = screenCompleteness([{ node: node(), spec: null }], 'vi');
    expect(counts.missingSpec + counts.missingPrimaryText).toBe(counts.notWritten);
  });

  it('rounds the percentage to a whole number', () => {
    expect(screenCompleteness([complete, { node: node(), spec: null }, { node: node(), spec: null }], 'vi').percentComplete).toBe(33);
  });
});

describe('screens with no design (code-first)', () => {
  it('an item needs no anchor when the screen has no design, and needs one again once it has', () => {
    const unanchored = node({ anchorStatus: 'none' });
    expect(itemCompleteness(unanchored, spec(), 'vi', { anchorsRequired: false }).isComplete).toBe(true);
    expect(itemCompleteness(unanchored, spec(), 'vi').isComplete).toBe(false);
    // Still needs its text and its section.
    expect(itemCompleteness(node({ anchorStatus: 'none', sectionId: null }), spec(), 'vi', { anchorsRequired: false }).isComplete).toBe(false);
    expect(itemCompleteness(unanchored, null, 'vi', { anchorsRequired: false }).isComplete).toBe(false);
  });

  it('counts no item as waiting for an anchor', () => {
    const counts = screenCompleteness([{ node: node({ anchorStatus: 'none' }), spec: spec() }], 'vi', { anchorsRequired: false });
    expect(counts).toMatchObject({ completeItems: 1, percentComplete: 100, notAnchorConfirmed: 0 });
  });

  it('sumCompleteness adds screens computed with their own options', () => {
    const codeFirst = screenCompleteness([{ node: node({ anchorStatus: 'none' }), spec: spec() }], 'vi', { anchorsRequired: false });
    const designed = screenCompleteness([{ node: node({ anchorStatus: 'none' }), spec: spec() }], 'vi');
    expect(sumCompleteness([codeFirst, designed])).toMatchObject({ totalItems: 2, completeItems: 1, percentComplete: 50, notAnchorConfirmed: 1 });
    expect(sumCompleteness([])).toMatchObject({ totalItems: 0, percentComplete: 0 });
  });
});
