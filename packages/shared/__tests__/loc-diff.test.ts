import { describe, expect, it } from 'vitest';
import { diffSpecRevisions, type SpecRevisionSnapshot } from '../loc-diff';

const FULL_LOC = { vi: 'vi', en: 'en', ja: 'ja' };

function snapshot(overrides: Partial<SpecRevisionSnapshot> = {}): SpecRevisionSnapshot {
  return {
    itemName: FULL_LOC,
    itemType: 'Textbox',
    sectionId: 'sec-1',
    status: 'draft',
    spec: {
      required: false,
      min: null,
      max: null,
      default: null,
      formatPlaceholder: null,
      logic: FULL_LOC,
      ...overrides.spec,
    },
    ...overrides,
  };
}

describe('diffSpecRevisions', () => {
  it('reports no changes between two identical snapshots', () => {
    const diff = diffSpecRevisions(snapshot(), snapshot());
    expect(diff.scalarChanges).toEqual([]);
    expect(diff.locChanges).toEqual([]);
  });

  it('reports a changed top-level scalar field', () => {
    const diff = diffSpecRevisions(snapshot(), snapshot({ itemType: 'Dropdown' }));
    expect(diff.scalarChanges).toEqual([{ field: 'itemType', before: 'Textbox', after: 'Dropdown' }]);
  });

  it('reports a null <-> value transition on sectionId', () => {
    const diff = diffSpecRevisions(snapshot({ sectionId: null }), snapshot({ sectionId: 'sec-2' }));
    expect(diff.scalarChanges).toEqual([{ field: 'sectionId', before: null, after: 'sec-2' }]);
  });

  it('reports a changed nested spec scalar field, prefixed', () => {
    const diff = diffSpecRevisions(snapshot(), snapshot({ spec: { ...snapshot().spec, required: true } }));
    expect(diff.scalarChanges).toEqual([{ field: 'spec.required', before: false, after: true }]);
  });

  it('reports exactly the changed locale in itemName, not the unchanged ones', () => {
    const diff = diffSpecRevisions(snapshot(), snapshot({ itemName: { vi: 'vi', en: 'changed', ja: 'ja' } }));
    expect(diff.locChanges).toEqual([{ field: 'itemName', locales: [{ locale: 'en', before: 'en', after: 'changed' }] }]);
  });

  it('reports multiple changed locales in spec.logic', () => {
    const diff = diffSpecRevisions(
      snapshot(),
      snapshot({ spec: { ...snapshot().spec, logic: { vi: 'changed-vi', en: 'en', ja: 'changed-ja' } } }),
    );
    expect(diff.locChanges).toEqual([
      {
        field: 'spec.logic',
        locales: [
          { locale: 'vi', before: 'vi', after: 'changed-vi' },
          { locale: 'ja', before: 'ja', after: 'changed-ja' },
        ],
      },
    ]);
  });

  it('does not treat the spec object itself as a scalar diff', () => {
    const diff = diffSpecRevisions(snapshot(), snapshot({ spec: { ...snapshot().spec, min: '1' } }));
    expect(diff.scalarChanges.some((c) => c.field === 'spec')).toBe(false);
    expect(diff.scalarChanges).toEqual([{ field: 'spec.min', before: null, after: '1' }]);
  });

  it('diffs a field missing from the older snapshot against its default, not a crash', () => {
    const older = snapshot();
    const olderSpec = { ...older.spec } as Partial<SpecRevisionSnapshot['spec']>;
    delete olderSpec.formatPlaceholder;
    const partial = { ...older, spec: olderSpec } as unknown as SpecRevisionSnapshot;
    const diff = diffSpecRevisions(partial, snapshot({ spec: { ...older.spec, formatPlaceholder: 'x' } }));
    expect(diff.scalarChanges).toContainEqual({ field: 'spec.formatPlaceholder', before: undefined, after: 'x' });
  });

  it('combines both scalar and Loc changes when both change together', () => {
    const diff = diffSpecRevisions(snapshot(), snapshot({ status: 'review', itemName: { vi: 'moi', en: 'en', ja: 'ja' } }));
    expect(diff.scalarChanges).toEqual([{ field: 'status', before: 'draft', after: 'review' }]);
    expect(diff.locChanges).toEqual([{ field: 'itemName', locales: [{ locale: 'vi', before: 'vi', after: 'moi' }] }]);
  });
});

describe('a language the three-locale model never had', () => {
  it('reports a change in it, instead of dropping it from the history', () => {
    // Before per-project languages this diff walked a fixed vi/en/ja list, so a Korean edit
    // would have been recorded and then rendered as "nothing changed".
    const before = snapshot({ itemName: { vi: 'Nút gửi' } });
    const after = snapshot({ itemName: { vi: 'Nút gửi', ko: '제출' } });

    const diff = diffSpecRevisions(before, after);

    expect(diff.locChanges).toEqual([
      { field: 'itemName', locales: [{ locale: 'ko', before: '', after: '제출' }] },
    ]);
  });

  it('still reports a language the project has since dropped', () => {
    // A revision is a record of what was there at the time; removing a language from the
    // project must not rewrite it.
    const diff = diffSpecRevisions(snapshot({ itemName: { vi: 'x', ja: '送信' } }), snapshot({ itemName: { vi: 'x' } }));
    expect(diff.locChanges).toEqual([{ field: 'itemName', locales: [{ locale: 'ja', before: '送信', after: '' }] }]);
  });

  it('sees no change when only the untouched languages differ in key presence', () => {
    // An absent key and an empty string are the same nothing, so adding a blank one is not an edit.
    expect(diffSpecRevisions(snapshot({ itemName: { vi: 'x' } }), snapshot({ itemName: { vi: 'x', ja: '' } })).locChanges).toEqual([]);
  });
});
