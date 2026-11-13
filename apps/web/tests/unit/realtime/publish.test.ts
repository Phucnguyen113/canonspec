import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { prisma } from '@/lib/prisma';
import { publishScreenEvent, viaOf } from '@/lib/realtime/publish';
import { parseStoredEvent, type StoredScreenEvent } from '@/lib/realtime/protocol';
import { UNIT_TEST_DATABASE_URL } from '../support/db';

const event: StoredScreenEvent = {
  projectId: 'p1',
  screenId: 's1',
  kind: 'node.updated',
  nodeIds: ['n1'],
  actor: { userId: 'u1', via: 'ui' },
};

describe('publishScreenEvent', () => {
  let listener: pg.Client;
  const received: string[] = [];

  beforeAll(async () => {
    listener = new pg.Client({ connectionString: UNIT_TEST_DATABASE_URL });
    await listener.connect();
    listener.on('notification', (msg) => {
      if (msg.channel === 'screen_events' && msg.payload) received.push(msg.payload);
    });
    await listener.query('LISTEN screen_events');
  });

  afterAll(async () => {
    await listener.end();
  });

  it('delivers exactly one parseable notification when the transaction commits', async () => {
    received.length = 0;
    await prisma.$transaction(async (tx) => {
      await publishScreenEvent(tx, event);
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(received).toHaveLength(1);
    expect(parseStoredEvent(received[0])).toEqual(event);
  });

  it('delivers nothing when the transaction rolls back', async () => {
    received.length = 0;
    await expect(
      prisma.$transaction(async (tx) => {
        await publishScreenEvent(tx, event);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await new Promise((r) => setTimeout(r, 300));
    expect(received).toHaveLength(0);
  });
});

describe('viaOf', () => {
  it('is ui without machine signals', () => {
    expect(viaOf({})).toBe('ui');
  });
  it('is agent for expectedFingerprint or machineWrite', () => {
    expect(viaOf({ expectedFingerprint: 'x' })).toBe('agent');
    expect(viaOf({ machineWrite: true })).toBe('agent');
  });
  it('an explicit via wins', () => {
    expect(viaOf({ expectedFingerprint: 'x', via: 'ui' })).toBe('ui');
    expect(viaOf({ via: 'agent' })).toBe('agent');
  });
});
