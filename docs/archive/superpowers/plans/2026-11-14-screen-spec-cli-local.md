# Screen-spec CLI, phase 1 (local mode) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person with only Node 22 and a harness runs the `screen-spec-setup` skill, picks "this machine only", and gets a working Screen-spec (MCP, web UI, realtime, HTML designs). They don't need Docker, `.env`, `pnpm` or an API key. Once set up, the harness starts the server on demand.

**Architecture:** A new publishable workspace package `apps/cli` (npm name `screen-spec`) wraps the unchanged `apps/web`. It contains a Next standalone build, a bundled realtime process, the Prisma migrations and the renderer files. A launcher runs embedded Postgres, a migration runner, Next, realtime and a local renderer behind one loopback front proxy. A stdio bridge (`screen-spec mcp`) starts the launcher when it is down and relays JSON-RPC to `/api/mcp`. `apps/web` gets four small runtime switches, all of them inert unless the CLI sets their env: local sign-in, same-origin realtime URL, renderer status message, and a Figma plugin origin rewrite.

**Tech Stack:** Node ≥ 22 ESM (`node:test` for `apps/cli`, as in `apps/renderer` and `apps/agent-kit`), `embedded-postgres`, `pg`, `playwright-core` 1.62.1, `esbuild`, Next 16 standalone, Vitest (`apps/web` unit), GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-11-14-screen-spec-cli-design.md` (sections 9.1–9.6, 9.8 local, 9.9, 9.12 local, 9.13 phase 1, 10, 12).

## Global Constraints

- npm package name `screen-spec`; command `screen-spec`; version starts at `0.1.0`. Platforms: macOS arm64/x64, Linux x64/arm64. No Windows (the CLI exits with a clear message there).
- Node ≥ 22 (`engines`), same as the repo.
- Data home: `~/.screen-spec/`. Tests and smoke runs override it with `SCREEN_SPEC_HOME`. Machine-wide install at `~/.screen-spec/runtime` (`npm install --prefix`). MCP configs call the absolute path `~/.screen-spec/runtime/node_modules/.bin/screen-spec mcp` with no version pin.
- Every listener binds `127.0.0.1` only. Default front port `3911`; fall back to a free port when it is taken, and record the port actually used in `server.json`.
- `server.json` (mode `0600`) is the only place the bridge key, `NEXTAUTH_SECRET` and `FIGMA_TOKEN_ENCRYPTION_KEY` live. The key never passes through the agent or the user.
- The bridge's stdout carries JSON-RPC only. All logs go to stderr or `~/.screen-spec/logs/`.
- Idle shutdown after 30 minutes with no HTTP request and no open WebSocket.
- Embedded Postgres: `embedded-postgres` pinned to exact `18.6.0-beta.19`, database `screenspec`, user `screenspec`.
- Chromium: `chromium-headless-shell` for the pinned `playwright-core` 1.62.1, under `~/.screen-spec/browsers` (`PLAYWRIGHT_BROWSERS_PATH`). Downloaded in the background after `init`, never during an MCP call.
- `apps/web` behaviour is unchanged when `SCREEN_SPEC_LOCAL`, `RENDERER_STATUS_FILE` and `FIGMA_PLUGIN_BUILD_ORIGIN` are unset and `NEXT_PUBLIC_REALTIME_URL` is not `same-origin`. The run-from-source path and `docs/deployment.md` keep working.
- The kit keeps the filename `.screen-spec.json`. The local shape is `{"version": 1, "mode": "local", "projects": [...]}` (plus `designDir` when one exists), listed in `.git/info/exclude`.
- Test setup for `apps/web`: copy `apps/web/.env` from the main checkout into a fresh worktree; Postgres in docker `screen-spec-postgres-1`; run `pnpm --filter @screen-spec/viewer build` before any web build. `pnpm --filter web test:unit` has 12 known pre-existing failures (11 `instance-backup/roundtrip`, 1 `usage/registry-drift`); judge runs as "no new failures". Never run `test:unit` and `test:mcp` concurrently.
- Every new UI string ships in `vi`, `en` and `ja` (`apps/web/messages/*.json`).

## Review Focus

- **Default port 3911 already taken by another app:** the launcher must pick a free port, write it to `server.json`, and the bridge and `ui` must use it (Task 9 test `falls back to a free port when 3911 is taken`).
- **Two harness sessions start at the same moment:** only one launcher may run; the second bridge waits and uses the first server (Task 10 test `two bridges starting together share one launcher`).
- **Launcher killed with SIGKILL:** this leaves a stale lock and a stale `postmaster.pid`. The next start must recover without manual cleanup (Task 2 test `recovers from a stale postmaster.pid`, Task 1 test `a lock held by a dead pid is taken over`).
- **The UI opened at `localhost:<port>` or under a foreign Host (DNS rebinding):** `localhost` redirects to `127.0.0.1`; any other Host gets 403 (Task 7 tests).
- **Chromium download fails (offline, disk full):** HTML-design tools must answer with a clear message, the rest of the app keeps working, and the next launcher start retries the download (Task 5 tests, Task 8 test `marks the renderer failed and retries on next start`).

---

### Task 1: Package skeleton, paths and state

**Files:**
- Create: `apps/cli/package.json`, `apps/cli/.gitignore` (`dist/`), `apps/cli/lib/paths.mjs`, `apps/cli/lib/state.mjs`
- Test: `apps/cli/tests/state.test.mjs`

**Interfaces:**
- Produces:
  - `screenSpecHome(env = process.env): string`: `env.SCREEN_SPEC_HOME` or `~/.screen-spec`.
  - `homePaths(home): { home, runtime, pgData, uploads, logs, browsers, stateFile, lockFile, rendererStatusFile }`. These map to `runtime/`, `pgdata/`, `uploads/`, `logs/`, `browsers/`, `server.json`, `launcher.lock`, `renderer-status`.
  - `readState(paths): State | null`, where `State = { version, port, key, nextauthSecret, figmaKey, pid?, pgPort? }`.
  - `writeState(paths, patch): State`: merges, writes with mode `0600`.
  - `acquireLock(paths): { release(): void } | null`: exclusive create (`wx`) holding the pid. A lock whose pid is not alive (`process.kill(pid, 0)` throws `ESRCH`) is taken over.
  - `packageVersion(): string`: read from `apps/cli/package.json`.

- [ ] **Step 1: `package.json`.** `"name": "screen-spec"`, `"version": "0.1.0"`, `"type": "module"`, `"bin": { "screen-spec": "bin/screen-spec.mjs" }`, `"files": ["bin", "lib", "dist"]`, `"engines": { "node": ">=22" }`, `"os": ["darwin", "linux"]`. Dependencies: `embedded-postgres` `18.6.0-beta.19`, `pg` `^8.23.0`, `playwright-core` `1.62.1`, `sharp` `^0.35.3`, `ws` `^8.22.0`. devDependencies: `esbuild` `^0.28.1`. Scripts: `"test": "node --test \"tests/**/*.test.mjs\""`, `"build": "node scripts/build-app.mjs"`, `"smoke": "node scripts/smoke.mjs"`. Run `pnpm install`.
- [ ] **Step 2: Write the failing tests**

```js
test('state file is written 0600 and merged', () => {
  const paths = homePaths(tmpHome());
  writeState(paths, { version: '0.1.0', port: 3911, key: 'k' });
  writeState(paths, { pid: 42 });
  assert.deepEqual(readState(paths), { version: '0.1.0', port: 3911, key: 'k', pid: 42 });
  assert.equal(statSync(paths.stateFile).mode & 0o777, 0o600);
});
test('second acquireLock returns null while the first holds it', ...);
test('a lock held by a dead pid is taken over', () => { writeFileSync(paths.lockFile, '999999'); assert.ok(acquireLock(paths)); });
test('SCREEN_SPEC_HOME overrides the home dir', ...);
```

- [ ] **Step 3: Run `pnpm --filter screen-spec test`. Expected: FAIL (modules missing).**
- [ ] **Step 4: Implement `paths.mjs` and `state.mjs`. Run the tests. Expected: PASS.**
- [ ] **Step 5: Commit** `feat(cli): package skeleton, home paths and state file`

### Task 2: Embedded Postgres and the migration runner

**Files:**
- Create: `apps/cli/lib/postgres.mjs`, `apps/cli/lib/migrate.mjs`
- Test: `apps/cli/tests/postgres.test.mjs`, `apps/cli/tests/migrate.test.mjs`

**Interfaces:**
- Consumes: `homePaths` (Task 1).
- Produces:
  - `startPostgres(paths, { port? }): Promise<{ port: number, databaseUrl: string, stop(): Promise<void> }>`. Runs `initialise()` when `pgData/PG_VERSION` is missing, creates database `screenspec` if absent, and picks a free loopback port when `port` is not given. A `postmaster.pid` whose pid is not alive is deleted before start.
  - `migrate(databaseUrl, migrationsDir): Promise<{ applied: string[] }>`. Applies each `<dir>/migration.sql` in name order, each inside its own transaction. Bookkeeping must be **identical to Prisma's**: create `_prisma_migrations` with Prisma's columns when missing; `checksum` = sha256 hex of the file; set `started_at`, `finished_at` and `applied_steps_count = 1`. A migration already recorded is skipped.
  - `class NewerDatabaseError extends Error`: thrown when the table holds a `migration_name` that is not in `migrationsDir`. Message: `This data was created by a newer screen-spec. Run: screen-spec upgrade`.

- [ ] **Step 1: Write the failing tests.** These use the real `embedded-postgres` in a temp home.

```js
test('fresh init, then restart reuses the data dir', async () => { /* start, stop, start: second start < 3 s */ });
test('recovers from a stale postmaster.pid', async () => { /* start, kill -9 postgres pid, start again */ });
test('applies every repo migration and prisma agrees it is up to date', async () => {
  const { applied } = await migrate(pg.databaseUrl, REPO_MIGRATIONS);   // apps/web/prisma/migrations
  assert.equal(applied.length, readdirSync(REPO_MIGRATIONS).filter(isDir).length);
  const out = execFileSync('pnpm', ['--filter', 'web', 'exec', 'prisma', 'migrate', 'status'],
    { env: { ...process.env, DATABASE_URL: pg.databaseUrl } }).toString();
  assert.match(out, /Database schema is up to date/);
});
test('second run applies nothing', ...);
test('refuses a database with a migration this package lacks', async () => {
  /* insert a fake _prisma_migrations row named 29990101000000_future */
  await assert.rejects(migrate(url, REPO_MIGRATIONS), NewerDatabaseError);
});
```

- [ ] **Step 2: Run the tests. Expected: FAIL.**
- [ ] **Step 3: Implement both modules. Run the tests. Expected: PASS.**
- [ ] **Step 4: Commit** `feat(cli): embedded postgres and prisma-compatible migration runner`

### Task 3: Local sign-in in `apps/web`

**Files:**
- Create: `apps/web/src/lib/local-mode.ts`, `apps/web/src/app/api/local-session/route.ts`
- Modify: `apps/web/src/app/[locale]/signin/page.tsx` (redirect at the top when local mode is on)
- Test: `apps/web/tests/unit/local-mode.test.ts`

**Interfaces:**
- Produces:
  - `LOCAL_USER_ID = 'local-user'`.
  - `localModeEnabled(env = process.env): boolean`. True only when `env.SCREEN_SPEC_LOCAL === '1'` **and** the hostname of `env.NEXTAUTH_URL` is `127.0.0.1` or `localhost`.
  - `ensureLocalUser(): Promise<void>`. Upserts `{ id: 'local-user', name: 'Local', role: 'admin' }` and sets `role: 'admin'` on update.
  - `createLocalSession(): Promise<{ sessionToken: string, expires: Date }>`. Creates a `Session` row for the local user, with a 32-byte random hex token and expiry now + 30 days.
  - `GET /api/local-session?callbackUrl=`. Returns 404 unless `localModeEnabled()`. Otherwise it calls `ensureLocalUser` and `createLocalSession`, sets the cookie `sessionCookieName(NEXTAUTH_URL, basePath)` (`HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`), and answers `303` to `callbackUrl` when that is a same-origin relative path starting with a single `/`, else to `/`.
- The CLI duplicates `LOCAL_USER_ID` (Task 6 adds a test that both values are equal).

- [ ] **Step 1: Write the failing tests** (DB-backed, existing unit harness)

```ts
it('is off unless SCREEN_SPEC_LOCAL=1 and NEXTAUTH_URL is loopback', () => {
  expect(localModeEnabled({ SCREEN_SPEC_LOCAL: '1', NEXTAUTH_URL: 'http://127.0.0.1:3911' })).toBe(true);
  expect(localModeEnabled({ SCREEN_SPEC_LOCAL: '1', NEXTAUTH_URL: 'https://spec.example.com' })).toBe(false);
  expect(localModeEnabled({ NEXTAUTH_URL: 'http://127.0.0.1:3911' })).toBe(false);
});
it('route answers 404 when local mode is off', ...);
it('route creates an admin session and sets the cookie', async () => {
  // GET -> 303 Location '/', Set-Cookie next-auth.session-token=<t>; HttpOnly; SameSite=Lax
  // prisma.session.findUnique({ where: { sessionToken: t } }).userId === 'local-user'; user.role === 'admin'
});
it('ignores an off-site callbackUrl', async () => { /* ?callbackUrl=//evil.example -> Location '/' */ });
```

- [ ] **Step 2: Run `pnpm --filter web test:unit tests/unit/local-mode.test.ts`. Expected: FAIL.**
- [ ] **Step 3: Implement.** In `signin/page.tsx`, before `getOptionalSession()`: `if (localModeEnabled()) redirect('/api/local-session')`. Do not wrap this in `withBasePath`, for the reason given in `auth-guard.ts`.
- [ ] **Step 4: Run the test. Expected: PASS. Then run the whole `test:unit`. Expected: no new failures.**
- [ ] **Step 5: Commit** `feat(web): local sign-in, inert unless the CLI enables it`

### Task 4: Same-origin realtime URL and Figma plugin origin rewrite

**Files:**
- Modify: `apps/web/src/lib/realtime/client-logic.ts`, `apps/web/src/components/realtime/screen-realtime.tsx:23`, `apps/web/src/components/realtime/project-realtime.tsx:9`
- Modify: `apps/web/src/lib/figma-plugin-dist.ts`, `apps/web/src/app/api/figma-plugin/download/route.ts`
- Test: `apps/web/tests/unit/realtime/client-logic.test.ts`, `apps/web/tests/unit/plugin-api/plugin-download.test.ts`

**Interfaces:**
- Produces:
  - `resolveRealtimeOrigin(configured: string | undefined, location: { protocol: string; host: string }): string | undefined`. For `'same-origin'` it returns `ws://<host>`, or `wss://<host>` when the protocol is `https:`. Any other value is returned unchanged. The components call `realtimeUrl(resolveRealtimeOrigin(process.env.NEXT_PUBLIC_REALTIME_URL, window.location), basePath)`.
  - `rebaseBundle(files: Record<string, Uint8Array>, fromOrigin: string, toOrigin: string): Record<string, Uint8Array>`. Replaces every occurrence of `fromOrigin` in `manifest.json`, `code.js` and `ui.html`. The download route applies it when `FIGMA_PLUGIN_BUILD_ORIGIN` is set, with `toOrigin = new URL(process.env.NEXTAUTH_URL).origin`. `version.json` and `buildId` stay unchanged.
  - `FigmaPluginCard` (`apps/web/src/components/figma-plugin-card.tsx`): when `localModeEnabled()` (Task 3), add one line with key `FigmaPluginCard.localPortNote` in vi/en/ja. en: `This plugin is tied to this computer's Screen-spec at {origin}. If that address changes, download the plugin again.`

- [ ] **Step 1: Write the failing tests**

```ts
it('same-origin follows the page scheme and host', () => {
  expect(resolveRealtimeOrigin('same-origin', { protocol: 'http:', host: '127.0.0.1:3911' })).toBe('ws://127.0.0.1:3911');
  expect(resolveRealtimeOrigin('same-origin', { protocol: 'https:', host: 'spec.example.com' })).toBe('wss://spec.example.com');
  expect(resolveRealtimeOrigin('wss://rt.example.com', anyLocation)).toBe('wss://rt.example.com');
  expect(resolveRealtimeOrigin(undefined, anyLocation)).toBeUndefined();
});
it('download rewrites the build origin to this server when FIGMA_PLUGIN_BUILD_ORIGIN is set', async () => {
  // fixture dist built with origin http://screen-spec-origin.invalid; NEXTAUTH_URL http://127.0.0.1:4100
  // unzip: manifest.networkAccess.allowedDomains == ['http://127.0.0.1:4100']; ui.html contains it, not the placeholder
});
it('download is byte-identical to the dist when FIGMA_PLUGIN_BUILD_ORIGIN is unset', ...);
```

- [ ] **Step 2: Run both test files. Expected: FAIL.**
- [ ] **Step 3: Implement. Run the tests. Expected: PASS.**
- [ ] **Step 4: Commit** `feat(web): runtime realtime origin and figma plugin origin for packaged builds`

### Task 5: Renderer status message

**Files:**
- Modify: `apps/web/src/lib/design-ingest/html/config.ts`, `apps/web/src/lib/design-ingest/html/render.ts:232-236`
- Test: `apps/web/tests/unit/html/renderer-status.test.ts`

**Interfaces:**
- Produces: `readRendererStatus(file = process.env.RENDERER_STATUS_FILE): 'downloading' | 'ready' | 'failed' | null`. It reads the file's first word and returns null when the env is unset or the file is unreadable. When `chromium.connect` fails, the thrown `IngestError('renderer_unavailable', …)` message depends on the status:
  - `downloading`: `The design renderer is still downloading (first run). Try again in a few minutes.`
  - `failed`: `The design renderer could not be downloaded. Run "screen-spec logs" to see why; it retries on the next start.`
  - otherwise: the current message.

- [ ] **Step 1: Write the failing tests.** Cover all three messages. Use an unreachable `RENDERER_WS_URL` (`ws://127.0.0.1:1`) and a temp status file.
- [ ] **Step 2: Run. Expected: FAIL. Implement. Run. Expected: PASS.**
- [ ] **Step 3: Commit** `feat(web): explain a renderer that is still downloading or failed`

### Task 6: Build the app into the package

**Files:**
- Modify: `apps/web/next.config.ts` (`output: process.env.SCREEN_SPEC_STANDALONE === '1' ? 'standalone' : undefined`)
- Create: `apps/cli/scripts/build-app.mjs`, `apps/cli/lib/externals.mjs`
- Test: `apps/cli/tests/externals.test.mjs`, `apps/cli/tests/local-user-id.test.mjs`

**Interfaces:**
- Produces: the layout of `apps/cli/dist/`:
  - `app/` (standalone, with `apps/web/.next/static` and `public/` copied in)
  - `app/externals.json`
  - `realtime.mjs` (esbuild bundle of `apps/web/realtime/server.ts`, `--platform=node --format=esm`, with a `createRequire` banner)
  - `migrations/` (copy of `apps/web/prisma/migrations`)
  - `renderer/server.mjs`, `renderer/flags.mjs` (copies of `apps/renderer`)
  - `figma-plugin/` (plugin dist built with `FIGMA_PLUGIN_SERVER_URL=http://screen-spec-origin.invalid`)
  - `build.json` `{ version, builtAt }`
- The web build runs with `SCREEN_SPEC_STANDALONE=1 NEXT_PUBLIC_REALTIME_URL=same-origin NEXT_PUBLIC_BASE_PATH=` (each set explicitly so `apps/web/.env` cannot leak in).
- `relinkExternals(appDir, resolvePackageDir = (name) => dirname(require.resolve(name + '/package.json'))): void`. `externals.json` lists each `apps/web/.next/node_modules/<name>-<hash>` link Turbopack made, for the native packages `sharp` and `playwright-core`. The build removes those packages' traced copies from `app/node_modules`. The launcher (Task 9) calls `relinkExternals` on every start, re-pointing each link at the package that npm installed beside the CLI. This is the fix for the spike's missing `libvips` and `playwright-core` files.

- [ ] **Step 1: Write the failing tests.** In a temp dir: a fake `externals.json` plus links, then `relinkExternals` points each at the resolved dir; running it twice is a no-op. Separately, a test that `LOCAL_USER_ID` in `apps/cli/lib/local-user.mjs` equals the literal in `apps/web/src/lib/local-mode.ts` (read the file and match `LOCAL_USER_ID = '([^']+)'`). Create `local-user.mjs` with just the constant here; Task 9 fills it in.
- [ ] **Step 2: Run. Expected: FAIL. Implement `externals.mjs` and `build-app.mjs`. Run. Expected: PASS.**
- [ ] **Step 3: Run `pnpm --filter screen-spec build`.** Check that `dist/` matches the layout above and that `grep -o '"basePath":"[^"]*"' dist/app/apps/web/.next/routes-manifest.json` prints `"basePath":""`.
- [ ] **Step 4: Run `git status`.** Expected: `apps/web/next.config.ts` is the only change outside `apps/cli` (`dist/` is gitignored).
- [ ] **Step 5: Commit** `feat(cli): build the web app, realtime, migrations, renderer and plugin into the package`

### Task 7: Front proxy

**Files:**
- Create: `apps/cli/lib/front-proxy.mjs`
- Test: `apps/cli/tests/front-proxy.test.mjs`

**Interfaces:**
- Produces: `createFrontProxy({ port, nextPort, realtimePort, version, onActivity }): Promise<{ port: number, activeSockets(): number, close(): Promise<void> }>`.
  - Listens on `127.0.0.1:port`. With `port: 0` it picks a free port.
  - Host `127.0.0.1:<port>`: HTTP goes to `nextPort`; a WebSocket upgrade on `/realtime` goes to `realtimePort`. The Host header is preserved.
  - Host `localhost:<port>`: `307` to the same path on `127.0.0.1:<port>`.
  - Any other Host: `403`.
  - `GET /__screen-spec/health` answers `{ version }` with 200 and does **not** count as activity. Every other request and every open socket calls `onActivity()`.

- [ ] **Step 1: Write the failing tests.** Use stub upstream servers.

```js
test('routes http to next and /realtime upgrades to realtime', ...);
test('localhost redirects to 127.0.0.1 with the same path', async () => { /* 307 Location http://127.0.0.1:<p>/vi?x=1 */ });
test('foreign Host (DNS rebinding) gets 403', async () => { /* Host: attacker.example:<p> */ });
test('health reports version and is not activity', ...);
```

- [ ] **Step 2: Run. Expected: FAIL. Implement with `node:http` plus a raw socket pipe for upgrades. Run. Expected: PASS.**
- [ ] **Step 3: Commit** `feat(cli): loopback front proxy with host check and realtime routing`

### Task 8: Local renderer with background Chromium download

**Files:**
- Create: `apps/cli/lib/renderer.mjs`, `apps/cli/lib/renderer-child.mjs`
- Test: `apps/cli/tests/renderer.test.mjs`

**Interfaces:**
- Produces:
  - `ensureChromium(paths, { install = defaultInstall, env = process.env }): Promise<'ready' | 'failed'>`. Writes `downloading` to `paths.rendererStatusFile` before installing, then `ready` or `failed`. `defaultInstall` runs `node <playwright-core>/cli.js install chromium-headless-shell` with `PLAYWRIGHT_BROWSERS_PATH=paths.browsers` and appends its output to `logs/renderer.log`. When the browser is already present it returns `ready` without installing. Test-only switch: when `env.SCREEN_SPEC_SKIP_BROWSER === '1'` it writes `failed`, returns `failed` and installs nothing.
  - `startRenderer(paths, rendererDir, { port }): Promise<{ wsUrl: string, stop(): Promise<void> }>`. Spawns `renderer-child.mjs` with `PLAYWRIGHT_BROWSERS_PATH` set. The child imports `createRendererServer` and `installProcessGuards` from `<rendererDir>/server.mjs` and listens on `127.0.0.1:<port>` (never `0.0.0.0`). `wsUrl` is `ws://127.0.0.1:<port>`.

- [ ] **Step 1: Write the failing tests.** Inject `install`.

```js
test('status goes downloading -> ready', ...);
test('marks the renderer failed and retries on next start', async () => {
  assert.equal(await ensureChromium(paths, { install: rejecting }), 'failed');
  assert.equal(readFileSync(paths.rendererStatusFile, 'utf8').trim(), 'failed');
  assert.equal(await ensureChromium(paths, { install: resolving }), 'ready');
});
test('renderer child listens on loopback only', async () => { /* wsUrl starts with ws://127.0.0.1: */ });
```

- [ ] **Step 2: Run. Expected: FAIL. Implement. Run. Expected: PASS.**
- [ ] **Step 3: Commit** `feat(cli): local renderer and background chromium download`

### Task 9: Launcher

**Files:**
- Create: `apps/cli/lib/launcher.mjs`. Modify: `apps/cli/lib/local-user.mjs`.
- Test: `apps/cli/tests/launcher.test.mjs` (needs `dist/`; the test skips with a message when `dist/build.json` is missing)

**Interfaces:**
- Consumes: Tasks 1, 2, 6 (`relinkExternals`), 7, 8.
- Produces:
  - `ensureLocalUserAndKey(databaseUrl, key): Promise<void>`. Upserts the user `local-user` (`name 'Local'`, `role 'admin'`) and an `ApiKey` with id `local-bridge-key`, `name 'screen-spec bridge'`, `keyHash` = sha256 hex of `key` (same as `apps/web/src/lib/api-key.ts`). Uses `pg`.
  - `runLauncher({ paths, distDir, version, idleMs = 30 * 60_000, preferredPort = 3911 }): Promise<void>`. In order:
    1. `acquireLock`, or exit 0 if another launcher holds it.
    2. `relinkExternals`.
    3. `startPostgres`.
    4. `migrate(distDir/migrations)`.
    5. `ensureLocalUserAndKey(state.key)`.
    6. Spawn Next (`dist/app/apps/web/server.js`) and `dist/realtime.mjs` on free loopback ports with env: `NODE_ENV=production`, `HOSTNAME=127.0.0.1`, `DATABASE_URL`, `NEXTAUTH_URL=http://127.0.0.1:<front>`, `NEXTAUTH_SECRET`, `FIGMA_TOKEN_ENCRYPTION_KEY`, `SCREEN_SPEC_LOCAL=1`, `UPLOADS_DIR`, `RENDERER_WS_URL`, `RENDERER_STATUS_FILE`, `FIGMA_PLUGIN_DIST_DIR=dist/figma-plugin`, `FIGMA_PLUGIN_BUILD_ORIGIN=http://screen-spec-origin.invalid`, `REALTIME_PORT`. Nothing else is inherited except `PATH` and `HOME`.
    7. `createFrontProxy` on `preferredPort`, falling back to 0 when it is busy.
    8. `writeState({ pid, port, pgPort, version })`.
    9. `ensureChromium` in the background, then `startRenderer` when it is ready. `RENDERER_WS_URL` points at a fixed port reserved up front so Next does not need a restart.
    10. Stop everything (children, Postgres, lock, `pid` cleared from state) on SIGTERM/SIGINT, on any child exiting, or after `idleMs` with no activity and `activeSockets() === 0`.
  - `stopServer(paths): Promise<boolean>` and `serverStatus(paths): Promise<{ running: boolean, port?, version?, renderer? }>` in the same file. `stopServer` sends SIGTERM to `state.pid` and waits until the lock is free.

- [ ] **Step 1: Write the failing tests** against the built `dist/`, with a temp `SCREEN_SPEC_HOME` and `ensureChromium` stubbed to `failed`.

```js
test('starts, serves the sign-in redirect and MCP, then stops on SIGTERM', ...);
test('falls back to a free port when 3911 is taken', async () => { /* occupy 3911 first; state.port !== 3911; health OK on state.port */ });
test('stops itself after the idle timeout', async () => { /* idleMs: 2000 */ });
test('a second launcher exits while the first runs', ...);
test('MCP create_project via the bridge key is attributed to the local admin', ...);
```

- [ ] **Step 2: Run. Expected: FAIL. Implement. Run. Expected: PASS.**
- [ ] **Step 3: Commit** `feat(cli): launcher runs postgres, web, realtime, renderer behind the front proxy`

### Task 10: Stdio bridge

**Files:**
- Create: `apps/cli/lib/bridge.mjs`
- Test: `apps/cli/tests/bridge.test.mjs`

**Interfaces:**
- Consumes: `readState`, `serverStatus`, `stopServer` (Task 9).
- Produces:
  - `ensureServer(paths, { version, spawnLauncher }): Promise<{ port: number, key: string }>`. If `/__screen-spec/health` answers with the same version, it uses that server. If it answers with a different version, it calls `stopServer` and then starts a new one. Otherwise it spawns the launcher detached (`stdio` to `logs/server.log`) and polls the health endpoint every 250 ms for up to 60 s.
  - `runBridge({ paths, version, input, output, spawnLauncher }): Promise<void>`. Reads one JSON-RPC message per line, waits for `ensureServer`, and POSTs each message in order to `http://127.0.0.1:<port>/api/mcp` with `Authorization: Bearer <key>` and `Accept: application/json, text/event-stream`. It keeps `mcp-session-id`. For an SSE response it writes each `data:` payload as one line; for JSON it writes the body as one line; for a 202 with no body it writes nothing. On failure, a request (one with an `id`) gets `{ jsonrpc: '2.0', id, error: { code: -32000, message } }`, with messages written for a person, e.g. `Screen-spec could not start: <reason>. Run "screen-spec logs".`

- [ ] **Step 1: Write the failing tests.** Use a stub HTTP server for `/api/mcp` and a fake `spawnLauncher`.

```js
test('relays JSON and SSE responses line by line, nothing else on stdout', ...);
test('starts the server when health fails, then relays', ...);
test('restarts a server running another version', ...);
test('two bridges starting together share one launcher', async () => { /* spawnLauncher counted across both: launcher acquires lock once */ });
test('answers a JSON-RPC error when the server never comes up', ...);
```

- [ ] **Step 2: Run. Expected: FAIL. Implement. Run. Expected: PASS.**
- [ ] **Step 3: Commit** `feat(cli): stdio MCP bridge that starts the local server on demand`

### Task 11: Command line

**Files:**
- Create: `apps/cli/bin/screen-spec.mjs`, `apps/cli/lib/commands.mjs`, `apps/cli/README.md`
- Test: `apps/cli/tests/commands.test.mjs`

**Interfaces:**
- Consumes: Tasks 1–10.
- Produces these commands. `--json` prints one JSON object on stdout; otherwise the output is for a person.

| Command | Does |
|---|---|
| `init [--json]` | Create home, generate `key`/`nextauthSecret`/`figmaKey` once, start the server (via `ensureServer`), print `{ url, version }` |
| `mcp` | `runBridge` |
| `start` / `stop` / `status [--json]` | `ensureServer` / `stopServer` / `serverStatus` |
| `ui` | Ensure running, print `http://127.0.0.1:<port>/`; `--open` opens the browser |
| `logs` | Print the last 200 lines of `logs/server.log` and `logs/renderer.log` |
| `project list [--json]` / `project create <name> [--json]` | Call MCP `list_projects` / `create_project` on the local server with the bridge key; `create` prints `{ id, name }` |
| `upgrade` | Only when installed under `paths.runtime`: `npm install --prefix <runtime> screen-spec@latest`, then `stopServer` (the next bridge or `start` brings up the new version). Elsewhere: print the npm command instead |
| `version` | Print `packageVersion()` |
| `__launcher` (hidden) | Runs `runLauncher` in the foreground; this is what `spawnLauncher` (Task 10) runs detached |

- Windows (`process.platform === 'win32'`) or Node < 22: exit 1 with `screen-spec supports macOS and Linux with Node 22 or newer.`

- [ ] **Step 1: Write the failing tests.** Spawn the bin with a temp `SCREEN_SPEC_HOME`, a built `dist/` and Chromium stubbed through `SCREEN_SPEC_SKIP_BROWSER=1`, a test-only switch that `ensureChromium` honours by returning `failed` without installing.

```js
test('init --json prints url and version and is idempotent', ...);
test('project create then project list returns it', ...);
test('status --json reports running after init and not running after stop', ...);
test('unknown command prints usage and exits 1', ...);
```

- [ ] **Step 2: Run. Expected: FAIL. Implement. Run. Expected: PASS.**
- [ ] **Step 3: `README.md`.** Cover what the package is, the commands, `~/.screen-spec/` and how to remove it, and the `SCREEN_SPEC_HOME` override. Credit nothing beyond the repo's MIT licence.
- [ ] **Step 4: Commit** `feat(cli): screen-spec command line`

### Task 12: Packed smoke test, CI and release

**Files:**
- Create: `apps/cli/scripts/smoke.mjs`, `.github/workflows/cli-release.yml`
- Modify: `.github/workflows/ci.yml` (add `pnpm --filter screen-spec test`), root `package.json` `test` script (append `&& pnpm --filter screen-spec test`)

**Interfaces:**
- `node apps/cli/scripts/smoke.mjs <tarball>` works on a machine with no repo checkout. It runs these steps:
  1. `npm install --prefix <tmp>/runtime <tarball>`.
  2. `SCREEN_SPEC_HOME=<tmp>/home <bin> init --json`.
  3. Spawn `<bin> mcp` over stdio and send `initialize`, `notifications/initialized`, `tools/list` (expects `list_projects`), `tools/call create_project {name:'Smoke'}` and `tools/call list_projects` (expects `Smoke`).
  4. `<bin> stop`, then spawn `<bin> mcp` again: it must bring the server back up (cold start), and `list_projects` still contains `Smoke`.
  5. `<bin> stop`. Exit 0 only if every step passed.
- `cli-release.yml` runs on tag `cli-v*`:
  - **build** job (ubuntu-latest): install, `pnpm --filter screen-spec build`, `npm pack` in `apps/cli`, then upload the tarball as an artifact.
  - **smoke** job, with matrix `macos-14` (arm64), `macos-13` (x64), `ubuntu-24.04` and `ubuntu-24.04-arm`: Node 22, download the artifact, run `smoke.mjs`.
  - **publish** job (needs smoke): `npm publish <tarball> --provenance --access public` with secret `NPM_TOKEN`. If the secret is missing, fail before publishing with `::error::Set repository secret NPM_TOKEN before releasing the CLI. Nothing was published.`, the same pattern as `agent-kit-release.yml`.

- [ ] **Step 1: Write `smoke.mjs`. Run it locally on a `npm pack` tarball. Expected: exit 0, and all five steps logged as passed.**
- [ ] **Step 2: Write the workflow and the CI addition.** Run `pnpm test` locally. Expected: PASS, with the 12 known `test:unit` failures not involved since `test:unit` is separate.
- [ ] **Step 3: Commit** `ci(cli): packed smoke test on four platforms, npm release on cli-v* tags`

### Task 13: Kit config script, local mode

**Files:**
- Modify: `apps/agent-kit/skills/screen-spec-setup/scripts/config.mjs`, `apps/agent-kit/screen-spec/kit.config.json` (add `"cliVersion": "0.1.0"`)
- Test: `apps/agent-kit/screen-spec/tests/config.test.mjs`

**Interfaces:**
- Produces:
  - `writeLocalRepoConfig(repoDir, { projects }): cfg`. Throws `this repository already commits .screen-spec.json (team setup); local mode is not available here` when `git ls-files --error-unmatch .screen-spec.json` succeeds. Otherwise it writes `{ version: 1, mode: 'local', projects, designDir? }` (carrying over a valid existing `designDir`, as `writeRepoConfig` does) and appends `.screen-spec.json` to `.git/info/exclude` once.
  - `writeLocalMcpConfigs({ cliPath, harnesses, repoDir, home = os.homedir(), run = execFileSync }): { written, skipped, ran }`:
    - **claude:** run `claude mcp add-json spec-tool '{"type":"stdio","command":"<cliPath>","args":["mcp"]}' --scope local` in `repoDir`.
    - **codex:** merge the block `[mcp_servers.spec-tool]\ncommand = "<cliPath>"\nargs = ["mcp"]` into `<home>/.codex/config.toml` using the existing `mergeToml`.
    - **opencode:** merge `{ type: 'local', command: [cliPath, 'mcp'], enabled: true }` into `<home>/.config/opencode/opencode.json` under `mcp`, using the existing `mergeJson`.
  - `readRepoConfig` accepts the local shape (no `server`, no `keyEnv`) and still validates `projects` and `designDir`.
  - CLI: `config.mjs init-local --cli <path> --project <id> [--project ...] --harness <list>`.

- [ ] **Step 1: Write the failing tests** (temp git repo, temp home, `run` stubbed)

```js
test('local config is written and excluded from git, not .gitignore', ...);
test('refuses when .screen-spec.json is committed', ...);
test('claude gets a local-scope stdio entry via claude mcp add-json', () => { /* ran[0] args include '--scope','local' and JSON with command cliPath */ });
test('codex and opencode get user-scope stdio entries', ...);
test('readRepoConfig accepts the local shape and rejects mode local with no projects', ...);
```

- [ ] **Step 2: Run `pnpm --filter @screen-spec/agent-kit test`. Expected: FAIL. Implement. Run. Expected: PASS.**
- [ ] **Step 3: Commit** `feat(agent-kit): config script writes local-mode repo and MCP config`

### Task 14: Kit skills and the eval check

**Files:**
- Modify: `apps/agent-kit/skills/screen-spec-setup/SKILL.md`, `apps/agent-kit/skills/spec-driver/SKILL.md:10-22`, `apps/agent-kit/screen-spec/tests/skills.test.mjs:156-175`
- Modify: `apps/agent-kit/screen-spec/evals/run.mjs` (scenario field `"repoConfig": "local"` writes the local shape; the MCP config the run passes stays the fake HTTP server)
- Create: `apps/agent-kit/screen-spec/evals/scenarios/12-grounding-local-config.json` (scenario 1's turns and checks, with `"repoConfig": "local"`)

**Interfaces:**
- **`screen-spec-setup`** gains a first question: "this machine only, or your team's server?". The local branch goes in this order:
  1. If `~/.screen-spec/runtime/node_modules/.bin/screen-spec` is missing or `version` is lower than `kit.config.json` `cliVersion`, run `npm install --prefix ~/.screen-spec/runtime screen-spec@latest`.
  2. `<cli> init --json`.
  3. `<cli> project list --json`. The user picks a project, or names a new one and the skill runs `<cli> project create <name> --json`.
  4. `node <skill dir>/scripts/config.mjs init-local …`.
  5. Restart the harness.
  6. Verify with `listProjects`.

  The red flags stay ("never ask for the key"; the local branch has no key to ask for). The old "No server yet → Quick Start" paragraph is replaced by "choose local". The team branch is unchanged.
- **`spec-driver`**: `.screen-spec.json` may carry `"mode": "local"`. That means `spec-tool` runs on this machine and is started on demand, with no URL or key env var. When the connection fails in local mode, the fix to suggest is `screen-spec status` / `screen-spec logs`, not URL or key checks.

- [ ] **Step 1: Update `skills.test.mjs`.** It must now require the phrases `init-local`, `screen-spec init --json` and `mode": "local"` in the setup skill, and `"mode": "local"` in spec-driver. Run it. Expected: FAIL.
- [ ] **Step 2: Edit both skills. Run `pnpm --filter @screen-spec/agent-kit test`. Expected: PASS.**
- [ ] **Step 3: Eval check** (memory: kit changes are verified by experiment). Run scenarios `1-grounding-before-questions`, `12-grounding-local-config` and `6-no-repo-config` on `sonnet` and `haiku`. Expected: 12 passes wherever 1 passes on the same model, and 6 still makes zero tool calls. Record the run directories and the results in the commit message.
- [ ] **Step 4: Commit** `feat(agent-kit): setup skill local branch, spec-driver understands local config`

### Task 15: Docs and end-to-end check with a real harness

**Files:**
- Modify: `README.md` (Quick Start leads with "install the kit, run screen-spec-setup, choose this machine"; the current Quick Start moves under "Run from source (contributors, custom deployments)"), `docs/getting-started.md` (same split), `apps/agent-kit/screen-spec/README.md` (Setup mentions local mode), `docs/deployment.md` (one line at the top: for a team server see the CLI; phase 2)

- [ ] **Step 1: Edit the docs.** Write them for the readers in the design: someone who has never touched a server.
- [ ] **Step 2: Manual end-to-end** (design section 12), on this Mac:
  1. Start from an empty `SCREEN_SPEC_HOME`, with the package installed from a local `npm pack` tarball.
  2. In a throwaway repo, run `claude -p` with the kit plugin dir. Have it run `screen-spec-setup` and choose local.
  3. Restart, then a second `claude -p` creates a screen and an HTML design. The render works after Chromium finishes, and is refused with the "still downloading" message before it does.
  4. Open the UI with `screen-spec ui`. Expected: signed in as Local with no prompt, and the agent's edits arrive live (realtime).
  5. From a page on another origin, `fetch('http://127.0.0.1:<port>/api/local-session')` does not hand that page a usable session (it is cross-site; check that the cookie is `SameSite=Lax` and that the front proxy refuses foreign Hosts).
  6. `screen-spec stop`. The next `claude -p` starts the server again.

  Record what passed and failed in `docs/superpowers/plans/2026-11-14-screen-spec-cli-local.md` under a new `## Verification` heading.
- [ ] **Step 3: Commit** `docs: lead with the CLI for new users; verification notes for phase 1`

## Verification

Manual end-to-end, Task 15 Step 2. 2026-11-15, macOS arm64 (Darwin 25.3.0), Node 22.23.0, Claude Code 2.1.325, `claude -p --model sonnet`. `~/.screen-spec` did not exist before the run and was deleted after it.

Setup:

- Package: `pnpm --filter screen-spec build` (the dist predated `efa73f5`), `npm pack` in `apps/cli` (12.4 MB tarball, 48.9 MB unpacked), then `npm install --prefix ~/.screen-spec/runtime <tarball>` by hand, since `screen-spec` is not on npm yet. 5 s with a warm npm cache, 420 MB installed. The turn-1 prompt told the agent the command was already installed; its step-1 version check found `0.1.0`, equal to `cliVersion`, so it ran no npm command.
- Kit: `buildDist` into a scratch directory, loaded the way `evals/run.mjs` does: `--plugin-dir <dist>`, `--setting-sources project,local`, the upstream `superpowers@…` ids disabled through `--settings`, `--permission-mode acceptEdits`, `--allowedTools mcp__spec-tool,Read,Write,Edit,Glob,Grep,Bash,Skill,TodoWrite`, `--disallowedTools AskUserQuestion,Bash(open:*)`, `CLAUDECODE`/`CLAUDE_*` removed from the child's env. No `--strict-mcp-config`, so the local-scope entry the setup wrote is what loads.
- A throwaway git repo (one README commit) under the session scratchpad.

| # | Step | Result |
|---|---|---|
| 1 | Empty data home, package from a local `npm pack` tarball | PASS, as above |
| 2 | Turn 1, "set up Screen-spec … this machine only … project "E2E Local" … claude only" | PASS. 17 s, $0.11. The agent ran `screen-spec-setup`, then `version`, `init --json` (`{"url":"http://127.0.0.1:3911/","version":"0.1.0"}`), `project create "E2E Local" --json`, and `config.mjs init-local --cli … --project <id> --harness claude`, which printed `written: .screen-spec.json (local, listed in .git/info/exclude)` and `ran: claude mcp add-json spec-tool ... --scope local`. `claude mcp get spec-tool`: local scope, stdio, `~/.screen-spec/runtime/node_modules/.bin/screen-spec mcp`, connected. `server.json` mode 0600. `~/.codex/config.toml` and `~/.config/opencode/opencode.json` unchanged (same sha1 before and after) |
| 3a | Turn 2 (fresh `claude -p`, so the local entry loads): screen + HTML design | PASS. The init event lists `spec-tool` connected, source `local`. `spec-driver` read the local `.screen-spec.json`, then `spec-design`: `create_screen` "Login", wrote `design/screens/Login.html`, `preview_design_html` rendered (7 anchor candidates), and after "Looks good, push it." (resumed session) `create_design_from_html` created the design. $0.21 + $0.27 |
| 3b | Render refused with the "still downloading" message before Chromium is in place | **FAIL (product bug).** Chromium downloaded in about 10 s on this network, before turn 2's first render, so the state was forced: `screen-spec stop`, `rm -rf ~/.screen-spec/browsers/chromium_headless_shell-1234`, then a stdio client spawned `screen-spec mcp` and called `preview_design_html` at once. Cold start plus refusal took 1155 ms with `renderer-status` = `downloading` and `screen-spec status` showing `"renderer":"downloading"`. The tool answered `isError: true`, `The design renderer is unavailable. Try again later.`, but `logs/server.log` has `[html-design] renderer_unavailable: The design renderer is still downloading (first run). Try again in a few minutes.` Cause: `ingestErrorMessage` (`apps/web/src/lib/design-ingest/html/ingest-messages.ts`, also used by `web-route.ts`) swaps every `renderer_unavailable` message for the fixed `RENDERER_MESSAGES` sentence, so Task 5's downloading/failed sentences from `render.ts` never reach the MCP caller or the web UI. Nothing hangs and the rest of the app works; only the wording is lost. The real render worked as soon as the download finished (3a) |
| 4 | UI signed in as Local with no prompt; agent edits arrive live | PASS. `screen-spec ui` printed `http://127.0.0.1:3911/`. curl with a cookie jar: `/vi` → 307 `/signin` → 307 `/vi/signin` → 307 `/api/local-session` → 303 `/` with `next-auth.session-token` (`HttpOnly; SameSite=lax`, 30 days) → 307 `/vi` → 200, showing project "E2E Local" and screen "Login". `/api/auth/session`: `name "Local"`, `id "local-user"`, `role "admin"`. Without the cookie `/vi` → 307 `/signin`. WebSocket `/realtime` with the cookie and `Origin: http://127.0.0.1:3911` opened; after `join` of `screen:<id>` and `project:<id>` and a `presence` message it got 4 presence messages (member "Local"). An agent edit through a second `screen-spec mcp` bridge (`create_section`) arrived as `{"t":"event","room":"screen:<id>","event":{"kind":"section.changed","actor":{"userId":"local-user","via":"agent","name":"Local"}}}` |
| 5 | Another origin cannot use the local session | PASS. Upgrade with the cookie and `Origin: http://evil.example` → 403; upgrade without a cookie → 401; `Host: evil.example:3911` (upgrade or HTTP) → 403 `Forbidden: unexpected Host header`; `Host: localhost:3911` → 307 to `http://127.0.0.1:3911/vi`. `POST /api/mcp` with `Origin: http://evil.example` → 403 `Invalid Origin: evil.example`. A Server Action POST with the session cookie and `Origin: http://evil.example` → 500, server log `x-forwarded-host … does not match origin … Aborting the action` (same request with the local Origin → 404 for the dummy action id, i.e. it got past the check). Note: a cross-site `GET /api/local-session` (`Origin: http://evil.example`, `Sec-Fetch-Site: cross-site`) still answers 303 with a fresh `Set-Cookie`, and no `Access-Control-Allow-Origin`. The page cannot read the response, and a browser drops a `SameSite=Lax` cookie set by a cross-site subresource response and never sends it on cross-site fetches or POSTs, so the page gets no usable session. Each such request does create a session row; checking `Sec-Fetch-Site` there would stop that |
| 6 | `screen-spec stop`, then the next `claude -p` starts the server | PASS. `status --json` → `{"running":false}`. Turn 3 ("Which Screen-spec projects can I use…") called `list_projects` → `E2E Local` (1 screen, vi/en/ja). 6.5 s, $0.09. Server log: `starting screen-spec 0.1.0` at 17:33:16.528Z, `serving on http://127.0.0.1:3911` at 17:33:16.844Z |

Cleanup: `screen-spec stop`; `claude mcp remove spec-tool --scope local` in the repo ("Removed MCP server spec-tool from local config"), after which `claude mcp list` there showed no `spec-tool` and no project in `~/.claude.json` has one; Codex and OpenCode user configs untouched (the run chose `claude` only); `rm -rf ~/.screen-spec` (`ls` → No such file or directory); throwaway repo deleted.

Not covered here: Linux, Intel macOS (CI smoke covers the packed tarball there), idle shutdown, Figma plugin download, a real `npm install screen-spec@latest`.
