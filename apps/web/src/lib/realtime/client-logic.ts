// Pure client-side realtime logic, kept apart from the React provider so it can be tested in node.
import type { PresenceMember, PresenceState, ScreenEvent } from './protocol';

const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 30_000;

export const TOAST_WINDOW_MS = 2000;
export const REFRESH_DELAY_MS = 300;

/**
 * Packaged builds are compiled once and serve on whatever port the launcher picked, so they set
 * `NEXT_PUBLIC_REALTIME_URL=same-origin` and the socket follows the page's own scheme and host.
 * Any other value is returned unchanged.
 */
export function resolveRealtimeOrigin(
  configured: string | undefined,
  location: { protocol: string; host: string } | undefined,
): string | undefined {
  if (configured !== 'same-origin') return configured;
  if (!location) return undefined;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
}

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

/** The socket URL for the current environment; `location` is undefined during server rendering. */
export function clientRealtimeUrl(
  configured: string | undefined,
  basePath: string | undefined,
  location: { protocol: string; host: string } | undefined,
): string | undefined {
  return realtimeUrl(resolveRealtimeOrigin(configured, location), basePath);
}

/** Reconnect delay for the given (0-based) failed attempt: 1 s doubling up to 30 s. */
export function nextBackoff(attempt: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempt), BACKOFF_MAX_MS);
}

export const AUTH_CLOSE_CODE = 4401;
/** A connection that stays open this long without being dropped counts as stable. */
export const STABLE_AFTER_MS = 5000;

/** A socket that opens after having opened before missed whatever happened while it was down, so the page must refresh; the first open has nothing to catch up on. */
export function shouldRefreshOnOpen(openedBefore: boolean): boolean {
  return openedBefore;
}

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
  | { kind: 'comment'; userId: string; name: string }
  | { kind: 'other'; userId: string; name: string; what: OtherChange; agent: boolean };

/** Changes that are not about spec items and carry no nodeIds. */
export type OtherChange = 'ac' | 'design' | 'section' | 'fixture' | 'screen';

const OTHER_KINDS: Partial<Record<ScreenEvent['kind'], OtherChange>> = {
  'ac.changed': 'ac',
  'design.changed': 'design',
  'section.changed': 'section',
  'fixture.changed': 'fixture',
  'screen.changed': 'screen',
};

type Group = {
  userId: string;
  name: string;
  agent: boolean;
  nodeIds: Set<string>;
  anonymous: number;
  bulk: boolean;
  review: boolean;
  comment: boolean;
  others: Set<OtherChange>;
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
      g = { userId: e.actor.userId, name: e.actor.name, agent, nodeIds: new Set(), anonymous: 0, bulk: false, review: false, comment: false, others: new Set() };
      groups.set(key, g);
    }
    if (e.kind === 'review.changed') g.review = true;
    else if (e.kind === 'comment.changed') g.comment = true;
    else if (e.kind === 'nodes.bulk') g.bulk = true;
    else if (OTHER_KINDS[e.kind]) g.others.add(OTHER_KINDS[e.kind]!);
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
    for (const what of g.others) out.push({ kind: 'other', ...base, what, agent: g.agent });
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

/** Who else is on one screen, for the project list: the first `max` people, how many more, and who they are (`rest`). */
export function avatarsForScreen(
  projectScreens: Record<string, PresenceMember[]>,
  screenId: string,
  selfUserId: string,
  max = 3,
): { shown: MemberGroup[]; more: number; rest: MemberGroup[] } {
  const people = groupMembersByUser(projectScreens[screenId] ?? [], selfUserId);
  const rest = people.slice(max);
  return { shown: people.slice(0, max), more: rest.length, rest };
}

/**
 * Who else is on one item: `editing` people have it open in the editor, `selecting` people only
 * have it selected. One entry per person (editing in any tab wins), never the viewer themself.
 */
export function presenceOnNode(
  members: PresenceMember[],
  nodeId: string,
  selfUserId: string,
): { selecting: PresenceMember[]; editing: PresenceMember[] } {
  const editing = new Map<string, PresenceMember>();
  const selecting = new Map<string, PresenceMember>();
  for (const m of members) {
    if (m.userId === selfUserId || !m.state) continue;
    if (m.state.editingNodeId === nodeId) {
      if (!editing.has(m.userId)) editing.set(m.userId, m);
    } else if (m.state.selectedNodeId === nodeId && !selecting.has(m.userId)) {
      selecting.set(m.userId, m);
    }
  }
  for (const userId of editing.keys()) selecting.delete(userId);
  return { selecting: [...selecting.values()], editing: [...editing.values()] };
}

/**
 * The spec form is keyed on its load (a counter bumped only when the author opens the item, asks
 * for the latest or restores a revision), never on content or version: neither fresh data from a
 * refresh nor the author's own write may remount (and wipe) a draft. `stale` compares the version
 * the form is based on with the current one.
 */
export function formSnapshot(nodeId: string, load: number, openedVersion: number, currentVersion: number): { key: string; stale: boolean } {
  return { key: `${nodeId}:${load}`, stale: currentVersion > openedVersion };
}

/** The board opens the editor on selection, so an editor's selected item counts as "editing"; the AC tab has its own guard. */
export function editingNodeIdFor(tab: PresenceState['tab'], selectedItemId: string | null, canEdit: boolean): string | null {
  return tab === 'board' && canEdit ? selectedItemId : null;
}

type DraftEntry = { language: string; name: string; logic: string };

/** Plain-text copy of an unsaved draft (name + logic per language), for the "your draft" box. Blank languages are left out. */
export function formatDraft(
  entries: DraftEntry[],
  labels: { name: string; logic: string },
): string {
  const blocks: string[] = [];
  for (const { language, name, logic } of entries) {
    const lines: string[] = [];
    if (name.trim()) lines.push(`${labels.name} (${language}): ${name.trim()}`);
    if (logic.trim()) lines.push(`${labels.logic} (${language}):`, logic.trim());
    if (lines.length > 0) blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

/** The draft worth putting in the "your draft" box: null when the fields are empty or still hold what was loaded. */
export function draftToKeep(current: DraftEntry[], loaded: DraftEntry[], labels: { name: string; logic: string }): string | null {
  const draft = formatDraft(current, labels);
  return draft && draft !== formatDraft(loaded, labels) ? draft : null;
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
