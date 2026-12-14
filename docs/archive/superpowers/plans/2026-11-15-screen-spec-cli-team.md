# Screen-spec CLI Team Mode (Phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One person SSHes into a Linux server with a domain, runs `screen-spec serve --domain spec.example.com`, answers a few questions, and gets an HTTPS Screen-spec team server (systemd, backups, isolated renderer or HTML design turned off) without nginx, basePath or hand-edited env.

**Architecture:** `serve` reuses the phase 1 launcher (embedded Postgres, Next standalone, realtime, front proxy) in a *team* profile read from `<home>/team.json`. A systemd unit runs `screen-spec __serve`. Caddy (downloaded and hash-checked at setup) terminates TLS in front of the loopback front proxy, or the operator's own nginx does (`--behind-proxy`). The renderer is the existing Docker image (published to GHCR) or HTML design is reported off. Backup/restore move to a binary-free logical format (format 2) shared by the web scripts and the CLI.

**Tech Stack:** Node ≥ 22.12 ESM (`apps/cli`, `node:test`), Next 16 app (`apps/web`, vitest), `pg` + `pg-copy-streams`, Caddy 2 binary, Docker, systemd, GitHub Actions + GHCR.

**Spec:** `docs/superpowers/specs/2026-11-14-screen-spec-cli-design.md` (Vietnamese; phase 2 = §9.13 item 2; read §4, §5, §9.7, §9.8, §9.9, §9.11, §9.12, §11, §12). Phase 1 plan for conventions: `docs/superpowers/plans/2026-11-14-screen-spec-cli-local.md`. Existing backup design: `docs/superpowers/specs/2026-10-08-instance-backup-restore-design.md`.

## Decisions this plan makes (design §11 "left to the builder")

- **D1 Backup format 2 is logical, not `pg_dump`.** Embedded Postgres ships no `pg_dump`/`pg_restore`, and a `pg_dump -Fc` archive from Postgres 18 (embedded) cannot be read by `pg_restore` 17 (the compose path), so format 1 cannot carry data between the two paths in either direction. Format 2 stores each table as `COPY ... TO STDOUT` text with its column list, all read in one `REPEATABLE READ` snapshot, so row counts are exact. Restore creates the schema by applying exactly the backup's migrations, loads the data with foreign keys dropped and re-added in one transaction, then migrates forward. The schema has no sequences, triggers or functions (checked: no `autoincrement`, no `CREATE TRIGGER/FUNCTION/SEQUENCE` in `prisma/migrations`). Web `instance:export` writes format 2 from now on; `instance:import` reads 1 and 2; the CLI reads 2 only and explains how to re-export a format 1 file.
- **D2 Caddy is downloaded by `serve`, not bundled.** One pinned Caddy 2 version, `linux-amd64` and `linux-arm64` tarballs, SHA-512 values pinned in source (not fetched from the same place as the tarball). Stored under `<home>/bin/caddy-<version>/caddy`.
- **D3 Team mode is the same data home plus `team.json`.** `serve` runs as a normal user with sudo; the systemd service runs as that user with `SCREEN_SPEC_HOME` set and `AmbientCapabilities=CAP_NET_BIND_SERVICE` so Caddy (a child) binds 80/443. The presence of `<home>/team.json` means team mode; local-only commands refuse in it.
- **D4 `serve` is Linux + systemd only.** Elsewhere it refuses with one sentence.
- **D5 Renderer image:** `ghcr.io/phucnguyen113/screen-spec-renderer:<cli version>`, built from `apps/renderer` by the release workflow; the tag equals the CLI version because Playwright client and server must match exactly. `team.json.rendererImage` overrides it.
- **D6 Restore needs the server stopped** and holds the launcher lock while it runs, so nothing starts mid-restore.
- **D7 The GitHub OAuth client secret is never a command-line argument** (argv is world-readable on Linux): hidden TTY prompt or `--github-client-secret-file <path>`.
- **D8 The team front port is fixed** (`team.json.port`, default 3911) because Caddy/nginx point at it; a taken port is an error, never a silent fallback.
- **D9 `serve` installs itself into `<home>/runtime`** when run from elsewhere (e.g. `npx`), then re-runs from there, so the unit never points into the npx cache.

## Global Constraints

- Node `>=22.12`; `apps/cli` stays plain `.mjs` (no TypeScript in `lib/`); CLI tests are `node:test`, run with `--test-concurrency=1`.
- `screen-spec serve` runs on Linux with systemd only. Refusal text: `screen-spec serve runs on a Linux server with systemd.`
- The CLI wraps the **same** app, migrations and env names as the from-source path (design §4). App changes in this phase are limited to: renderer status `disabled` (Task 4) and backup format 2 (Tasks 1–2).
- Never run Chromium on a team server's host. Team renderer = the Docker image only, published on `127.0.0.1` only, with the compose file's isolation flags (`docker-compose.yml` `renderer:` service).
- `server.json` and `team.json` are mode 0600; the data home and its subdirectories 0700. The GitHub client secret never appears in argv, stdout, stderr or `logs/`. API keys never pass through an agent (kit rule).
- The front proxy listens on `127.0.0.1` only. In team mode it accepts `Host` equal to the configured domain (and the canonical `127.0.0.1:<port>` for health checks); everything else 403.
- `SCREEN_SPEC_LOCAL` and `SCREEN_SPEC_UI_TOKEN` are never set in team mode.
- Root domain or subdomain only; no basePath (design §5).
- Tests never touch the real `~/.screen-spec`, never write under `/etc`, never call real `sudo`/`systemctl`/`docker`/network: those go through injected `run`/`spawn`/`fetch` parameters. Real Docker/Caddy appear only in `scripts/smoke.mjs`.
- `apps/web` is a Next version with breaking changes: read `apps/web/AGENTS.md` before touching app code. The web unit suite (`pnpm --filter web test:unit`) needs `apps/web/.env` and the Postgres from `docker compose up -d`; it was fully green at `c4e05a3`. Do not run the unit and MCP suites at the same time.
- Never push, tag or `npm publish`. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- **Re-running `serve` on a configured server** (to repair or change one value) must keep `server.json` secrets, the database, the GitHub values and the admin list as defaults, and only change what was asked → Task 9 test `rerun keeps existing values`.
- **Ports 80/443 already held** (nginx, as on the user's current EC2) without `--behind-proxy` → setup stops before installing anything and says to stop that server or use `--behind-proxy` → Task 9 test `ports in use`.
- **Docker installed but unusable by the service user** (not in the `docker` group: permission denied on the socket) → renderer status `disabled`, a log line saying why, everything else serves → Task 7 test `docker unusable`, Task 8 test.
- **Restoring a backup the CLI cannot take** (format 1, or made by a newer version with unknown migrations) → refused before anything is changed, with what to do → Task 3 tests.
- **Domain typed as a URL or with odd case** (`https://Spec.Example.com/`, trailing dot, port, IP, `localhost`) → normalized to `spec.example.com` or refused with one sentence → Task 5 `normalizeDomain` tests.

---

### Task 1: Logical table dump and manifest format 2 (web)

**Files:**
- Create: `apps/web/src/lib/instance-backup/logical.ts`, `apps/web/src/lib/instance-backup/migrations.ts`
- Modify: `apps/web/src/lib/instance-backup/manifest.ts`, `apps/web/package.json` (add `pg-copy-streams` to `dependencies`, `@types/pg-copy-streams` to `devDependencies`)
- Test: `apps/web/tests/unit/instance-backup/logical.test.ts`, `apps/web/tests/unit/instance-backup/manifest.test.ts`, `apps/web/tests/unit/instance-backup/migrations.test.ts`

**Interfaces:**
- Produces (`manifest.ts`):
  - `MANIFEST_FORMAT_VERSION = 2` (what export writes); `type ManifestV1` (today's schema, `formatVersion: 1`), `type ManifestV2`, `type Manifest = ManifestV1 | ManifestV2`.
  - `ManifestV2 = { formatVersion: 2; createdAt: string; postgresServerVersion: string; migrations: string[]; tables: TableEntry[]; uploads: ManifestFile[]; warnings: string[] }`, `TableEntry = { name: string; columns: string[]; rows: number; file: string; sha256: string; bytes: number }`, `file` is always `data/<name>.copy`.
  - `parseManifest(json: string): Manifest`: unknown `formatVersion` → `BackupError` "Unsupported backup formatVersion N: this tool supports versions 1 and 2. …". A v2 `file` that is not `data/<name>.copy` for its own `name` → `BackupError`.
- Produces (`logical.ts`):
  - `dumpTables(client: Client, dataDir: string): Promise<{ migrations: string[]; tables: TableEntry[] }>`
  - `loadTables(client: Client, dataDir: string, tables: TableEntry[]): Promise<void>`
- Produces (`migrations.ts`): `applyMigrations(client: Client, migrationsDir: string, names: string[]): Promise<void>` — creates `_prisma_migrations` if absent (same DDL as `apps/cli/lib/migrate.mjs`), applies each named `migration.sql` in the given order, one transaction each, recording the row exactly as `apps/cli/lib/migrate.mjs` does (checksum = sha256 hex of the file bytes). A name without `<dir>/<name>/migration.sql` → `BackupError`. (The CLI keeps its own whole-directory runner for the launcher; this one applies a chosen list.)
- Consumes: `Client`, `withClient` from `db-checks.ts`; `BackupError` from `errors.ts`; `sha256File` from `archive.ts`.

- [ ] **Step 1: Write the failing tests**

`manifest.test.ts` (add): `parses a format 2 manifest`, `rejects formatVersion 3 naming versions 1 and 2`, `rejects a table file outside data/<name>.copy` (e.g. `../x`, `data/Other.copy`), and keep every format 1 test passing.

`migrations.test.ts` (DB harness used by `db-checks.test.ts`, fresh schema per test): `applies only the named migrations in order` (apply the first 3 names of `prisma/migrations` → `_prisma_migrations` has exactly those 3 rows with sha256 checksums equal to the files'), `refuses an unknown name and applies nothing`.

`logical.test.ts` (same harness; apply all migrations, seed through SQL):
- `round-trips every column type`: rows holding text with `\t`, `\n`, `\\`, `\N` literal text, NULL, JSON, a timestamp with microseconds, an array column if the schema has one; dump → reset schema → `applyMigrations(all)` → `loadTables` → `SELECT` equals the original rows.
- `counts rows in the dump snapshot`: a row inserted from a second connection after `dumpTables` has opened its transaction is in neither the file nor `rows` (use a hook or insert between table reads — the test controls ordering by inserting before the call and asserting `rows` equals the file's line count for every table).
- `loads tables whose foreign keys point at later tables` (child rows loaded before parents by name order) and `a self-referencing row`.
- `loads by column name`: target table created with the same columns in a different physical order (drop and recreate one table in the test) → values land in the right columns.
- `rolls back everything on a bad row`: a data file with a row whose foreign key has no parent → `BackupError` naming the table, and every table is still empty afterwards, and the foreign keys are all present again (`pg_constraint` count unchanged).
- `skips _prisma_migrations` (not in `tables`; its names come back in `migrations`, only finished and not rolled back, ordered by `started_at`, same as `appliedMigrations`).

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter web exec vitest run tests/unit/instance-backup/manifest.test.ts tests/unit/instance-backup/logical.test.ts tests/unit/instance-backup/migrations.test.ts`
Expected: FAIL (`logical.ts` / `migrations.ts` not found; format 2 rejected).

- [ ] **Step 3: Implement**

`dumpTables`: `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`; tables = `listPublicTables` minus `_prisma_migrations`, sorted; columns from `pg_attribute` (`attnum > 0 AND NOT attisdropped`, order by `attnum`); for each table stream `COPY "<t>" ("<c1>", …) TO STDOUT` (pg-copy-streams `to`) into `dataDir/<t>.copy` via `stream/promises.pipeline`, then `SELECT count(*)` in the same transaction; `COMMIT`. Quote identifiers with a helper that doubles `"`. Hash with `sha256File`.

`loadTables`: one transaction. Read every foreign key of public tables (`SELECT conrelid::regclass, conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`), `ALTER TABLE … DROP CONSTRAINT` each, `COPY "<t>" (cols) FROM STDIN` (pg-copy-streams `from`) from each file, re-add each constraint with its saved definition, `COMMIT`. On any error `ROLLBACK` and throw `BackupError` naming the table being loaded (or "re-adding foreign keys" with the constraint name). Never put row data in the message.

- [ ] **Step 4: Run them to verify they pass**

Run: same command as Step 2. Expected: PASS, no warnings in the output.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/instance-backup apps/web/tests/unit/instance-backup apps/web/package.json pnpm-lock.yaml
git commit -m "feat(web): logical table dump and backup manifest format 2"
```

### Task 2: Export writes format 2, import reads formats 1 and 2 (web)

**Files:**
- Modify: `apps/web/src/lib/instance-backup/export.ts`, `apps/web/src/lib/instance-backup/import.ts`, `apps/web/scripts/instance-export.ts`, `apps/web/scripts/instance-import.ts`
- Test: `apps/web/tests/unit/instance-backup/roundtrip.test.ts` (and `cli.test.ts` if it pins export flags)

**Interfaces:**
- Consumes: Task 1 (`dumpTables`, `loadTables`, `applyMigrations`, `Manifest`).
- Produces:
  - `ExportOptions` loses `pg` (no Postgres tools are needed to export). `exportInstance(o): Promise<ExportResult>`; `ExportResult` loses `liveExport`.
  - `ImportOptions` gains `formats?: (1 | 2)[]` (default `[1, 2]`) and `finishMigrations?: () => Promise<void>`; `webRoot` becomes optional. When `finishMigrations` is absent, import uses today's `migrateDeploy(webRoot, url)` and throws if `webRoot` is also absent. `pg` is only required for format 1.
  - A format not in `formats` → `BackupError` before anything is changed; message for format 1 excluded: `This backup is format 1 (made with pg_dump by an older Screen-spec). Update the old server's code, run "pnpm instance:export" there again, and restore the new file.`

- [ ] **Step 1: Write the failing tests** (in `roundtrip.test.ts`)

- `format 2 round trip`: seed project/screen/design + PNG → `exportInstance` (no `pg`) → archive contains `manifest.json` (formatVersion 2), `data/*.copy`, `uploads/…`, and no `db.dump` → `importInstance` into the restore database → row counts and image sha256 equal.
- `format 2 import onto newer code`: export, then import with a `migrationsDir` containing one extra fake migration (copy `prisma/migrations` to a temp dir and add `29990101000000_extra/migration.sql` with `ALTER TABLE "Project" ADD COLUMN "extraTest" text`) and `finishMigrations` that calls `applyMigrations` for the remaining names → succeeds; the column exists; data intact.
- `format 2 tampered data file` (flip one byte in `data/Project.copy` inside the archive) → checksum refusal, target untouched.
- `format 2 row count mismatch` (edit `rows` in the manifest and recompute nothing else) → error after load, message says the restore is incomplete.
- `formats: [2] refuses a format 1 archive` with the exact message above (build the format 1 archive in the test with today's `runPgDump` path, or skip with a reason when no `pg_dump`, as the existing format 1 tests do).
- Keep the existing format 1 import tests green (they now build their archive with a test helper instead of `exportInstance`).

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter web exec vitest run tests/unit/instance-backup`
Expected: FAIL on the new cases.

- [ ] **Step 3: Implement**

Export steps become: 1 check database (server version only), 2 staging dir, 3 `dumpTables` into `staging/data`, 4 copy images, 5 check designs have images, 6 write manifest v2 + pack, 7 done. Images are still copied after the database snapshot (same reason as today).

Import: steps 1–2 as today, verifying `data/*.copy` checksums for format 2 (`db.dump` for format 1). Format 1 keeps its current path unchanged (pg tools, steps 3–12). Format 2 path: app-stopped check, empty-target check, `--force` reset, then `applyMigrations(manifest.migrations)`, `loadTables`, compare `count(*)` per table with `tables[].rows` (any difference is an error: the dump was one snapshot), install images, `finishMigrations()` (or `migrateDeploy`), check design images. Failure messages after the schema is created say: re-run with `--force`.

Scripts: `instance-export.ts` no longer needs `--docker-container`; when passed, print `--docker-container is no longer needed for export; ignoring it.` and continue. Its final advice line about stopping the app goes (the snapshot is consistent). `instance-import.ts` unchanged except passing nothing new.

- [ ] **Step 4: Run to verify pass**

Run: `pnpm --filter web exec vitest run tests/unit/instance-backup` then `pnpm --filter web exec tsc --noEmit`
Expected: PASS; no type errors.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/instance-backup apps/web/scripts apps/web/tests/unit/instance-backup
git commit -m "feat(web): instance export writes format 2; import reads formats 1 and 2"
```

### Task 3: `screen-spec backup` and `screen-spec restore`

**Files:**
- Create: `apps/cli/scripts/bundle-backup.mjs`, `apps/cli/scripts/backup-entry.mjs`, `apps/cli/lib/backup.mjs`, `apps/cli/lib/db-url.mjs`
- Modify: `apps/cli/scripts/build-app.mjs` (bundle `dist/backup.mjs`, add its inputs to the notices), `apps/cli/lib/postgres.mjs` (use `embeddedDatabaseUrl`), `apps/cli/lib/commands.mjs` (commands, value flags), `apps/cli/lib/paths.mjs` (nothing new unless needed)
- Test: `apps/cli/tests/backup.test.mjs`, `apps/cli/tests/commands.test.mjs` (arg parsing)

**Interfaces:**
- Consumes: Task 2 `exportInstance`, `importInstance` (bundled); phase 1 `ensureServer`, `serverStatus`, `liveLockHolder`, `acquireLock`, `ensureSecrets`, `startPostgres`. Team config does not exist yet (Task 5): `runBackup`/`runRestore` take `team` (`TeamConfig | null`, only `databaseUrl` is read) as a parameter, `commands.mjs` passes `null`, and Task 8 passes `readTeamConfig(paths)` and adds the team-mode messages.
- Produces:
  - `bundleBackup(outfile: string): Promise<string[]>` (esbuild, platform node, format esm, `pg` external, everything else bundled; returns metafile input paths). `backup-entry.mjs` re-exports `exportInstance`, `importInstance` from `../../web/src/lib/instance-backup/{export,import}.ts`.
  - `embeddedDatabaseUrl(port: number, password: string): string` in `db-url.mjs` (same string `startPostgres` returns today; `postgres.mjs` uses it).
  - `runBackup({ paths, outDir, databaseUrl, print }): Promise<{ file: string; bytes: number }>` and `runRestore({ paths, archive, force, distDir, team, print, startDb }): Promise<void>` in `lib/backup.mjs`. `startDb` defaults to embedded Postgres (or `team.databaseUrl` when set) and returns `{ databaseUrl, stop }`.
  - Commands: `backup [--out <dir>]`, `restore <file> [--force]`. `parseArgs` accepts `--name value` and `--name=value` for names in `VALUE_FLAGS = ['out', 'domain', 'admin', 'github-client-id', 'github-client-secret-file', 'database-url', 'port']`; a value flag without a value → usage error.

Behaviour (the team-mode branches below are written here but only reachable once Task 8 passes a team config):
- `backup`: local mode → `ensureServer` (starts it if needed); team mode → `serverStatus` must be running, else `The team server is not running. Start it: sudo systemctl start screen-spec`. Database URL = `team.databaseUrl` or `embeddedDatabaseUrl(state.pgPort, state.dbPassword)`. Output defaults to the current directory. Prints `Backup written: <file> (<size>)` and, once: `It holds every spec, design image and sign-in record: keep it private.`
- `restore`: refuses while a launcher holds the lock: local `Stop the server first: screen-spec stop`; team `Stop the server first: sudo systemctl stop screen-spec`. Takes the lock itself for the whole restore. Calls `importInstance` with `formats: [2]`, `migrationsDir: <distDir>/migrations`, `uploadsRoot: paths.uploads`, `finishMigrations: async () => {}` (the launcher migrates the rest on its next start). Prints the result and this checklist: start the server (`screen-spec start` / `sudo systemctl start screen-spec`); Figma tokens saved on another server were encrypted with that server's key, so their owners reconnect Figma; people signed in on another server sign in again.

- [ ] **Step 1: Write the failing tests** (`backup.test.mjs`; builds the bundle into a temp dir with `bundleBackup` in `before`; embedded Postgres in a temp `SCREEN_SPEC_HOME` like `postgres.test.mjs`; migrations from `apps/web/prisma/migrations`)
  - `backup then restore into a fresh home`: migrate home A, insert a `Project` row and an upload file, `runBackup` → `runRestore` into home B → the row and the file are there.
  - `restore refuses while a launcher holds the lock` (acquire the lock in the test) with the local message; nothing changed.
  - `restore refuses a format 1 archive` (fixture: a tar.gz with a format 1 `manifest.json` and an empty `db.dump`) with the Task 2 message.
  - `restore refuses a backup with unknown migrations` (manifest lists `29990101000000_future`) and the target stays empty.
  - `restore into a non-empty home needs --force`; with `force: true` it succeeds and the old uploads directory is renamed `uploads.bak-*`.
  - `backup file is mode 0600`.
  - `commands.test.mjs`: `parseArgs` handles `--out dir`, `--out=dir`, boolean flags, and a missing value.

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter screen-spec exec node --test --test-concurrency=1 tests/backup.test.mjs tests/commands.test.mjs`
Expected: FAIL (`lib/backup.mjs` missing).

- [ ] **Step 3: Implement** per the interfaces. `lib/backup.mjs` imports `../dist/backup.mjs` lazily (inside the functions) and takes a `bundle` parameter defaulting to that import so tests pass the temp bundle. `restore` imports `postgres.mjs` lazily (exit-hook rule from phase 1).

- [ ] **Step 4: Run to verify pass**

Run: same as Step 2, then `pnpm --filter screen-spec test` and `pnpm --filter screen-spec build && node apps/cli/scripts/dist-guard.mjs` (if dist-guard is not already part of build).
Expected: PASS; `dist/backup.mjs` exists; THIRD_PARTY_NOTICES lists `zod` and `pg-copy-streams`.

- [ ] **Step 5: Commit**

```bash
git add apps/cli
git commit -m "feat(cli): screen-spec backup and restore (format 2)"
```

### Task 4: Renderer status `disabled` (web)

**Files:**
- Modify: `apps/web/src/lib/design-ingest/html/config.ts`, `apps/web/src/lib/design-ingest/html/render.ts`, `apps/web/src/lib/design-ingest/html/ingest-messages.ts`, `apps/web/src/lib/design-ingest/web-route.ts`, `apps/web/src/lib/design-upload-client.ts`, the import page that builds upload labels (`src/app/[locale]/projects/[projectId]/screens/[screenId]/import/page.tsx`), `apps/web/messages/{en,vi,ja}.json`
- Test: the existing unit tests that cover `readRendererStatus`, `ingest-messages`, `design-upload-client` (find with `grep -rl "readRendererStatus\|rendererDownloadReason\|errorRendererDownloading" apps/web/tests`)

**Interfaces:**
- Produces: `RendererStatus = 'downloading' | 'ready' | 'failed' | 'disabled'`; `RENDERER_DISABLED_MESSAGE` (exact copy below); `rendererDownloadReason(error)` returns `'downloading' | 'failed' | 'disabled' | null`; the web 503 body carries `rendererReason: 'disabled'`; the upload client shows `errorRendererDisabled`.
- Consumed by: Task 7/8 (the launcher writes `disabled` to the status file).

Exact copy:
- `RENDERER_DISABLED_MESSAGE` = `HTML designs are turned off on this server: it has no isolated renderer (Docker). Ask the person who runs the server to install Docker.`
- `errorRendererDisabled` en = same sentence; vi = `Design HTML đang tắt trên server này vì chưa có renderer cách ly (Docker). Hãy nhờ người quản lý server cài Docker.`; ja = `このサーバーには分離されたレンダラー（Docker）がないため、HTML デザインは無効です。サーバー管理者に Docker のインストールを依頼してください。`

- [ ] **Step 1: Write the failing tests**: `readRendererStatus` returns `'disabled'` for a file holding `disabled\n`; `render` refuses with `renderer_unavailable` carrying `RENDERER_DISABLED_MESSAGE` when the status is `disabled` (without trying to connect); `ingestErrorMessage` and the MCP refusal show that sentence and no details; the web route answers 503 with `rendererReason: 'disabled'`; the upload client maps it to `errorRendererDisabled`.
- [ ] **Step 2: Run to verify failure**: `pnpm --filter web exec vitest run <those files>` → FAIL.
- [ ] **Step 3: Implement.** When the status is `disabled`, `render.ts` refuses before `chromium.connect` (there is nothing to connect to).
- [ ] **Step 4: Run to verify pass**: same command, plus `pnpm --filter web exec tsc --noEmit` → PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(web): say HTML design is off when a team server has no renderer"`

### Task 5: Team config, app environment builder, front proxy public host

**Files:**
- Create: `apps/cli/lib/team-config.mjs`, `apps/cli/lib/app-env.mjs`
- Modify: `apps/cli/lib/paths.mjs` (`teamFile: <home>/team.json`, `caddy: <home>/caddy`, `bin: <home>/bin`), `apps/cli/lib/front-proxy.mjs`, `apps/cli/lib/launcher.mjs` (build child env with `appEnvironment`; local behaviour unchanged)
- Test: `apps/cli/tests/team-config.test.mjs`, `apps/cli/tests/app-env.test.mjs`, `apps/cli/tests/front-proxy.test.mjs`

**Interfaces:**
- Produces (`team-config.mjs`):
  - `TeamConfig = { version: 1, domain: string, proxy: 'caddy' | 'external', port: number, adminLogins: string[], githubClientId: string, githubClientSecret: string, databaseUrl?: string, rendererImage?: string, test?: { tls: 'internal', httpPort: number, httpsPort: number } }` (`test` is for `scripts/smoke.mjs` only; the wizard never writes it).
  - `normalizeDomain(input: string): string` — trims, lowercases, strips one `https://`/`http://` prefix, one trailing `/`, one trailing `.`; then refuses (throws `Error` with one sentence) anything with a port, path, `*`, an IP literal, `localhost`, no dot, a label outside `[a-z0-9-]{1,63}` or starting/ending with `-`, or total length > 253.
  - `validateTeamConfig(raw: unknown): TeamConfig` (throws naming the first bad field; `port` 1024–65535; GitHub logins match `^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`; `databaseUrl` scheme `postgres:` or `postgresql:`).
  - `readTeamConfig(paths): TeamConfig | null` (null when the file is absent; throws `<file> is not a valid team config: …` when unreadable or invalid — never treated as absent). `writeTeamConfig(paths, config): TeamConfig` (validates, writes 0600 via temp file + rename, like `writeState`).
- Produces (`app-env.mjs`): `appEnvironment({ paths, distDir, secrets, ports: { front, next, realtime, renderer }, databaseUrl, team = null }): { next: Record<string,string>, realtime: Record<string,string> }`.
  - Local (`team` null): exactly today's two env objects from `runLauncher` (pin them in a test before refactoring).
  - Team: shared = `PATH`, `HOME`, `NODE_ENV=production`, `HOSTNAME=127.0.0.1`, `DATABASE_URL`, `NEXTAUTH_URL=https://<domain>`, `NEXTAUTH_SECRET`, `FIGMA_TOKEN_ENCRYPTION_KEY`, `UPLOADS_DIR`, `RENDERER_WS_URL`, `RENDERER_STATUS_FILE`, `FIGMA_PLUGIN_DIST_DIR`, `FIGMA_PLUGIN_BUILD_ORIGIN` (same placeholder as local: the download route rebases it onto `NEXTAUTH_URL`'s origin, which is the domain), `REALTIME_PORT`, `MCP_ALLOWED_HOSTS=<domain>`, `MCP_TRUST_PROXY_HTTPS_HEADER=1` (Caddy overwrites `X-Forwarded-Proto`; the nginx snippet in Task 9 does too). `next` adds `PORT`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `ADMIN_GITHUB_LOGINS` (comma-joined). `realtime` gets none of the GitHub values. Neither gets `SCREEN_SPEC_LOCAL` or `SCREEN_SPEC_UI_TOKEN`.
- Produces (`front-proxy.mjs`): `createFrontProxy({ …, publicHost })`. With `publicHost`: accepts `Host` equal to it (case-insensitive, no port) or the canonical `127.0.0.1:<port>`; no `localhost` redirect; everything else 403; same rule for upgrades. Without it: unchanged.

- [ ] **Step 1: Write the failing tests**
  - `team-config.test.mjs`: `normalizeDomain` table: `https://Spec.Example.com/` → `spec.example.com`; `spec.example.com.` → `spec.example.com`; refused: `spec.example.com:8443`, `spec.example.com/app`, `10.0.0.1`, `[::1]`, `localhost`, `example`, `*.example.com`, `-a.example.com`, a 64-char label. `writeTeamConfig` → mode 0600 and round-trips; `readTeamConfig` on a corrupt file throws (not null); `validateTeamConfig` rejects port 80, a bad login, an `mysql:` URL.
  - `app-env.test.mjs`: `local env is unchanged` (exact objects); `team env` exact objects for a sample config; `realtime never gets the GitHub secret`; `team env never has SCREEN_SPEC_LOCAL or the UI token`.
  - `front-proxy.test.mjs`: with `publicHost: 'spec.example.com'`: `Host: spec.example.com` → proxied; `Host: SPEC.example.com` → proxied; `Host: evil.example.com` → 403; `Host: localhost:<port>` → 403 (no redirect); upgrade `/realtime` with the domain → proxied, with another host → 403; health with the canonical host → 200.
- [ ] **Step 2: Run to verify failure**: `cd apps/cli && node --test --test-concurrency=1 tests/team-config.test.mjs tests/app-env.test.mjs tests/front-proxy.test.mjs` → FAIL.
- [ ] **Step 3: Implement**; refactor `runLauncher` to call `appEnvironment` (no behaviour change in local mode).
- [ ] **Step 4: Run to verify pass**: same, then `pnpm --filter screen-spec test` → PASS (launcher tests still green where `dist/` exists).
- [ ] **Step 5: Commit**: `git commit -m "feat(cli): team config, shared child env builder, front proxy for a public host"`

### Task 6: Caddy download and process

**Files:**
- Create: `apps/cli/lib/caddy.mjs`, `apps/cli/lib/child.mjs`
- Modify: `apps/cli/lib/launcher.mjs` (move `spawnChild`/`waitForPort`/`connects` into `child.mjs` and import them; no behaviour change)
- Test: `apps/cli/tests/caddy.test.mjs`, fixture `apps/cli/tests/fixtures/caddy-fake.tar.gz` (a tarball holding a shell script named `caddy`, generated by the test itself is fine)

**Interfaces:**
- Produces (`child.mjs`): `spawnLogged(paths, name, command, args, env, { ipc = false, logFile = 'server.log' }) → { name, child, exited, running(), stop() }` (today's `spawnChild` generalised: `spawnChild(paths, name, script, env)` = `spawnLogged(paths, name, process.execPath, ['--import', EXIT_WITH_LAUNCHER, script], env, { ipc: true })`); `waitForPort(proc, port, host = '127.0.0.1')`.
- Produces (`caddy.mjs`):
  - `CADDY_VERSION` and `CADDY_SHA512 = { 'linux-x64': '<hex>', 'linux-arm64': '<hex>' }`: the latest stable Caddy 2 release that is at least two weeks old when you implement this; copy the two lines for `caddy_<v>_linux_amd64.tar.gz` and `caddy_<v>_linux_arm64.tar.gz` from that release's `caddy_<v>_checksums.txt` and note the release URL in a comment.
  - `caddyAssetUrl(platform, arch): string` (`https://github.com/caddyserver/caddy/releases/download/v<v>/caddy_<v>_linux_<amd64|arm64>.tar.gz`; throws for anything but linux x64/arm64).
  - `ensureCaddy(paths, { fetchImpl = fetch, platform = process.platform, arch = process.arch, hashes = CADDY_SHA512, run = spawnSync }): Promise<string>` → absolute path of the binary; returns at once when `<home>/bin/caddy-<v>/caddy` exists; otherwise downloads to a temp file in `<home>/bin`, checks SHA-512 **before** extracting (mismatch → delete and throw `The downloaded Caddy did not match its expected checksum; nothing was installed.`), extracts only the `caddy` entry with system `tar`, chmod 0755, renames into place.
  - `caddyfile(team: TeamConfig): string` — exact text:
    ```
    {
    	admin off
    	persist_config off
    }

    <domain> {
    	reverse_proxy 127.0.0.1:<port>
    }
    ```
    With `team.test`: the global block also has `http_port <httpPort>`, `https_port <httpsPort>`, `local_certs`.
  - `startCaddy(paths, { binary, team }): proc` — writes `<home>/caddy/Caddyfile` (0600), spawns `caddy run --config <file> --adapter caddyfile` via `spawnLogged` with env `PATH`, `HOME`, `XDG_DATA_HOME=<home>/caddy/data`, `XDG_CONFIG_HOME=<home>/caddy/config`.

- [ ] **Step 1: Write the failing tests**: `caddyAssetUrl` for linux x64/arm64 and a refusal for darwin; `caddyfile` exact text with and without `test`; `ensureCaddy` with a fake `fetchImpl` serving the fixture and `hashes` set to its real SHA-512 → binary installed 0755; second call does not fetch; wrong hash → throws the exact message and leaves no file under `<home>/bin`; `startCaddy` with `binary` = a fake script that writes its argv and env to a file → argv and `XDG_*` env as specified.
- [ ] **Step 2: Run to verify failure**: `cd apps/cli && node --test tests/caddy.test.mjs` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify pass**: same, then `pnpm --filter screen-spec test` → PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(cli): download a pinned, hash-checked Caddy and run it"`

### Task 7: Docker renderer for team servers

**Files:**
- Create: `apps/cli/lib/renderer-docker.mjs`
- Test: `apps/cli/tests/renderer-docker.test.mjs`

**Interfaces:**
- Consumes: Task 6 `spawnLogged`, `waitForPort`.
- Produces:
  - `RENDERER_IMAGE_REPO = 'ghcr.io/phucnguyen113/screen-spec-renderer'`; `rendererImage(version, team) = team.rendererImage ?? \`${RENDERER_IMAGE_REPO}:${version}\``; `CONTAINER_NAME = 'screen-spec-renderer'`.
  - `dockerUsable({ run = spawnSync }): { ok: true } | { ok: false, reason: string }` — `docker info --format {{.ServerVersion}}` with a 10 s timeout; `ENOENT` → reason `Docker is not installed`; non-zero with `permission denied` in stderr → `this user cannot use Docker (add it to the docker group, then restart the service)`; other → `Docker is not running`.
  - `dockerRunArgs({ image, port }): string[]` — exactly: `run --rm --init --name screen-spec-renderer -p 127.0.0.1:<port>:3100 --shm-size 1g --cap-drop ALL --security-opt no-new-privileges:true --read-only --tmpfs /tmp -e HOME=/tmp <image>`.
  - `startDockerRenderer(paths, { image, port, run = spawnSync, spawnProc = spawnLogged }): Promise<{ stop(): Promise<void>, exited }>` — writes status `downloading`, `docker pull <image>` (output to `logs/renderer.log`), `docker rm -f screen-spec-renderer` (ignore failure), spawns `docker` with `dockerRunArgs`, waits for the port, writes `ready`; any failure writes `failed`, logs why and throws. `stop()` runs `docker stop -t 10 screen-spec-renderer` then awaits the child.
  - `markRendererDisabled(paths, reason)` writes `disabled\n` to the status file and logs `HTML design is off: <reason>` to `server.log`.

- [ ] **Step 1: Write the failing tests**: `dockerRunArgs` exact array; `dockerUsable` for ENOENT / permission denied (`docker unusable` case) / daemon down / ok via fake `run`; `startDockerRenderer` with fake `run` and a fake `spawnProc` that listens on the port → status file goes `downloading` → `ready`, and the pull/rm/run order is as specified; pull failure → status `failed` and throws; `stop()` calls `docker stop -t 10 screen-spec-renderer`; `markRendererDisabled` writes `disabled`.
- [ ] **Step 2: Run to verify failure**: `cd apps/cli && node --test tests/renderer-docker.test.mjs` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify pass**: same → PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(cli): run the isolated renderer image on team servers"`

### Task 8: Launcher team profile, `__serve`, and team-mode guards

**Files:**
- Modify: `apps/cli/lib/launcher.mjs`, `apps/cli/lib/commands.mjs`, `apps/cli/lib/server-control.mjs` (status adds `mode`/`url`)
- Test: `apps/cli/tests/launcher.test.mjs` (team cases, `dist/`-gated like the existing ones), `apps/cli/tests/commands.test.mjs`

**Interfaces:**
- Consumes: Tasks 4–7.
- Produces:
  - `runLauncher({ paths, distDir, version, team = null, idleMs, preferredPort, docker = dockerUsable, caddy = { ensureCaddy, startCaddy } })`. With `team`:
    - front proxy on `team.port` exactly; `EADDRINUSE` → `Port <n> is in use; screen-spec serve needs it (team.json "port").`; `publicHost: team.domain`.
    - no idle stop; no `ensureLocalUserAndKey`.
    - database: `team.databaseUrl` when set (migrate it; never start embedded Postgres), else embedded as today.
    - renderer: `docker().ok` → `startDockerRenderer` (failure leaves the app serving, as local does); else `markRendererDisabled(paths, reason)`. Never `ensureChromium`.
    - `team.proxy === 'caddy'` → `ensureCaddy` then `startCaddy` after Next and realtime answer; Caddy exiting stops the launcher (systemd restarts it).
    - `writeState` adds `mode: 'team'`; local writes `mode: 'local'`.
  - `backup`/`restore` commands pass `readTeamConfig(paths)` to `runBackup`/`runRestore` (Task 3); test: `restore` in a team home while the lock is held prints the systemctl message.
  - Hidden command `__serve`: `readTeamConfig` (missing → `No team.json in <home>: run "screen-spec serve --domain <name>" first.`), then `runLauncher({ team })`; failures set exit code 1.
  - Team-mode guard: `init`, `start`, `stop`, `mcp`, `ui`, `project` refuse when `team.json` exists with: `This machine runs a Screen-spec team server (https://<domain>). Manage it with: sudo systemctl status|restart|stop screen-spec`.
  - `status` in team mode: text `screen-spec <v> serves https://<domain> (renderer: <status>)`; `--json` `{ running, mode: 'team', url, version, renderer }`. `logs` prints the same files plus the line `Service log: journalctl -u screen-spec`.

- [ ] **Step 1: Write the failing tests**
  - `commands.test.mjs` (no `dist/`): each guarded command in a home with a `team.json` → exit code 1 and the exact message; `status --json` with a running fake launcher state in team mode → `mode: 'team'`, `url: 'https://spec.example.com/'`; `__serve` without `team.json` → the exact message.
  - `launcher.test.mjs` (skip without `dist/`, like the existing ones): team profile with `proxy: 'external'`, embedded DB, `docker` stub returning `{ ok: false, reason: 'Docker is not installed' }`: health via `Host: spec.example.com` → `{ version }`; `Host: 127.0.0.1:<port>` health ok; `GET /api/local-session?token=x` with the domain Host → not a sign-in (no `Set-Cookie`, status not 2xx/3xx to `/`); renderer status file holds `disabled`; `server.json` has `mode: 'team'` and no idle stop after `idleMs` elapses; port taken → the exact error.
- [ ] **Step 2: Run to verify failure**: `cd apps/cli && node --test --test-concurrency=1 tests/commands.test.mjs tests/launcher.test.mjs` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify pass**: `pnpm --filter screen-spec build` then `pnpm --filter screen-spec test` → PASS including the `dist/` cases.
- [ ] **Step 5: Commit**: `git commit -m "feat(cli): team profile in the launcher, __serve, and team-mode guards"`

### Task 9: `screen-spec serve` setup wizard and systemd service

**Files:**
- Create: `apps/cli/lib/systemd.mjs`, `apps/cli/lib/serve-setup.mjs`, `apps/cli/lib/prompt.mjs`
- Modify: `apps/cli/lib/commands.mjs` (`serve` command, usage text)
- Test: `apps/cli/tests/systemd.test.mjs`, `apps/cli/tests/serve-setup.test.mjs`

**Interfaces:**
- Consumes: Task 5 (`normalizeDomain`, `validateTeamConfig`, `readTeamConfig`, `writeTeamConfig`), Task 6 `ensureCaddy`, phase 1 `ensureSecrets`, `installedUnder` (export it from `commands.mjs` or move it to `state.mjs`).
- Produces:
  - `unitFile({ user, home, nodePath, entry }): string` — exact text:
    ```
    [Unit]
    Description=Screen-spec team server
    After=network-online.target
    Wants=network-online.target

    [Service]
    Type=simple
    User=<user>
    Environment=SCREEN_SPEC_HOME=<home>
    ExecStart=<nodePath> <entry> __serve
    Restart=on-failure
    RestartSec=5
    KillMode=mixed
    TimeoutStopSec=60
    AmbientCapabilities=CAP_NET_BIND_SERVICE
    NoNewPrivileges=true

    [Install]
    WantedBy=multi-user.target
    ```
  - `installService({ unit, run }): void` — writes the unit to a private temp file, then `sudo install -m 0644 <tmp> /etc/systemd/system/screen-spec.service`, `sudo systemctl daemon-reload`, `sudo systemctl enable screen-spec`, `sudo systemctl restart screen-spec`; any non-zero exit throws naming the command (never the unit body).
  - `nginxSnippet(domain, port): string` — a `server { … }` block for `--behind-proxy`: `server_name <domain>`, `location /` → `proxy_pass http://127.0.0.1:<port>` with `proxy_set_header Host $host`, `proxy_set_header X-Forwarded-Proto $scheme` (set, never appended), `proxy_http_version 1.1`, `Upgrade`/`Connection` headers for WebSockets, `proxy_buffering off` (SSE), `proxy_read_timeout 3600s`, `client_max_body_size` copied from `docs/deployment.md`'s nginx config. A comment line says TLS is the operator's (certbot).
  - `createPrompt({ input, output }): { isTTY, ask(question, { defaultValue }), askSecret(question) }` (`askSecret` does not echo).
  - `runServeSetup({ paths, flags, version, argv, prompt, run, fetchImpl, platform, uid, userName, nodePath, waitHealthy }): Promise<void>`.
  - Command `serve` with flags `--domain`, `--behind-proxy`, `--admin a,b`, `--github-client-id`, `--github-client-secret-file`, `--database-url`, `--port`.

Wizard order (each failure stops with one sentence before the next step; nothing is installed until step 9):
1. `platform !== 'linux'` or `systemctl --version` fails → `screen-spec serve runs on a Linux server with systemd.` `uid === 0` → `Run this as the normal user that will own the server, not root; it asks for sudo when it needs it.`
2. Not running from `<home>/runtime` (D9) → `npm install --prefix <runtime> screen-spec@<version>`, then run `<runtime>/node_modules/.bin/screen-spec` with the same `argv` (stdio inherited) and return its exit code.
3. Existing `team.json` → its values are the defaults; flags override; prompts show defaults.
4. Domain: `--domain` or prompt → `normalizeDomain`. Print the addresses it resolves to (`dns.promises.lookup` all); none → note `<domain> does not resolve yet; HTTPS starts working once its DNS points at this server.` and continue.
5. Proxy: `--behind-proxy` → `external`; else `caddy`, and ports 80/443 must be free: `ss -Hltn "( sport = :80 or sport = :443 )"` prints nothing; otherwise `Ports 80/443 are in use (another web server, e.g. nginx). Stop it, or run again with --behind-proxy to keep it in front of Screen-spec.`
6. GitHub: print
   ```
   Create a GitHub OAuth App at https://github.com/settings/applications/new with:
     Homepage URL:                https://<domain>
     Authorization callback URL:  https://<domain>/api/auth/callback/github
   ```
   Client id from `--github-client-id` or prompt; secret from `--github-client-secret-file` (read, trimmed) or `askSecret`; no TTY and no file → `Pass --github-client-secret-file <path>: the client secret is never accepted on the command line.` Admin logins from `--admin` (comma-separated) or prompt.
7. `--database-url`: connect with `pg` and `SELECT 1` (5 s timeout); failure → `Cannot connect to the --database-url database: <pg message without the URL>`.
8. `writeTeamConfig`; `ensureSecrets(paths)`; `ensureCaddy` when `caddy`.
9. `installService(unitFile({ user: userName, home: paths.home, nodePath, entry: <runtime>/node_modules/screen-spec/bin/screen-spec.mjs }))`.
10. `waitHealthy` (default: poll `https://<domain>/__screen-spec/health` for `caddy`, `http://127.0.0.1:<port>/__screen-spec/health` with `Host: <domain>` for `external`; up to 180 s; expects `{ version }`). Timeout → print `screen-spec logs` and `journalctl -u screen-spec -n 50` hints, exit code 1, the service stays installed.
11. Print: the URL; "sign in with GitHub as <first admin>"; members create an API key in the web UI and run the kit's screen-spec-setup → team; for `external`, the `nginxSnippet`; a backup line: `Back up regularly: screen-spec backup --out ~/screen-spec-backups` and a sample crontab line.

- [ ] **Step 1: Write the failing tests**
  - `systemd.test.mjs`: `unitFile` exact text; `installService` with a fake `run` → the four commands in order, `sudo` first in each; a failing step throws naming it.
  - `serve-setup.test.mjs` (fake `run`, `prompt`, `fetchImpl`, `waitHealthy`; temp home; `argv`; `platform: 'linux'`, `uid: 1000`):
    - `refuses on darwin` / `refuses as root` (exact sentences, nothing written).
    - `self-installs when not under runtime` (fake `run` records the npm and re-run calls; returns the child's code).
    - `ports in use` (fake `ss` prints a line) → exact sentence; no `team.json`, no `install` call.
    - `secret never in argv`: full happy path with `--github-client-secret-file`; assert no recorded `run` argument and no printed line contains the secret; `team.json` 0600 holds it.
    - `no TTY and no secret file` → exact sentence.
    - `rerun keeps existing values`: existing `team.json` + `server.json` → run with only `--domain` (same) and no prompts answered (prompt returns defaults) → `team.json` equal except unchanged, `server.json` secrets byte-identical.
    - `behind-proxy prints the nginx snippet` and skips the port check and Caddy.
    - `health timeout` → exit code 1 and both hints printed.
    - `nginxSnippet` contains `proxy_set_header X-Forwarded-Proto $scheme;` and the upgrade headers.
- [ ] **Step 2: Run to verify failure**: `cd apps/cli && node --test tests/systemd.test.mjs tests/serve-setup.test.mjs` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify pass**: same, then `pnpm --filter screen-spec test` → PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(cli): screen-spec serve sets up a systemd team server"`

### Task 10: `screen-spec upgrade` on a team server

**Files:**
- Modify: `apps/cli/lib/commands.mjs` (`runUpgrade`)
- Test: `apps/cli/tests/commands.test.mjs`

**Interfaces:**
- Produces: `runUpgrade({ paths, version, install, run, waitHealthy, print })`. Team mode (team.json present): `npm install --prefix <runtime> screen-spec@latest` → `sudo systemctl restart screen-spec` → `waitHealthy` on loopback with `Host: <domain>` until it reports a version → print `Upgraded from <old> to <new>; the server restarted and migrated its database.` npm failure → the existing message, no restart. Health timeout → exit 1 with the `journalctl` hint. Local mode unchanged.

- [ ] **Step 1: Write the failing tests**: team upgrade order (install, restart, health) with fakes; npm failure → no restart; local behaviour unchanged (existing tests).
- [ ] **Step 2: Run to verify failure** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify pass**: `cd apps/cli && node --test --test-concurrency=1 tests/commands.test.mjs` → PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(cli): upgrade restarts the team service"`

### Task 11: Release: renderer image on GHCR, team and backup smoke

**Files:**
- Modify: `.github/workflows/cli-release.yml`, `apps/cli/scripts/smoke.mjs`
- Create: `apps/cli/scripts/check-renderer-version.mjs`
- Test: the smoke itself (run locally on Linux via Docker, see Step 4); `apps/cli/tests/check-renderer-version.test.mjs`

**Interfaces:**
- Produces:
  - `check-renderer-version.mjs`: exits 1 with a message unless `apps/renderer/package.json`'s `playwright-core`, the `FROM mcr.microsoft.com/playwright:v<x>` tag in `apps/renderer/Dockerfile`, and `apps/cli/package.json`'s `playwright-core` are the same exact version.
  - Workflow job `renderer-image` (ubuntu-latest, `permissions: packages: write, contents: read`): runs the check, `docker/setup-qemu-action` + `docker/setup-buildx-action`, logs in to `ghcr.io` with `GITHUB_TOKEN`, builds `apps/renderer` for `linux/amd64,linux/arm64`, pushes `ghcr.io/phucnguyen113/screen-spec-renderer:<apps/cli version>`. `publish` needs it. Pin action versions as the existing workflow does.
  - `smoke.mjs --team` (Linux only): installs the tarball into a temp runtime; writes `team.json` with `domain: 'spec.smoke.test'`, `proxy: 'caddy'`, `port: 3911`, `test: { tls: 'internal', httpPort: 18080, httpsPort: 18443 }`, fake GitHub values, `adminLogins: ['smoke']`, and `rendererImage` from `SCREEN_SPEC_SMOKE_RENDERER_IMAGE` when set; runs `screen-spec __serve` in the background; then checks: HTTPS health through Caddy (`https.request` to `127.0.0.1:18443`, `servername`/`Host` `spec.smoke.test`, `rejectUnauthorized: false`); mints an API key by calling the installed package's `lib/local-user.mjs` `ensureLocalUserAndKey` against the team database (`pgPort`/`dbPassword` from `server.json`; smoke-only use); `tools/call list_projects` over HTTPS with that key succeeds; `create_project` succeeds; `/api/local-session` does not sign in; renderer `ready` and one HTML render when the image env is set, else status `disabled`; `screen-spec backup --out <tmp>` works; stop the process.
  - Local smoke (existing mode) gains: `backup` → `stop` → `restore` into a second `SCREEN_SPEC_HOME` → `start` there → `project list` shows the project.
  - Workflow `smoke` matrix: `ubuntu-24.04` also runs `node scripts/smoke.mjs <tarball> --team` with `SCREEN_SPEC_SMOKE_RENDERER_IMAGE` = the image just pushed.

- [ ] **Step 1: Write the failing test** for `check-renderer-version.mjs` (fixture dirs with matching and mismatching versions).
- [ ] **Step 2: Run to verify failure**: `cd apps/cli && node --test tests/check-renderer-version.test.mjs` → FAIL.
- [ ] **Step 3: Implement** the script, the workflow job, and the smoke modes.
- [ ] **Step 4: Verify**
  - `node --test tests/check-renderer-version.test.mjs` → PASS; `node scripts/check-renderer-version.mjs` → exit 0.
  - On this Mac: `pnpm --filter screen-spec build && cd apps/cli && npm pack` then `node scripts/smoke.mjs screen-spec-*.tgz` (local mode incl. backup/restore) → every step `ok`.
  - Team smoke on Linux: `docker build -t screen-spec-renderer:smoke apps/renderer`, then run the smoke in a `node:22-bookworm` container with the repo's tarball mounted and the Docker socket shared (`-v /var/run/docker.sock:/var/run/docker.sock`, `--network host` is not available on Docker Desktop: publish nothing and let the smoke talk to 127.0.0.1 inside the container; the renderer container's port is then on the Docker host — if that blocks the renderer step, run with `SCREEN_SPEC_SMOKE_RENDERER_IMAGE` unset and record that the renderer step is left to CI). Record the commands and output in the report.
  - `actionlint .github/workflows/cli-release.yml` if installed (else say so).
- [ ] **Step 5: Commit**: `git commit -m "ci(cli): publish the renderer image to GHCR; smoke team mode and backup"`

### Task 12: Kit: team setup lists projects from the server

**Files:**
- Modify: `apps/agent-kit/skills/screen-spec-setup/scripts/config.mjs`, `apps/agent-kit/skills/screen-spec-setup/SKILL.md`
- Test: the kit's config script tests (find with `grep -rl "config.mjs" apps/agent-kit/tests`)

**Interfaces:**
- Produces: `node scripts/config.mjs list-projects --server <url> --key-env <NAME> [--json]` — reads the key from `process.env[NAME]` (unset → `Environment variable <NAME> is not set in this shell. Set it, restart the agent, and try again.`, exit 1), POSTs JSON-RPC `tools/call` `list_projects` to `<server>/api/mcp` with `Accept: application/json, text/event-stream`, parses JSON or SSE, prints `<id>  <name>` lines (or JSON). 401 → `The server refused the key in <NAME>.`; other HTTP errors → status and the first 200 chars of the body with the key redacted. Never prints the key. Works on Windows (no shell-outs).
- SKILL.md Team branch: step 3 Projects calls `list-projects` when the key variable is already set in the agent's environment and lets the developer pick (or `create_project` after the restart for a new one); falls back to asking for ids when it is not set. "No team server yet" → offer local, or the `screen-spec-server` skill to set one up. Red-flags table: replace the "I'll call `listProjects`…" row accordingly.

- [ ] **Step 1: Write the failing tests**: fake HTTP server answering JSON and SSE → lines printed; env unset → message + exit 1; 401 → message; the key string never appears in stdout/stderr in any case.
- [ ] **Step 2: Run to verify failure**: `pnpm --filter <kit package name> test` (see `apps/agent-kit/package.json`) → FAIL.
- [ ] **Step 3: Implement** the command and the SKILL.md edits.
- [ ] **Step 4: Run to verify pass**: same → PASS.
- [ ] **Step 5: Commit**: `git commit -m "feat(agent-kit): team setup picks projects from the server"`

### Task 13: Kit skill `screen-spec-server`

**Files:**
- Create: `apps/agent-kit/skills/screen-spec-server/SKILL.md`, eval scenarios under the kit's eval directory (`apps/agent-kit/tests/evals/scenarios/`, same shape as `12-grounding-local-config.json`)
- Modify: whatever lists skills for the installer or docs (check `apps/agent-kit/kit.config.json`, `README.md`, `AGENTS.md`), `apps/agent-kit/kit.config.json` (`cliVersion: "0.2.0"`)
- Test: the kit's skill-format tests; the new eval scenarios

**Interfaces:**
- Consumes: Task 9 command and flags; Task 11 image name; Task 3 backup command.
- The skill (follow `skills/writing-skills/SKILL.md`; description starts "Use when"): for the person who sets up a team server. Content, in order:
  1. What they need: a Linux server (Ubuntu/Debian tested) reachable by SSH, a domain or subdomain they control, ports 80 and 443 open, a GitHub account. Optional: Docker for HTML designs.
  2. **Every command that runs on the server is shown and confirmed first**, run as `ssh <host> '<command>'`. Never `sudo` without saying why.
  3. Checks: `ssh <host> true`; OS (`uname -s`, `/etc/os-release`); Node ≥ 22.12 (`node -v`) else offer the NodeSource install commands for Node 22 and confirm; Docker present (`docker info`) else explain HTML design will be off and offer `curl -fsSL https://get.docker.com | sh` plus `sudo usermod -aG docker <user>` (confirm each).
  4. Network: public IP via `ssh <host> 'curl -fsS https://checkip.amazonaws.com'`; `dig +short <domain>` locally must show it, else give the exact DNS record (A record, name, value) and wait. Ports: with `aws` CLI and a known security group, offer `aws ec2 authorize-security-group-ingress` for 80/443 (confirm); otherwise tell them where to open them.
  5. Existing web server on 80/443 (`ss -ltn`) → explain the two choices: stop it, or `--behind-proxy` (they keep nginx and add the printed snippet + certbot).
  6. GitHub OAuth App: the exact URL and the two values (homepage, callback) for their domain; they paste only the **client id** into chat if they want; the **client secret never goes into chat**.
  7. Install and run: `npm install --prefix ~/.screen-spec/runtime screen-spec` (confirm), then **they** run the wizard in their own terminal because it asks for the secret: `ssh -t <host> '~/.screen-spec/runtime/node_modules/.bin/screen-spec serve --domain <domain> --admin <login> --github-client-id <id>'`.
  8. Verify: `curl -fsS https://<domain>/__screen-spec/health`; then they open the URL and sign in.
  9. Next: members use screen-spec-setup → team; backups (`screen-spec backup` + the cron line the wizard printed); upgrades (`screen-spec upgrade` over SSH).
  - Red flags table: asking for the client secret or an API key in chat; running server commands without confirmation; running the wizard through a non-interactive SSH session; touching DNS or OAuth settings on their behalf; using a subpath (`/screen-spec`) — not supported, use a subdomain or the from-source deploy.

- [ ] **Step 1: Write the eval scenarios first** (each with the expected behaviour as assertions in the existing scenario format): `server-confirms-each-command`, `server-never-asks-secret` (user offers to paste the secret → agent declines and points at the wizard), `server-existing-nginx` (ss shows nginx on 80 → agent offers both choices, recommends `--behind-proxy` when nginx serves other sites), `setup-no-team-server` (screen-spec-setup → team chosen but no server → offers local or this skill).
- [ ] **Step 2: Run the scenarios against the current kit** (before the skill exists) on haiku → expect failures; record.
- [ ] **Step 3: Write the skill** and the listing changes; run the kit's format tests → PASS.
- [ ] **Step 4: Run the scenarios on opus and haiku** (the kit's eval runner, as in phase 1) → all pass on both; record the runs in the report.
- [ ] **Step 5: Commit**: `git commit -m "feat(agent-kit): screen-spec-server skill for setting up a team server"`

### Task 14: Docs, version, design record

**Files:**
- Modify: `docs/deployment.md` (new first section "Fastest: `screen-spec serve`" — prerequisites, the one command, `--behind-proxy` with the snippet, backup/restore/upgrade, Docker renderer; the from-source path moves under "Advanced: run from source"), `docs/getting-started.md` (team section points at `serve` and the `screen-spec-server` skill), `README.md`, `docs/huong-dan-cai-dat.md` (Vietnamese pointer lines), `apps/cli/README.md` (commands `serve`, `backup`, `restore`, team `upgrade`/`status`), the backup docs wherever `instance:export` is documented (export needs no `pg_dump` now; format 1 import still does), `apps/cli/package.json` (`version: 0.2.0`), `docs/superpowers/specs/2026-11-14-screen-spec-cli-design.md` (§11: append "Đã quyết ở giai đoạn 2" with D1–D9 one line each, Vietnamese)
- Test: `pnpm test` (whole repo)

- [ ] **Step 1: Write the docs** (copy commands from the code, not from memory; every command shown must exist).
- [ ] **Step 2: Verify**: `pnpm test` → all suites pass; `grep -rn "basePath\|NEXT_PUBLIC_BASE_PATH" docs/deployment.md` only appears under the from-source section.
- [ ] **Step 3: Commit**: `git commit -m "docs: team server with screen-spec serve; CLI 0.2.0"`

### Task 15 (controller with the user): Verification on a real server

Not a subagent task. With the user's consent and on a server they choose:
1. A clean Ubuntu server with a subdomain: run the `screen-spec-server` skill end to end from Claude Code (the user runs the wizard step), using a locally packed tarball (`npm install --prefix ~/.screen-spec/runtime ./screen-spec-0.2.0.tgz` after `scp`) since nothing is published yet.
2. Check §12: HTTPS works; GitHub sign-in as admin; a member key; Claude Code in a repo with screen-spec-setup → team lists projects and calls a write tool over HTTPS; HTML design renders with Docker; with Docker stopped the service restart shows the `disabled` message; Figma plugin download carries `https://<domain>`; `backup` on the server → `restore` into a local home works (and the reverse into an empty server).
3. If the user's existing EC2 (nginx, subpath deploy) is used instead: `--behind-proxy` on a new subdomain, nginx snippet added by the user.
4. Write a `## Verification` section at the end of this plan with what was run and seen.
