import { describe, expect, it } from 'vitest';
import type { SpecDetail } from '@screen-spec/shared';
import { buildConstraintChips } from '../constraint-chips';
import { labelsFor } from '../i18n';

const t = labelsFor('en');

function spec(over: Partial<SpecDetail> = {}): SpecDetail {
  return { required: false, logic: { vi: '', en: '', ja: '' }, ...over };
}

function texts(chips: { text: string }[]): string[] {
  return chips.map((c) => c.text);
}

describe('buildConstraintChips', () => {
  // The whole point of the chip list: a field with no value produces no chip, so the three
  // columns that were empty on nearly every row stop taking space on any row.
  it('emits only the type and required chips when nothing else is set', () => {
    expect(texts(buildConstraintChips('Textbox', spec(), t))).toEqual(['Textbox', 'Not required']);
  });

  it('marks the required chip for emphasis and leaves the others plain', () => {
    const chips = buildConstraintChips('Textbox', spec({ required: true }), t);
    expect(chips.find((c) => c.key === 'required')).toEqual({
      key: 'required',
      text: 'Required',
      emphasis: true,
    });
    expect(chips.find((c) => c.key === 'type')?.emphasis).toBeUndefined();
  });

  // Both directions of `required` are always shown. This is spec read by a customer: an
  // absent chip must never be the thing that means "not required".
  it('states not-required explicitly rather than omitting the chip', () => {
    expect(texts(buildConstraintChips('Text', spec({ required: false }), t))).toContain('Not required');
  });

  it('collapses min and max into one chip', () => {
    expect(texts(buildConstraintChips('Textbox', spec({ min: '1', max: '60' }), t))).toContain('1–60');
  });

  it('phrases a min-only bound as a lower bound', () => {
    const chips = texts(buildConstraintChips('Textbox', spec({ min: '1' }), t));
    expect(chips).toContain('≥ 1');
    expect(chips.some((c) => c.includes('–'))).toBe(false);
  });

  it('phrases a max-only bound as an upper bound', () => {
    expect(texts(buildConstraintChips('Textbox', spec({ max: '60' }), t))).toContain('≤ 60');
  });

  it('labels the default value but shows a format value verbatim', () => {
    const chips = texts(
      buildConstraintChips('Image', spec({ default: 'default.png', formatPlaceholder: 'jpg, png' }), t),
    );
    expect(chips).toContain('Default: default.png');
    expect(chips).toContain('jpg, png');
  });

  // An unspecced node still has an itemType -- it came off the design. The row renders the
  // "not specced yet" note beside this single chip, so emitting a required chip here would
  // assert something nobody has authored.
  it('emits only the type chip when the node has no spec at all', () => {
    expect(texts(buildConstraintChips('Icon', undefined, t))).toEqual(['Icon']);
  });

  it('keeps chip keys unique so they can be used as render keys', () => {
    const chips = buildConstraintChips(
      'Textbox',
      spec({ required: true, min: '1', max: '60', default: 'x', formatPlaceholder: 'y' }),
      t,
    );
    expect(new Set(chips.map((c) => c.key)).size).toBe(chips.length);
  });
});
