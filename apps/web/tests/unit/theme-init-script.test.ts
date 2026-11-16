import { describe, expect, it } from 'vitest';
import { THEME_INIT_SCRIPT, THEME_STORAGE_KEY } from '@/lib/init-scripts';

// The server renders <html data-theme="dark">; this script runs before first paint and only
// moves the page off dark when the reader stored a different choice.
function run(storage: { getItem(key: string): string | null }) {
  const root = { dataset: { theme: 'dark' } as Record<string, string | undefined> };
  new Function('document', 'localStorage', THEME_INIT_SCRIPT)({ documentElement: root }, storage);
  return root.dataset.theme;
}

describe('THEME_INIT_SCRIPT', () => {
  it.each([
    [null, 'dark'],
    ['dark', 'dark'],
    ['light', 'light'],
    ['system', undefined],
    ['purple', 'dark'],
  ])('stored %s → data-theme %s', (stored, expected) => {
    expect(run({ getItem: (key) => (key === THEME_STORAGE_KEY ? stored : null) })).toBe(expected);
  });

  it('storage that throws leaves the page dark', () => {
    expect(
      run({
        getItem: () => {
          throw new Error('SecurityError');
        },
      }),
    ).toBe('dark');
  });
});
