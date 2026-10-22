// Postgres `LISTEN screen_events` for the realtime process (spec 2026-10-22-realtime-presence §1).
// One dedicated pg.Client, reconnected with backoff (1 s doubling, capped at 30 s) whenever it
// errors or ends. Notifies sent while it is down are lost, so every successful re-LISTEN after
// the first calls `onReconnect` and the server tells clients to `resync`.
// Relative imports only. Never logs the connection string.
import pg from 'pg';
import { parseStoredEvent, type StoredScreenEvent } from '../src/lib/realtime/protocol';

export const SCREEN_EVENTS_CHANNEL = 'screen_events';
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

export type ScreenEventListenerOptions = {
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

  async function connect(): Promise<void> {
    if (closed) return;
    const c = new pg.Client({ connectionString: opts.connectionString, keepAlive: true });
    client = c;
    c.on('notification', onNotification);
    c.on('error', () => lost(c));
    c.on('end', () => lost(c));
    try {
      await c.connect();
      await c.query(`LISTEN ${SCREEN_EVENTS_CHANNEL}`);
    } catch (err) {
      console.error('[realtime] LISTEN failed, retrying:', err instanceof Error ? err.name : 'unknown error');
      lost(c);
      return;
    }
    if (client !== c) return; // lost or closed while connecting
    listening = true;
    backoff = INITIAL_BACKOFF_MS;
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
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      const c = client;
      client = null;
      listening = false;
      if (c) await c.end().catch(() => {});
    },
  };
}
