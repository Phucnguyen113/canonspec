import { describe, expect, it } from 'vitest';
import { isGithubLoginAllowed } from '../auth-allowlist';

describe('isGithubLoginAllowed', () => {
  // The regression this file exists for: the Phase 2 foundation review found a fail-open
  // version of this check, where a missing allowlist admitted everyone.
  describe('fails closed when the allowlist gives no one access', () => {
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['empty string', ''],
      ['whitespace only', '   '],
      ['commas only', ',,,'],
      ['whitespace between commas', ' , , '],
    ])('denies a real user when the allowlist is %s', (_label, rawAllowlist) => {
      expect(isGithubLoginAllowed('phucnt-2896', rawAllowlist)).toBe(false);
    });
  });

  it('admits a listed user', () => {
    expect(isGithubLoginAllowed('phucnt-2896', 'phucnt-2896')).toBe(true);
  });

  it('admits a listed user from a multi-entry allowlist', () => {
    expect(isGithubLoginAllowed('teammate', 'phucnt-2896,teammate,third')).toBe(true);
  });

  it('denies an unlisted user', () => {
    expect(isGithubLoginAllowed('someone-else', 'phucnt-2896,teammate')).toBe(false);
  });

  it('tolerates whitespace around entries', () => {
    expect(isGithubLoginAllowed('teammate', ' phucnt-2896 ,  teammate  ')).toBe(true);
  });

  describe('case-insensitivity (GitHub usernames are case-insensitive)', () => {
    it('matches when the login differs in case', () => {
      expect(isGithubLoginAllowed('PhucNT-2896', 'phucnt-2896')).toBe(true);
    });

    it('matches when the allowlist entry differs in case', () => {
      expect(isGithubLoginAllowed('phucnt-2896', 'PhucNT-2896')).toBe(true);
    });
  });

  describe('exact membership only', () => {
    it('does not admit a prefix of a listed name', () => {
      expect(isGithubLoginAllowed('phuc', 'phucnt-2896')).toBe(false);
    });

    it('does not admit a name that merely extends a listed one', () => {
      expect(isGithubLoginAllowed('phucnt-28960', 'phucnt-2896')).toBe(false);
    });

    it('does not admit a substring match', () => {
      expect(isGithubLoginAllowed('nt-28', 'phucnt-2896')).toBe(false);
    });
  });

  describe('missing login', () => {
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['empty string', ''],
    ])('denies a %s login even against a populated allowlist', (_label, login) => {
      expect(isGithubLoginAllowed(login, 'phucnt-2896')).toBe(false);
    });
  });
});
