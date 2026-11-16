// The create-project language field can only be edited through these transitions, so the list it
// posts is valid by construction: never empty, never without its primary, never an unknown code.
import { describe, expect, it } from 'vitest';
import { validateProjectLanguages, type ProjectLanguageConfig } from '@screen-spec/shared';
import { addLanguage, initialNewProjectLanguages, makePrimary, removeLanguage } from '@/lib/new-project-languages';

const cfg = (languages: string[], primaryLanguage: string): ProjectLanguageConfig => ({ languages, primaryLanguage });

describe('new-project language field transitions', () => {
  it('starts English-only', () => {
    expect(initialNewProjectLanguages()).toEqual(cfg(['en'], 'en'));
  });

  it('addLanguage appends a new code after the existing ones', () => {
    expect(addLanguage(cfg(['en'], 'en'), 'vi')).toEqual(cfg(['en', 'vi'], 'en'));
  });

  it('addLanguage ignores a duplicate and an unknown code', () => {
    const start = cfg(['en'], 'en');
    expect(addLanguage(start, 'en')).toEqual(start);
    expect(addLanguage(start, 'xx')).toEqual(start);
  });

  it('removeLanguage removes a language that is not the primary', () => {
    expect(removeLanguage(cfg(['en', 'vi'], 'en'), 'vi')).toEqual(cfg(['en'], 'en'));
  });

  it('removeLanguage refuses the primary', () => {
    const start = cfg(['en', 'vi'], 'vi');
    expect(removeLanguage(start, 'vi')).toEqual(start);
  });

  it('removeLanguage refuses the last language', () => {
    const start = cfg(['en'], 'en');
    expect(removeLanguage(start, 'en')).toEqual(start);
  });

  it('makePrimary switches the primary and keeps the order', () => {
    expect(makePrimary(cfg(['en', 'vi'], 'en'), 'vi')).toEqual(cfg(['en', 'vi'], 'vi'));
  });

  it('makePrimary ignores a code that is not in the list', () => {
    const start = cfg(['en', 'vi'], 'en');
    expect(makePrimary(start, 'ja')).toEqual(start);
  });

  it('every reachable state is a valid project language config', () => {
    const start = initialNewProjectLanguages();
    const states = [
      start,
      addLanguage(start, 'vi'),
      addLanguage(start, 'xx'),
      removeLanguage(start, 'en'),
      makePrimary(addLanguage(start, 'vi'), 'vi'),
      removeLanguage(makePrimary(addLanguage(start, 'vi'), 'vi'), 'en'),
      makePrimary(start, 'ja'),
    ];
    for (const state of states) expect(validateProjectLanguages(state)).toEqual({ ok: true });
  });
});
