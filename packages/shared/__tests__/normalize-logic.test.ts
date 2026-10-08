import { describe, expect, it } from 'vitest';
import { isEmptyLoc, normalizedLogicKey, normalizeLogicText } from '../normalize-logic';

describe('normalizeLogicText', () => {
  it('trims and collapses internal whitespace runs to one space', () => {
    expect(normalizeLogicText('  hello   world  \n\t')).toBe('hello world');
  });

  it('leaves already-normalized text unchanged', () => {
    expect(normalizeLogicText('hello world')).toBe('hello world');
  });
});

describe('isEmptyLoc', () => {
  it('is true when all 3 languages are empty or whitespace-only', () => {
    expect(isEmptyLoc({ vi: '', en: '   ', ja: '\n' })).toBe(true);
  });

  it('is false when any single language has content', () => {
    expect(isEmptyLoc({ vi: '', en: 'x', ja: '' })).toBe(false);
  });
});

describe('normalizedLogicKey', () => {
  it('gives the same key to two values differing only in whitespace', () => {
    expect(normalizedLogicKey({ vi: 'rule  a' }, 'vi')).toBe(normalizedLogicKey({ vi: ' rule a ' }, 'vi'));
  });

  it('gives a different key when the primary language actually differs', () => {
    expect(normalizedLogicKey({ vi: 'rule a' }, 'vi')).not.toBe(normalizedLogicKey({ vi: 'rule b' }, 'vi'));
  });

  it('ignores a difference in a language that is not the primary one', () => {
    // Two items saying the same thing in the language they were written in are the same rule,
    // whether or not their translations have caught up. The old key said otherwise, and the
    // group a user could plainly see simply never appeared.
    const a = { vi: 'rule a', en: 'rule a', ja: 'rule a' };
    const b = { vi: 'rule a', en: 'rule b', ja: 'rule a' };
    expect(normalizedLogicKey(a, 'vi')).toBe(normalizedLogicKey(b, 'vi'));
  });
});


describe('values that do not hold every language', () => {
  it('keys a partial value instead of throwing', () => {
    // Reading loc.vi straight through normalizeLogicText threw once partial values became
    // storable, and normalizedLogicKey runs on the project page -- so the crash took the whole
    // page with it, for any project with content in one language.
    expect(() => normalizedLogicKey({ vi: 'Bấm để gửi' }, 'vi')).not.toThrow();
    expect(normalizedLogicKey({ ja: 'x' }, 'vi')).toBe(normalizedLogicKey({}, 'vi'));
  });

  it('treats an absent language the same as a blank one when deciding emptiness', () => {
    expect(isEmptyLoc({})).toBe(true);
    expect(isEmptyLoc({ vi: '   ' })).toBe(true);
    expect(isEmptyLoc({ ko: '제출' })).toBe(false);
  });
});

describe('keyed on the primary language', () => {
  it('groups two items whose primary text matches but whose translations do not', () => {
    // This is the case the old three-language key silently refused to group: real project data
    // routinely runs one language behind, so the group a user could see never formed.
    const ahead = { vi: 'Bấm để gửi', ja: '押して送信' };
    const behind = { vi: 'Bấm để gửi' };
    expect(normalizedLogicKey(ahead, 'vi')).toBe(normalizedLogicKey(behind, 'vi'));
  });

  it('keeps items apart when the primary language differs', () => {
    expect(normalizedLogicKey({ vi: 'Bấm để gửi' }, 'vi')).not.toBe(normalizedLogicKey({ vi: 'Bấm để huỷ' }, 'vi'));
  });

  it('follows the project when the primary language is not Vietnamese', () => {
    // Same two values, opposite answers, decided entirely by which language the project writes in.
    const a = { vi: 'khác nhau', ja: '同じ' };
    const b = { vi: 'khong giong', ja: '同じ' };
    expect(normalizedLogicKey(a, 'ja')).toBe(normalizedLogicKey(b, 'ja'));
    expect(normalizedLogicKey(a, 'vi')).not.toBe(normalizedLogicKey(b, 'vi'));
  });

  it('still collapses whitespace differences', () => {
    expect(normalizedLogicKey({ vi: 'Bấm   để gửi' }, 'vi')).toBe(normalizedLogicKey({ vi: ' Bấm để gửi ' }, 'vi'));
  });
});
