import { describe, expect, it } from 'vitest';
import type { Loc } from '../specbundle.schema';
import {
  hasEveryLanguage,
  locHasText,
  locText,
  mergeLoc,
  missingLanguages,
  resolveForAuthoring,
  writtenLanguages,
  type LocMap,
} from '../loc-access';

const legacy: Loc = { vi: 'Bấm để gửi', en: 'Click to submit', ja: '押して送信' };

describe('locText', () => {
  it('collapses absent, empty and whitespace-only into one answer: no content', () => {
    expect(locText({ vi: 'có chữ' }, 'vi')).toBe('có chữ');
    expect(locText({}, 'vi')).toBeNull();
    expect(locText({ vi: '' }, 'vi')).toBeNull();
    expect(locText({ vi: '   \n\t ' }, 'vi')).toBeNull();
  });

  it('hands the text back untrimmed -- trimming decides emptiness, it does not edit content', () => {
    expect(locText({ vi: '  hai đầu có khoảng trắng  ' }, 'vi')).toBe('  hai đầu có khoảng trắng  ');
  });

  it('reads a language the three-locale type never had', () => {
    expect(locText({ ko: '제출' }, 'ko')).toBe('제출');
  });

  it('takes a total Loc with no conversion', () => {
    expect(locText(legacy, 'ja')).toBe('押して送信');
  });
});

describe('locHasText', () => {
  it('agrees with locText on every emptiness case', () => {
    for (const loc of [{}, { vi: '' }, { vi: '  ' }] as LocMap[]) {
      expect(locHasText(loc, 'vi')).toBe(false);
    }
    expect(locHasText({ vi: 'x' }, 'vi')).toBe(true);
  });
});

describe('writtenLanguages', () => {
  it('lists only the languages holding real text', () => {
    expect(writtenLanguages({ vi: 'x', en: '', ja: '   ', ko: 'y' })).toEqual(['vi', 'ko']);
  });

  it('includes languages the project no longer configures', () => {
    // A revision diff runs over what each side actually holds, so dropping a language from a
    // project must not erase it from the history that recorded it.
    expect(writtenLanguages({ vi: 'x', ja: 'cũ' })).toEqual(['vi', 'ja']);
  });

  it('is empty for a value with nothing written anywhere', () => {
    expect(writtenLanguages({ vi: '', en: '  ' })).toEqual([]);
  });
});

describe('missingLanguages', () => {
  it('counts an empty string as missing, not just an absent key', () => {
    expect(missingLanguages({ vi: 'x', en: '', ja: '   ' }, ['vi', 'en', 'ja'])).toEqual(['en', 'ja']);
  });

  it('ignores keys outside the configured set', () => {
    // An extra key is exactly what a removed language leaves behind. Counting it as present or
    // as missing would both be wrong: the project has stopped asking about it.
    expect(missingLanguages({ vi: 'x', ja: 'y' }, ['vi', 'en'])).toEqual(['en']);
    expect(missingLanguages({ vi: 'x', ja: 'y' }, ['vi', 'ja'])).toEqual([]);
  });

  it('keeps the configured order, so a caller renders them without re-sorting', () => {
    expect(missingLanguages({}, ['ja', 'vi', 'en'])).toEqual(['ja', 'vi', 'en']);
  });
});

describe('hasEveryLanguage', () => {
  it('answers against the project set, not a fixed three', () => {
    expect(hasEveryLanguage(legacy, ['vi', 'en', 'ja'])).toBe(true);
    expect(hasEveryLanguage(legacy, ['vi'])).toBe(true);
    expect(hasEveryLanguage(legacy, ['vi', 'en', 'ja', 'ko'])).toBe(false);
  });

  it('rejects a language holding only whitespace, where the rules it replaces accepted it', () => {
    // The two server cores it absorbs test falsiness, so a field of spaces passes there today.
    expect(hasEveryLanguage({ vi: 'x', en: '   ' }, ['vi', 'en'])).toBe(false);
  });

  it('is vacuously true for an empty language set rather than throwing', () => {
    // validateProjectLanguages already refuses to store an empty set; this is about not adding
    // a second, differently-behaved guard in the hot path.
    expect(hasEveryLanguage({}, [])).toBe(true);
  });

  it('is not a completeness check -- a project set of one is satisfied by its primary alone', () => {
    // Guards the naming: whether an item is finished asks only about the primary language.
    // If this ever starts meaning that, the two-axis split has quietly collapsed again.
    expect(hasEveryLanguage({ vi: 'chỉ tiếng Việt' }, ['vi'])).toBe(true);
    expect(hasEveryLanguage({ vi: 'chỉ tiếng Việt' }, ['vi', 'ja'])).toBe(false);
  });
});

describe('resolveForAuthoring', () => {
  it('returns the requested language when it has content, without naming it', () => {
    expect(resolveForAuthoring(legacy, 'ja', 'vi')).toEqual({ kind: 'written', text: '押して送信' });
  });

  it('falls back to the primary language and names it, so the UI can label it', () => {
    // The label is the point. Silently showing Vietnamese under a Japanese heading is the
    // failure this return type exists to prevent.
    expect(resolveForAuthoring({ vi: 'Bấm để gửi' }, 'ja', 'vi')).toEqual({
      kind: 'fallback',
      text: 'Bấm để gửi',
      language: 'vi',
    });
  });

  it('never falls back past the primary language', () => {
    // A Korean reader handed Japanese, because ja happened to be filled, cannot tell which
    // language they are looking at. resolveLoc still walks the old chain for agent callers.
    expect(resolveForAuthoring({ ja: '押して送信' }, 'ko', 'vi')).toEqual({ kind: 'empty' });
  });

  it('reports empty rather than inventing a placeholder', () => {
    expect(resolveForAuthoring({}, 'vi', 'vi')).toEqual({ kind: 'empty' });
    expect(resolveForAuthoring({ vi: '   ' }, 'vi', 'vi')).toEqual({ kind: 'empty' });
  });

  it('trims what it hands to a display surface, matching resolveLoc', () => {
    // locText stays verbatim; this is the level that renders, and the difference would
    // otherwise show up as unexplained spacing the day a call site is migrated.
    expect(resolveForAuthoring({ vi: '  có khoảng trắng  ' }, 'vi', 'vi')).toEqual({
      kind: 'written',
      text: 'có khoảng trắng',
    });
  });

  it('is written, not fallback, when the requested language IS the primary', () => {
    expect(resolveForAuthoring(legacy, 'vi', 'vi')).toEqual({ kind: 'written', text: 'Bấm để gửi' });
  });
});

describe('mergeLoc', () => {
  it('keeps a language the patch never mentions', () => {
    // The form renders one field per configured language, so a dropped language is simply
    // absent from what it submits -- writing that wholesale would delete the text on the next
    // edit of any item, and nobody would notice until the language was added back.
    expect(mergeLoc({ vi: 'Nút gửi', en: 'Submit' }, { vi: 'Nút gửi lại' })).toEqual({ vi: 'Nút gửi lại', en: 'Submit' });
  });

  it('lets the patch blank a language it does mention', () => {
    // Clearing a field is a real edit, and has to survive the merge.
    expect(mergeLoc({ vi: 'x', ja: '送信' }, { vi: 'x', ja: '' })).toEqual({ vi: 'x', ja: '' });
  });

  it('works from nothing', () => {
    expect(mergeLoc(null, { vi: 'x' })).toEqual({ vi: 'x' });
    expect(mergeLoc(undefined, {})).toEqual({});
  });
});
