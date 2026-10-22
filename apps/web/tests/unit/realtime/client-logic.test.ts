import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  coalesceToasts,
  createRefreshScheduler,
  groupMembersByUser,
  nextBackoff,
  realtimeUrl,
} from '../../../src/lib/realtime/client-logic';
import type { EventKind, PresenceMember, ScreenEvent } from '../../../src/lib/realtime/protocol';

const ev = (userId: string, name: string, kind: EventKind, nodeIds?: string[], via: 'ui' | 'agent' = 'ui'): ScreenEvent => ({
  projectId: 'p',
  screenId: 's',
  kind,
  nodeIds,
  actor: { userId, name, via },
});

const member = (connectionId: string, userId: string): PresenceMember => ({
  connectionId,
  userId,
  name: userId,
  image: null,
  color: '#000',
});

describe('realtimeUrl', () => {
  it('appends basePath and /realtime', () => {
    expect(realtimeUrl('ws://localhost:3401', '/spec')).toBe('ws://localhost:3401/spec/realtime');
    expect(realtimeUrl('wss://x.io', undefined)).toBe('wss://x.io/realtime');
  });
  it('is undefined for empty origin', () => {
    expect(realtimeUrl(undefined, '/spec')).toBeUndefined();
    expect(realtimeUrl('', '/spec')).toBeUndefined();
  });
});

describe('nextBackoff', () => {
  it('doubles from 1 s and caps at 30 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(nextBackoff)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });
});

describe('coalesceToasts', () => {
  it('merges three events of one person into one "3 items" toast', () => {
    const t = coalesceToasts(
      [ev('lan', 'Lan', 'node.updated', ['a']), ev('lan', 'Lan', 'node.updated', ['b']), ev('lan', 'Lan', 'node.updated', ['c'])],
      'me',
    );
    expect(t).toEqual([{ kind: 'items', userId: 'lan', name: 'Lan', count: 3 }]);
  });
  it('describes a single item via describeNode, null falls back', () => {
    const e = [ev('lan', 'Lan', 'node.updated', ['a'])];
    expect(coalesceToasts(e, 'me', (id) => `#${id}`)).toEqual([{ kind: 'item', userId: 'lan', name: 'Lan', item: '#a' }]);
    expect(coalesceToasts(e, 'me', () => null)[0]).toMatchObject({ kind: 'item', item: null });
  });
  it('does not repeat the same node', () => {
    const t = coalesceToasts([ev('lan', 'Lan', 'node.updated', ['a']), ev('lan', 'Lan', 'node.updated', ['a'])], 'me');
    expect(t[0]).toMatchObject({ kind: 'item' });
  });
  it('never toasts the viewer own changes', () => {
    expect(coalesceToasts([ev('me', 'Me', 'node.updated', ['a'])], 'me')).toEqual([]);
  });
  it('turns an agent bulk write into one agent toast', () => {
    const t = coalesceToasts([ev('lan', 'Lan', 'nodes.bulk', undefined, 'agent')], 'me');
    expect(t).toEqual([{ kind: 'bulk', userId: 'lan', name: 'Lan', agent: true }]);
  });
  it('reports agent edits with a count', () => {
    const t = coalesceToasts([ev('lan', 'Lan', 'node.updated', ['a', 'b'], 'agent')], 'me');
    expect(t).toEqual([{ kind: 'agent', userId: 'lan', name: 'Lan', count: 2 }]);
  });
  it('gives two people two toasts', () => {
    const t = coalesceToasts([ev('lan', 'Lan', 'node.updated', ['a']), ev('minh', 'Minh', 'node.updated', ['b'])], 'me');
    expect(t.map((x) => x.userId)).toEqual(['lan', 'minh']);
  });
  it('handles review and comment events', () => {
    const t = coalesceToasts([ev('lan', 'Lan', 'review.changed'), ev('lan', 'Lan', 'comment.changed')], 'me');
    expect(t.map((x) => x.kind)).toEqual(['review', 'comment']);
  });
  it('keeps an empty actor name for the caller to translate', () => {
    expect(coalesceToasts([ev('x', '', 'comment.changed')], 'me')[0]).toMatchObject({ name: '' });
  });
});

describe('groupMembersByUser', () => {
  it('collapses connections of one user and drops the viewer', () => {
    const g = groupMembersByUser([member('1', 'lan'), member('2', 'lan'), member('3', 'me'), member('4', 'minh')], 'me');
    expect(g.map((x) => [x.userId, x.connections.length])).toEqual([
      ['lan', 2],
      ['minh', 1],
    ]);
  });
});

describe('createRefreshScheduler', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('refreshes once for a burst of calls', () => {
    const refresh = vi.fn();
    const s = createRefreshScheduler(refresh, 300);
    for (let i = 0; i < 5; i++) {
      s.schedule();
      vi.advanceTimersByTime(50);
    }
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it('flush refreshes now and cancels the pending one', () => {
    const refresh = vi.fn();
    const s = createRefreshScheduler(refresh, 300);
    s.schedule();
    s.flush();
    vi.advanceTimersByTime(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it('cancel drops a pending refresh', () => {
    const refresh = vi.fn();
    const s = createRefreshScheduler(refresh, 300);
    s.schedule();
    s.cancel();
    vi.advanceTimersByTime(1000);
    expect(refresh).not.toHaveBeenCalled();
  });
});
