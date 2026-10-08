import { describe, expect, it } from 'vitest';
import { translationCoverage, untranslatedLanguages, type CoverageItemInput } from '../translation-coverage';

function item(name: Record<string, string>, logic: Record<string, string> | null): CoverageItemInput {
  return { node: { itemName: name }, spec: logic ? { logic } : null };
}

const VI_ONLY = item({ vi: 'Nút gửi' }, { vi: 'Bấm để gửi' });
const VI_JA = item({ vi: 'Nút gửi', ja: '送信' }, { vi: 'Bấm để gửi', ja: '押して送信' });
const UNWRITTEN = item({}, null);

describe('translationCoverage', () => {
  it('measures against items already written in the primary language, not against every item', () => {
    // Nobody can translate what has not been written, so counting unwritten items as
    // untranslated hands the translator a number their own work cannot move.
    const coverage = translationCoverage([VI_JA, UNWRITTEN], ['vi', 'ja'], 'vi');
    expect(coverage.translatable).toBe(1);
    expect(coverage.languages).toEqual([{ language: 'ja', translated: 1, translatable: 1, percent: 100 }]);
  });

  it('reports unwritten items once, not once per language', () => {
    // "Not written yet" belongs to the authoring axis; repeating it under every language would
    // be the same debt counted three times.
    const coverage = translationCoverage([VI_ONLY, UNWRITTEN, UNWRITTEN], ['vi', 'en', 'ja'], 'vi');
    expect(coverage.notWritten).toBe(2);
    expect(coverage.languages.map((l) => l.language)).toEqual(['en', 'ja']);
  });

  it('leaves the primary language out entirely -- it is 100% by definition', () => {
    const coverage = translationCoverage([VI_JA], ['vi', 'ja'], 'vi');
    expect(coverage.languages.map((l) => l.language)).toEqual(['ja']);
  });

  it('needs both the name and the logic translated before an item counts', () => {
    const halfDone = item({ vi: 'Nút gửi', ja: '送信' }, { vi: 'Bấm để gửi' });
    const coverage = translationCoverage([halfDone], ['vi', 'ja'], 'vi');
    expect(coverage.languages[0]).toEqual({ language: 'ja', translated: 0, translatable: 1, percent: 0 });
  });

  it('is 0%, not 100%, for a language nobody has started', () => {
    const coverage = translationCoverage([VI_ONLY, VI_ONLY], ['vi', 'ko'], 'vi');
    expect(coverage.languages[0]).toEqual({ language: 'ko', translated: 0, translatable: 2, percent: 0 });
  });

  it('reports 0%, not NaN, when nothing is translatable yet', () => {
    const coverage = translationCoverage([UNWRITTEN], ['vi', 'ja'], 'vi');
    expect(coverage.translatable).toBe(0);
    expect(coverage.languages[0]).toEqual({ language: 'ja', translated: 0, translatable: 0, percent: 0 });
  });

  it('returns no language rows at all for a single-language project', () => {
    const coverage = translationCoverage([VI_ONLY], ['vi'], 'vi');
    expect(coverage.languages).toEqual([]);
    expect(coverage.translatable).toBe(1);
  });

  it('keeps the configured order so columns do not reshuffle between screens', () => {
    const coverage = translationCoverage([VI_ONLY], ['vi', 'ja', 'en', 'ko'], 'vi');
    expect(coverage.languages.map((l) => l.language)).toEqual(['ja', 'en', 'ko']);
  });

  it('ignores content in a language the project no longer configures', () => {
    const withDropped = item({ vi: 'Nút gửi', ja: '送信' }, { vi: 'Bấm để gửi', ja: '押して送信' });
    const coverage = translationCoverage([withDropped], ['vi', 'ko'], 'vi');
    expect(coverage.languages.map((l) => l.language)).toEqual(['ko']);
  });

  it('rounds to whole percent', () => {
    const coverage = translationCoverage([VI_JA, VI_ONLY, VI_ONLY], ['vi', 'ja'], 'vi');
    expect(coverage.languages[0].percent).toBe(33);
  });
});

describe('untranslatedLanguages', () => {
  it('lists the secondary languages one item still needs', () => {
    expect(untranslatedLanguages(VI_ONLY, ['vi', 'en', 'ja'], 'vi')).toEqual(['en', 'ja']);
    expect(untranslatedLanguages(VI_JA, ['vi', 'en', 'ja'], 'vi')).toEqual(['en']);
  });

  it('owes nothing for an item nobody has written', () => {
    // A badge here would ask a translator for work that does not exist yet.
    expect(untranslatedLanguages(UNWRITTEN, ['vi', 'en', 'ja'], 'vi')).toEqual([]);
  });

  it('never names the primary language', () => {
    expect(untranslatedLanguages(VI_ONLY, ['vi'], 'vi')).toEqual([]);
  });

  it('agrees with the screen-level count it sits under', () => {
    // A row claiming a language the percentage above it says is finished is the disagreement
    // this function exists on the same module to prevent.
    const items = [VI_JA, VI_ONLY];
    const coverage = translationCoverage(items, ['vi', 'ja'], 'vi');
    const owed = items.filter((i) => untranslatedLanguages(i, ['vi', 'ja'], 'vi').includes('ja')).length;
    expect(coverage.languages[0].translatable - coverage.languages[0].translated).toBe(owed);
  });
});
