import { describe, expect, it } from 'vitest';
import {
  buildStoredEvent,
  parseClientMessage,
  parseStoredEvent,
  type StoredScreenEvent,
} from '../../../src/lib/realtime/protocol';

const actor = { userId: 'u1', via: 'ui' as const };
const base: StoredScreenEvent = { projectId: 'p1', screenId: 's1', kind: 'node.updated', actor };

describe('buildStoredEvent', () => {
  it('keeps up to 50 nodeIds', () => {
    const ids = Array.from({ length: 50 }, (_, i) => `n${i}`);
    const out = JSON.parse(buildStoredEvent({ ...base, nodeIds: ids }));
    expect(out.kind).toBe('node.updated');
    expect(out.nodeIds).toHaveLength(50);
  });

  it('collapses 51 nodeIds to nodes.bulk without nodeIds', () => {
    const ids = Array.from({ length: 51 }, (_, i) => `n${i}`);
    const out = JSON.parse(buildStoredEvent({ ...base, nodeIds: ids }));
    expect(out.kind).toBe('nodes.bulk');
    expect(out.nodeIds).toBeUndefined();
  });

  it('collapses when payload reaches 7900 bytes and stays below', () => {
    const ids = Array.from({ length: 50 }, (_, i) => `${'é'.repeat(100)}${i}`);
    const raw = buildStoredEvent({ ...base, projectId: 'p'.repeat(64), nodeIds: ids });
    expect(Buffer.byteLength(raw)).toBeLessThan(7900);
    const out = JSON.parse(raw);
    expect(out.kind).toBe('nodes.bulk');
    expect(out.nodeIds).toBeUndefined();
  });

  it('round-trips through parseStoredEvent', () => {
    const ev = { ...base, nodeIds: ['a', 'b'] };
    expect(parseStoredEvent(buildStoredEvent(ev))).toEqual(ev);
    const nullScreen = { ...base, screenId: null };
    expect(parseStoredEvent(buildStoredEvent(nullScreen))).toEqual(nullScreen);
  });
});

describe('parseStoredEvent', () => {
  it('rejects bad input', () => {
    expect(parseStoredEvent('nope')).toBeNull();
    expect(parseStoredEvent('{}')).toBeNull();
    expect(parseStoredEvent(JSON.stringify({ ...base, kind: 'x' }))).toBeNull();
    expect(parseStoredEvent(JSON.stringify({ ...base, actor: { userId: 'u', via: 'z' } }))).toBeNull();
    expect(parseStoredEvent(JSON.stringify({ ...base, nodeIds: [1] }))).toBeNull();
  });
});

describe('parseClientMessage', () => {
  const state = { tab: 'board', selectedNodeId: 'n1', editingNodeId: null };
  it('accepts the four valid shapes', () => {
    expect(parseClientMessage(JSON.stringify({ t: 'join', room: 'screen:abc' }))).toEqual({ t: 'join', room: 'screen:abc' });
    expect(parseClientMessage(JSON.stringify({ t: 'leave', room: 'project:p_1' }))).toEqual({ t: 'leave', room: 'project:p_1' });
    expect(parseClientMessage(JSON.stringify({ t: 'presence', room: 'screen:abc', state }))).toEqual({ t: 'presence', room: 'screen:abc', state });
    expect(parseClientMessage(JSON.stringify({ t: 'ping' }))).toEqual({ t: 'ping' });
  });

  it('rejects invalid messages', () => {
    const bad = [
      JSON.stringify({ t: 'join', room: 'x'.repeat(2049) }),
      JSON.stringify({ t: 'join', room: 'screen:' }),
      JSON.stringify({ t: 'join', room: 'x:1' }),
      JSON.stringify({ t: 'join', room: 'screen:' + 'a'.repeat(65) }),
      JSON.stringify({ t: 'presence', room: 'project:p1', state }),
      JSON.stringify({ t: 'presence', room: 'screen:s1', state: { ...state, tab: 'viewer' } }),
      JSON.stringify({ t: 'presence', room: 'screen:s1', state: { tab: 'board' } }),
      JSON.stringify({ t: 'wat' }),
      '{bad json',
      'null',
    ];
    for (const raw of bad) expect(parseClientMessage(raw)).toBeNull();
  });

  it('measures size in UTF-8 bytes', () => {
    const pad = 'é'.repeat(1100); // 1100 chars, 2200 bytes
    expect(parseClientMessage(JSON.stringify({ t: 'ping', pad }))).toBeNull();
  });
});
