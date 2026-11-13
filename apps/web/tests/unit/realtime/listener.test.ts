import { describe, expect, it } from 'vitest';
import { startScreenEventListener } from '../../../realtime/listener';
import { UNIT_TEST_DATABASE_URL } from '../support/db';

async function waitUntil(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('screen event listener liveness', () => {
  it('treats a failed ping as a dead link, reconnects, and stops pinging once closed', async () => {
    let pings = 0;
    let reconnects = 0;
    const listener = startScreenEventListener({
      connectionString: UNIT_TEST_DATABASE_URL,
      onEvent: () => {},
      onReconnect: () => reconnects++,
      pingIntervalMs: 50,
      pingTimeoutMs: 1000,
      ping: async (c) => {
        if (++pings === 1) throw new Error('connection reset');
        return c.query('SELECT 1');
      },
    });
    await listener.ready;
    expect(listener.listening).toBe(true);

    await waitUntil(() => !listener.listening);
    expect(reconnects).toBe(0);
    await waitUntil(() => listener.listening && reconnects === 1, 5000);

    await listener.close();
    expect(listener.listening).toBe(false);
    const pingsAtClose = pings;
    await new Promise((r) => setTimeout(r, 200));
    expect(pings).toBe(pingsAtClose);
  });
});
