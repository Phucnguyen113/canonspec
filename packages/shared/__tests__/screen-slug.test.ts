import { describe, expect, it } from 'vitest';
import { assignScreenSlugs, toScreenSlug } from '../screen-slug';

describe('toScreenSlug', () => {
  it('keeps safe ids', () => expect(toScreenSlug('Ad_CL_001')).toBe('Ad_CL_001'));
  it('never lets a traversal survive', () => {
    const slug = toScreenSlug('../../etc/passwd');
    expect(slug).not.toContain('..');
    expect(slug).not.toContain('/');
  });
  it('falls back for empty results', () => expect(toScreenSlug('///')).toBe('screen'));
  it('caps length', () => expect(toScreenSlug('a'.repeat(500)).length).toBe(120));
});

describe('assignScreenSlugs', () => {
  it('treats case-only collisions as collisions', () => {
    const out = assignScreenSlugs([{ screenId: 'CART-01' }, { screenId: 'Cart-01' }]);
    expect(out.map((s) => s.slug)).toEqual(['CART-01', 'Cart-01-2']);
  });
  it('suffixes ids that sanitise to the same slug; first keeps bare', () => {
    const out = assignScreenSlugs([{ screenId: 'A/B' }, { screenId: 'A_B' }]);
    expect(out.map((s) => s.slug)).toEqual(['A_B', 'A_B-2']);
  });
});
