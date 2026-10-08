import { describe, expect, it } from 'vitest';
import { BUILD_ID_PLACEHOLDER, computeBuildId, stampBuildId } from '../scripts/build-info.mjs';

describe('computeBuildId', () => {
  it('is a short hex id that is the same for the same build output', () => {
    const id = computeBuildId(['code', 'ui', 'manifest']);
    expect(id).toMatch(/^[0-9a-f]{8}$/);
    expect(computeBuildId(['code', 'ui', 'manifest'])).toBe(id);
  });

  it('changes when any built file changes', () => {
    const id = computeBuildId(['code', 'ui', 'manifest']);
    expect(computeBuildId(['code2', 'ui', 'manifest'])).not.toBe(id);
    expect(computeBuildId(['code', 'ui', 'manifest2'])).not.toBe(id);
  });

  it('does not let content slide across file boundaries', () => {
    expect(computeBuildId(['ab', 'c'])).not.toBe(computeBuildId(['a', 'bc']));
  });
});

describe('stampBuildId', () => {
  it('replaces every placeholder with the id', () => {
    const text = `a=${JSON.stringify(BUILD_ID_PLACEHOLDER)};b=${JSON.stringify(BUILD_ID_PLACEHOLDER)}`;
    expect(stampBuildId(text, '3f9a1c0b')).toBe('a="3f9a1c0b";b="3f9a1c0b"');
  });
});
