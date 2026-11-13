// Realtime protocol: pure TypeScript, no imports (used by the Node realtime process and client code).

export const EVENT_KINDS = [
  'node.updated',
  'node.created',
  'node.deleted',
  'nodes.bulk',
  'comment.changed',
  'review.changed',
  'design.changed',
  'section.changed',
  'ac.changed',
  'fixture.changed',
  'screen.changed',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export type ActorRef = { userId: string; via: 'ui' | 'agent' };

/** Payload of pg_notify('screen_events', ...). */
export type StoredScreenEvent = {
  projectId: string;
  screenId: string | null;
  kind: EventKind;
  nodeIds?: string[];
  actor: ActorRef;
};

/** Sent to clients; the realtime server resolves the actor name. */
export type ScreenEvent = Omit<StoredScreenEvent, 'actor'> & {
  actor: ActorRef & { name: string };
};

export type PresenceState = {
  tab: 'board' | 'ac';
  selectedNodeId: string | null;
  editingNodeId: string | null;
};

export type PresenceMember = {
  connectionId: string;
  userId: string;
  name: string;
  image: string | null;
  color: string;
  state?: PresenceState;
};

export type ClientMessage =
  | { t: 'join'; room: string }
  | { t: 'leave'; room: string }
  | { t: 'presence'; room: string; state: PresenceState }
  | { t: 'ping' };

export type ServerMessage =
  | { t: 'presence'; room: string; members: PresenceMember[] }
  | { t: 'presence'; room: string; screens: Record<string, PresenceMember[]> }
  | { t: 'event'; room: string; event: ScreenEvent }
  | { t: 'resync' }
  | { t: 'error'; code: 'forbidden' | 'bad_message' | 'rate_limited' };

export const MAX_CLIENT_MESSAGE_BYTES = 2048;
export const MAX_EVENT_PAYLOAD_BYTES = 7900;
export const MAX_EVENT_NODE_IDS = 50;

const ROOM_RE = /^(screen|project):[A-Za-z0-9_-]{1,64}$/;

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNullableString(v: unknown): v is string | null {
  return v === null || typeof v === 'string';
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function buildStoredEvent(input: StoredScreenEvent): string {
  const { nodeIds, ...rest } = input;
  if (nodeIds && nodeIds.length <= MAX_EVENT_NODE_IDS) {
    const full = JSON.stringify({ ...rest, nodeIds });
    if (byteLength(full) < MAX_EVENT_PAYLOAD_BYTES) return full;
  } else if (!nodeIds) {
    const full = JSON.stringify(rest);
    if (byteLength(full) < MAX_EVENT_PAYLOAD_BYTES) return full;
  }
  return JSON.stringify({ ...rest, kind: 'nodes.bulk' satisfies EventKind });
}

export function parseStoredEvent(raw: string): StoredScreenEvent | null {
  const v = parseJson(raw);
  if (!isRecord(v)) return null;
  const { projectId, screenId, kind, nodeIds, actor } = v;
  if (typeof projectId !== 'string' || !isNullableString(screenId)) return null;
  if (typeof kind !== 'string' || !(EVENT_KINDS as readonly string[]).includes(kind)) return null;
  if (!isRecord(actor) || typeof actor.userId !== 'string') return null;
  if (actor.via !== 'ui' && actor.via !== 'agent') return null;
  const out: StoredScreenEvent = {
    projectId,
    screenId,
    kind: kind as EventKind,
    actor: { userId: actor.userId, via: actor.via },
  };
  if (nodeIds !== undefined) {
    if (!Array.isArray(nodeIds) || !nodeIds.every((n) => typeof n === 'string')) return null;
    out.nodeIds = nodeIds as string[];
  }
  return out;
}

function parsePresenceState(v: unknown): PresenceState | null {
  if (!isRecord(v)) return null;
  if (v.tab !== 'board' && v.tab !== 'ac') return null;
  if (!isNullableString(v.selectedNodeId) || !isNullableString(v.editingNodeId)) return null;
  return { tab: v.tab, selectedNodeId: v.selectedNodeId, editingNodeId: v.editingNodeId };
}

export function parseClientMessage(raw: string): ClientMessage | null {
  if (byteLength(raw) > MAX_CLIENT_MESSAGE_BYTES) return null;
  const v = parseJson(raw);
  if (!isRecord(v)) return null;
  if (v.t === 'ping') return { t: 'ping' };
  if (v.t !== 'join' && v.t !== 'leave' && v.t !== 'presence') return null;
  const room = v.room;
  if (typeof room !== 'string' || !ROOM_RE.test(room)) return null;
  if (v.t === 'join') return { t: 'join', room };
  if (v.t === 'leave') return { t: 'leave', room };
  if (!room.startsWith('screen:')) return null;
  const state = parsePresenceState(v.state);
  return state ? { t: 'presence', room, state } : null;
}
