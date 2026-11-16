import http from 'node:http';
import net from 'node:net';
import { timingSafeEqual } from 'node:crypto';

const HEALTH_PATH = '/__canonspec/health';
const STOP_PATH = '/__canonspec/stop';
const STOP_HEADER = 'x-canonspec-stop';
const LOOPBACK = '127.0.0.1';

/**
 * Loopback front door for the local app. Listens on 127.0.0.1 only and
 * accepts only `Host: 127.0.0.1:<port>` (DNS-rebinding guard); `localhost:<port>`
 * is redirected to the canonical host, anything else is 403. The Host header
 * is forwarded to upstreams unchanged because the app compares it with
 * NEXTAUTH_URL (local sign-in, Server Actions, realtime Origin check).
 *
 * activeSockets() counts open upgraded WebSockets plus in-flight HTTP
 * requests (so a long-lived SSE response to /api/mcp keeps the server alive).
 * Health checks are never activity.
 *
 * With `stopKey` (local mode), `POST /__canonspec/stop` carrying that key in `x-canonspec-stop` calls
 * onStop() and answers 202. Windows cannot deliver SIGTERM, so this is how `canonspec stop` reaches
 * the launcher there. It is never activity. Without a stopKey the path is proxied like any other.
 *
 * With `publicHost` (team mode, behind Caddy or nginx): `Host` must be that domain (any case, no
 * port) or the canonical `127.0.0.1:<port>` (health checks); there is no localhost redirect, and
 * everything else, upgrades included, is 403.
 */
export async function createFrontProxy({ port, nextPort, realtimePort, version, publicHost = null, stopKey = null, onStop = () => {}, onActivity = () => {} }) {
  let boundPort = 0;
  let inflight = 0;
  const upgraded = new Set();
  const sockets = new Set();

  const hostOf = (req) => String(req.headers.host ?? '').toLowerCase();
  const publicName = publicHost ? String(publicHost).toLowerCase() : null;
  const isAllowed = (req) => {
    const host = hostOf(req);
    return host === `${LOOPBACK}:${boundPort}` || (publicName !== null && host === publicName);
  };
  const isLocalhost = (req) => publicName === null && hostOf(req) === `localhost:${boundPort}`;

  const server = http.createServer((req, res) => {
    if (isLocalhost(req)) {
      res.writeHead(307, { location: `http://${LOOPBACK}:${boundPort}${req.url}`, 'content-length': 0 });
      res.end();
      return;
    }
    if (!isAllowed(req)) {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('Forbidden: unexpected Host header');
      return;
    }
    if (req.method === 'GET' && req.url.split('?')[0] === HEALTH_PATH) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ version }));
      return;
    }

    if (stopKey !== null && req.method === 'POST' && req.url.split('?')[0] === STOP_PATH) {
      const given = Buffer.from(String(req.headers[STOP_HEADER] ?? ''));
      const want = Buffer.from(stopKey);
      if (given.length !== want.length || !timingSafeEqual(given, want)) {
        res.writeHead(403, { 'content-type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      res.writeHead(202, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ stopping: true }));
      onStop();
      return;
    }

    onActivity();
    inflight++;
    let done = false;
    const finish = () => { if (!done) { done = true; inflight--; onActivity(); } };
    res.on('close', finish);

    const upstream = http.request(
      { host: LOOPBACK, port: nextPort, method: req.method, path: req.url, headers: req.headers },
      (up) => {
        res.writeHead(up.statusCode, up.statusMessage, up.headers);
        up.pipe(res);
        up.on('error', () => res.destroy());
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain' });
        res.end('Bad gateway: app is not reachable');
      } else {
        res.destroy();
      }
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });

  // Responses may be long-lived streams; never time them out.
  server.requestTimeout = 0;
  server.timeout = 0;

  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

  server.on('upgrade', (req, client, head) => {
    // Node detaches the server's error listener on upgrade; an unhandled reset would crash the process.
    client.on('error', () => client.destroy());
    const refuse = (line) => { client.end(`HTTP/1.1 ${line}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    if (!isAllowed(req)) return refuse('403 Forbidden');
    if (req.url.split('?')[0] !== '/realtime') return refuse('404 Not Found');

    onActivity();
    const upstream = net.connect(realtimePort, LOOPBACK);
    const pair = { client, upstream };
    upgraded.add(pair);
    const end = () => {
      if (upgraded.delete(pair)) onActivity();
      client.destroy();
      upstream.destroy();
    };
    client.on('error', end); client.on('end', end); client.on('close', end);
    upstream.on('error', end); upstream.on('end', end); upstream.on('close', end);
    client.on('data', onActivity);
    upstream.on('data', onActivity);

    upstream.on('connect', () => {
      // Replay the request head verbatim (rawHeaders keeps Host/Origin as sent).
      let text = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
      for (let i = 0; i < req.rawHeaders.length; i += 2) text += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
      upstream.write(text + '\r\n');
      if (head.length) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, LOOPBACK, () => { server.off('error', reject); resolve(); });
  });
  boundPort = server.address().port;

  return {
    port: boundPort,
    activeSockets: () => upgraded.size + inflight,
    close() {
      return new Promise((resolve) => {
        for (const { client, upstream } of upgraded) { client.destroy(); upstream.destroy(); }
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      });
    },
  };
}
