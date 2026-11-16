import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createFrontProxy } from '../lib/front-proxy.mjs';

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const stubSockets = new Set();
const closeServer = (s) => new Promise((r) => { for (const k of stubSockets) k.destroy(); s.closeAllConnections?.(); s.close(() => r()); });

// Raw request so Host can be anything and redirects are not followed.
function raw(port, { method = 'GET', path = '/', host, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function setup(opts = {}) {
  const seen = { next: [], realtime: [] };
  const next = http.createServer((req, res) => {
    seen.next.push({ url: req.url, host: req.headers.host });
    if (req.url === '/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: one\n\n');
      setTimeout(() => res.end('data: two\n\n'), 50);
      return;
    }
    res.end('next:' + req.url);
  });
  const realtime = http.createServer();
  realtime.on('upgrade', (req, socket) => {
    stubSockets.add(socket);
    seen.realtime.push({ url: req.url, host: req.headers.host, origin: req.headers.origin });
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello');
    socket.on('data', (d) => socket.write('echo:' + d));
  });
  const nextPort = await listen(next);
  const realtimePort = await listen(realtime);
  let activity = 0;
  const proxy = await createFrontProxy({ port: 0, nextPort, realtimePort, version: '9.9.9', onActivity: () => { activity++; }, ...opts });
  return {
    proxy, seen, activity: () => activity,
    async stop() { await proxy.close(); await closeServer(next); await closeServer(realtime); },
  };
}

test('routes http to next and preserves the client Host', async () => {
  const t = await setup();
  try {
    const host = `127.0.0.1:${t.proxy.port}`;
    const res = await raw(t.proxy.port, { path: '/vi/x?a=1', host });
    assert.equal(res.status, 200);
    assert.equal(res.body, 'next:/vi/x?a=1');
    assert.equal(t.seen.next[0].host, host);
  } finally { await t.stop(); }
});

test('does not buffer streaming responses', async () => {
  const t = await setup();
  try {
    const host = `127.0.0.1:${t.proxy.port}`;
    const first = await new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port: t.proxy.port, path: '/stream', headers: { host } }, (res) => {
        res.once('data', (c) => { resolve({ chunk: c.toString(), type: res.headers['content-type'] }); res.destroy(); });
      });
      req.on('error', () => {});
      setTimeout(() => reject(new Error('first chunk was buffered')), 2000);
    });
    assert.equal(first.chunk, 'data: one\n\n');
    assert.equal(first.type, 'text/event-stream');
  } finally { await t.stop(); }
});

test('/realtime upgrades go to realtime with Host and Origin intact, and are counted', async () => {
  const t = await setup();
  try {
    const host = `127.0.0.1:${t.proxy.port}`;
    const sock = net.connect(t.proxy.port, '127.0.0.1');
    let data = '';
    sock.on('data', (d) => { data += d; });
    sock.write(`GET /realtime HTTP/1.1\r\nHost: ${host}\r\nOrigin: http://${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
    await new Promise((r) => { const i = setInterval(() => { if (data.includes('hello')) { clearInterval(i); r(); } }, 10); });
    assert.match(data, /^HTTP\/1\.1 101/);
    assert.deepEqual(t.seen.realtime[0], { url: '/realtime', host, origin: `http://${host}` });
    assert.equal(t.proxy.activeSockets(), 1);
    sock.write('ping');
    await new Promise((r) => { const i = setInterval(() => { if (data.includes('echo:ping')) { clearInterval(i); r(); } }, 10); });
    sock.destroy();
    await new Promise((r) => { const i = setInterval(() => { if (t.proxy.activeSockets() === 0) { clearInterval(i); r(); } }, 10); });
    assert.equal(t.seen.next.length, 0);
  } finally { await t.stop(); }
});

test('upgrade on a foreign Host or a non-/realtime path is refused', async () => {
  const t = await setup();
  try {
    for (const [path, host] of [['/realtime', 'attacker.example'], ['/other', `127.0.0.1:${t.proxy.port}`]]) {
      const sock = net.connect(t.proxy.port, '127.0.0.1');
      let data = '';
      sock.on('data', (d) => { data += d; });
      sock.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
      await new Promise((r) => sock.on('close', r));
      assert.doesNotMatch(data, /^HTTP\/1\.1 101/);
    }
    assert.equal(t.seen.realtime.length, 0);
  } finally { await t.stop(); }
});

test('localhost redirects to 127.0.0.1 with the same path', async () => {
  const t = await setup();
  try {
    const res = await raw(t.proxy.port, { path: '/vi?x=1', host: `localhost:${t.proxy.port}` });
    assert.equal(res.status, 307);
    assert.equal(res.headers.location, `http://127.0.0.1:${t.proxy.port}/vi?x=1`);
    assert.equal(t.seen.next.length, 0);
  } finally { await t.stop(); }
});

test('foreign Host (DNS rebinding) gets 403', async () => {
  const t = await setup();
  try {
    for (const host of [`attacker.example:${t.proxy.port}`, `127.0.0.1:${t.proxy.port + 1}`, '127.0.0.1']) {
      const res = await raw(t.proxy.port, { host });
      assert.equal(res.status, 403, host);
    }
    assert.equal(t.seen.next.length, 0);
  } finally { await t.stop(); }
});

test('health reports version and is not activity', async () => {
  const t = await setup();
  try {
    const host = `127.0.0.1:${t.proxy.port}`;
    const res = await raw(t.proxy.port, { path: '/__canonspec/health', host });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { version: '9.9.9' });
    assert.equal(t.activity(), 0);
    assert.equal(t.seen.next.length, 0);
    await raw(t.proxy.port, { path: '/', host });
    assert.equal(t.activity() > 0, true);
  } finally { await t.stop(); }
});

test('502 when next is down', async () => {
  const t = await setup({ nextPort: 1 });
  try {
    const res = await raw(t.proxy.port, { host: `127.0.0.1:${t.proxy.port}` });
    assert.equal(res.status, 502);
  } finally { await t.stop(); }
});

test('a client resetting a refused upgrade does not crash the proxy', async () => {
  const t = await setup();
  try {
    let uncaught = null;
    const onUncaught = (e) => { uncaught = e; };
    process.on('uncaughtException', onUncaught);
    try {
      for (const host of ['evil.example', `127.0.0.1:${t.proxy.port}`]) {
        for (const path of ['/realtime', '/other']) {
          const sock = net.connect(t.proxy.port, '127.0.0.1');
          await new Promise((r) => sock.on('connect', r));
          sock.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
          sock.resetAndDestroy();
        }
      }
      await new Promise((r) => setTimeout(r, 100));
    } finally { process.off('uncaughtException', onUncaught); }
    assert.equal(uncaught, null);
    const res = await raw(t.proxy.port, { host: `127.0.0.1:${t.proxy.port}` });
    assert.equal(res.status, 200);
  } finally { await t.stop(); }
});

// Team mode: Caddy or nginx in front forwards the public Host.
function upgrade(port, host) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1');
    let data = '';
    const done = () => { sock.destroy(); resolve(data); };
    sock.on('data', (d) => { data += d; if (data.includes('hello')) done(); });
    sock.on('close', done);
    sock.write(`GET /realtime HTTP/1.1\r\nHost: ${host}\r\nOrigin: https://${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
  });
}

test('publicHost: the domain is proxied, in any case', async () => {
  const t = await setup({ publicHost: 'spec.example.com' });
  try {
    for (const host of ['spec.example.com', 'SPEC.example.com']) {
      const res = await raw(t.proxy.port, { path: '/vi', host });
      assert.equal(res.status, 200, host);
      assert.equal(res.body, 'next:/vi');
    }
    assert.deepEqual(t.seen.next.map((r) => r.host), ['spec.example.com', 'SPEC.example.com']);
  } finally { await t.stop(); }
});

test('publicHost: other hosts get 403 and localhost is not redirected', async () => {
  const t = await setup({ publicHost: 'spec.example.com' });
  try {
    for (const host of ['evil.example.com', `localhost:${t.proxy.port}`, 'spec.example.com:443', `spec.example.com:${t.proxy.port}`, 'example.com']) {
      const res = await raw(t.proxy.port, { host });
      assert.equal(res.status, 403, host);
      assert.equal(res.headers.location, undefined, host);
    }
    assert.equal(t.seen.next.length, 0);
  } finally { await t.stop(); }
});

test('publicHost: /realtime upgrades with the domain are proxied, other hosts refused', async () => {
  const t = await setup({ publicHost: 'spec.example.com' });
  try {
    const ok = await upgrade(t.proxy.port, 'spec.example.com');
    assert.match(ok, /^HTTP\/1\.1 101/);
    assert.equal(t.seen.realtime[0].host, 'spec.example.com');
    const refused = await upgrade(t.proxy.port, 'evil.example.com');
    assert.match(refused, /^HTTP\/1\.1 403/);
    assert.equal(t.seen.realtime.length, 1);
  } finally { await t.stop(); }
});

test('publicHost: health with the canonical host is 200', async () => {
  const t = await setup({ publicHost: 'spec.example.com' });
  try {
    const res = await raw(t.proxy.port, { path: '/__canonspec/health', host: `127.0.0.1:${t.proxy.port}` });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { version: '9.9.9' });
  } finally { await t.stop(); }
});

function post(port, headers = {}) {
  return raw(port, { method: 'POST', path: '/__canonspec/stop', host: `127.0.0.1:${port}`, headers });
}

test('the stop request needs the key and calls onStop', async () => {
  let stops = 0;
  const t = await setup({ stopKey: 'k'.repeat(16), onStop: () => { stops++; } });
  try {
    assert.equal((await post(t.proxy.port)).status, 403);
    assert.equal((await post(t.proxy.port, { 'x-canonspec-stop': 'wrong' })).status, 403);
    assert.equal((await post(t.proxy.port, { 'x-canonspec-stop': 'x'.repeat(16) })).status, 403);
    assert.equal(stops, 0);
    const ok = await post(t.proxy.port, { 'x-canonspec-stop': 'k'.repeat(16) });
    assert.equal(ok.status, 202);
    assert.deepEqual(JSON.parse(ok.body), { stopping: true });
    assert.equal(stops, 1);
    assert.equal(t.activity(), 0);
    assert.equal(t.seen.next.length, 0);
    // The Host check still runs first.
    const bad = await raw(t.proxy.port, { method: 'POST', path: '/__canonspec/stop', host: 'evil.test', headers: { 'x-canonspec-stop': 'k'.repeat(16) } });
    assert.equal(bad.status, 403);
    assert.equal(stops, 1);
  } finally { await t.stop(); }
});

test('team proxy has no stop route', async () => {
  const t = await setup({ stopKey: null });
  try {
    const res = await post(t.proxy.port, { 'x-canonspec-stop': 'anything' });
    assert.equal(res.status, 200);
    assert.equal(res.body, 'next:/__canonspec/stop');
    assert.equal(t.seen.next.length, 1);
  } finally { await t.stop(); }
});
