// Playwright endpoint for the app's HTML-design renderer. Runs only inside the
// renderer container: Chromium never runs on the app host.
//
// Every WebSocket connection to ws://<host>:3100/ gets a fresh Chromium,
// launched here with the flags in flags.mjs. The connection is proxied to that
// browser's own launchServer endpoint, so whatever the client sends (headers,
// query string), launch options stay server-only. One connection at a time;
// a second concurrent one is closed with 1013. A connection is cut after the
// session limit (60s by default), and its browser is closed with it. A
// handshake carrying an Origin header (a browser) is refused with 403.
//
// The endpoint is UNAUTHENTICATED and network-capable: a connected client can
// use Playwright's APIRequestContext, which runs in this Node process and
// ignores Chromium's no-network flags. Never expose the port beyond loopback
// or an internal network; see README.md.
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { WebSocket, WebSocketServer } from 'ws';
import { CHROMIUM_FLAGS } from './flags.mjs';

export const DEFAULT_PORT = 3100;
export const DEFAULT_SESSION_TIMEOUT_MS = 60_000;
const BUSY_CODE = 1013;
const SESSION_LIMIT_CODE = 1008;
const ERROR_CODE = 1011;
// Matches the Playwright client's own limit; full-page screenshots are large.
const MAX_PAYLOAD = 256 * 1024 * 1024;
const BROWSER_CLOSE_GRACE_MS = 5_000;
const CLIENT_CLOSE_GRACE_MS = 2_000;
const BUSY_GRACE_MS = 1_000;

// Not passed on to the browser endpoint: each leg of the proxy has its own
// handshake, and anything that could select or configure the browser is
// server-only. Everything else (notably user-agent, which Playwright's server
// checks the client version against) is forwarded.
const DROPPED_HEADERS = new Set([
  'host',
  'connection',
  'upgrade',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'content-length',
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
  'sec-websocket-protocol',
  'x-playwright-launch-options',
  'launch-options',
  'x-playwright-proxy',
  'x-playwright-browser',
]);

export function forwardedHeaders(incoming) {
  const headers = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || DROPPED_HEADERS.has(name.toLowerCase())) continue;
    headers[name] = value;
  }
  return headers;
}

export function launchChromium() {
  return chromium.launchServer({
    headless: true,
    args: [...CHROMIUM_FLAGS],
    chromiumSandbox: false,
    host: '127.0.0.1',
    port: 0,
  });
}

function log(event, fields = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
}

function rejectUpgrade(socket, status, text) {
  if (socket.destroyed) return;
  socket.end(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\n` +
      'Content-Type: text/plain; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(text)}\r\n` +
      'Connection: close\r\n\r\n' +
      text,
  );
  socket.destroy();
}

function closeCodeFrom(code) {
  // Codes a peer may send in a close frame; anything else becomes 1011.
  return (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code <= 4999)
    ? code
    : ERROR_CODE;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms).unref());

// Resolves once the browser process is gone: graceful close first, then kill.
async function stopBrowser(browserServer, exited) {
  browserServer.close().catch(() => {});
  if (await Promise.race([exited.then(() => true), delay(BROWSER_CLOSE_GRACE_MS)])) return;
  browserServer.kill().catch(() => {});
  await Promise.race([exited, delay(BROWSER_CLOSE_GRACE_MS)]);
}

export function createRendererServer({
  launch = launchChromium,
  sessionTimeoutMs = DEFAULT_SESSION_TIMEOUT_MS,
} = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false });
  // The one session allowed at a time; null when no browser is alive.
  let current = null;

  const server = http.createServer((_req, res) => {
    res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('WebSocket only\n');
  });

  // A throw here must never become an unhandled rejection: that would exit
  // the process and take the renderer down for everyone.
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    onUpgrade(req, socket, head).catch((err) => {
      log('upgrade-error', { error: String(err?.message ?? err) });
      rejectUpgrade(socket, 500, 'Internal error\n');
    });
  });

  async function onUpgrade(req, socket, head) {
    const target = req.url ?? '';
    if (!URL.canParse(target, 'http://renderer')) return rejectUpgrade(socket, 400, 'Bad request\n');
    if (new URL(target, 'http://renderer').pathname !== '/') return rejectUpgrade(socket, 404, 'Not found\n');
    // Browsers always send Origin on a WebSocket handshake; the app's
    // Playwright client never does. Refusing it keeps a web page (DNS
    // rebinding, a page on the same network) from driving this endpoint,
    // whatever Playwright's own server would accept.
    if (req.headers.origin !== undefined) {
      log('origin-refused');
      return rejectUpgrade(socket, 403, 'Forbidden\n');
    }

    // A Playwright client's browser.close() can resolve before its close
    // reaches us, so the next render's connect may arrive first: give the
    // current session a moment to start ending before calling it busy. A
    // session that is ending only waits for its browser to exit; wait for it.
    let graceUsed = false;
    while (current) {
      if (current.ending) {
        await current.done;
      } else if (!graceUsed) {
        graceUsed = true;
        await Promise.race([current.endStarted, delay(BUSY_GRACE_MS)]);
      } else {
        log('busy');
        wss.handleUpgrade(req, socket, head, (ws) => ws.close(BUSY_CODE, 'renderer busy'));
        return;
      }
    }
    if (socket.destroyed) return;
    current = startSession(req, socket, head);
    current.done.then(() => (current = null));
  }

  function startSession(req, socket, head) {
    const startedAt = Date.now();
    let release;
    let endStarted;
    const session = {
      ending: false,
      endStarted: new Promise((r) => (endStarted = r)),
      done: new Promise((r) => (release = r)),
      end,
    };
    let client = null;
    let upstream = null;
    let browserServer = null;
    let exited = null;

    const deadline = setTimeout(() => end('session limit', SESSION_LIMIT_CODE), sessionTimeoutMs);
    // Until the handshake completes, the raw socket is the client. It must
    // flow to notice the client hanging up (a FIN only shows as 'end' once
    // read); a client sends nothing before the 101 anyway. 'close' stays
    // attached: ws destroys a socket it cannot upgrade without a callback.
    const onEarlyEnd = () => end('client left before handshake');
    socket.on('end', onEarlyEnd);
    socket.on('close', () => end(client ? 'client closed' : 'client left before handshake'));
    socket.resume();

    function end(reason, code = 1000) {
      if (session.ending) return;
      session.ending = true;
      endStarted();
      clearTimeout(deadline);
      log('session-end', { reason, durationMs: Date.now() - startedAt });
      if (client) {
        if (client.readyState === WebSocket.OPEN) client.close(code, reason);
        setTimeout(() => client.terminate(), CLIENT_CLOSE_GRACE_MS).unref();
      } else {
        socket.destroy();
      }
      upstream?.terminate();
      // If the launch is still pending, it is stopped when it resolves.
      if (browserServer) stopBrowser(browserServer, exited).then(release);
    }

    log('session-start');
    Promise.resolve()
      .then(() => launch())
      .then(
        (launched) => {
          browserServer = launched;
          exited = new Promise((r) => launched.once('close', r));
          exited.then(() => end('browser exited', ERROR_CODE));
          if (session.ending) return stopBrowser(launched, exited).then(release);
          connectUpstream();
        },
        (err) => {
          log('launch-failed', { error: String(err?.message ?? err).split('\n')[0] });
          rejectUpgrade(socket, 503, 'Browser launch failed\n');
          end('launch failed');
          release();
        },
      )
      // Anything thrown while wiring the session up ends just this session.
      .catch((err) => {
        log('session-error', { error: String(err?.message ?? err) });
        if (!client) rejectUpgrade(socket, 500, 'Internal error\n');
        end('session error', ERROR_CODE);
        if (!browserServer) release();
      });

    function connectUpstream() {
      upstream = new WebSocket(browserServer.wsEndpoint(), {
        headers: forwardedHeaders(req.headers),
        perMessageDeflate: false,
        maxPayload: MAX_PAYLOAD,
      });
      upstream.on('error', (err) => {
        log('browser-endpoint-error', { error: err.message });
        if (!client) rejectUpgrade(socket, 502, 'Browser endpoint unavailable\n');
        end('browser endpoint error', ERROR_CODE);
      });
      // Playwright's server refuses mismatched client versions with an HTTP
      // error (428); hand it to the client so it sees the real reason.
      upstream.on('unexpected-response', (_req, res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          rejectUpgrade(socket, res.statusCode ?? 502, body);
          end(`browser endpoint refused: ${res.statusCode}`);
        });
      });
      upstream.on('open', () => {
        if (session.ending) return;
        socket.off('end', onEarlyEnd);
        // No pause() here: ws attaches its 'data' listener synchronously, and
        // an explicitly paused socket would never flow again.
        wss.handleUpgrade(req, socket, head, (ws) => {
          client = ws;
          if (session.ending) return ws.close(1000, 'session ended');
          bridge(ws, upstream);
        });
      });
    }

    function bridge(ws, up) {
      ws.on('message', (data, isBinary) => {
        if (up.readyState === WebSocket.OPEN) up.send(data, { binary: isBinary });
      });
      up.on('message', (data, isBinary) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(data, { binary: isBinary });
      });
      ws.on('close', () => end('client closed'));
      ws.on('error', () => end('client error', ERROR_CODE));
      up.on('close', (code) => end('browser endpoint closed', closeCodeFrom(code)));
    }

    return session;
  }

  return {
    server,
    listen(port = DEFAULT_PORT, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve(server.address());
        });
      });
    },
    /** Something threw outside every handler. In practice that is Playwright's
     * in-process server choking on what a page sent it (it JSON.parses binding
     * payloads outside any try). With one session at a time it can only belong
     * to the session in progress: that one ends, the server keeps serving. */
    failCurrentSession(err) {
      log('internal-error', { error: String(err?.message ?? err).split('\n')[0].slice(0, 500) });
      current?.end('internal error', ERROR_CODE);
    },
    async close() {
      const pending = current?.done;
      current?.end('server shutting down');
      server.close();
      for (const ws of wss.clients) ws.terminate();
      server.closeAllConnections?.();
      if (pending) await pending;
    },
  };
}

/** Keeps the process alive through an uncaught error or rejection, failing only
 * the current session (see failCurrentSession). `proc` is injectable for tests. */
export function installProcessGuards(renderer, proc = process) {
  proc.on('uncaughtException', (err) => renderer.failCurrentSession(err));
  proc.on('unhandledRejection', (err) => renderer.failCurrentSession(err));
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const renderer = createRendererServer({
    sessionTimeoutMs: positiveInt(process.env.RENDERER_SESSION_TIMEOUT_MS, DEFAULT_SESSION_TIMEOUT_MS),
  });
  installProcessGuards(renderer);
  const { port } = await renderer.listen(positiveInt(process.env.PORT, DEFAULT_PORT), '0.0.0.0');
  log('listening', { port });
  const shutdown = () => renderer.close().then(() => process.exit(0));
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
