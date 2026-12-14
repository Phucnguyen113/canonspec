# Canonspec on Windows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `canonspec` local mode runs on Windows x64, and the `canonspec-setup` skill takes a non-developer on Windows from "no Node" to a working local or team connection.

**Architecture:** Native port. The CLI keeps embedded Postgres and one npm tarball for every platform; each POSIX-only spot gets a Windows branch selected by `process.platform` (injected as a parameter so macOS tests cover the Windows branch). Windows has no signals, so stopping goes through IPC disconnect (children), an HTTP stop request (launcher) and `pg_ctl` (Postgres). The kit gains a PowerShell Node bootstrap and a Windows reference page.

**Tech Stack:** Node ≥ 22.12 ESM, `node:test`, embedded-postgres 18.6.0-beta.19 (`@embedded-postgres/windows-x64` ships `pg_ctl.exe`, `initdb.exe`, `postgres.exe` and exports their paths as `pg_ctl`, `initdb`, `postgres`), Windows PowerShell 5.1, GitHub Actions `windows-latest`.

**Spec:** `docs/superpowers/specs/2026-11-16-cli-windows-design.md` (approved).

## Global Constraints

- Node 22.12 or newer; `engines` unchanged.
- Windows x64 only for local mode. Windows ARM64 gets a clear message and is pointed at team setup.
- No step may need admin rights: no UAC, no "Run as administrator", no Developer Mode.
- No console window may pop up: every `spawn`/`spawnSync`/`execFileSync` the CLI or kit scripts run on Windows passes `windowsHide: true`.
- macOS and Linux behaviour is unchanged. Every Windows branch is behind `platform === 'win32'`. The existing CLI and kit test suites stay green on macOS.
- Names after the rename: `canonspec`/`cspec`, `CANONSPEC_*`, `~/.canonspec`, skill `canonspec-setup`. `apps/cli/tests/repo-product-name.test.mjs` fails on the old names.
- MCP on Windows runs `node` from PATH plus an absolute script path. It never pins one Node's absolute path and never goes through a `.cmd`.
- Node versions: when there is no Node, the skill installs one per user (zip, no admin). When Node is present but too old, or the user switched versions, only a clear error is shown.
- Every local port stays bound to `127.0.0.1`.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Spec deviation (decided while planning, tell the user):** spec §9 offered to install Node for a user whose Node is too old. That cannot work: Windows puts the machine PATH (an MSI Node in `C:\Program Files\nodejs`) ahead of the user PATH, so a per-user Node would never be the `node` on PATH. Too-old Node therefore gets only the error with upgrade instructions.
- **Verification constraint:** the repo has not been pushed to GitHub yet, so the new CI jobs cannot run before the user pushes. Windows behaviour is proven on the user's real Windows machine (Task 15). Unit tests prove the Windows branches on macOS through injected `platform`.

## Review Focus

1. **A path with spaces or non-ASCII characters in the Windows user name** (`C:\Users\Nguyễn Văn A\`). Postgres, `pg_ctl -D`, shims and MCP config must all still work. Tests: Task 7 `pgCtlArgs` keeps `pgData` as one argv element; Task 9 shim text quotes the script path; Task 11 `mcpCommand` keeps the path as one arg.
2. **A stale `launcher.lock` after a Windows restart whose pid now belongs to another process.** The launcher must start, not wait forever. Test: Task 5 `a Windows lock whose pid now has another start time is stale`.
3. **`canonspec stop` while the launcher is still starting** (front proxy not listening yet). Stop must retry until it is accepted, not fail or kill by pid. Test: Task 6 `windows stopServer retries until the launcher accepts the stop request`.
4. **Upgrade while the server runs on Windows.** `postgres.exe` and sharp's `.node` are locked, so npm would fail with EBUSY. The server must be stopped first. Test: Task 3 `windows upgrade stops the server before npm install`.
5. **A `canonspec.cmd` already in `%APPDATA%\npm` from `npm i -g canonspec`.** It must be left alone and reported, never overwritten. Test: Task 9 `a shim that is not ours is skipped with a reason`.

---

### Task 1: Platform gate and Node version message

**Files:**
- Create: `apps/cli/lib/platform-gate.mjs`
- Modify: `apps/cli/bin/canonspec.mjs`, `apps/cli/package.json` (`"os": ["darwin", "linux", "win32"]`)
- Test: `apps/cli/tests/platform-gate.test.mjs`

**Interfaces:**
- Produces: `platformProblem({ platform, arch, nodeVersion, execPath }) -> string | null` (zero imports, so bin can load it before anything else).

- [ ] **Step 1: Write the failing tests**

```js
test('Node older than 22.12 names the running version and its path', () => {
  const m = platformProblem({ platform: 'win32', arch: 'x64', nodeVersion: '18.20.4', execPath: 'C:\\nvm4w\\nodejs\\node.exe' });
  assert.equal(m, 'canonspec needs Node 22.12 or newer, but it was started with Node 18.20.4 (C:\\nvm4w\\nodejs\\node.exe). ' +
    'Switch to Node 22.12 or newer, then restart this terminal or your coding agent. Or run the canonspec-setup skill again.');
});
test('Windows on ARM is pointed at team setup', () => {
  assert.equal(platformProblem({ platform: 'win32', arch: 'arm64', nodeVersion: '22.12.0', execPath: 'x' }),
    'canonspec runs on Windows x64 only; this machine is Windows arm64. Connect to a team server instead (the canonspec-setup skill, team setup).');
});
test('Windows x64, macOS and Linux with Node 22.12+ pass', () => {
  for (const platform of ['win32', 'darwin', 'linux']) assert.equal(platformProblem({ platform, arch: 'x64', nodeVersion: '22.12.0', execPath: 'x' }), null);
  assert.equal(platformProblem({ platform: 'darwin', arch: 'arm64', nodeVersion: '24.1.0', execPath: 'x' }), null);
});
test('22.11 is too old, the platform message wins over the version one', () => {
  assert.match(platformProblem({ platform: 'linux', arch: 'x64', nodeVersion: '22.11.0', execPath: 'x' }), /^canonspec needs Node 22\.12/);
  assert.match(platformProblem({ platform: 'win32', arch: 'arm64', nodeVersion: '18.0.0', execPath: 'x' }), /Windows x64 only/);
});
```

- [ ] **Step 2: Run `cd apps/cli && node --test tests/platform-gate.test.mjs`.** Expected: FAIL (module not found).
- [ ] **Step 3: Implement `platformProblem` and use it in `bin/canonspec.mjs`.** bin writes the message plus `\n` to stderr and exits 1, using `process.platform`, `process.arch`, `process.versions.node` and `process.execPath`. Add `win32` to `"os"`.
- [ ] **Step 4: Run the new test, plus `tests/package-bin.test.mjs` and `tests/repo-product-name.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): run on Windows x64; say which Node is too old and how to fix it`.

### Task 2: Windows system variables for the children

Children get exactly the env `appEnvironment` builds (PATH and HOME only). On Windows, Node's networking and crypto and Chromium need `SystemRoot` and the profile and temp variables.

**Files:**
- Modify: `apps/cli/lib/app-env.mjs`, `apps/cli/lib/launcher.mjs` (`const base = { PATH, HOME }`)
- Test: `apps/cli/tests/app-env.test.mjs`

**Interfaces:**
- Produces: `systemEnv({ env = process.env, platform = process.platform }) -> Record<string,string>`. POSIX: `{ PATH, HOME }` (unset ones dropped). win32 adds those of `SystemRoot`, `windir`, `SystemDrive`, `ComSpec`, `PATHEXT`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `ProgramData`, `TEMP`, `TMP` that are set. `appEnvironment` and the launcher's `base` both use it.

- [ ] **Step 1: Write the failing tests.** `systemEnv on Windows keeps SystemRoot, TEMP and the profile folders`: input `{ PATH:'p', SystemRoot:'C:\\Windows', TEMP:'t', USERPROFILE:'u', FOO:'x' }` with `platform:'win32'` gives exactly `{ PATH:'p', SystemRoot:'C:\\Windows', TEMP:'t', USERPROFILE:'u' }`. `systemEnv on macOS is PATH and HOME only`. `appEnvironment passes SystemRoot to both children on Windows`: call it with a stubbed `systemEnv` result and assert that `next.SystemRoot` and `realtime.SystemRoot` are set. Add an optional `system` parameter to `appEnvironment` that defaults to `systemEnv()`.
- [ ] **Step 2: Run `node --test tests/app-env.test.mjs`.** Expected: FAIL.
- [ ] **Step 3: Implement the change.** Replace the `PATH`/`HOME` entries in `shared` with `...system`, and set `base = systemEnv()` in the launcher.
- [ ] **Step 4: Run `node --test tests/app-env.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(cli): children on Windows get SystemRoot, TEMP and the profile folders`.

### Task 3: npm and the installed copy without `.cmd`

On Windows `npm` is `npm.cmd`, and Node refuses to spawn a `.cmd` without a shell. `runtimeBin` (`.bin/canonspec`) is a shell shim there.

**Files:**
- Create: `apps/cli/lib/npm.mjs`
- Modify: `apps/cli/lib/self-install.mjs` (`installIntoRuntime`, `runInstalled`), `apps/cli/lib/commands.mjs` (`npmInstall`, `runUpgrade`)
- Test: `apps/cli/tests/npm.test.mjs`, `apps/cli/tests/self-install.test.mjs`, `apps/cli/tests/commands.test.mjs`

**Interfaces:**
- Produces: `npmCommand({ platform = process.platform, env = process.env, execPath = process.execPath, exists = existsSync }) -> { command: string, args: string[] }`. POSIX: `{ command: 'npm', args: [] }`. win32: if `env.npm_execpath` ends in `.js` or `.cjs` and exists, `{ command: execPath, args: [env.npm_execpath] }`. Else, if `<dirname(execPath)>\node_modules\npm\bin\npm-cli.js` exists, the same shape with that path. Else it throws `Could not find npm next to Node in <dir>. Reinstall Node 22.12 or newer, or run the canonspec-setup skill again.`
- Produces: `runtimeScript(paths) -> string`, which is `<runtime>/node_modules/canonspec/bin/canonspec.mjs`. `runInstalled` runs `process.execPath runtimeScript(paths) ...argv` on every platform; it is equivalent on POSIX.
- Changes: `runUpgrade` gains `platform = process.platform` and `stop = stopServer`. On win32 with no team it calls `await stop(paths)` **before** `install(args)`. If npm then fails, it throws `npm install failed (<status>); the server was stopped and the next MCP call starts the installed version again`.

- [ ] **Step 1: Write the failing tests.**
  - `npmCommand`: three cases (npm_execpath found, npm-cli.js beside node, neither found → the exact message).
  - `runInstalled runs the installed script with this node`: fake `run` records `[process.execPath, [runtimeScript(paths), 'status']]`.
  - `windows upgrade stops the server before npm install`: with `platform:'win32'`, the fake `stop` and `install` push to one array, and the order is `['stop', 'install']`.
  - `macOS upgrade installs first, then stops` (the current order).
- [ ] **Step 2: Run the three test files.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement the change.** Route `installIntoRuntime` and `npmInstall` through `npmCommand` (`run(command, [...args, ...npmArgs], { stdio, windowsHide: true })`).
- [ ] **Step 4: Run `pnpm --filter canonspec test`.** Expected: PASS (the dist-dependent tests skip as before).
- [ ] **Step 5: Commit** `fix(cli): run npm and the installed copy through node, stop before upgrading on Windows`.

### Task 4: Stopping children without signals, hidden windows

**Files:**
- Modify: `apps/cli/lib/child.mjs`, `apps/cli/lib/renderer.mjs`, `apps/cli/lib/bridge.mjs` (`spawnLauncherProcess`)
- Test: `apps/cli/tests/child.test.mjs`, `apps/cli/tests/renderer.test.mjs`

**Interfaces:**
- Produces (child.mjs): `stopProcess(child, exited, { graceMs, platform = process.platform, killTree = taskkillTree }) -> Promise<void>`. POSIX: SIGTERM, then SIGKILL after `graceMs` (as today). win32: if `child.connected`, `child.disconnect()` (Next and realtime exit through `EXIT_WITH_LAUNCHER`; renderer-child already exits on `disconnect`), else `child.kill()`. After `graceMs` it calls `killTree(child.pid)`.
- Produces: `taskkillTree(pid)` runs `spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })`.
- `spawnLogged().stop` and the renderer's `stop` both use `stopProcess`. Every `spawn` in child.mjs, renderer.mjs (install, probe, renderer) and bridge.mjs gets `windowsHide: true`. The bridge keeps `detached: true`.

- [ ] **Step 1: Write the failing tests.** `windows stop disconnects an IPC child and it exits on its own`: spawn a real node child with `ipc` that exits on `disconnect`; `stopProcess` with `platform:'win32'` resolves and `killTree` is never called. `windows stop kills the tree when the child ignores disconnect`: the child ignores `disconnect`; with `graceMs: 200`, `killTree` is called with its pid (the fake kills it with `child.kill()`).
- [ ] **Step 2: Run `node --test tests/child.test.mjs`.** Expected: FAIL.
- [ ] **Step 3: Implement the change.**
- [ ] **Step 4: Run `node --test tests/child.test.mjs tests/renderer.test.mjs tests/bridge.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(cli): stop children through IPC on Windows and never show a console window`.

### Task 5: Process identity on Windows

`processIdentity` returns null on Windows today because `ps` is missing. A stale lock whose pid was reused would then count as alive forever.

**Files:**
- Modify: `apps/cli/lib/state.mjs`
- Test: `apps/cli/tests/state.test.mjs`

**Interfaces:**
- Changes: `processIdentity(pid, { platform, readFile, ps, winStart = windowsStartTime })`. On win32 it returns `win:<ISO UTC start time>`, or null when `winStart` returns null.
- Produces: `windowsStartTime(pid) -> string | null`. It runs `powershell.exe -NoProfile -NonInteractive -Command "(Get-Process -Id <pid> -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')"` with `windowsHide: true`, `timeout: 5000` and `encoding: 'utf8'`, and returns the trimmed output or null. Results are cached per pid for 2 s in a module `Map`, because the bridge polls `liveLockHolder` every 250 ms.

- [ ] **Step 1: Write the failing tests.** `processIdentity on Windows is the start time PowerShell reports`: `{ platform:'win32', winStart: () => '2026-11-16T01:02:03.0000000Z' }` gives `'win:2026-11-16T01:02:03.0000000Z'`, and `winStart: () => null` gives null. `a Windows lock whose pid now has another start time is stale`: build the lock with a recorded `win:` identity that differs from what the injected identity reports now, then check that the lock is judged free. Follow the pattern of the existing `Same identity scheme as this platform records, different process` test and inject through the same seam it uses.
- [ ] **Step 2: Run `node --test tests/state.test.mjs`.** Expected: FAIL.
- [ ] **Step 3: Implement the change.** Add a comment beside `PRIVATE`: modes are ignored on Windows, and `%USERPROFILE%` is private to the user by its default ACL (spec §7.5).
- [ ] **Step 4: Run `node --test tests/state.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(cli): tell a reused pid from the launcher on Windows`.

### Task 6: Stopping the launcher over HTTP on Windows

`stopServer` sends SIGTERM, which on Windows is TerminateProcess: the cleanup (Postgres, server.json, lock) would never run.

**Files:**
- Modify: `apps/cli/lib/front-proxy.mjs`, `apps/cli/lib/launcher.mjs`, `apps/cli/lib/server-control.mjs`
- Test: `apps/cli/tests/front-proxy.test.mjs`, `apps/cli/tests/launcher.test.mjs` (dist-free part)

**Interfaces:**
- Changes: `createFrontProxy({ ..., stopKey = null, onStop = () => {} })`. When `stopKey` is set, `POST /__canonspec/stop` with header `x-canonspec-stop` equal to `stopKey` (compared with `timingSafeEqual` on equal-length buffers) answers `202 {"stopping":true}` and calls `onStop()`. A missing or wrong header gets `403`. The Host check runs first, as for every request. The request is never activity. With `stopKey` null (team), the path is proxied like any other.
- The launcher passes `stopKey: secrets.key, onStop: () => requestStop('stop request')` for local mode only.
- Changes: `stopServer(paths, { platform = process.platform, fetchImpl = fetch, holder = liveLockHolder })` (`holder` is the seam the test fakes). POSIX is unchanged. On win32, with `pid` matching as today, it reads `port` and `key` from server.json and POSTs every 250 ms until it gets a 202 or the 60 s deadline passes. It retries while `port` is unset (the launcher is still starting) or the connection is refused. It then waits for the lock as today and never calls `process.kill`.

- [ ] **Step 1: Write the failing tests.**
  - `the stop request needs the key and calls onStop`: 403 without the header, 403 with a wrong one, 202 with the right one, and `onStop` called once.
  - `team proxy has no stop route`: with `stopKey: null`, the POST reaches the fake Next upstream.
  - `windows stopServer retries until the launcher accepts the stop request`: a fake `fetchImpl` fails twice with ECONNREFUSED, then returns 202. The lock holder is a fake whose `liveLockHolder` stops after the third call. `process.kill` is spied and never called.
- [ ] **Step 2: Run `node --test tests/front-proxy.test.mjs tests/launcher.test.mjs`.** Expected: FAIL.
- [ ] **Step 3: Implement the change.**
- [ ] **Step 4: Run `node --test tests/front-proxy.test.mjs tests/launcher.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): stop the local server through the front proxy on Windows`.

### Task 7: Postgres through `pg_ctl` on Windows

embedded-postgres stops Postgres with `taskkill /f` on Windows (crash recovery on every idle stop). It also spawns `postgres.exe` directly, which refuses to run with an admin token. `pg_ctl` shuts down cleanly and drops admin rights itself.

**Files:**
- Modify: `apps/cli/lib/postgres.mjs`
- Test: `apps/cli/tests/postgres.test.mjs`

**Interfaces:**
- Consumes: `taskkillTree(pid)` from Task 4 (the default `killTree`).
- Produces: `windowsPgCtl() -> Promise<string>`. It resolves `@embedded-postgres/windows-x64` relative to `embedded-postgres` (`createRequire(require.resolve('embedded-postgres'))`), imports it by file URL and returns its `pg_ctl` export.
- Produces: `pgCtlArgs(action, { pgData, port, logFile }) -> string[]`:
  - `'start'` → `['start', '-D', pgData, '-w', '-t', '60', '-l', logFile, '-o', '-p <port> -c listen_addresses=127.0.0.1']`
  - `'stop'` → `['stop', '-D', pgData, '-m', 'fast', '-w', '-t', '30']`
  - `'status'` → `['status', '-D', pgData]`
- Produces: `stopWindowsPostgres({ pgData, run, killTree }) -> Promise<void>`. It runs `pg_ctl stop`. A non-zero exit reads the pid from `postmaster.pid` and calls `killTree(pid)`.
- Changes: `startPostgres(paths, { port, password, platform = process.platform, run = spawnSync })`. On win32, initialise still goes through `EmbeddedPostgres.initialise()` (initdb), with `TEMP` and `TMP` (not only `TMPDIR`) pointed at the private directory in the `withEnv` patch. Start goes through `run(pgCtl, pgCtlArgs('start', …), { windowsHide: true })`, `ensureDatabase` follows, and the returned `stop` is `stopWindowsPostgres`. POSIX is unchanged.
- Changes: on win32, `stopOrphanedPostgres` runs `pg_ctl status`. Exit 0 → `stopWindowsPostgres` and return true; otherwise return false. No `/proc` or `lsof`.

- [ ] **Step 1: Write the failing tests.**
  - `pgCtlArgs keeps a data directory with spaces as one argument`: `pgData: 'C:\\Users\\Nguyễn Văn A\\.canonspec\\pgdata'` appears unchanged as element 2 of `start`, `stop` and `status`.
  - `windows Postgres stop falls back to killing the postmaster tree`: the fake `run` returns `{ status: 1 }`, a temp `postmaster.pid` has `4242`, and `killTree` gets `4242`.
  - `windows orphan check stops only a running server`: `pg_ctl status` exit 3 → false and no stop; exit 0 → true and stop called.
- [ ] **Step 2: Run `node --test tests/postgres.test.mjs`.** Expected: FAIL.
- [ ] **Step 3: Implement the change.**
- [ ] **Step 4: Run `node --test tests/postgres.test.mjs`.** Expected: PASS (the existing real-Postgres tests still pass on macOS).
- [ ] **Step 5: Commit** `fix(cli): start and stop Postgres with pg_ctl on Windows`.

### Task 8: Junctions instead of symlinks

**Files:**
- Modify: `apps/cli/lib/externals.mjs` (`ensureLink`, `relinkExternals`)
- Test: `apps/cli/tests/externals.test.mjs`

**Interfaces:**
- Changes: `relinkExternals(appDir, resolvePackageDir = installedPackageDir, { platform = process.platform } = {})` and `ensureLink(linkPath, target, platform)`. On win32 the target is made absolute (`resolve(dirname(linkPath), target)`; the manifest's `/` separators work in `resolve`). A directory target becomes `symlinkSync(abs, linkPath, 'junction')`, and a file target becomes `copyFileSync`. A link already in place is detected by `realpathSync(linkPath) === realpathSync(abs)`. POSIX is unchanged.

- [ ] **Step 1: Write the failing test.** `windows relinks with absolute junction targets`: run `relinkExternals` with `platform:'win32'` on a temp app (on macOS the `'junction'` type is ignored and an absolute symlink is made). Each link's `readlinkSync` is absolute and resolves to the right directory. A second run changes nothing (the mtime of the link is unchanged).
- [ ] **Step 2: Run `node --test tests/externals.test.mjs`.** Expected: FAIL.
- [ ] **Step 3: Implement the change.**
- [ ] **Step 4: Run `node --test tests/externals.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(cli): relink the app with junctions on Windows (no admin, no Developer Mode)`.

### Task 9: `cspec` on Windows, and opening the browser

**Files:**
- Create: `apps/cli/lib/shortcuts-win.mjs`
- Modify: `apps/cli/lib/shortcuts.mjs` (`linkCommands` delegates on win32; `linkMessages` Windows hint), `apps/cli/lib/commands.mjs` (`openBrowser`)
- Test: `apps/cli/tests/shortcuts-win.test.mjs`, `apps/cli/tests/commands.test.mjs`

**Interfaces:**
- Produces: `linkCommandsWindows({ paths, env, execPath, fs }) -> { dir, linked, skipped, hint }`, the same shape as `linkCommands`. `linkCommands({ ..., platform })` calls it when `platform === 'win32'`, before the uid check, and only for the runtime install (`fromRuntime` as today).
  - Candidates in order: `join(env.APPDATA, 'npm')`, then `dirname(execPath)`. Each must be on `env.PATH` (Windows `;` split, case-insensitive, trailing `\` ignored), exist and be writable.
  - Per name in `COMMAND_NAMES`, it writes two files. `<name>.cmd` (CRLF line endings):
    ```
    @echo off
    rem canonspec-shim: <paths.home>
    node "<script>" %*
    ```
    and `<name>` for Git Bash:
    ```
    #!/bin/sh
    # canonspec-shim: <paths.home>
    exec node "<script with / separators>" "$@"
    ```
    Here `<script>` is `runtimeScript(paths)` from Task 3.
  - A file that exists without the `canonspec-shim:` marker is skipped with `<file> is another program, not this install's command; left as is`. A file with the marker is rewritten if its text differs, and counts as linked.
  - No candidate → `hint` is `node "<script>"`.
- Changes: `linkMessages(result, { setup, platform = process.platform })`. On win32 a hint prints `To run canonspec from any terminal, use: <hint> (for example: <hint> status)`.
- Changes: `openBrowser(target, spawner, platform = process.platform)`. On win32 it spawns `explorer.exe [target]`, detached with `windowsHide: true`. The token stays in the file (the target is the redirect file).

- [ ] **Step 1: Write the failing tests.**
  - `writes cmd and sh shims into %APPDATA%\npm when it is on PATH`: uses temp dirs, `env.PATH` joined with `;`, and the injected `fs`. Assert the exact text and that `.cmd` uses CRLF.
  - `a shim that is not ours is skipped with a reason`: a pre-existing `canonspec.cmd` without the marker → `skipped[0].reason` matches `is another program`, and the file is unchanged.
  - `the shim quotes a script path with spaces`.
  - `no directory on PATH gives the node hint`.
  - `openBrowser uses explorer on Windows`.
- [ ] **Step 2: Run `node --test tests/shortcuts-win.test.mjs tests/commands.test.mjs`.** Expected: FAIL.
- [ ] **Step 3: Implement the change.**
- [ ] **Step 4: Run `node --test tests/shortcuts-win.test.mjs tests/shortcuts.test.mjs tests/commands.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): cspec and canonspec shims on Windows; open the UI with explorer`.

### Task 10: Smoke and CI on Windows

**Files:**
- Modify: `apps/cli/scripts/smoke.mjs`, `.github/workflows/cli-release.yml`, `.github/workflows/ci.yml`, and the CLI test files that are POSIX-only (found in Step 3)

**Interfaces:**
- smoke.mjs on win32:
  - `bin` calls become `process.execPath <pkgDir>/bin/canonspec.mjs …`.
  - npm runs through `npmCommand` (Task 3).
  - The env sets `APPDATA` to `<root>\appdata` (created, with `npm` inside) and puts `<root>\appdata\npm` first on `PATH`.
  - Step 2 asserts that `commands.dir` is that folder and that `canonspec.cmd` and `cspec.cmd` contain the script path, then runs `cmd.exe /d /s /c "cspec status"` and expects exit 0.
  - After the final stop it asserts that no `postgres.exe` runs with the smoke's `pgdata` (`pg_ctl status` exit 3).
  - It prints `longest path under runtime: <n> characters` (information only).
- cli-release.yml: add `- os: windows-latest  skip_browser: '0'` to the smoke matrix. The run step uses `shell: bash` (the `$(ls …)` form).
- ci.yml: add a `cli-windows` job, a copy of `cli` with `runs-on: windows-latest`.

- [ ] **Step 1: Update smoke.mjs.** Run it on macOS against a fresh pack (`pnpm --filter canonspec build && cd apps/cli && npm pack --pack-destination /tmp/pack && node scripts/smoke.mjs /tmp/pack/canonspec-*.tgz`). Expected: every `PASS` line as before, nothing new failing.
- [ ] **Step 2: Add the workflow changes.**
- [ ] **Step 3: Mark the POSIX-only tests with `{ skip: process.platform === 'win32' ? 'POSIX only' : false }`.** Candidates: `caddy`, `systemd`, `serve-setup`, and the `shortcuts.test.mjs` symlink tests. The rest of the list is confirmed on the user's Windows machine in Task 15 and amended there.
- [ ] **Step 4: Run `pnpm --filter canonspec test` on macOS.** Expected: PASS.
- [ ] **Step 5: Commit** `ci(cli): smoke and unit tests on windows-latest`.

### Task 11: Kit config script on Windows

**Files:**
- Modify: `apps/agent-kit/skills/canonspec-setup/scripts/config.mjs`
- Test: `apps/agent-kit/canonspec/tests/config.test.mjs`

**Interfaces:**
- Produces: `mcpCommand(cliPath) -> { command, args }`. A path ending in `.mjs` gives `{ command: 'node', args: [p, 'mcp'] }`, where `p` has every `\` turned into `/`. Anything else gives `{ command: cliPath, args: ['mcp'] }`, as today. `writeLocalMcpConfigs` uses it for all three harnesses.
- Produces: `claudeCommand({ platform = process.platform, env = process.env, exists = fs.existsSync, execPath = process.execPath }) -> { command, args }`. POSIX → `{ command: 'claude', args: [] }`. win32 → the first `claude.exe` in a PATH directory gives `{ command: <full path>, args: [] }`. Otherwise the first `claude.cmd` whose directory has `node_modules/@anthropic-ai/claude-code/cli.js` gives `{ command: execPath, args: [<cli.js>] }`. Otherwise `{ command: 'claude', args: [] }` (ENOENT → skipped, as today). Runs pass `windowsHide: true`.
- Changes: with a `.mjs` cliPath, the skipped-entry snippet for `claude` is `claude mcp remove spec-tool --scope local` followed by `claude mcp add --scope local spec-tool -- node "<p>" mcp` (no JSON quoting, so it works in PowerShell, cmd and Git Bash).
- Produces: `keyEnvLine(keyEnv, platform = process.platform)`. POSIX gives the current `export <NAME>=<paste key from Settings → API Keys>`. win32 gives `In PowerShell: [Environment]::SetEnvironmentVariable('<NAME>', '<paste key from Settings → API Keys>', 'User')`. `main` prints it in place of the hard-coded export line.

- [ ] **Step 1: Write the failing tests.**
  - `a Windows script path runs under node with forward slashes`: covers Codex TOML, OpenCode JSON and the args passed to `claude mcp add-json`.
  - `claudeCommand finds claude.exe, then an npm claude.cmd`.
  - `the Windows snippet uses claude mcp add, not add-json`.
  - `keyEnvLine on Windows is a user-level PowerShell line`.
  - The existing POSIX tests stay as they are.
- [ ] **Step 2: Run `pnpm --filter @canonspec/agent-kit test`.** Expected: FAIL.
- [ ] **Step 3: Implement the change.**
- [ ] **Step 4: Run `pnpm --filter @canonspec/agent-kit test`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(kit): canonspec-setup config script writes Windows MCP entries and key instructions`.

### Task 12: Node bootstrap script for Windows

**Files:**
- Create: `apps/agent-kit/skills/canonspec-setup/scripts/install-node.ps1`
- Modify: `.github/workflows/ci.yml` (job `kit-windows`)

**Interfaces:**
- Run as `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <skill dir>/scripts/install-node.ps1`. It works from PowerShell, cmd and Git Bash and needs no admin rights.
- Behaviour:
  1. Arch from `$env:PROCESSOR_ARCHITECTURE`: `AMD64` → `x64`, `ARM64` → `arm64` (team setup on ARM still needs Node for `config.mjs`).
  2. Target dir: `$env:LOCALAPPDATA\Programs\nodejs`.
  3. If the target's `node.exe` reports v22.12 or newer → reuse it, `installed: false`.
  4. If the target exists without the marker file `.canonspec-node` → exit 1 with `<dir> holds a Node that canonspec-setup did not install; leaving it alone.`
  5. Otherwise read `https://nodejs.org/dist/index.json` and take the first entry with `lts` not false and version 22.12.0 or newer. Download `node-<v>-win-<arch>.zip` and `SHASUMS256.txt` and check the SHA-256 with `Get-FileHash`; a mismatch exits 1 and changes nothing. Expand to a temp folder, replace the target and write `.canonspec-node`.
  6. Create `$env:APPDATA\npm` if missing.
  7. Add the target and `$env:APPDATA\npm` to the **User** `Path` through `[Environment]::GetEnvironmentVariable('Path','User')` and `SetEnvironmentVariable`: append only the missing entries (case-insensitive, trailing `\` ignored), never `setx`.
  8. Print one JSON line: `{"node":"<dir>\\node.exe","nodePosix":"/c/…/node.exe","npmCli":"<dir>\\node_modules\\npm\\bin\\npm-cli.js","version":"v22.x.y","installed":true|false,"pathAdded":[…]}`.
- CI `kit-windows` on `windows-latest`:
  - Set `LOCALAPPDATA` and `APPDATA` to `$env:RUNNER_TEMP` subfolders.
  - Run the script twice. The first run has `installed:true`, `& $out.node --version` is ≥ v22.12, and the User Path contains both folders. The second run has `installed:false` and `pathAdded:[]`.

- [ ] **Step 1: Write the script.**
- [ ] **Step 2: Add the CI job.** (It runs once the repo is pushed; Task 15 runs the same checks by hand.)
- [ ] **Step 3: Run the kit's `tests/skill-layout` and `tests/skill-size` scripts and `pnpm --filter @canonspec/agent-kit test`.** Expected: PASS.
- [ ] **Step 4: Commit** `feat(kit): per-user Node bootstrap for Windows, no admin`.

### Task 13: Setup skill, Windows branch

`SKILL.md` is 17,752 bytes and the limit is 20,000, so the Windows steps go into a reference page.

**Files:**
- Create: `apps/agent-kit/skills/canonspec-setup/windows.md`
- Modify: `apps/agent-kit/skills/canonspec-setup/SKILL.md`, `apps/agent-kit/canonspec/tests/skills.test.mjs`

**Interfaces / content decisions:**
- SKILL.md:
  - Replace "Needs macOS or Linux … (there is no Windows support)" and the "canonspec supports macOS and Linux…" paragraph. The new text says it needs Node 22.12 or newer. On Windows, follow `windows.md` (in this skill's directory) alongside each step. If `version` prints a message starting with "canonspec needs Node 22.12 or newer", show it, do not reinstall, and stop.
  - Add a row to the Local and Team verify tables: `spec-tool` fails to start → run `node --version` (Windows: also `where.exe node`). Below 22.12 → the user switches versions and restarts the harness. Not found → the harness was started before Node was on PATH: quit it fully, then reopen it.
- windows.md sections:
  1. **Which shell.** Claude Code runs commands in Git Bash and Codex in PowerShell; every command is given for both.
  2. **Node.** `node --version`:
     - Missing → ask, then run `install-node.ps1` and use its `node`/`nodePosix` and `npmCli` for the rest of this session.
     - Below 22.12 → show the version and path, and tell them to upgrade that Node: the nodejs.org installer, or `nvm install 22` / `nvm use 22` when `nvm` exists. Do not install a second Node: the machine PATH would still win.
  3. **Install** (both shells) with `"<node>" "<npmCli>" install --prefix "%USERPROFILE%\.canonspec\runtime" canonspec@latest`, using the shell's own home variable.
  4. **Run the command** as `"<node>" "<home>/.canonspec/runtime/node_modules/canonspec/bin/canonspec.mjs" <args>` in place of the `.bin/canonspec` path.
  5. **Config.** `--cli "<home>/.canonspec/runtime/node_modules/canonspec/bin/canonspec.mjs"`.
  6. **Team key.** The GUI path (Start → "Edit environment variables for your account" → New) or the PowerShell line the script prints, which the user runs themselves.
  7. **Restart.** Quit the harness completely, including the terminal or VS Code window it was started from, then reopen it.
  8. **ARM.** On Windows ARM, local mode is not available; offer team setup.
- skills.test.mjs: assert that SKILL.md mentions `windows.md`, and that windows.md contains `install-node.ps1`, `canonspec.mjs`, `SetEnvironmentVariable` and `Edit environment variables for your account`.

- [ ] **Step 1: Write the failing assertions.**
- [ ] **Step 2: Run `pnpm --filter @canonspec/agent-kit test`.** Expected: FAIL.
- [ ] **Step 3: Write `windows.md` and edit SKILL.md.**
- [ ] **Step 4: Run the kit tests and `tests/skill-size/test-skill-size.sh`.** Expected: PASS, SKILL.md under 20,000 bytes.
- [ ] **Step 5: Commit** `feat(kit): canonspec-setup walks Windows users through Node, install and keys`.

### Task 14: Docs

**Files:**
- Modify: `apps/cli/README.md` (platforms, Windows notes), `apps/agent-kit/canonspec/README.md` (Windows supported for local and team), `docs/superpowers/specs/2026-11-14-screen-spec-cli-design.md` §10 (one line: Windows added by `2026-11-16-cli-windows-design.md`)

- [ ] **Step 1: Edit the three files.**
- [ ] **Step 2: Run `node --test apps/cli/tests/repo-product-name.test.mjs`.** Expected: PASS.
- [ ] **Step 3: Commit** `docs: Windows support in the CLI and kit READMEs`.

### Task 15: Verification on the user's Windows machine

This is manual, with the user at the machine. Claude prepares each step, the user runs it and pastes the output. Every failure goes back to the owning task with a regression test.

- [ ] **Step 1: Prepare on macOS.**
  - Run `pnpm --filter canonspec build && cd apps/cli && npm pack --pack-destination <scratch>`.
  - Hand over the `.tgz` and the repo checkout (git bundle or zip).
- [ ] **Step 2: Unit tests on Windows.**
  - In the checkout, run `pnpm install --frozen-lockfile`, then `pnpm --filter canonspec test` and `pnpm --filter @canonspec/agent-kit test`.
  - Mark any further POSIX-only tests (Task 10 Step 3) and fix real failures.
- [ ] **Step 3: Smoke on Windows.** Run `node apps\cli\scripts\smoke.mjs <path>\canonspec-<v>.tgz`. All PASS lines must appear, including the Chromium render.
- [ ] **Step 4: Clean-machine run** (spec §2 criteria 1–8):
  - Use Windows Sandbox if the edition has it, or a Windows user account without Node.
  - Install Git for Windows and Claude Code, and the kit from the checkout (`apps/agent-kit/canonspec/docs/harness-install.md`).
  - Run `canonspec-setup` → local, telling the agent to install the tarball in place of `canonspec@latest`.
  - Check each criterion:
    1. Setup completes.
    2. Idle stop: wait 30 minutes, or set a shorter idle time by hand. `logs\postgres.log` must have no "database system was not properly shut down".
    3. Reboot, then MCP works again.
    4. `cspec stop` / `status` / `ui --open` / `project list` work in PowerShell and in cmd.
    5. Task Manager shows no console window and no leftover `postgres.exe`/`node.exe`/`chrome.exe` after `cspec stop`.
    6. No firewall dialog appears.
    7. Run from a terminal opened with "Run as administrator" once (Postgres must start).
    8. Codex and OpenCode, if installed.
  - Also check (final-review fixes):
    - **Brand-new terminal after a skill-only setup (C1):** after the skill's setup and the harness restart, open a brand-new PowerShell and a brand-new cmd window and run `cspec status` in each. It must work without running `init` by hand; `%APPDATA%\npm` must hold `canonspec.cmd` and `cspec.cmd`.
    - **Console window during the first start (I1):** on the very first `init` (fresh `%USERPROFILE%\.canonspec`), watch the screen and Task Manager while the database is created: no console window may appear for `initdb.exe` or anything else.
    - **Re-running setup while the server runs (I7):** with the local server running (an MCP call made), run `canonspec-setup` again against an older `cliVersion` install, or with a newer tarball: the skill must run `canonspec upgrade` (not `npm install`), which stops the server first, and the install must succeed without "EBUSY"/"EPERM" on locked files.
    - **Windows account with a non-ASCII name (I2–I4):** on an account such as `Nguyễn Văn A` (its profile folder holding non-ASCII characters), repeat the setup: the JSON line from `install-node.ps1` must decode to the right paths (I3), `cspec status` must work in cmd and PowerShell through the `.cmd` shim (I2), and the local database must start through its 8.3 short path (I4). If the volume has 8.3 names turned off, `init` must fail with the message that points at `CANONSPEC_HOME` and the team server, and setting `CANONSPEC_HOME=C:\canonspec` must then work.
- [ ] **Step 5: Team on the same machine.** Run setup → team against a reachable server. Set the key the Windows way, restart, and confirm `listProjects` works.
- [ ] **Step 6: Version switch.** With nvm-windows (if the user has it), run `nvm use 18`, then restart the harness. `spec-tool` must fail, and the skill's verify step must name Node 18 and the fix.
- [ ] **Step 7: Record the results.** Add a `## Verification` section to this plan with the date, each criterion and its outcome, then commit `docs: Windows verification results`.
