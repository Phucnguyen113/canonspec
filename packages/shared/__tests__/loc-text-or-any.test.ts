import { describe, expect, it } from 'vitest';
import { locTextOrAny } from '../loc-access';

describe('locTextOrAny', () => {
  it('prefers the requested language', () => {
    expect(locTextOrAny({ vi: 'a', en: 'b' }, 'en')).toBe('b');
  });
  it('falls back when the language is missing or blank', () => {
    expect(locTextOrAny({ vi: 'a', en: '  ' }, 'en')).toBe('a');
    expect(locTextOrAny({ ja: 'c' }, 'vi')).toBe('c');
  });
  it('returns an empty string when nothing is written', () => {
    expect(locTextOrAny({ vi: '', en: undefined }, 'vi')).toBe('');
  });
});
