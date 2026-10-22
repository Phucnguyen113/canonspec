import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { prisma } from '@/lib/prisma';
import { sessionCookieName } from '@/lib/auth-cookie';
import type { PresenceMember, ServerMessage } from '@/lib/realtime/protocol';
import { createRealtimeServer, type RealtimeServer } from '../../../realtime/app';
import { resetUnitTestDb } from '../support/reset-db';
import { createTestProject, createTestScreen, createTestUser } from '../support/fixtures';

const NEXTAUTH_URL = 'http://localhost:3000/screen-spec/api/auth';
const ORIGIN = 'http://localhost:3000';
const BASE_PATH = '/screen-spec';
const COOKIE = sessionCookieName(NEXTAUTH_URL, BASE_PATH);

type Client = {
  ws: WebSocket;
  messages: ServerMessage[];
  waitFor<T extends ServerMessage>(pred: (m: ServerMessage) => m is T, timeoutMs?: number): Promise<T>;
  waitFor(pred: (m: ServerMessage) => boolean, timeoutMs?: number): Promise<ServerMessage>;
  closed: Promise<number>;
  send(msg: unknown): void;
};

let server: RealtimeServer;
let clock: number;
const clients: WebSocket[] = [];

function url(path = '/realtime'): string {
  return `ws://127.0.0.1:${server.port}${BASE_PATH}${path}`;
}

async function sessionFor(userId: string, expires = new Date(Date.now() + 3_600_000)): Promise<string> {
  const sessionToken = randomUUID();
  await prisma.session.create({ data: { sessionToken, userId, expires } });
  return sessionToken;
}

/** Resolves with the upgrade response status when the server refuses the upgrade. */
function refusedStatus(headers: Record<string, string>, path?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url(path), { headers });
    clients.push(ws);
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('open', () => reject(new Error('upgrade unexpectedly accepted')));
    ws.on('error', () => {});
  });
}

function connect(token: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url(), { headers: { Cookie: `other=1; ${COOKIE}=${token}`, Origin: ORIGIN } });
    clients.push(ws);
    const messages: ServerMessage[] = [];
    const waiters: { pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as ServerMessage;
      messages.push(msg);
      for (const w of [...waiters]) {
        if (w.pred(msg)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(msg);
        }
      }
    });
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
    ws.on('error', () => {});
    ws.on('unexpected-response', (_req, res) => reject(new Error(`refused ${res.statusCode}`)));
    ws.on('open', () =>
      resolve({
        ws,
        messages,
        closed,
        send: (msg) => ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)),
        waitFor: (pred: (m: ServerMessage) => boolean, timeoutMs = 2000) =>
          new Promise<ServerMessage>((res, rej) => {
            const hit = messages.find(pred);
            if (hit) return res(hit);
            const timer = setTimeout(() => rej(new Error('timed out waiting for message')), timeoutMs);
            waiters.push({ pred, resolve: (m) => (clearTimeout(timer), res(m)) });
          }),
      }),
    );
  });
}

function screenPresence(room: string, pred: (members: PresenceMember[]) => boolean) {
  return (m: ServerMessage) => m.t === 'presence' && m.room === room && 'members' in m && pred(m.members);
}

const board = (selectedNodeId: string | null) => ({ tab: 'board' as const, selectedNodeId, editingNodeId: null });

beforeEach(async () => {
  await resetUnitTestDb();
  clock = Date.now();
  server = await createRealtimeServer({ port: 0, db: prisma, nextAuthUrl: NEXTAUTH_URL, basePath: BASE_PATH, now: () => clock });
});

afterEach(async () => {
  for (const ws of clients.splice(0)) ws.terminate();
  await server.close();
});

describe('realtime server: upgrade', () => {
  it('serves healthz under the base path', async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}${BASE_PATH}/realtime/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, listening: false });
  });

  it('refuses an upgrade on any other path with 404', async () => {
    const user = await createTestUser();
    const token = await sessionFor(user.id);
    expect(await refusedStatus({ Cookie: `${COOKIE}=${token}`, Origin: ORIGIN }, '/elsewhere')).toBe(404);
  });

  it('refuses without a session cookie (401)', async () => {
    expect(await refusedStatus({ Origin: ORIGIN })).toBe(401);
  });

  it('refuses an expired session (401)', async () => {
    const user = await createTestUser();
    const token = await sessionFor(user.id, new Date(Date.now() - 1000));
    expect(await refusedStatus({ Cookie: `${COOKIE}=${token}`, Origin: ORIGIN })).toBe(401);
  });

  it('refuses a deactivated user (401)', async () => {
    const user = await createTestUser();
    await prisma.user.update({ where: { id: user.id }, data: { deactivatedAt: new Date() } });
    const token = await sessionFor(user.id);
    expect(await refusedStatus({ Cookie: `${COOKIE}=${token}`, Origin: ORIGIN })).toBe(401);
  });

  it('refuses a foreign or missing Origin (403)', async () => {
    const user = await createTestUser();
    const token = await sessionFor(user.id);
    expect(await refusedStatus({ Cookie: `${COOKIE}=${token}`, Origin: 'http://evil.example' })).toBe(403);
    expect(await refusedStatus({ Cookie: `${COOKIE}=${token}` })).toBe(403);
  });
});

/** Writes a raw HTTP request and resolves with whatever came back once the server closes it. */
function rawRequest(lines: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(server.port, '127.0.0.1', () => socket.write(`${lines.join('\r\n')}\r\n\r\n`));
    let reply = '';
    socket.on('data', (d) => (reply += String(d)));
    socket.on('close', () => resolve(reply));
    socket.on('error', reject);
    socket.setTimeout(2000, () => socket.destroy());
  });
}

describe('realtime server: malformed requests', () => {
  it('survives an unparseable request target on the plain and the upgrade path', async () => {
    const plain = await rawRequest(['GET http://[ HTTP/1.1', 'Host: localhost', 'Connection: close']);
    expect(plain).toMatch(/^HTTP\/1\.1 404/);
    const upgrade = await rawRequest([
      'GET http://[ HTTP/1.1',
      'Host: localhost',
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      `Origin: ${ORIGIN}`,
    ]);
    expect(upgrade).toMatch(/^HTTP\/1\.1 404/);

    const res = await fetch(`http://127.0.0.1:${server.port}${BASE_PATH}/realtime/healthz`);
    expect(res.status).toBe(200);
  });
});

describe('realtime server: shutdown', () => {
  it('closes open sockets with 1001', async () => {
    const user = await createTestUser();
    const c = await connect(await sessionFor(user.id));
    await server.close();
    expect(await c.closed).toBe(1001);
  });
});

describe('realtime server: rooms and presence', () => {
  it('answers forbidden for a screen or project the user cannot see, or that does not exist', async () => {
    const project = await createTestProject({ grantExisting: false });
    const screen = await createTestScreen(project.id);
    const outsider = await createTestUser({ role: 'member', grantExisting: false });
    const c = await connect(await sessionFor(outsider.id));
    c.send({ t: 'join', room: `screen:${screen.id}` });
    await c.waitFor((m) => m.t === 'error' && m.code === 'forbidden');

    const admin = await createTestUser({ role: 'admin' });
    const a = await connect(await sessionFor(admin.id));
    a.send({ t: 'join', room: 'project:missing' });
    a.send({ t: 'join', room: 'screen:missing' });
    await new Promise((r) => setTimeout(r, 200));
    expect(a.messages.filter((m) => m.t === 'error' && m.code === 'forbidden')).toHaveLength(2);
  });

  it('shows two clients in the same screen room to each other, with state after presence', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const lan = await createTestUser({ name: 'Lan' });
    const minh = await createTestUser({ name: 'Minh' });
    const room = `screen:${screen.id}`;
    const a = await connect(await sessionFor(lan.id));
    const b = await connect(await sessionFor(minh.id));

    a.send({ t: 'join', room });
    a.send({ t: 'presence', room, state: board('n1') });
    b.send({ t: 'join', room });

    const seenByB = await b.waitFor(
      screenPresence(room, (ms) => ms.length === 2 && ms.some((m) => m.userId === lan.id && m.state?.selectedNodeId === 'n1')),
    );
    const lanMember = (seenByB as { members: PresenceMember[] }).members.find((m) => m.userId === lan.id)!;
    expect(lanMember).toMatchObject({ name: 'Lan', image: null });
    expect(lanMember.color).toMatch(/\S/);
    await a.waitFor(screenPresence(room, (ms) => ms.some((m) => m.userId === minh.id)));
  });

  it('coalesces bursts of presence (at most 4 per second per room) and never drops the final state', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const lan = await createTestUser({ name: 'Lan' });
    const minh = await createTestUser({ name: 'Minh' });
    const room = `screen:${screen.id}`;
    const a = await connect(await sessionFor(lan.id));
    const b = await connect(await sessionFor(minh.id));
    b.send({ t: 'join', room });
    await b.waitFor(screenPresence(room, (ms) => ms.length === 1));
    a.send({ t: 'join', room });
    await b.waitFor(screenPresence(room, (ms) => ms.length === 2));

    const before = b.messages.length;
    for (let i = 1; i <= 8; i++) a.send({ t: 'presence', room, state: board(`n${i}`) });
    await b.waitFor(screenPresence(room, (ms) => ms.some((m) => m.state?.selectedNodeId === 'n8')));
    await new Promise((r) => setTimeout(r, 400));
    const burst = b.messages.slice(before).filter((m) => m.t === 'presence');
    expect(burst.length).toBeLessThanOrEqual(2);
    const last = burst.at(-1) as { members: PresenceMember[] };
    expect(last.members.find((m) => m.userId === lan.id)?.state?.selectedNodeId).toBe('n8');
  });

  it('drops a client from the room when it disconnects', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const lan = await createTestUser({ name: 'Lan' });
    const minh = await createTestUser({ name: 'Minh' });
    const room = `screen:${screen.id}`;
    const a = await connect(await sessionFor(lan.id));
    const b = await connect(await sessionFor(minh.id));
    a.send({ t: 'join', room });
    b.send({ t: 'join', room });
    await b.waitFor(screenPresence(room, (ms) => ms.length === 2));

    a.ws.close();
    await b.waitFor(screenPresence(room, (ms) => ms.length === 1 && ms[0].userId === minh.id));
  });

  it('expires a client that stays silent for more than 45 s', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const lan = await createTestUser({ name: 'Lan' });
    const minh = await createTestUser({ name: 'Minh' });
    const room = `screen:${screen.id}`;
    const a = await connect(await sessionFor(lan.id));
    const b = await connect(await sessionFor(minh.id));
    a.send({ t: 'join', room });
    b.send({ t: 'join', room });
    await b.waitFor(screenPresence(room, (ms) => ms.length === 2));

    clock += 46_000;
    // B keeps talking (any message counts as a heartbeat); waiting for its broadcast proves the
    // server processed it before the sweep.
    b.send({ t: 'presence', room, state: board('n2') });
    await b.waitFor(screenPresence(room, (ms) => ms.some((m) => m.state?.selectedNodeId === 'n2')));
    server.sweep();
    await b.waitFor(screenPresence(room, (ms) => ms.length === 1 && ms[0].userId === minh.id));
    expect(await a.closed).toBe(1000);
  });

  it('sends a project room the summary of who is on which screen', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const lan = await createTestUser({ name: 'Lan' });
    const minh = await createTestUser({ name: 'Minh' });
    const a = await connect(await sessionFor(lan.id));
    const b = await connect(await sessionFor(minh.id));
    const projectRoom = `project:${project.id}`;
    a.send({ t: 'join', room: projectRoom });
    await a.waitFor((m) => m.t === 'presence' && m.room === projectRoom);
    b.send({ t: 'join', room: `screen:${screen.id}` });

    const summary = await a.waitFor(
      (m) => m.t === 'presence' && m.room === projectRoom && 'screens' in m && (m.screens[screen.id]?.length ?? 0) === 1,
    );
    expect((summary as { screens: Record<string, PresenceMember[]> }).screens[screen.id][0].userId).toBe(minh.id);

    b.ws.close();
    await a.waitFor((m) => m.t === 'presence' && m.room === projectRoom && 'screens' in m && !(screen.id in m.screens));
  });
});

describe('realtime server: limits', () => {
  it('closes a connection with 1008 after more than 10 messages within one second', async () => {
    const user = await createTestUser();
    const c = await connect(await sessionFor(user.id));
    for (let i = 0; i < 11; i++) c.send({ t: 'ping' });
    expect(await c.closed).toBe(1008);
  });

  it('answers bad_message to an oversize or invalid message without closing', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const user = await createTestUser();
    const c = await connect(await sessionFor(user.id));
    c.send({ t: 'ping', pad: 'x'.repeat(3 * 1024) });
    await c.waitFor((m) => m.t === 'error' && m.code === 'bad_message');
    c.send('not json');
    await new Promise((r) => setTimeout(r, 100));
    expect(c.messages.filter((m) => m.t === 'error' && m.code === 'bad_message')).toHaveLength(2);

    c.send({ t: 'join', room: `screen:${screen.id}` });
    await c.waitFor(screenPresence(`screen:${screen.id}`, (ms) => ms.length === 1));
  });

  it('refuses an 11th concurrent connection for the same user with 1008', async () => {
    const user = await createTestUser();
    const token = await sessionFor(user.id);
    const open = await Promise.all(Array.from({ length: 10 }, () => connect(token)));
    const eleventh = await connect(token);
    expect(await eleventh.closed).toBe(1008);
    expect(open.every((c) => c.ws.readyState === WebSocket.OPEN)).toBe(true);

    open[0].ws.close();
    await open[0].closed;
    await new Promise((r) => setTimeout(r, 100));
    const replacement = await connect(token);
    await new Promise((r) => setTimeout(r, 100));
    expect(replacement.ws.readyState).toBe(WebSocket.OPEN);
  });
});
