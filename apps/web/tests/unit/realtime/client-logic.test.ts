import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  avatarsForScreen,
  coalesceToasts,
  shouldRefreshOnOpen,
  createRefreshScheduler,
  decideReconnect,
  editingNodeIdFor,
  draftToKeep,
  formatDraft,
  formSnapshot,
  groupMembersByUser,
  nextBackoff,
  presenceOnNode,
  realtimeUrl,
  resolveRealtimeOrigin,
  clientRealtimeUrl,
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
  it('strips trailing slashes from the origin', () => {
    expect(realtimeUrl('ws://h/', '/spec')).toBe('ws://h/spec/realtime');
    expect(realtimeUrl('ws://h//', undefined)).toBe('ws://h/realtime');
  });
  it('rejects origins that are not ws:// or wss://', () => {
    expect(realtimeUrl('http://h', '')).toBeUndefined();
    expect(realtimeUrl('localhost:3401', '')).toBeUndefined();
    expect(realtimeUrl('ws://', '')).toBeUndefined();
    expect(realtimeUrl('not a url', '')).toBeUndefined();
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

describe('decideReconnect', () => {
  it('backs off 1 s then 2 s when the server drops every connection right after open', () => {
    const first = decideReconnect(1008, 0, false);
    expect(first).toEqual({ action: 'retry', delayMs: 1000, attempt: 1 });
    if (first.action !== 'retry') throw new Error('unreachable');
    expect(decideReconnect(1008, first.attempt, false)).toEqual({ action: 'retry', delayMs: 2000, attempt: 2 });
  });
  it('restarts from 1 s after a connection that proved stable', () => {
    expect(decideReconnect(1006, 4, true)).toEqual({ action: 'retry', delayMs: 1000, attempt: 1 });
  });
  it('stops on 4401', () => {
    expect(decideReconnect(4401, 0, true)).toEqual({ action: 'stop' });
  });
  it.each([1000, 1001, 1006, 1008])('retries on %i', (code) => {
    expect(decideReconnect(code, 0, false).action).toBe('retry');
  });
});

describe('shouldRefreshOnOpen', () => {
  it('skips the first open and refreshes every re-open', () => {
    expect(shouldRefreshOnOpen(false)).toBe(false);
    expect(shouldRefreshOnOpen(true)).toBe(true);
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
  it('gives non-item kinds their own toast instead of counting them as items', () => {
    const t = coalesceToasts(
      [ev('lan', 'Lan', 'ac.changed'), ev('lan', 'Lan', 'ac.changed'), ev('lan', 'Lan', 'design.changed'), ev('lan', 'Lan', 'fixture.changed', undefined, 'agent')],
      'me',
    );
    expect(t).toEqual([
      { kind: 'other', userId: 'lan', name: 'Lan', what: 'ac', agent: false },
      { kind: 'other', userId: 'lan', name: 'Lan', what: 'design', agent: false },
      { kind: 'other', userId: 'lan', name: 'Lan', what: 'fixture', agent: true },
    ]);
  });
  it('keeps item toasts separate from section and screen changes', () => {
    const t = coalesceToasts([ev('lan', 'Lan', 'node.updated', ['a']), ev('lan', 'Lan', 'section.changed'), ev('lan', 'Lan', 'screen.changed')], 'me');
    expect(t.map((x) => x.kind === 'other' ? x.what : x.kind)).toEqual(['item', 'section', 'screen']);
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

const withState = (
  connectionId: string,
  userId: string,
  selectedNodeId: string | null,
  editingNodeId: string | null,
  tab: 'board' | 'ac' = 'board',
): PresenceMember => ({ ...member(connectionId, userId), state: { tab, selectedNodeId, editingNodeId } });

describe('formSnapshot', () => {
  it('keys the form on its load, not on content', () => {
    expect(formSnapshot('n1', 1, 3, 3)).toEqual({ key: 'n1:1', stale: false });
  });

  it('keeps the key when newer data arrives, so the draft is not remounted away, and flags it stale', () => {
    expect(formSnapshot('n1', 1, 3, 4)).toEqual({ key: 'n1:1', stale: true });
  });

  it("keeps the key when the author's own write moves the baseline version", () => {
    expect(formSnapshot('n1', 1, 4, 4)).toEqual({ key: 'n1:1', stale: false });
  });

  it('changes the key only on a new load (selection, load latest, restore)', () => {
    expect(formSnapshot('n1', 2, 4, 4).key).toBe('n1:2');
  });
});

describe('presenceOnNode', () => {
  it('splits people selecting the item from people editing it', () => {
    const members = [withState('c1', 'lan', 'n1', null), withState('c2', 'minh', 'n1', 'n1'), withState('c3', 'an', 'n2', 'n2')];
    const result = presenceOnNode(members, 'n1', 'me');
    expect(result.selecting.map((m) => m.userId)).toEqual(['lan']);
    expect(result.editing.map((m) => m.userId)).toEqual(['minh']);
  });

  it('leaves out the viewer in every tab', () => {
    const members = [withState('c1', 'me', 'n1', 'n1'), withState('c2', 'me', 'n1', null)];
    expect(presenceOnNode(members, 'n1', 'me')).toEqual({ selecting: [], editing: [] });
  });

  it('lists a person once; editing in one tab wins over selecting in another', () => {
    const members = [withState('c1', 'lan', 'n1', null), withState('c2', 'lan', 'n1', 'n1'), withState('c3', 'lan', 'n1', null)];
    const result = presenceOnNode(members, 'n1', 'me');
    expect(result.selecting).toEqual([]);
    expect(result.editing.map((m) => m.connectionId)).toEqual(['c2']);
  });

  it('ignores members without presence state', () => {
    expect(presenceOnNode([member('c1', 'lan')], 'n1', 'me')).toEqual({ selecting: [], editing: [] });
  });
});

describe('editingNodeIdFor', () => {
  it('is the selected item on the board for an editor', () => {
    expect(editingNodeIdFor('board', 'n1', true)).toBe('n1');
  });

  it('is never set on the AC tab or for someone who cannot edit', () => {
    expect(editingNodeIdFor('ac', 'n1', true)).toBeNull();
    expect(editingNodeIdFor('board', 'n1', false)).toBeNull();
    expect(editingNodeIdFor('board', null, true)).toBeNull();
  });
});

describe('formatDraft', () => {
  const labels = { name: 'Name', logic: 'Logic' };

  it('writes name and logic for every language that has text', () => {
    const text = formatDraft(
      [
        { language: 'Tiếng Việt', name: 'Nút lưu', logic: 'Bấm để lưu' },
        { language: 'English', name: '', logic: '' },
        { language: '日本語', name: '保存', logic: '' },
      ],
      labels,
    );
    expect(text).toBe('Name (Tiếng Việt): Nút lưu\nLogic (Tiếng Việt):\nBấm để lưu\n\nName (日本語): 保存');
  });

  it('is empty when nothing was typed', () => {
    expect(formatDraft([{ language: 'English', name: ' ', logic: '' }], labels)).toBe('');
  });
});

describe('draftToKeep', () => {
  const labels = { name: 'Name', logic: 'Logic' };
  const loaded = [{ language: 'English', name: 'Save', logic: 'Saves the form' }];

  it('is the formatted draft when the author changed something', () => {
    const current = [{ language: 'English', name: 'Save', logic: 'Saves the form and closes it' }];
    expect(draftToKeep(current, loaded, labels)).toBe('Name (English): Save\nLogic (English):\nSaves the form and closes it');
  });

  it('is null when the fields still hold what was loaded', () => {
    expect(draftToKeep([{ language: 'English', name: 'Save ', logic: 'Saves the form' }], loaded, labels)).toBeNull();
  });

  it('is null when everything was cleared', () => {
    expect(draftToKeep([{ language: 'English', name: '', logic: '' }], loaded, labels)).toBeNull();
  });
});

describe('avatarsForScreen', () => {
  const five = ['a', 'b', 'c', 'd', 'e'].map((u, i) => member(`c${i}`, u));

  it('shows three people and counts the rest', () => {
    const r = avatarsForScreen({ A: five }, 'A', 'me');
    expect(r.shown.map((g) => g.userId)).toEqual(['a', 'b', 'c']);
    expect(r.more).toBe(2);
    expect(r.rest.map((g) => g.userId)).toEqual(['d', 'e']);
  });

  it('leaves out the viewer', () => {
    const r = avatarsForScreen({ A: [member('c0', 'me'), member('c1', 'a')] }, 'A', 'me');
    expect(r.shown.map((g) => g.userId)).toEqual(['a']);
    expect(r.more).toBe(0);
  });

  it('collapses two tabs of one user', () => {
    const r = avatarsForScreen({ A: [member('c0', 'a'), member('c1', 'a')] }, 'A', 'me');
    expect(r.shown).toHaveLength(1);
    expect(r.more).toBe(0);
  });

  it('is empty for a screen nobody is on', () => {
    expect(avatarsForScreen({}, 'A', 'me')).toEqual({ shown: [], more: 0, rest: [] });
  });
});

describe('resolveRealtimeOrigin', () => {
  const anyLocation = { protocol: 'http:', host: 'x.test' };
  it('same-origin follows the page scheme and host', () => {
    expect(resolveRealtimeOrigin('same-origin', { protocol: 'http:', host: '127.0.0.1:3911' })).toBe('ws://127.0.0.1:3911');
    expect(resolveRealtimeOrigin('same-origin', { protocol: 'https:', host: 'spec.example.com' })).toBe('wss://spec.example.com');
    expect(resolveRealtimeOrigin('wss://rt.example.com', anyLocation)).toBe('wss://rt.example.com');
    expect(resolveRealtimeOrigin(undefined, anyLocation)).toBeUndefined();
  });
});

describe('server rendering (no location)', () => {
  it('leaves configured origins alone and has no same-origin url', () => {
    expect(resolveRealtimeOrigin(undefined, undefined)).toBeUndefined();
    expect(resolveRealtimeOrigin('wss://rt.example.com', undefined)).toBe('wss://rt.example.com');
    expect(resolveRealtimeOrigin('same-origin', undefined)).toBeUndefined();
  });
  it('clientRealtimeUrl composes origin and base path', () => {
    expect(clientRealtimeUrl('same-origin', '/app', { protocol: 'http:', host: '127.0.0.1:3911' })).toBe('ws://127.0.0.1:3911/app/realtime');
    expect(clientRealtimeUrl('same-origin', '/app', undefined)).toBeUndefined();
    expect(clientRealtimeUrl('wss://rt.example.com', undefined, undefined)).toBe('wss://rt.example.com/realtime');
    expect(clientRealtimeUrl(undefined, undefined, undefined)).toBeUndefined();
  });
});
