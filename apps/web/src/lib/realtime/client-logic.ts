// Pure client-side realtime logic, kept apart from the React provider so it can be tested in node.
import type { PresenceMember, ScreenEvent } from './protocol';

const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 30_000;

export const TOAST_WINDOW_MS = 2000;
export const REFRESH_DELAY_MS = 300;

/**
 * `NEXT_PUBLIC_REALTIME_URL` holds the ws origin only; the endpoint lives under the app's basePath.
 * Anything that is not a ws:// or wss:// origin is treated as "not configured".
 */
export function realtimeUrl(origin: string | undefined, basePath: string | undefined): string | undefined {
  if (!origin) return undefined;
  const trimmed = origin.replace(/\/+$/, '');
  if (!/^wss?:\/\/[^/\s]+/i.test(trimmed)) return undefined;
  return `${trimmed}${basePath ?? ''}/realtime`;
}

/** Reconnect delay for the given (0-based) failed attempt: 1 s doubling up to 30 s. */
export function nextBackoff(attempt: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempt), BACKOFF_MAX_MS);
}

export const AUTH_CLOSE_CODE = 4401;
/** A connection that stays open this long without being dropped counts as stable. */
export const STABLE_AFTER_MS = 5000;

export type ReconnectDecision = { action: 'stop' } | { action: 'retry'; delayMs: number; attempt: number };

/**
 * What to do when the socket closes. `attempt` is the number of consecutive failed attempts so far;
 * it only resets when the connection proved stable (first presence message or STABLE_AFTER_MS open),
 * not merely on open, because the server can accept the upgrade and then close with 1008.
 */
export function decideReconnect(closeCode: number, attempt: number, wasStable: boolean): ReconnectDecision {
  if (closeCode === AUTH_CLOSE_CODE) return { action: 'stop' };
  const base = wasStable ? 0 : attempt;
  return { action: 'retry', delayMs: nextBackoff(base), attempt: base + 1 };
}

export type ToastSpec =
  | { kind: 'item'; userId: string; name: string; item: string | null }
  | { kind: 'items'; userId: string; name: string; count: number }
  | { kind: 'bulk'; userId: string; name: string; agent: boolean }
  | { kind: 'agent'; userId: string; name: string; count: number }
  | { kind: 'review'; userId: string; name: string }
  | { kind: 'comment'; userId: string; name: string };

type Group = {
  userId: string;
  name: string;
  agent: boolean;
  nodeIds: Set<string>;
  anonymous: number;
  bulk: boolean;
  review: boolean;
  comment: boolean;
};

/**
 * Turn a batch of events (everything that arrived within one coalescing window, see
 * TOAST_WINDOW_MS) into at most a few toasts: one edit toast per actor and channel (ui/agent),
 * plus one review and one comment toast per actor. The viewer's own changes never toast.
 */
export function coalesceToasts(
  events: ScreenEvent[],
  selfUserId: string,
  describeNode?: (nodeId: string) => string | null,
): ToastSpec[] {
  const groups = new Map<string, Group>();
  for (const e of events) {
    if (e.actor.userId === selfUserId) continue;
    const agent = e.actor.via === 'agent';
    const key = `${e.actor.userId}:${agent ? 'agent' : 'ui'}`;
    let g = groups.get(key);
    if (!g) {
      g = { userId: e.actor.userId, name: e.actor.name, agent, nodeIds: new Set(), anonymous: 0, bulk: false, review: false, comment: false };
      groups.set(key, g);
    }
    if (e.kind === 'review.changed') g.review = true;
    else if (e.kind === 'comment.changed') g.comment = true;
    else if (e.kind === 'nodes.bulk') g.bulk = true;
    else if (e.nodeIds && e.nodeIds.length > 0) for (const id of e.nodeIds) g.nodeIds.add(id);
    else g.anonymous += 1;
  }

  const out: ToastSpec[] = [];
  for (const g of groups.values()) {
    const base = { userId: g.userId, name: g.name };
    if (g.bulk) out.push({ kind: 'bulk', ...base, agent: g.agent });
    else {
      const count = g.nodeIds.size + g.anonymous;
      if (count > 0) {
        if (g.agent) out.push({ kind: 'agent', ...base, count });
        else if (count === 1) {
          const only = g.nodeIds.size === 1 ? [...g.nodeIds][0] : null;
          out.push({ kind: 'item', ...base, item: only && describeNode ? describeNode(only) : null });
        } else out.push({ kind: 'items', ...base, count });
      }
    }
    if (g.review) out.push({ kind: 'review', ...base });
    if (g.comment) out.push({ kind: 'comment', ...base });
  }
  return out;
}

export type MemberGroup = {
  userId: string;
  name: string;
  image: string | null;
  color: string;
  connections: PresenceMember[];
};

/** One entry per person (several tabs collapse into one), without the viewer themself. */
export function groupMembersByUser(members: PresenceMember[], selfUserId: string): MemberGroup[] {
  const byUser = new Map<string, MemberGroup>();
  for (const m of members) {
    if (m.userId === selfUserId) continue;
    const g = byUser.get(m.userId);
    if (g) g.connections.push(m);
    else byUser.set(m.userId, { userId: m.userId, name: m.name, image: m.image, color: m.color, connections: [m] });
  }
  return [...byUser.values()];
}

/** Trailing-edge debounce: any number of calls inside the window produce one refresh. */
export function createRefreshScheduler(refresh: () => void, delayMs = REFRESH_DELAY_MS) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    schedule() {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, delayMs);
    },
    flush() {
      if (timer) clearTimeout(timer);
      timer = null;
      refresh();
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
