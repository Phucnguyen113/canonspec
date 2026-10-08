import { describe, expect, it } from 'vitest';
import { formatPluginVersion, isPluginOutdated } from '../plugin-version';

describe('formatPluginVersion', () => {
  it('shows the release number with the build id', () => {
    expect(formatPluginVersion({ version: '1.2.0', buildId: '3f9a1c0b' })).toBe('1.2.0 (3f9a1c0b)');
  });
});

describe('isPluginOutdated', () => {
  const latest = { version: '1.2.0', buildId: '3f9a1c0b', builtAt: '2026-10-03T00:00:00.000Z' };

  it('compares build ids, so a rebuild without a version bump still counts as newer', () => {
    expect(isPluginOutdated('3f9a1c0b', latest)).toBe(false);
    expect(isPluginOutdated('00000000', latest)).toBe(true);
    const sameVersionNumber = { ...latest, version: '0.0.0' };
    expect(isPluginOutdated('00000000', sameVersionNumber)).toBe(true);
  });

  it('is never outdated when the server has no build to offer', () => {
    expect(isPluginOutdated('3f9a1c0b', null)).toBe(false);
  });
});
