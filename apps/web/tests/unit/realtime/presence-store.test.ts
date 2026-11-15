import { describe, expect, it } from 'vitest';
import { PresenceStore } from '../../../realtime/presence-store';
import { USER_COLORS, userColor } from '../../../src/lib/realtime/user-color';
import type { PresenceState } from '../../../src/lib/realtime/protocol';

const conn = (connectionId: string, userId = 'u1') => ({ connectionId, userId, name: userId, image: null });
const st: PresenceState = { tab: 'board', selectedNodeId: 'n1', editingNodeId: null };

describe('PresenceStore', () => {
  it('joins and leaves', () => {
    const s = new PresenceStore();
    s.join('screen:a', conn('c1'), 0);
    expect(s.members('screen:a')).toHaveLength(1);
    expect(s.members('screen:a')[0].color).toBe(userColor('u1'));
    s.leave('screen:a', 'c1');
    expect(s.members('screen:a')).toEqual([]);
  });

  it('keeps two connections of the same user as separate members', () => {
    const s = new PresenceStore();
    s.join('screen:a', conn('c1'), 0);
    s.join('screen:a', conn('c2'), 0);
    expect(s.members('screen:a').map((m) => m.connectionId)).toEqual(['c1', 'c2']);
  });

  it('expires silent connections after 45 s and keeps touched ones', () => {
    const s = new PresenceStore();
    s.join('screen:a', conn('c1'), 0);
    s.join('screen:a', conn('c2', 'u2'), 0);
    s.touch('c2', 30_000);
    expect(s.expire(45_000)).toEqual([]);
    expect(s.expire(45_001)).toEqual(['screen:a']);
    expect(s.members('screen:a').map((m) => m.connectionId)).toEqual(['c2']);
  });

  it('stores state for screen rooms only', () => {
    const s = new PresenceStore();
    s.join('screen:a', conn('c1'), 0);
    s.join('project:p', conn('c1'), 0);
    s.setState('screen:a', 'c1', st, 1);
    s.setState('project:p', 'c1', st, 1);
    expect(s.members('screen:a')[0].state).toEqual(st);
    expect(s.members('project:p')[0].state).toBeUndefined();
  });

  it('leaveAll removes from every room and reports them', () => {
    const s = new PresenceStore();
    s.join('screen:a', conn('c1'), 0);
    s.join('project:p', conn('c1'), 0);
    expect(s.leaveAll('c1').sort()).toEqual(['project:p', 'screen:a']);
    expect(s.expire(1_000_000)).toEqual([]);
  });

  it('projectSummary groups by bare screen id, skipping empty screens', () => {
    const s = new PresenceStore();
    s.join('screen:a', conn('c1'), 0);
    s.join('screen:a', conn('c2', 'u2'), 0);
    const sum = s.projectSummary('p', ['screen:a', 'screen:b']);
    expect(Object.keys(sum)).toEqual(['a']);
    expect(sum.a).toHaveLength(2);
  });
});

describe('userColor', () => {
  it('is stable and spreads over the palette', () => {
    expect(userColor('abc')).toBe(userColor('abc'));
    const used = new Set(Array.from({ length: 100 }, (_, i) => userColor(`user-${i}`)));
    expect(used.size).toBeGreaterThanOrEqual(10);
  });

  it('has 12 colours readable (>= 3:1) on light and dark surface', () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    expect(USER_COLORS).toHaveLength(12);
    expect(new Set(USER_COLORS).size).toBe(12);
    for (const c of USER_COLORS) {
      expect(ratio(c, '#ffffff'), c).toBeGreaterThanOrEqual(3);
      expect(ratio(c, '#111114'), c).toBeGreaterThanOrEqual(3);
    }
  });
});
