// The realtime WebSocket server (spec 2026-10-22-realtime-presence §1, §3): HTTP healthz, an
// authenticated upgrade at {basePath}/realtime, screen/project rooms and in-memory presence,
// screen events fanned out from Postgres LISTEN, and a periodic session + access re-check.
// server.ts starts it; tests create and close it directly. Relative imports only (no '@/', no
// 'server-only', no 'next/*'): this runs under tsx, outside Next.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { parseAppUrlBase } from '@screen-spec/shared';
import { sessionCookieName } from '../src/lib/auth-cookie';
import { loadProjectAccessFor, type ProjectAccessDb } from '../src/lib/project-access-core';
import {
  MAX_CLIENT_MESSAGE_BYTES,
  parseClientMessage,
  type EventKind,
  type ScreenEvent,
  type ServerMessage,
  type StoredScreenEvent,
} from '../src/lib/realtime/protocol';
import { authenticateUpgrade, loadSessionUser, type RealtimeUser, type SessionDb } from './auth';
import { startScreenEventListener, type ListenerLiveness } from './listener';
import { PresenceStore } from './presence-store';

export interface RealtimeDb extends SessionDb, ProjectAccessDb {
  screen: { findUnique(args: { where: { id: string }; select: { projectId: true } }): PromiseLike<{ projectId: string } | null> };
  project: { findUnique(args: { where: { id: string }; select: { id: true } }): PromiseLike<{ id: string } | null> };
  user: {
    findUnique(args: { where: { id: string }; select: { name: true; githubLogin: true } }): PromiseLike<{
      name: string | null;
      githubLogin: string | null;
    } | null>;
  };
}

export type RealtimeServerOptions = {
  port: number;
  db: RealtimeDb;
  nextAuthUrl: string;
  basePath?: string;
  host?: string;
  /** Postgres URL for the `LISTEN screen_events` connection. */
  databaseUrl: string;
  /** Overrides the LISTEN connection's liveness ping (every 30 s, 10 s timeout); for tests. */
  listenerLiveness?: ListenerLiveness;
  /** Clock for presence expiry, session expiry, the message rate window and the name cache. */
  now?: () => number;
};

export type RealtimeServer = {
  port: number;
  store: PresenceStore;
  /** Runs one presence-expiry pass now (the server also runs it every 5 s). */
  sweep(): void;
  /** Runs one session + room access re-check pass now (the server also runs it every 5 min). */
  reauthorize(): Promise<void>;
  /** Test hook: drops the LISTEN connection so the reconnect + resync path runs. */
  dropListener(): void;
  close(): Promise<void>;
};

const SWEEP_INTERVAL_MS = 5_000;
const RATE_WINDOW_MS = 1_000;
const MAX_MESSAGES_PER_WINDOW = 10;
const MAX_CONNECTIONS_PER_USER = 10;
/** 4 presence broadcasts per second per room. */
const PRESENCE_BROADCAST_GAP_MS = 250;
/** Hard frame cap enforced by `ws` itself (it closes with 1009). Anything between the protocol's
 * 2 KB and this gets a `bad_message` answer instead of a disconnect. */
const MAX_FRAME_BYTES = 64 * 1024;
const CLOSE_GRACE_MS = 1_000;
const REAUTH_INTERVAL_MS = 5 * 60_000;
/** Session gone, expired or its user deactivated (found by the periodic re-check). */
const CLOSE_SESSION_ENDED = 4401;
const ACTOR_NAME_TTL_MS = 10 * 60_000;
const ACTOR_NAME_CACHE_MAX = 1_000;
/** Shown for an actor whose user row is gone; the client renders its own localized placeholder,
 * the same as for a presence member without a name. */
const UNKNOWN_ACTOR_NAME = '';
/** Kinds a project page shows (review status, screen list), so they also reach the project room. */
const PROJECT_ROOM_KINDS: ReadonlySet<EventKind> = new Set(['review.changed', 'screen.changed']);

const SCREEN_PREFIX = 'screen:';
const PROJECT_PREFIX = 'project:';

type Connection = {
  id: string;
  ws: WebSocket;
  user: RealtimeUser;
  /** For the periodic re-check. In memory only; never logged. */
  sessionToken: string;
  rooms: Set<string>;
  windowStart: number;
  windowCount: number;
  /** Messages are handled one after another, so a `presence` sent right after a `join` waits for
   * the join's access check instead of racing it. */
  queue: Promise<void>;
};

type RoomThrottle = { lastSent: number; timer: NodeJS.Timeout | null };

export async function createRealtimeServer(opts: RealtimeServerOptions): Promise<RealtimeServer> {
  const now = opts.now ?? Date.now;
  const { origin: expectedOrigin, basePath } = parseAppUrlBase(opts.nextAuthUrl, opts.basePath);
  const cookieName = sessionCookieName(opts.nextAuthUrl, basePath);
  const upgradePath = `${basePath}/realtime`;
  const healthzPath = `${upgradePath}/healthz`;
  const db = opts.db;

  const store = new PresenceStore();
  const connections = new Map<string, Connection>();
  const connectionsPerUser = new Map<string, number>();
  /** projectId of every screen room someone joined, so a screen room's change reaches its project room. */
  const screenRoomProject = new Map<string, string>();
  const throttles = new Map<string, RoomThrottle>();
  /** Set by close(): no new timers, no more sends from events. */
  let stopped = false;

  // ---- sending -------------------------------------------------------------------------------

  function send(conn: Connection, msg: ServerMessage): void {
    if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(JSON.stringify(msg));
  }

  function sendToRoom(room: string, msg: ServerMessage): void {
    for (const m of store.members(room)) {
      const conn = connections.get(m.connectionId);
      if (conn) send(conn, msg);
    }
  }

  function screenRoomsOf(projectId: string): string[] {
    return [...screenRoomProject].filter(([, p]) => p === projectId).map(([room]) => room);
  }

  function broadcastNow(room: string): void {
    if (room.startsWith(PROJECT_PREFIX)) {
      const projectId = room.slice(PROJECT_PREFIX.length);
      sendToRoom(room, { t: 'presence', room, screens: store.projectSummary(projectId, screenRoomsOf(projectId)) });
      forgetEmptyRooms(room, screenRoomsOf(projectId));
      return;
    }
    sendToRoom(room, { t: 'presence', room, members: store.members(room) });
    // Always reaches the project room, even with nobody in it: its broadcast is what cleans up.
    const projectId = screenRoomProject.get(room);
    if (projectId) schedulePresence(`${PROJECT_PREFIX}${projectId}`);
  }

  /** Drops bookkeeping for a project room and its screen rooms once they are empty and idle.
   * Done after the project summary went out, so an emptied screen drops out of it first. */
  function forgetEmptyRooms(projectRoom: string, screenRooms: string[]): void {
    for (const room of [...screenRooms, projectRoom]) {
      if (store.members(room).length > 0 || throttles.get(room)?.timer) continue;
      screenRoomProject.delete(room);
      throttles.delete(room);
    }
  }

  /** At most one broadcast per room per 250 ms. A change inside the gap schedules one trailing
   * send, which reads the store when it fires, so the latest state always goes out. Real time on
   * purpose (setTimeout drives it), not the injectable clock. */
  function schedulePresence(room: string): void {
    if (stopped) return;
    let t = throttles.get(room);
    if (!t) throttles.set(room, (t = { lastSent: 0, timer: null }));
    if (t.timer) return;
    const th = t;
    const fire = () => {
      th.timer = null;
      th.lastSent = Date.now();
      broadcastNow(room);
    };
    const wait = th.lastSent + PRESENCE_BROADCAST_GAP_MS - Date.now();
    if (wait <= 0) fire();
    else th.timer = setTimeout(fire, wait);
  }

  // ---- rooms ---------------------------------------------------------------------------------

  /** The project a room belongs to, when the user may view it; null otherwise (missing included). */
  async function authorizeRoom(user: RealtimeUser, room: string): Promise<string | null> {
    let projectId: string;
    if (room.startsWith(SCREEN_PREFIX)) {
      const screen = await db.screen.findUnique({ where: { id: room.slice(SCREEN_PREFIX.length) }, select: { projectId: true } });
      if (!screen) return null;
      projectId = screen.projectId;
    } else {
      projectId = room.slice(PROJECT_PREFIX.length);
      // loadProjectAccessFor grants admins every id without a lookup.
      const project = await db.project.findUnique({ where: { id: projectId }, select: { id: true } });
      if (!project) return null;
    }
    const access = await loadProjectAccessFor(db, user.id, user.role, projectId);
    return access ? projectId : null;
  }

  async function join(conn: Connection, room: string): Promise<void> {
    if (conn.rooms.has(room)) {
      schedulePresence(room);
      return;
    }
    const projectId = await authorizeRoom(conn.user, room);
    if (!connections.has(conn.id)) return; // closed while checking
    if (!projectId) return send(conn, { t: 'error', code: 'forbidden' });
    store.join(room, { connectionId: conn.id, userId: conn.user.id, name: conn.user.name, image: conn.user.image }, now());
    conn.rooms.add(room);
    if (room.startsWith(SCREEN_PREFIX)) screenRoomProject.set(room, projectId);
    schedulePresence(room);
  }

  function leave(conn: Connection, room: string): void {
    if (!conn.rooms.delete(room)) return;
    store.leave(room, conn.id);
    schedulePresence(room);
  }

  async function handleMessage(conn: Connection, data: RawData, isBinary: boolean): Promise<void> {
    const size = Array.isArray(data) ? data.reduce((n, b) => n + b.length, 0) : data.byteLength;
    const msg = !isBinary && size <= MAX_CLIENT_MESSAGE_BYTES ? parseClientMessage(rawToString(data)) : null;
    if (!msg) return send(conn, { t: 'error', code: 'bad_message' });
    if (msg.t === 'join') return join(conn, msg.room);
    if (msg.t === 'leave') return leave(conn, msg.room);
    if (msg.t === 'presence') {
      if (!conn.rooms.has(msg.room)) return send(conn, { t: 'error', code: 'forbidden' });
      store.setState(msg.room, conn.id, msg.state, now());
      schedulePresence(msg.room);
    }
    // `ping` only refreshes presence, done on receipt for every message.
  }

  // ---- connections ---------------------------------------------------------------------------

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  function onConnection(ws: WebSocket, user: RealtimeUser, sessionToken: string): void {
    const count = connectionsPerUser.get(user.id) ?? 0;
    if (count >= MAX_CONNECTIONS_PER_USER) {
      ws.close(1008, 'too many connections');
      return;
    }
    connectionsPerUser.set(user.id, count + 1);
    const conn: Connection = {
      id: randomUUID(),
      ws,
      user,
      sessionToken,
      rooms: new Set(),
      windowStart: now(),
      windowCount: 0,
      queue: Promise.resolve(),
    };
    connections.set(conn.id, conn);

    ws.on('message', (data, isBinary) => {
      if (!connections.has(conn.id)) return;
      const t = now();
      if (t - conn.windowStart >= RATE_WINDOW_MS) {
        conn.windowStart = t;
        conn.windowCount = 0;
      }
      if (++conn.windowCount > MAX_MESSAGES_PER_WINDOW) {
        drop(conn);
        ws.close(1008, 'rate limited');
        return;
      }
      store.touch(conn.id, t);
      conn.queue = conn.queue
        .then(() => handleMessage(conn, data, isBinary))
        .catch((err: unknown) => console.error('[realtime] message handling failed:', errorText(err)));
    });
    ws.on('close', () => drop(conn));
    ws.on('error', () => drop(conn));
  }

  /** Forgets a connection: leaves its rooms and frees its slot in the per-user limit. Idempotent. */
  function drop(conn: Connection): void {
    if (!connections.delete(conn.id)) return;
    const left = connectionsPerUser.get(conn.user.id) ?? 1;
    if (left <= 1) connectionsPerUser.delete(conn.user.id);
    else connectionsPerUser.set(conn.user.id, left - 1);
    conn.rooms.clear();
    for (const room of store.leaveAll(conn.id)) schedulePresence(room);
  }

  function sweep(): void {
    for (const room of store.expire(now())) {
      schedulePresence(room);
      // A connection silent for 45 s has left (spec §1); close it so a live-but-frozen client
      // reconnects and joins again instead of believing it is still in the room.
      for (const conn of [...connections.values()]) {
        if (!conn.rooms.has(room) || store.members(room).some((m) => m.connectionId === conn.id)) continue;
        drop(conn);
        conn.ws.close(1000, 'presence expired');
      }
    }
  }

  // ---- re-authorization ----------------------------------------------------------------------

  /** Re-checks every connection's session and the access behind each of its rooms. Runs through
   * each connection's message queue, so it never races a join. Lookups are shared within a pass
   * (several tabs of one user cost one session read per token and one access read per room). */
  function reauthorize(): Promise<void> {
    const t = now();
    const sessions = new Map<string, Promise<RealtimeUser | null>>();
    const access = new Map<string, Promise<string | null>>();
    const sessionUser = (token: string) => memo(sessions, token, () => loadSessionUser(db, token, t));
    const roomAccess = (user: RealtimeUser, room: string) =>
      memo(access, `${user.id}\0${user.role}\0${room}`, () => authorizeRoom(user, room));

    async function recheck(conn: Connection): Promise<void> {
      if (!connections.has(conn.id)) return;
      const user = await sessionUser(conn.sessionToken);
      if (!connections.has(conn.id)) return;
      if (!user || user.id !== conn.user.id) {
        drop(conn);
        conn.ws.close(CLOSE_SESSION_ENDED, 'session ended');
        return;
      }
      conn.user.role = user.role; // a changed global role changes what the user may see
      const rooms = [...conn.rooms];
      const allowed = await Promise.all(rooms.map((room) => roomAccess(conn.user, room)));
      if (!connections.has(conn.id)) return;
      rooms.forEach((room, i) => {
        if (allowed[i] || !conn.rooms.has(room)) return;
        leave(conn, room);
        send(conn, { t: 'error', code: 'forbidden' });
      });
    }

    return Promise.all(
      [...connections.values()].map((conn) => {
        conn.queue = conn.queue
          .then(() => recheck(conn))
          .catch((err: unknown) => console.error('[realtime] re-authorization failed:', errorText(err)));
        return conn.queue;
      }),
    ).then(() => undefined);
  }

  // ---- screen events -------------------------------------------------------------------------

  const actorNames = new Map<string, { name: Promise<string>; expiresAt: number }>();

  /** The actor's display name, cached for 10 minutes; a missing user (or a failed lookup) gets
   * the neutral name instead of dropping the event. */
  function actorName(userId: string): Promise<string> {
    const t = now();
    const hit = actorNames.get(userId);
    if (hit && hit.expiresAt > t) return hit.name;
    actorNames.delete(userId);
    // Oldest entry first (Map keeps insertion order).
    if (actorNames.size >= ACTOR_NAME_CACHE_MAX) actorNames.delete(actorNames.keys().next().value!);
    const entry = { name: Promise.resolve(UNKNOWN_ACTOR_NAME), expiresAt: t + ACTOR_NAME_TTL_MS };
    entry.name = Promise.resolve(db.user.findUnique({ where: { id: userId }, select: { name: true, githubLogin: true } })).then(
      (u) => u?.name ?? u?.githubLogin ?? UNKNOWN_ACTOR_NAME,
      (err: unknown) => {
        if (actorNames.get(userId) === entry) actorNames.delete(userId); // retry next time
        console.error('[realtime] actor name lookup failed:', errorText(err));
        return UNKNOWN_ACTOR_NAME;
      },
    );
    actorNames.set(userId, entry);
    return entry.name;
  }

  async function fanOut(stored: StoredScreenEvent): Promise<void> {
    const name = await actorName(stored.actor.userId);
    if (stopped) return;
    const event: ScreenEvent = { ...stored, actor: { ...stored.actor, name } };
    if (stored.screenId) {
      const room = `${SCREEN_PREFIX}${stored.screenId}`;
      sendToRoom(room, { t: 'event', room, event });
    }
    if (!stored.screenId || PROJECT_ROOM_KINDS.has(stored.kind)) {
      const room = `${PROJECT_PREFIX}${stored.projectId}`;
      sendToRoom(room, { t: 'event', room, event });
    }
  }

  /** Events (and resync) go out in the order Postgres delivered them, name lookups included. */
  let outbound = Promise.resolve();
  function enqueueOutbound(task: () => void | Promise<void>): void {
    outbound = outbound.then(task).catch((err: unknown) => console.error('[realtime] event fan-out failed:', errorText(err)));
  }

  /** Notifies sent while LISTEN was down are lost: every client refreshes from the server. */
  function resyncAll(): void {
    if (stopped) return;
    for (const conn of connections.values()) send(conn, { t: 'resync' });
  }

  // ---- HTTP ----------------------------------------------------------------------------------

  function onRequest(req: IncomingMessage, res: ServerResponse): void {
    if (req.method === 'GET' && pathOf(req) === healthzPath) {
      // 200 only while LISTEN is up (spec §1): without it clients would miss every change.
      const listening = listener?.listening ?? false;
      res.writeHead(listening ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: listening, listening }));
      return;
    }
    res.writeHead(404).end();
  }

  function onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    if (pathOf(req) !== upgradePath) return refuse(socket, 404);
    authenticateUpgrade(db, req, { expectedOrigin, cookieName, now: now() })
      .then((result) => {
        if (socket.destroyed) return;
        if (!result.ok) return refuse(socket, result.status);
        wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, result.user, result.sessionToken));
      })
      .catch((err: unknown) => {
        console.error('[realtime] upgrade failed:', errorText(err));
        refuse(socket, 500);
      });
  }

  let listener: ReturnType<typeof startScreenEventListener> | null = null;
  const http = createServer(onRequest);
  http.on('upgrade', onUpgrade);
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(opts.port, opts.host ?? '127.0.0.1', () => {
      http.off('error', reject);
      resolve();
    });
  });
  const address = http.address();
  const port = typeof address === 'object' && address ? address.port : opts.port;
  listener = startScreenEventListener({
    ...opts.listenerLiveness,
    connectionString: opts.databaseUrl,
    onEvent: (event) => enqueueOutbound(() => fanOut(event)),
    onReconnect: () => enqueueOutbound(resyncAll),
  });
  // Serve with events from the start when Postgres is reachable; otherwise it keeps retrying
  // and healthz answers 503 meanwhile.
  await listener.ready;
  const sweepTimer = setInterval(sweep, SWEEP_INTERVAL_MS);
  const reauthTimer = setInterval(() => void reauthorize(), REAUTH_INTERVAL_MS);

  let closing: Promise<void> | null = null;
  async function shutdown(): Promise<void> {
    stopped = true;
    clearInterval(sweepTimer);
    clearInterval(reauthTimer);
    await listener?.close();
    for (const t of throttles.values()) if (t.timer) clearTimeout(t.timer);
    throttles.clear();
    const sockets = [...wss.clients];
    await Promise.all(
      sockets.map(
        (ws) =>
          new Promise<void>((resolve) => {
            if (ws.readyState === ws.CLOSED) return resolve();
            const timer = setTimeout(() => ws.terminate(), CLOSE_GRACE_MS);
            ws.once('close', () => {
              clearTimeout(timer);
              resolve();
            });
            ws.close(1001, 'server shutting down');
          }),
      ),
    );
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }

  return {
    port,
    store,
    sweep,
    reauthorize,
    dropListener: () => listener?.dropConnection(),
    close: () => (closing ??= shutdown()),
  };
}

const STATUS_TEXT: Record<number, string> = { 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error' };

function refuse(socket: Duplex, status: number): void {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status} ${STATUS_TEXT[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
}

/** Never throws: an unparseable request target (e.g. `GET http://[`) arrives before any auth and
 * would otherwise crash the process from inside the request/upgrade handler. '' matches no route. */
function pathOf(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    return '';
  }
}

/** One lookup per key within a pass; the promise is shared by every caller. */
function memo<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let p = cache.get(key);
  if (!p) cache.set(key, (p = load()));
  return p;
}

function rawToString(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

/** Error name and code only: a Prisma error message can echo the query's arguments, which on
 * the upgrade path include the session token. */
function errorText(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown error';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? `${err.name} (${code})` : err.name;
}
