// Core behaviour of the renderer's WebSocket proxy, with a fake browser server
// in place of Chromium. The real-Chromium check is the recipe in README.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import net from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { createRendererServer, installProcessGuards } from './server.mjs';

// Stands in for chromium.launchServer(): a WS server that echoes messages and
// records the upgrade requests it receives.
function fakeLauncher() {
  const launched = [];
  const launch = async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(wss, 'listening');
    const bs = new EventEmitter();
    bs.requests = [];
    bs.closeCalls = 0;
    bs.exited = false;
    wss.on('connection', (ws, req) => {
      bs.requests.push(req);
      ws.on('message', (data, isBinary) => ws.send(isBinary ? data : `echo:${data}`, { binary: isBinary }));
    });
    bs.wsEndpoint = () => `ws://127.0.0.1:${wss.address().port}/fake-guid`;
    bs.close = async () => {
      bs.closeCalls++;
      if (bs.exited) return;
      bs.exited = true;
      for (const c of wss.clients) c.terminate();
      await new Promise((r) => wss.close(r));
      bs.emit('close');
    };
    bs.kill = bs.close;
    launched.push(bs);
    return bs;
  };
  return { launch, launched };
}

async function startServer(opts) {
  const renderer = createRendererServer(opts);
  const { port } = await renderer.listen(0, '127.0.0.1');
  return { renderer, url: `ws://127.0.0.1:${port}/` };
}

function connect(url, headers = {}) {
  return new WebSocket(url, { headers });
}

function nextMessage(ws) {
  return once(ws, 'message').then(([data]) => String(data));
}

function closed(ws) {
  return once(ws, 'close').then(([code, reason]) => ({ code, reason: String(reason) }));
}

const waitFor = async (cond, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
};

test('bridges messages both ways and forwards client headers, minus launch options', async (t) => {
  const { launch, launched } = fakeLauncher();
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  const ws = connect(`${url}?launch-options=%7B%22headless%22%3Afalse%7D&browser=firefox`, {
    'User-Agent': 'Playwright/1.62.1 (test)',
    'x-custom': 'kept',
    'x-playwright-launch-options': '{"headless":false,"args":["--remote-debugging-port=9222"]}',
    'launch-options': '{"headless":false}',
    'x-playwright-proxy': '*',
    'x-playwright-browser': 'firefox',
  });
  await once(ws, 'open');
  ws.send('hello');
  assert.equal(await nextMessage(ws), 'echo:hello');

  assert.equal(launched.length, 1);
  const req = launched[0].requests[0];
  assert.equal(req.url, '/fake-guid', 'client query string is not passed on');
  assert.equal(req.headers['user-agent'], 'Playwright/1.62.1 (test)');
  assert.equal(req.headers['x-custom'], 'kept');
  for (const h of ['x-playwright-launch-options', 'launch-options', 'x-playwright-proxy', 'x-playwright-browser']) {
    assert.equal(req.headers[h], undefined, `${h} must be dropped`);
  }
  ws.close();
  await closed(ws);
});

test('a second concurrent connection is closed with 1013', async (t) => {
  const { launch, launched } = fakeLauncher();
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  const first = connect(url);
  await once(first, 'open');
  const second = connect(url);
  const { code } = await closed(second);
  assert.equal(code, 1013);
  assert.equal(launched.length, 1, 'no browser is launched for the rejected connection');

  first.send('still here');
  assert.equal(await nextMessage(first), 'echo:still here');
  first.close();
  await closed(first);
});

test('closing the client closes its browser and frees the slot', async (t) => {
  const { launch, launched } = fakeLauncher();
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  const first = connect(url);
  await once(first, 'open');
  first.close();
  await closed(first);
  await waitFor(() => launched[0].exited);

  // Connecting right after the close must not be refused as busy.
  const next = connect(url);
  await once(next, 'open');
  assert.equal(launched.length, 2, 'every connection gets a fresh browser');
  next.close();
  await closed(next);
});

test('a connection that races the previous client closing is not refused', async (t) => {
  // A Playwright client's browser.close() can resolve before the server has
  // seen the close, so the next render's connect may arrive first.
  const { launch, launched } = fakeLauncher();
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  const first = connect(url);
  await once(first, 'open');
  const next = connect(url);
  let nextClosed = null;
  next.on('close', (code) => (nextClosed = code));
  setTimeout(() => first.close(), 100);
  await once(next, 'open');
  assert.equal(nextClosed, null);
  assert.equal(launched.length, 2);
  assert.ok(launched[0].exited, 'the first browser is gone before the next launches');
  next.close();
  await closed(next);
});

test('the browser exiting closes the client connection', async (t) => {
  const { launch, launched } = fakeLauncher();
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  const ws = connect(url);
  await once(ws, 'open');
  const done = closed(ws);
  await launched[0].close();
  await done;
});

test('a connection is force-closed at the session limit, and its browser closed', async (t) => {
  const { launch, launched } = fakeLauncher();
  const { renderer, url } = await startServer({ launch, sessionTimeoutMs: 200 });
  t.after(() => renderer.close());

  const ws = connect(url);
  await once(ws, 'open');
  const started = Date.now();
  const { code } = await closed(ws);
  assert.ok(Date.now() - started >= 150, 'not closed before the limit');
  assert.equal(code, 1008);
  await waitFor(() => launched[0].exited);
});

test('a browser that finishes launching after the client left is closed', async (t) => {
  const fake = fakeLauncher();
  let release;
  const gate = new Promise((r) => (release = r));
  const launch = async () => {
    await gate;
    return fake.launch();
  };
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  const ws = connect(url);
  ws.on('error', () => {});
  await new Promise((r) => setTimeout(r, 50));
  ws.terminate();
  await new Promise((r) => setTimeout(r, 50));
  release();
  await waitFor(() => fake.launched.length === 1 && fake.launched[0].exited);
});

test('a launch failure rejects the upgrade and frees the slot', async (t) => {
  const fake = fakeLauncher();
  let fail = true;
  const launch = async () => {
    if (fail) throw new Error('boom');
    return fake.launch();
  };
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  const ws = connect(url);
  const [, res] = await once(ws, 'unexpected-response');
  assert.equal(res.statusCode, 503);
  ws.on('error', () => {});
  ws.terminate();

  fail = false;
  const next = connect(url);
  await once(next, 'open');
  next.close();
  await closed(next);
});

test('a malformed request-target is refused and the server keeps serving', async (t) => {
  const { launch, launched } = fakeLauncher();
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  const { port } = new URL(url);
  const raw = net.connect(Number(port), '127.0.0.1');
  await once(raw, 'connect');
  raw.write(
    'GET http://[ HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
  );
  let response = '';
  raw.on('data', (d) => (response += d));
  await once(raw, 'close');
  assert.match(response, /^HTTP\/1\.1 400 /);
  assert.equal(launched.length, 0);

  const ws = connect(url);
  await once(ws, 'open');
  ws.close();
  await closed(ws);
});

test('an error while wiring a session up ends only that session', async (t) => {
  const fake = fakeLauncher();
  let broken = true;
  const launch = async () => {
    const bs = await fake.launch();
    if (broken) bs.wsEndpoint = () => {
      throw new Error('boom');
    };
    return bs;
  };
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  const ws = connect(url);
  const [, res] = await once(ws, 'unexpected-response');
  assert.equal(res.statusCode, 500);
  ws.on('error', () => {});
  ws.terminate();
  await waitFor(() => fake.launched[0].exited);

  broken = false;
  const next = connect(url);
  await once(next, 'open');
  next.close();
  await closed(next);
});

test('only the root path is served', async (t) => {
  const { launch, launched } = fakeLauncher();
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  const ws = connect(`${url}other`);
  const [, res] = await once(ws, 'unexpected-response');
  assert.equal(res.statusCode, 404);
  ws.on('error', () => {});
  ws.terminate();
  assert.equal(launched.length, 0);
});

// A browser always sends Origin on a WebSocket handshake; the app's Playwright
// client never does. A web page must not be able to drive the renderer.
test('a handshake carrying an Origin header is refused with 403 and launches nothing', async (t) => {
  const { launch, launched } = fakeLauncher();
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());

  for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1:3000']) {
    const ws = new WebSocket(url, { origin });
    ws.on('error', () => {});
    const status = await new Promise((resolve) => {
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode));
      ws.once('open', () => resolve('opened'));
    });
    ws.terminate();
    assert.equal(status, 403, `Origin ${origin}`);
  }
  assert.equal(launched.length, 0);

  // A client without Origin is still served.
  const ok = connect(url);
  await once(ok, 'open');
  ok.close();
  await closed(ok);
});

// Playwright's server runs in this process and JSON.parses a page's binding
// payloads outside any try: a page could otherwise exit the whole renderer.
test('an uncaught error or rejection ends only the current session; the server keeps serving', async (t) => {
  const { launch, launched } = fakeLauncher();
  const { renderer, url } = await startServer({ launch });
  t.after(() => renderer.close());
  const proc = new EventEmitter();
  installProcessGuards(renderer, proc);

  for (const [event, error] of [
    ['unhandledRejection', new SyntaxError('Unexpected token \'x\', "x" is not valid JSON')],
    ['uncaughtException', new Error('boom')],
  ]) {
    const ws = connect(url);
    await once(ws, 'open');
    const ended = closed(ws);
    proc.emit(event, error);
    assert.equal((await ended).code, 1011, `${event} ends the session as an internal error`);
    await waitFor(() => launched.at(-1).exited);
  }

  // No session: nothing to end, nothing thrown.
  proc.emit('unhandledRejection', new Error('stray'));

  const next = connect(url);
  await once(next, 'open');
  next.send('still serving');
  assert.equal(await nextMessage(next), 'echo:still serving');
  assert.equal(launched.length, 3);
  next.close();
  await closed(next);
});
