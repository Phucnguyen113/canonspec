// CONTEXT.md names the concept "quy tắc nghiệp vụ" and lists "logic nghiệp vụ" as a term to avoid;
// the authoring app's strings follow it in every locale (the viewer already does).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const AVOIDED: Record<string, RegExp> = {
  vi: /logic nghiệp vụ/i,
  en: /business[- ]logic/i,
  ja: /業務ロジック/,
};

function strings(value: unknown, path = ''): [string, string][] {
  if (typeof value === 'string') return [[path, value]];
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => strings(v, path ? `${path}.${k}` : k));
  return [];
}

describe('authoring strings use the glossary term for business rules', () => {
  for (const [locale, avoided] of Object.entries(AVOIDED)) {
    it(`${locale}.json never says the avoided term`, () => {
      const messages = JSON.parse(readFileSync(join(__dirname, '../../../messages', `${locale}.json`), 'utf8'));
      expect(strings(messages).filter(([, text]) => avoided.test(text)).map(([key]) => key)).toEqual([]);
    });
  }
});
