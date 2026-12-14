# Instance Backup / Restore Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two CLI commands, `pnpm instance:export` and `pnpm instance:import <file>`, that move a whole Screen-Spec instance (Postgres DB + `apps/web/uploads/` design PNGs) to a new server as one verified `.tar.gz`.

**Architecture:** Thin scripts in `apps/web/scripts/` parse args and call orchestrators in `apps/web/src/lib/instance-backup/`. Postgres fidelity comes from `pg_dump -Fc` / `pg_restore`, run either from `PATH` or inside the Postgres Docker container. Our code packs/unpacks the archive (system `tar`), writes/validates a zod manifest (checksums, migrations, row counts), and runs the safety checks via the `pg` driver.

**Tech Stack:** Node 22 + TypeScript run with `tsx`, `pg` (already a devDependency), `zod` v4, system `tar`, `pg_dump`/`pg_restore` 17, vitest (existing `tests/unit` harness).

**Spec:** `docs/superpowers/specs/2026-10-08-instance-backup-restore-design.md`

## Global Constraints

- Archive name: `screenspec-backup-YYYYMMDD-HHmmss.tar.gz`, timestamp in UTC.
- Archive layout: `manifest.json`, `db.dump`, `uploads/<screenId>/<designId>.png`.
- `manifest.formatVersion` is `1`; any other value is refused on import.
- Dump: `pg_dump -Fc --no-owner --no-acl`. Restore: `pg_restore --no-owner --no-acl --single-transaction --exit-on-error`.
- Strip the query string (`?schema=public`) from `DATABASE_URL` before handing it to Postgres tools.
- Every external command goes through `execFile`/`spawn` with an argument array — never a shell string.
- Modules under `src/lib/instance-backup/` use **relative imports** (no `@/`) and never import anything that pulls in `server-only` — they run under plain `tsx`.
- `pg` stays in devDependencies (prod installs devDependencies; `prisma` and `tsx` already rely on it).
- Every failure: message names the failed step and what to do next; exit code non-zero. Temp dirs removed in `finally`.
- Tests touching a database must use names ending in `_unit_test` and call `assertUnitTestDatabase` first.

## Review Focus

1. `DATABASE_URL` with a percent-encoded password (`%2F`, `%2B`) — must be decoded before going to `PGPASSWORD`/`pg_restore`, or auth fails. Pinned in Task 3.
2. Source instance with no `uploads/` directory at all (fresh install, no designs) — export must succeed with an empty `uploads` list. Pinned in Task 4 and Task 5.
3. `--out` directory path containing a space — archive must still be written. Pinned in Task 5.
4. Import re-run after a failure that already restored the DB (target no longer empty) — `--force` must recover, moving the existing `uploads/` aside, not deleting it. Pinned in Task 5.
5. Archive crafted with `../` or an absolute path or a symlink entry — refused before anything is written outside the temp dir. Pinned in Task 2.

---

## File Structure

```
apps/web/src/lib/uploads-path.ts              NEW  uploadsRoot(), designImagePath() — no server-only
apps/web/src/lib/uploads.ts                   MOD  `import 'server-only'` + re-export from uploads-path
apps/web/src/lib/instance-backup/
  errors.ts      BackupError (message = what failed + what to do)
  manifest.ts    zod schema, parse, backup file name, migration/row-count comparison
  archive.ts     sha256, safe entry paths, tar pack/unpack
  pg-tools.ts    DATABASE_URL parsing, PgTarget, pg_dump/pg_restore runners, tool version check
  db-checks.ts   pg-driver queries: version, other connections, tables, row counts, migrations, reset, designs
  images.ts      list/copy/hash images, missing-image check, move-aside, atomic install
  export.ts      exportInstance()
  import.ts      importInstance(), POST_IMPORT_CHECKLIST
apps/web/scripts/instance-export.ts           NEW  CLI
apps/web/scripts/instance-import.ts           NEW  CLI
apps/web/package.json, package.json           MOD  scripts
apps/web/tests/unit/instance-backup/*.test.ts NEW
apps/web/tests/unit/support/pg-target.ts      NEW  pick local/docker pg tools for tests, or skip
docs/deployment.md, docs/huong-dan-cai-dat.md MOD
```

Run all tests from `apps/web` with the dev Postgres container up (`docker compose up -d` at repo root):
`pnpm exec vitest run tests/unit/instance-backup`

---

### Task 1: Shared upload paths, errors, manifest

**Files:**
- Create: `apps/web/src/lib/uploads-path.ts`, `apps/web/src/lib/instance-backup/errors.ts`, `apps/web/src/lib/instance-backup/manifest.ts`
- Modify: `apps/web/src/lib/uploads.ts`
- Test: `apps/web/tests/unit/instance-backup/manifest.test.ts`

**Interfaces:**
- Produces:
  - `uploads-path.ts`: `uploadsRoot(): string`, `designImagePath(screenId: string, designId: string): string` — bodies moved verbatim from `uploads.ts` (keep its header comment there). `uploads.ts` becomes `import 'server-only'; export { uploadsRoot, designImagePath } from './uploads-path';` (app behaviour unchanged).
  - `errors.ts`: `class BackupError extends Error` (sets `name = 'BackupError'`).
  - `manifest.ts`:
    ```ts
    export const MANIFEST_FORMAT_VERSION = 1;
    export const manifestSchema: z.ZodType<Manifest>;
    export type ManifestFile = { path: string; sha256: string; bytes: number };
    export type Manifest = {
      formatVersion: 1; createdAt: string; postgresServerVersion: string; liveExport: boolean;
      migrations: string[]; rowCounts: Record<string, number>;
      dbDump: { sha256: string; bytes: number }; uploads: ManifestFile[]; warnings: string[];
    };
    export function parseManifest(json: string): Manifest;               // throws BackupError
    export function backupFileName(now: Date): string;
    export function findUnknownMigrations(backup: string[], available: string[]): string[];
    export type RowCountDiff = { table: string; expected: number | null; actual: number | null };
    export function diffRowCounts(expected: Record<string, number>, actual: Record<string, number>): RowCountDiff[];
    ```
    `null` in a diff = table missing on that side.

- [ ] **Step 1: Write failing tests** in `manifest.test.ts`:

```ts
it('names the archive in UTC', () => {
  expect(backupFileName(new Date('2026-10-08T06:05:09Z'))).toBe('screenspec-backup-20261008-060509.tar.gz');
});
it('rejects an unknown formatVersion', () => {
  expect(() => parseManifest(JSON.stringify({ ...valid, formatVersion: 2 }))).toThrow(BackupError);
});
it('rejects invalid JSON with a BackupError', () => {
  expect(() => parseManifest('{')).toThrow(BackupError);
});
it('round-trips a valid manifest', () => {
  expect(parseManifest(JSON.stringify(valid))).toEqual(valid);
});
it('lists backup migrations the code does not have', () => {
  expect(findUnknownMigrations(['a', 'b', 'c'], ['a', 'b'])).toEqual(['c']);
  expect(findUnknownMigrations(['a'], ['a', 'b'])).toEqual([]); // newer code is fine
});
it('diffs row counts both ways', () => {
  expect(diffRowCounts({ A: 1, B: 2, C: 3 }, { A: 1, B: 5, D: 0 })).toEqual([
    { table: 'B', expected: 2, actual: 5 },
    { table: 'C', expected: 3, actual: null },
    { table: 'D', expected: null, actual: 0 },
  ]);
});
```
(`valid` = a literal `Manifest` with one upload and one migration.) Also a test in the same file that `uploadsRoot()` from `@/lib/uploads-path` honours `UPLOADS_DIR`.

- [ ] **Step 2:** `pnpm exec vitest run tests/unit/instance-backup/manifest.test.ts` → FAIL (modules missing).
- [ ] **Step 3:** Implement the three new files and the `uploads.ts` re-export. `diffRowCounts` output sorted by table name.
- [ ] **Step 4:** Same command → PASS. Also `pnpm exec vitest run tests/unit/background-route.test.ts tests/unit/design-ingest.test.ts` → PASS (re-export didn't break the app path).
- [ ] **Step 5:** Commit `feat(backup): manifest schema and shared upload paths`.

---

### Task 2: Archive helpers

**Files:**
- Create: `apps/web/src/lib/instance-backup/archive.ts`
- Test: `apps/web/tests/unit/instance-backup/archive.test.ts`

**Interfaces:**
- Consumes: `BackupError`.
- Produces:
  ```ts
  export async function sha256File(file: string): Promise<{ sha256: string; bytes: number }>; // streamed
  export function assertSafeEntryPath(entry: string): void;   // throws BackupError
  export async function packDir(dir: string, outFile: string): Promise<void>;     // tar -czf outFile -C dir .
  export async function unpackArchive(file: string, destDir: string): Promise<void>;
  ```
  `unpackArchive`: `tar -tzf` first and `assertSafeEntryPath` every entry (after stripping a leading `./`); extract with `tar -xzf file -C destDir --no-same-owner`; then walk `destDir` with `lstat` and throw if any entry is a symlink or other non-regular, non-directory file.

- [ ] **Step 1: Write failing tests:**

```ts
it.each(['../x', 'uploads/../../x', '/etc/passwd', 'uploads/a\\..\\b'])('rejects %s', (p) => {
  expect(() => assertSafeEntryPath(p)).toThrow(BackupError);
});
it.each(['manifest.json', './db.dump', 'uploads/s1/d1.png', './'])('accepts %s', (p) => {
  expect(() => assertSafeEntryPath(p)).not.toThrow();
});
it('pack → unpack round-trips files and hashes', async () => { /* write 2 files in a tmp dir, pack, unpack to another tmp dir, compare sha256File */ });
it('refuses an archive containing ../ before extracting', async () => {
  // build with: tar -czf evil.tar.gz -C <tmp>/inner ../outside.txt   (execFile)
  await expect(unpackArchive(evil, dest)).rejects.toThrow(BackupError);
  expect(await exists(path.join(dest, '..', 'outside.txt'))).toBe(false);
});
it('refuses an archive containing a symlink', async () => { /* symlink → pack → unpack rejects */ });
```

- [ ] **Step 2:** `pnpm exec vitest run tests/unit/instance-backup/archive.test.ts` → FAIL.
- [ ] **Step 3:** Implement `archive.ts`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(backup): archive pack/unpack with path and checksum safety`.

---

### Task 3: Postgres tools and DB checks

**Files:**
- Create: `apps/web/src/lib/instance-backup/pg-tools.ts`, `apps/web/src/lib/instance-backup/db-checks.ts`, `apps/web/tests/unit/support/pg-target.ts`
- Test: `apps/web/tests/unit/instance-backup/pg-tools.test.ts`, `apps/web/tests/unit/instance-backup/db-checks.test.ts`

**Interfaces:**
- Consumes: `BackupError`.
- Produces (`pg-tools.ts`):
  ```ts
  export type PgTarget = { mode: 'local' } | { mode: 'docker'; container: string };
  export type DbConn = { cleanUrl: string; user: string; password: string; database: string };
  export function parseDatabaseUrl(url: string): DbConn;          // decodeURIComponent user/password; cleanUrl has no query
  export function parsePgToolMajor(versionOutput: string): number; // "pg_dump (PostgreSQL) 17.6" → 17
  export async function assertPgToolVersion(target: PgTarget, tool: 'pg_dump' | 'pg_restore', serverMajor: number): Promise<void>;
  export async function runPgDump(target: PgTarget, conn: DbConn, outFile: string): Promise<void>;
  export async function runPgRestore(target: PgTarget, conn: DbConn, dumpFile: string): Promise<void>;
  ```
  - Local: `pg_dump -Fc --no-owner --no-acl -f <outFile> --dbname=<cleanUrl>`; `pg_restore <flags> --dbname=<cleanUrl> <dumpFile>`. `ENOENT` → BackupError suggesting `--docker-container`.
  - Docker: keep the dump a real file so `-Fc` has data offsets — `docker exec -e PGPASSWORD <c> pg_dump ... -U <user> -d <database> -f /tmp/screenspec-<random>.dump`, then `docker cp <c>:/tmp/... <outFile>`, then `docker exec <c> rm -f /tmp/...` in `finally`. Restore mirrors it with `docker cp` in. `PGPASSWORD` is passed via the child's `env`, never on the command line. A "No such container" stderr → BackupError suggesting `docker ps`.
  - Tool major < server major → BackupError naming both versions and suggesting `--docker-container`.
- Produces (`db-checks.ts`, all take a connected `pg.Client`):
  ```ts
  export async function withClient<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T>;
  export async function serverVersion(c: Client): Promise<{ major: number; full: string }>; // server_version_num / server_version
  export async function otherConnectionCount(c: Client): Promise<number>;
  // pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
  export async function listPublicTables(c: Client): Promise<string[]>;  // BASE TABLEs in public, incl. _prisma_migrations
  export async function countRows(c: Client): Promise<Record<string, number>>; // REPEATABLE READ txn, excludes _prisma_migrations
  export async function appliedMigrations(c: Client): Promise<string[]>; // finished_at NOT NULL AND rolled_back_at IS NULL, ORDER BY finished_at
  export async function resetPublicSchema(c: Client): Promise<void>;     // DROP SCHEMA public CASCADE; CREATE SCHEMA public;
  export async function listDesigns(c: Client): Promise<{ id: string; screenId: string }[]>;
  ```
- Produces (`tests/unit/support/pg-target.ts`): `export function testPgTarget(): PgTarget | null` — `local` if `pg_dump --version` runs; else `docker` with container `process.env.INSTANCE_BACKUP_TEST_PG_CONTAINER ?? 'screen-spec-postgres-1'` if `docker inspect` succeeds; else `null` (tests `describe.skipIf(!target)` and log why).

- [ ] **Step 1: Write failing tests.** `pg-tools.test.ts` (pure):

```ts
it('decodes a percent-encoded password and drops the query', () => {
  expect(parseDatabaseUrl('postgresql://u:a%2Fb%2Bc@localhost:5433/db?schema=public')).toEqual({
    cleanUrl: 'postgresql://u:a%2Fb%2Bc@localhost:5433/db', user: 'u', password: 'a/b+c', database: 'db',
  });
});
it('parses tool versions', () => {
  expect(parsePgToolMajor('pg_dump (PostgreSQL) 17.6')).toBe(17);
  expect(parsePgToolMajor('pg_restore (PostgreSQL) 16.10 (Homebrew)')).toBe(16);
});
```
`db-checks.test.ts` (against `UNIT_TEST_DATABASE_URL`, `resetUnitTestDb` in `beforeEach`): `serverVersion().major` is `17`; `countRows` after `createTestProject()` has `Project: 1` and no `_prisma_migrations` key; `appliedMigrations` contains `'20260711075615_init'`; `listDesigns` returns a design made with `createTestDesign`; `otherConnectionCount` ≥ 1 while the Prisma singleton is connected (run `prisma.$queryRaw\`SELECT 1\`` first). Plus, under `describe.skipIf(!testPgTarget())`, `assertPgToolVersion(target, 'pg_dump', 17)` resolves and `assertPgToolVersion(target, 'pg_dump', 99)` rejects with BackupError.

- [ ] **Step 2:** `pnpm exec vitest run tests/unit/instance-backup/pg-tools.test.ts tests/unit/instance-backup/db-checks.test.ts` → FAIL.
- [ ] **Step 3:** Implement `pg-tools.ts`, `db-checks.ts`, `support/pg-target.ts`. (`resetPublicSchema` and the dump/restore runners are exercised in Task 5.)
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(backup): postgres tool runners and db checks`.

---

### Task 4: Image helpers

**Files:**
- Create: `apps/web/src/lib/instance-backup/images.ts`
- Test: `apps/web/tests/unit/instance-backup/images.test.ts`

**Interfaces:**
- Consumes: `sha256File` (Task 2), `ManifestFile` (Task 1), `BackupError`.
- Produces:
  ```ts
  export async function listImageFiles(root: string): Promise<string[]>; // posix paths relative to root, sorted; missing root → []
  export async function copyAndHash(fromRoot: string, toRoot: string, files: string[]): Promise<ManifestFile[]>;
  export function missingDesignImages(designs: { id: string; screenId: string }[], files: Set<string>): string[]; // design ids
  export async function verifyImages(root: string, expected: ManifestFile[]): Promise<void>; // BackupError lists mismatches
  export async function moveAside(root: string, now: Date): Promise<string | null>; // rename to `${root}.bak-<YYYYMMDD-HHmmss>`; null if root missing/empty
  export async function installUploads(stagedDir: string, targetRoot: string): Promise<void>;
  // copy stagedDir → `${targetRoot}.tmp-<ts>` (sibling, same FS), then rename to targetRoot; throws if targetRoot exists
  ```

- [ ] **Step 1: Write failing tests:** `listImageFiles` on a missing dir → `[]`; on `s1/d1.png`, `s2/d2.png` → `['s1/d1.png','s2/d2.png']`; `missingDesignImages([{id:'d1',screenId:'s1'},{id:'d3',screenId:'s1'}], new Set(['s1/d1.png']))` → `['d3']`; `verifyImages` rejects when one byte of a file changed; `moveAside` on an empty root returns `null` and on a populated one returns a path that now holds the files; `installUploads` puts files at `targetRoot` and leaves no `.tmp-*` sibling.
- [ ] **Step 2:** `pnpm exec vitest run tests/unit/instance-backup/images.test.ts` → FAIL.
- [ ] **Step 3:** Implement `images.ts`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(backup): image listing, hashing and atomic install`.

---

### Task 5: Export and import orchestrators (round-trip)

**Files:**
- Create: `apps/web/src/lib/instance-backup/export.ts`, `apps/web/src/lib/instance-backup/import.ts`
- Test: `apps/web/tests/unit/instance-backup/roundtrip.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–4.
- Produces:
  ```ts
  // export.ts
  export type ExportOptions = { databaseUrl: string; uploadsRoot: string; outDir: string; pg: PgTarget; now?: Date; log?: (m: string) => void };
  export type ExportResult = { file: string; bytes: number; imageCount: number; warnings: string[]; liveExport: boolean };
  export async function exportInstance(o: ExportOptions): Promise<ExportResult>;
  // import.ts
  export type ImportOptions = { archive: string; databaseUrl: string; uploadsRoot: string; migrationsDir: string; webRoot: string; pg: PgTarget; force: boolean; now?: Date; log?: (m: string) => void };
  export type ImportResult = { rowCountWarnings: string[]; missingImages: string[]; uploadsBackup: string | null };
  export async function importInstance(o: ImportOptions): Promise<ImportResult>;
  export const POST_IMPORT_CHECKLIST: string[]; // the four items in spec "Luồng import" step 12, in Vietnamese
  ```
- Export follows spec "Luồng export" steps 1–8 in order (dump **before** copying images). Import follows spec "Luồng import" steps 1–12 in order; nothing is modified before step 6. Row-count diff: `liveExport` true → push readable lines into `rowCountWarnings`; false → BackupError. Step 10 runs `pnpm exec prisma migrate deploy` with `cwd: webRoot` and `env.DATABASE_URL = databaseUrl`. `migrationsDir` entries = directory names only.

- [ ] **Step 1: Write failing tests** under `describe.skipIf(!testPgTarget())`. `beforeAll`: create database `screenspec_restore_unit_test` (connect to the `postgres` db, `DROP DATABASE IF EXISTS` + `CREATE DATABASE`, guarded by `assertUnitTestDatabase`); tmp dirs `srcUploads`, `dstUploads`, and `outDir = <tmp>/out dir` (contains a space). `beforeEach`: `resetUnitTestDb()`, `resetPublicSchema` on the restore DB, empty `dstUploads`. Seed: `createTestProject` → `createTestScreen` → two `createTestDesign`, write a PNG-byte file for the first only.

```ts
it('round-trips rows and images into an empty database', async () => {
  const exp = await exportInstance({ databaseUrl: UNIT_TEST_DATABASE_URL, uploadsRoot: srcUploads, outDir, pg: target });
  expect(path.basename(exp.file)).toMatch(/^screenspec-backup-\d{8}-\d{6}\.tar\.gz$/);
  expect(exp.warnings).toEqual([expect.stringContaining(design2.id)]);
  expect(exp.liveExport).toBe(true); // the vitest Prisma pool is connected
  const res = await importInstance({ archive: exp.file, databaseUrl: RESTORE_URL, uploadsRoot: dstUploads, migrationsDir, webRoot, pg: target, force: false });
  expect(await withClient(RESTORE_URL, countRows)).toEqual(await withClient(UNIT_TEST_DATABASE_URL, countRows));
  expect((await sha256File(path.join(dstUploads, screen.id, `${design1.id}.png`))).sha256).toBe(srcHash);
  expect(res.missingImages).toEqual([design2.id]);
});
it('exports an instance with no uploads directory', async () => { /* uploadsRoot = nonexistent path → manifest.uploads = [] → import succeeds */ });
it('refuses a non-empty target without --force, recovers with it', async () => {
  // import once; second import with force:false → BackupError mentioning --force, data intact;
  // force:true → succeeds, res.uploadsBackup is a sibling `.bak-` dir holding the old PNG
});
it('refuses a tampered archive', async () => { /* unpack, flip a byte in db.dump, repack → BackupError mentioning checksum; restore DB still has no tables */ });
it('refuses a backup from newer code', async () => { /* migrationsDir = tmp dir with only '20260711075615_init' → BackupError mentioning git pull */ });
it('refuses while another client is connected to the target', async () => { /* hold an open pg.Client on RESTORE_URL → BackupError mentioning systemctl stop */ });
```

- [ ] **Step 2:** `pnpm exec vitest run tests/unit/instance-backup/roundtrip.test.ts` → FAIL.
- [ ] **Step 3:** Implement `export.ts` and `import.ts`.
- [ ] **Step 4:** Same command → PASS; then `pnpm exec vitest run tests/unit/instance-backup` → all PASS.
- [ ] **Step 5:** Commit `feat(backup): export and import orchestrators`.

---

### Task 6: CLI scripts, package scripts, docs

**Files:**
- Create: `apps/web/scripts/instance-export.ts`, `apps/web/scripts/instance-import.ts`
- Modify: `apps/web/package.json`, `package.json`, `docs/deployment.md`, `docs/huong-dan-cai-dat.md`

**Interfaces:**
- Consumes: `exportInstance`, `importInstance`, `POST_IMPORT_CHECKLIST`, `uploadsRoot()` from `uploads-path.ts`, `BackupError`.
- Scripts: header comment in the style of `scripts/import-allowed-logins.ts` (purpose + usage); `process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'))`; args via `node:util` `parseArgs` (`--out`, `--docker-container`, `--force`, positional archive); `webRoot = path.join(import.meta.dirname, '..')`, `migrationsDir = <webRoot>/prisma/migrations`. `BackupError` → print `message` only, exit 1; any other error → print stack, exit 1. Import prints `POST_IMPORT_CHECKLIST` on success.
- `apps/web/package.json`: `"instance:export": "tsx scripts/instance-export.ts"`, `"instance:import": "tsx scripts/instance-import.ts"`. Root: `"instance:export": "pnpm --filter web instance:export"`, same for import.

- [ ] **Step 1:** Write both scripts and package entries.
- [ ] **Step 2: Manual verification against dev** (from repo root, dev container running, app stopped):
  - `pnpm instance:export --docker-container screen-spec-postgres-1 --out /tmp/ssb` → prints archive path, image count; `tar -tzf <file> | head` shows `manifest.json`, `db.dump`, `uploads/…`.
  - Create `screenspec_restore_check` DB in the container, then `DATABASE_URL=<dev url with that db> UPLOADS_DIR=/tmp/ssb-restore-uploads pnpm instance:import <file> --docker-container screen-spec-postgres-1` (`process.loadEnvFile` does not override already-set variables, and `uploadsRoot()` honours `UPLOADS_DIR`, so the real dev DB and `apps/web/uploads` are untouched) → success + checklist; image count under `/tmp/ssb-restore-uploads` matches the export. Re-run → refused with a `--force` hint (exit 1). Afterwards drop `screenspec_restore_check` and delete `/tmp/ssb*`.
  - `pnpm instance:import /nonexistent.tar.gz` → one-line error, exit 1, no stack.
- [ ] **Step 3: Docs.** `docs/deployment.md`: new section "Migrating to a new server" after "Updating an existing deployment": stop app on old server → `pnpm instance:export --docker-container <name>` → `scp` → on new server do sections 1–2 (DB container, `.env` with the **same** `FIGMA_TOKEN_ENCRYPTION_KEY` and `NEXTAUTH_SECRET`) but run `pnpm instance:import <file> --docker-container <name>` **instead of** `prisma migrate deploy` → build → start → nginx/OAuth/plugin updates if the domain changed. `docs/huong-dan-cai-dat.md`: section "10. Chuyển dữ liệu sang máy khác" with the same commands in plain Vietnamese for non-technical readers.
- [ ] **Step 4:** `pnpm lint` (repo root) → no new errors; `pnpm exec vitest run tests/unit/instance-backup` (apps/web) → PASS.
- [ ] **Step 5:** Commit `feat(backup): instance:export / instance:import CLI and docs`.
