import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRIMARY_SPEC_LANGUAGE,
  DEFAULT_SPEC_LANGUAGES,
  NEW_PROJECT_PRIMARY_SPEC_LANGUAGE,
  NEW_PROJECT_SPEC_LANGUAGES,
  SPEC_LANGUAGES,
  isSpecLanguageCode,
  specLanguageLabel,
  validateProjectLanguages,
} from '../spec-languages';

describe('SPEC_LANGUAGES', () => {
  it('is a closed list -- every code appears exactly once', () => {
    const codes = SPEC_LANGUAGES.map((l) => l.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('carries the label for every code -- the label never comes from user input', () => {
    for (const lang of SPEC_LANGUAGES) {
      expect(lang.label.trim().length).toBeGreaterThan(0);
    }
  });

  it('contains the three languages every existing project is backfilled with', () => {
    for (const code of DEFAULT_SPEC_LANGUAGES) {
      expect(isSpecLanguageCode(code)).toBe(true);
    }
    expect(DEFAULT_SPEC_LANGUAGES).toContain(DEFAULT_PRIMARY_SPEC_LANGUAGE);
  });
});

describe('isSpecLanguageCode', () => {
  it('rejects codes that look right but are not the curated spelling', () => {
    expect(isSpecLanguageCode('ja')).toBe(true);
    expect(isSpecLanguageCode('jp')).toBe(false);
    expect(isSpecLanguageCode('Japanese')).toBe(false);
    expect(isSpecLanguageCode('JA')).toBe(false);
  });
});

describe('specLanguageLabel', () => {
  it('falls back to the code itself for a code no longer curated', () => {
    // A project can hold a code that a later release drops from the list; showing the raw
    // code beats rendering nothing, and it tells an admin exactly what to remove.
    expect(specLanguageLabel('xx-YY')).toBe('xx-YY');
  });
});

describe('validateProjectLanguages', () => {
  it('accepts the backfill every existing project gets', () => {
    const result = validateProjectLanguages({
      languages: [...DEFAULT_SPEC_LANGUAGES],
      primaryLanguage: DEFAULT_PRIMARY_SPEC_LANGUAGE,
    });
    expect(result.ok).toBe(true);
  });

  it('accepts a project with only a primary language', () => {
    expect(validateProjectLanguages({ languages: ['vi'], primaryLanguage: 'vi' }).ok).toBe(true);
  });

  it('rejects an empty list -- a project always has at least its primary language', () => {
    const result = validateProjectLanguages({ languages: [], primaryLanguage: 'vi' });
    expect(result).toEqual({ ok: false, failure: { kind: 'empty' } });
  });

  it('rejects a code outside the curated list', () => {
    const result = validateProjectLanguages({ languages: ['vi', 'jp'], primaryLanguage: 'vi' });
    expect(result).toEqual({ ok: false, failure: { kind: 'unknown-code', code: 'jp' } });
  });

  it('rejects the same code listed twice', () => {
    const result = validateProjectLanguages({ languages: ['vi', 'ja', 'vi'], primaryLanguage: 'vi' });
    expect(result).toEqual({ ok: false, failure: { kind: 'duplicate-code', code: 'vi' } });
  });

  it('treats regional variants as separate languages, never folding them together', () => {
    // Silently normalizing zh-TW to zh would merge two distinct content columns into one and
    // lose whichever was written second.
    expect(validateProjectLanguages({ languages: ['zh-CN', 'zh-TW'], primaryLanguage: 'zh-CN' }).ok).toBe(true);
  });

  it('rejects a primary language that is not in the list -- this is what blocks removing it', () => {
    const result = validateProjectLanguages({ languages: ['en', 'ja'], primaryLanguage: 'vi' });
    expect(result).toEqual({ ok: false, failure: { kind: 'primary-not-configured', primaryLanguage: 'vi' } });
  });

  it('rejects a primary language outside the curated list', () => {
    const result = validateProjectLanguages({ languages: ['vi'], primaryLanguage: 'jp' });
    expect(result.ok).toBe(false);
  });

  it('does not require the primary language to be listed first', () => {
    // Order is display order (input fields, export columns, the viewer's switcher); which
    // language is primary is a separate axis, so pinning one to position 0 would silently
    // reorder the UI whenever an admin changed the other.
    expect(validateProjectLanguages({ languages: ['ja', 'vi'], primaryLanguage: 'vi' }).ok).toBe(true);
  });
});

describe('new-project defaults', () => {
  it('new projects start English-only, and that config is valid', () => {
    expect(NEW_PROJECT_SPEC_LANGUAGES).toEqual(['en']);
    expect(NEW_PROJECT_PRIMARY_SPEC_LANGUAGE).toBe('en');
    expect(
      validateProjectLanguages({ languages: [...NEW_PROJECT_SPEC_LANGUAGES], primaryLanguage: NEW_PROJECT_PRIMARY_SPEC_LANGUAGE }),
    ).toEqual({ ok: true });
  });
});
