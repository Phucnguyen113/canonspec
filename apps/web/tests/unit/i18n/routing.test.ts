// English is the fallback UI locale: a reader whose browser asks for nothing we ship lands on
// /en. Vietnamese and Japanese stay first-class. The first-visit redirects themselves (browser
// language, a picked locale's cookie) run in next-intl's middleware, which needs Next's runtime
// and does not load under Vitest -- those are checked against a running server instead.
import { describe, expect, it } from 'vitest';
import { routing } from '@/i18n/routing';

describe('UI locale routing', () => {
  it('falls back to English', () => {
    expect(routing.defaultLocale).toBe('en');
    expect(routing.locales).toContain('vi');
    expect(routing.locales).toContain('ja');
  });

  it('lists English first, so the language switcher leads with it', () => {
    expect(routing.locales[0]).toBe('en');
  });
});
