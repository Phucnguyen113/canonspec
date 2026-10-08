import { describe, expect, it } from 'vitest';
import { assignBadgeHues, BADGE_HUE_COUNT, type BadgeHueItem } from '../badge-hues';

function item(id: string, badge: number, x: number, y: number, w = 0.2, h = 0.03): BadgeHueItem {
  return { id, badge, bbox: { x, y, w, h } };
}

// A tight vertical form stack like the one that prompted this: rows ~3% tall, 0.5% apart.
function stack(count: number, startBadge = 1): BadgeHueItem[] {
  return Array.from({ length: count }, (_, i) => item(`r${i}`, startBadge + i, 0.05, 0.1 + i * 0.035));
}

describe('assignBadgeHues', () => {
  it('gives every item a hue within the palette', () => {
    const hues = assignBadgeHues(stack(20));
    expect(hues.size).toBe(20);
    for (const hue of hues.values()) {
      expect(hue).toBeGreaterThanOrEqual(0);
      expect(hue).toBeLessThan(BADGE_HUE_COUNT);
    }
  });

  it('never gives two touching boxes the same hue', () => {
    const rows = stack(8);
    const hues = assignBadgeHues(rows);
    for (let i = 1; i < rows.length; i++) {
      expect(hues.get(rows[i].id)).not.toBe(hues.get(rows[i - 1].id));
    }
  });

  it('keeps a row distinct from the one two rows away in a tight stack', () => {
    // Rows 1 and 3 are only one short row apart; with a two-colour alternation the reader
    // could not tell which of them a chip sitting between them belongs to.
    const rows = stack(3);
    const hues = assignBadgeHues(rows);
    expect(new Set(hues.values()).size).toBe(3);
  });

  it('separates a container from the children nested inside it', () => {
    const container = item('card', 1, 0.1, 0.1, 0.5, 0.5);
    const child = item('field', 2, 0.1, 0.1, 0.2, 0.05);
    const hues = assignBadgeHues([container, child]);
    expect(hues.get('card')).not.toBe(hues.get('field'));
  });

  it('reuses hues for boxes far apart', () => {
    const a = item('a', 1, 0.05, 0.05);
    const b = item('b', 2, 0.7, 0.9);
    const hues = assignBadgeHues([a, b]);
    expect(hues.get('a')).toBe(0);
    expect(hues.get('b')).toBe(0);
  });

  it('is independent of input order', () => {
    const rows = stack(10);
    const forward = assignBadgeHues(rows);
    const reversed = assignBadgeHues([...rows].reverse());
    expect([...reversed.entries()].sort()).toEqual([...forward.entries()].sort());
  });

  it('still assigns a hue when every palette colour is taken by neighbours', () => {
    // One container overlapping more children than there are hues.
    const container = item('card', 1, 0, 0, 1, 1);
    const children = Array.from({ length: BADGE_HUE_COUNT + 2 }, (_, i) =>
      item(`c${i}`, i + 2, (i % 4) * 0.25, Math.floor(i / 4) * 0.3, 0.2, 0.2),
    );
    const hues = assignBadgeHues([container, ...children]);
    expect(hues.size).toBe(children.length + 1);
    for (const child of children) expect(hues.get(child.id)).not.toBe(hues.get('card'));
  });
});
