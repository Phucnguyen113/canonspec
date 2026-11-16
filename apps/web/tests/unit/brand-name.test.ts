import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SIDEBAR_STORAGE_KEY, THEME_STORAGE_KEY } from '@/lib/init-scripts';
import { SITE_DESCRIPTION, SITE_TITLE } from '@/lib/site-metadata';

const TAGLINE = 'The living spec of your product, pinned to its screens, readable by your team and your coding agent.';

describe('the app calls itself Canonspec', () => {
  it.each(['en', 'vi', 'ja'])('%s: the app name is Canonspec', (locale) => {
    const messages = JSON.parse(readFileSync(path.join(__dirname, `../../messages/${locale}.json`), 'utf8'));
    expect(messages.Nav.appName).toBe('Canonspec');
  });

  it('browser storage keys carry the new name', () => {
    expect(THEME_STORAGE_KEY).toBe('canonspec-theme');
    expect(SIDEBAR_STORAGE_KEY).toBe('canonspec-sidebar');
  });

  it('the page title is Canonspec and the description is the tagline', () => {
    expect(SITE_TITLE).toBe('Canonspec');
    expect(SITE_DESCRIPTION).toBe(TAGLINE);
  });
});
