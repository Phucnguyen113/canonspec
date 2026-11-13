// Postgres `LISTEN screen_events` for the realtime process (spec 2026-10-22-realtime-presence §1).
// One dedicated pg.Client, reconnected with backoff (1 s doubling, capped at 30 s) whenever it
// errors or ends. Notifies sent while it is down are lost, so every successful re-LISTEN after
// the first calls `onReconnect` and the server tells clients to `resync`.
// An idle LISTEN connection sends nothing, so a link that dies silently (NAT/proxy idle timeout,
// failover without RST) is caught by a periodic `SELECT 1` with a timeout, backed by TCP
// keepalive; connect and LISTEN are bounded too, so a black-holed server cannot stall startup.
// Relative imports only. Never logs the connection string.
import pg from 'pg';
import { parseStoredEvent, type StoredScreenEvent } from '../src/lib/realtime/protocol';

export const SCREEN_EVENTS_CHANNEL = 'screen_events';
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const CONNECT_TIMEOUT_MS = 10_000;
const KEEPALIVE_INITIAL_DELAY_MS = 15_000;
const DEFAULT_PING_INTERVAL_MS = 30_000;
const DEFAULT_PING_TIMEOUT_MS = 10_000;

/** Liveness check of the LISTEN connection; injectable so tests can make it hang or fail. */
export type ListenerLiveness = {
  pingIntervalMs?: number;
  /** Also bounds the LISTEN query after connecting. */
  pingTimeoutMs?: number;
  ping?: (client: pg.Client) => Promise<unknown>;
};

export type ScreenEventListenerOptions = ListenerLiveness & {
  connectionString: string;
  onEvent(event: StoredScreenEvent): void;
  /** After a re-LISTEN that followed a lost connection (not after the first one). */
  onReconnect(): void;
};

export type ScreenEventListener = {
  /** True while the LISTEN connection is up. */
  readonly listening: boolean;
  /** Settles once the first connect attempt succeeded or failed (a failure keeps retrying). */
  readonly ready: Promise<void>;
  /** Test hook: drops the live connection as if the network had, so the reconnect path runs. */
  dropConnection(): void;
  close(): Promise<void>;
};

export function startScreenEventListener(opts: ScreenEventListenerOptions): ScreenEventListener {
  let client: pg.Client | null = null;
  let listening = false;
  let closed = false;
  let everListened = false;
  let backoff = INITIAL_BACKOFF_MS;
  let retryTimer: NodeJS.Timeout | null = null;
  let pingTimer: NodeJS.Timeout | null = null;
  const pingIntervalMs = opts.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
  const pingTimeoutMs = opts.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS;
  const ping = opts.ping ?? ((c: pg.Client) => c.query('SELECT 1'));

  function onNotification(msg: pg.Notification): void {
    if (msg.channel !== SCREEN_EVENTS_CHANNEL || !msg.payload) return;
    const event = parseStoredEvent(msg.payload);
    if (!event) return; // not ours or malformed: never fatal
    try {
      opts.onEvent(event);
    } catch (err) {
      console.error('[realtime] event handling failed:', err instanceof Error ? err.name : 'unknown error');
    }
  }

  /** The connection `c` is gone (error, end, or a failed connect): forget it and retry later. */
  function lost(c: pg.Client): void {
    if (client !== c) return; // already handled, or an older client
    client = null;
    listening = false;
    stopPing();
    c.end().catch(() => {});
    if (!closed) scheduleRetry();
  }

  function scheduleRetry(): void {
    if (retryTimer) return;
    const wait = backoff;
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, wait);
  }

  /** Pings `c` every interval, one ping at a time; a failed or timed-out ping means the link is dead. */
  function startPing(c: pg.Client): void {
    stopPing();
    let inFlight = false;
    pingTimer = setInterval(() => {
      if (inFlight || client !== c) return;
      inFlight = true;
      withTimeout(ping(c), pingTimeoutMs).then(
        () => (inFlight = false),
        () => {
          console.error('[realtime] LISTEN connection unresponsive, reconnecting');
          lost(c);
        },
      );
    }, pingIntervalMs);
  }

  function stopPing(): void {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
  }

  async function connect(): Promise<void> {
    if (closed) return;
    const c = new pg.Client({
      connectionString: opts.connectionString,
      keepAlive: true,
      keepAliveInitialDelayMillis: KEEPALIVE_INITIAL_DELAY_MS,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    });
    client = c;
    c.on('notification', onNotification);
    c.on('error', () => lost(c));
    c.on('end', () => lost(c));
    try {
      await c.connect();
      await withTimeout(c.query(`LISTEN ${SCREEN_EVENTS_CHANNEL}`), pingTimeoutMs);
    } catch (err) {
      console.error('[realtime] LISTEN failed, retrying:', err instanceof Error ? err.name : 'unknown error');
      lost(c);
      return;
    }
    if (client !== c) return; // lost or closed while connecting
    listening = true;
    backoff = INITIAL_BACKOFF_MS;
    startPing(c);
    if (everListened) {
      console.log('[realtime] LISTEN restored');
      opts.onReconnect();
    }
    everListened = true;
  }

  const ready = connect();

  return {
    get listening() {
      return listening;
    },
    ready,
    dropConnection() {
      if (client) lost(client);
    },
    async close() {
      closed = true;
      stopPing();
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      const c = client;
      client = null;
      listening = false;
      if (c) await c.end().catch(() => {});
    },
  };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}
