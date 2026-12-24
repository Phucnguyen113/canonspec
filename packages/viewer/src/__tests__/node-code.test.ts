import { describe, expect, it } from 'vitest';
import { nodeCode } from '../node-code';

describe('nodeCode', () => {
  it('shows the original ID of a keyed node', () => {
    expect(nodeCode({ badge: 12, externalKey: 'B6' })).toBe('B6');
  });
  it('shows the badge number of an unkeyed node', () => {
    expect(nodeCode({ badge: 12 })).toBe('12');
    expect(nodeCode({ badge: 12, externalKey: '' })).toBe('12');
  });
});

describe('badge chip shape (final review M5)', async () => {
  const { badgeClass } = await import('../node-code');
  const { CSS } = await import('../styles');
  const rule = (selector: string) => {
    const i = CSS.indexOf(`\n${selector} {`);
    return i < 0 ? '' : CSS.slice(i, CSS.indexOf('}', i));
  };
  it('only a keyed node gets the widening class', () => {
    expect(badgeClass({})).toBe('sv-badge');
    expect(badgeClass({ externalKey: 'BR-12' })).toBe('sv-badge sv-badge-code');
  });
  it('a numbered chip stays an 18px circle; the code chip may grow', () => {
    expect(rule('.sv-badge')).toMatch(/width: 18px/);
    expect(rule('.sv-badge')).toMatch(/border-radius: 50%/);
    expect(rule('.sv-badge')).not.toMatch(/padding|min-width/);
    expect(rule('.sv-badge.sv-badge-code')).toMatch(/min-width: 18px/);
    expect(rule('.sv-badge.sv-badge-code')).toMatch(/padding: 0 5px/);
  });
});
