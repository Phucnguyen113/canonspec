# @screen-spec/renderer

Isolated Chromium for the "design from HTML file" feature. The app never runs
Chromium on its own host: it only has `playwright-core` and connects here with
`chromium.connect(RENDERER_WS_URL)` (default `ws://127.0.0.1:3100`).

- Every WebSocket connection gets a fresh Chromium, launched by `server.mjs`
  with the flags in `flags.mjs`. The connection is proxied to that browser's own
  `launchServer` endpoint; client headers are forwarded (Playwright checks the
  client version from `user-agent`) except launch options
  (`x-playwright-launch-options`, `launch-options`, `x-playwright-proxy`,
  `x-playwright-browser`), and the client's query string is ignored. Clients
  cannot choose any launch option.
- One connection at a time: a second concurrent connection is closed with code
  1013 (after up to 1 s, in case the current client is just closing: a
  Playwright `browser.close()` can resolve before the server sees it). A
  connection that arrives while the previous browser is shutting down waits for
  it instead.
- Each connection is cut after 60 s (close code 1008); its browser is closed
  with it. Closing the client, or the browser exiting, ends the other side.
- An uncaught error or rejection in the process ends only the session in
  progress (close code 1011, browser closed) and the server keeps serving.
  Playwright's server runs in this process and parses a page's binding calls
  unguarded, so a page must not be able to exit it.
- The browser has no network of its own: every host name resolves to
  NOTFOUND, and IP literals go to a dead proxy (`127.0.0.1:9`, loopback
  included). The app fulfils allowlisted CDN resources through Playwright
  routes.
- A handshake carrying an `Origin` header is refused with 403. Browsers always
  send one on a WebSocket handshake and the app's Playwright client never does,
  so a web page (a site the operator visits, DNS rebinding) cannot drive the
  renderer whatever Playwright's own server would accept.
- Container: user `pwuser`, `cap_drop: ALL`, `no-new-privileges`, read-only
  root, `/tmp` tmpfs, port published on `127.0.0.1` only, nothing of the app
  mounted. Chromium's own sandbox is off (`chromiumSandbox: false`); the
  container is the isolation layer.

## Security: never expose the port

The endpoint is **unauthenticated** and **network-capable**. The no-network
flags above only bind Chromium: a connected Playwright client can also use
`APIRequestContext` (`page.request`, `context.request`), which runs in this
container's Node process, not in Chromium, and ignores those flags. It was
verified to reach the Internet and ports on the container host. So:

- The port must never be reachable beyond loopback or an internal network that
  only the app can reach (compose publishes it on `127.0.0.1` only).
- Only egress blocking on the container (spec §4 layer 7, the dockerize work)
  makes the container itself network-less.
- The app must never pass a `proxy` option to `browser.newContext()`: a
  context-level proxy overrides the dead-proxy flag and would give the page a
  network.
- A shared secret (`RENDERER_TOKEN`, checked on the handshake) is planned with
  the dockerize work; until then the network boundary is the only gate.

`playwright-core` here and in `apps/web` must be the same exact version as the
image tag in `Dockerfile` (`v1.62.1`). Update all three together, and rebuild
the image regularly for Chromium security fixes.

## Run

```bash
docker compose up -d --build renderer
docker compose logs -f renderer   # one JSON line per session start/end
```

Environment (container): `RENDERER_SESSION_TIMEOUT_MS` (default `60000`),
`PORT` (default `3100`).

## Test

```bash
pnpm --filter @screen-spec/renderer test   # proxy core, with a fake browser
```

## Manual verification (real Chromium in the container)

Run from `apps/renderer` (its `playwright-core` is the same version as the
container; no browser is installed or launched on the host).

1. Render works:

   ```bash
   node -e "require('playwright-core').chromium.connect('ws://127.0.0.1:3100/').then(async b=>{const p=await b.newPage();await p.setContent('<h1>ok</h1>');console.log(await p.textContent('h1'));await b.close()})"
   ```

   Expected: `ok`.

2. The browser has no network on its own (no routes installed, so nothing is
   fulfilled by the app). Both must fail:

   ```bash
   node -e "
   require('playwright-core').chromium.connect('ws://127.0.0.1:3100/').then(async b=>{
     const p=await b.newPage();
     await p.goto('http://example.com',{timeout:10000}).then(()=>console.log('goto: LOADED (BAD)'),e=>console.log('goto failed:',e.message.split('\n')[0]));
     const q=await b.newPage(); await q.setContent('<p>x</p>');
     console.log('fetch:',await q.evaluate(()=>fetch('http://1.1.1.1').then(()=>'LOADED (BAD)',e=>'failed: '+e)));
     await b.close();
   })"
   ```

   Expected: `goto failed: page.goto: net::ERR_PROXY_CONNECTION_FAILED ...`
   (host names and IP literals alike reach only the dead proxy) and
   `fetch: failed: TypeError: Failed to fetch`.

3. One connection at a time: open two at once; the second is closed (1013).

   ```bash
   node -e "
   const {chromium}=require('playwright-core');
   (async()=>{
     const a=await chromium.connect('ws://127.0.0.1:3100/');
     await chromium.connect('ws://127.0.0.1:3100/').then(()=>console.log('second: CONNECTED (BAD)'),e=>console.log('second refused:',e.message.split('\n')[0]));
     await a.close();
   })()"
   ```

   Expected: `second refused: browserType.connect: renderer busy` (close code
   1013).

4. Session limit: restart with a short limit, connect, and wait past it.

   ```bash
   docker compose stop renderer
   docker compose run -d --rm --service-ports -e RENDERER_SESSION_TIMEOUT_MS=3000 --name renderer-short renderer
   node -e "require('playwright-core').chromium.connect('ws://127.0.0.1:3100/').then(b=>{const t=Date.now();b.on('disconnected',()=>console.log('disconnected after',Date.now()-t,'ms'))})"
   docker stop renderer-short && docker compose start renderer
   ```

   Expected: `disconnected after ~3000 ms` (`~60000 ms` with the default).

5. No orphan browsers once clients are gone:

   ```bash
   docker compose exec renderer ps aux
   ```

   Expected: only `docker-init`, `node server.mjs` and `ps`; no Chromium
   (`headless_shell`) processes.
