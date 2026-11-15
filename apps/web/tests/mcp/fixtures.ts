// Shared constants + helpers for the MCP integration harness (2026-08-27-spec-mcp-agent-access,
// phase 3). Imported by playwright.mcp.config.ts, global-setup.ts, global-teardown.ts, and
// mcp-endpoint.test.ts -- kept in one place so a fixture id can never drift between the file
// that seeds it and the file that asserts against it.
//
// Deliberately does NOT use the app's own Prisma client (`@/lib/prisma`, or the generated
// client it wraps at src/generated/prisma/client.ts): both are unreachable from this harness.
// `@/lib/prisma` sits behind `server-only` transitively (api-key.ts imports it directly, and
// the singleton pulls in the same generator output), which throws unconditionally outside
// Next's "react-server" webpack resolve condition. Independently, the generated client itself
// (Prisma 7's "prisma-client" generator) is ESM source using `import.meta.url` for its own
// `__dirname` -- Next's bundler rewrites that, but Playwright's own TS-file loader routes both
// static and dynamic imports of a `.ts` specifier through the same CJS transform, which does
// not, and throws `SyntaxError: Cannot use 'import.meta' outside a module` (verified directly:
// a dynamic `import()` of that file inside a Playwright globalSetup hits the identical error).
// This harness therefore talks to the test database with the `pg` driver directly instead --
// the same driver `@prisma/adapter-pg` wraps, just without the generator's ESM output in the
// way. Table/column names below are the exact, unmapped model/field names from schema.prisma
// (no `@@map`/`@map` directives anywhere in that file), so the SQL here can never drift from
// what Prisma itself would emit for the same shapes.
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { Client as PgClient } from 'pg';

// Hard-coded to the docker-compose Postgres's known credentials (docker-compose.yml) with the
// database swapped to the dedicated test database -- never derived from `apps/web/.env`, so
// this harness can never accidentally inherit a real DATABASE_URL.
export const TEST_DATABASE_URL = 'postgresql://screenspec:screenspec@localhost:5432/screenspec_test?schema=public';

// A port the app's own dev server (3000) never uses, so `pnpm test:mcp` can run alongside
// `pnpm dev`.
export const TEST_PORT = 3411;
export const TEST_BASE_URL = `http://localhost:${TEST_PORT}`;
export const MCP_ENDPOINT_URL = `${TEST_BASE_URL}/api/mcp`;

export const ALLOWED_GITHUB_LOGIN = 'mcp-fixture-allowed-login';
export const DENIED_GITHUB_LOGIN = 'mcp-fixture-denied-login';
// Role-differentiated logins for write-tool role-gate tests (2026-08-27-mcp-write-tools,
// phase 1) -- distinct from ALLOWED_GITHUB_LOGIN above (that user's role happens to be
// 'editor' too, but it exists for the generic "not-401'd" auth suite, not role-gate tests).
// Fixture users are admitted by being active User rows (seeded in global-setup.ts); the denied
// one is seeded deactivated, which is what makes its real key get a 401.
export const EDITOR_GITHUB_LOGIN = 'mcp-fixture-editor-login';
export const REVIEWER_GITHUB_LOGIN = 'mcp-fixture-reviewer-login';
export const OUTSIDER_GITHUB_LOGIN = 'mcp-fixture-outsider-login';

// Fixture-unique ids (never real cuids from a real import) so this harness's rows can never
// collide with anything a developer's own local `screenspec` database might contain -- not
// that it matters for a dedicated `_test` database, but it also makes every id in this file
// self-explanatory in test failure output.
export const FIXTURE = {
  allowedUserId: 'mcp-fixture-user-allowed',
  deniedUserId: 'mcp-fixture-user-denied',
  allowedKeyId: 'mcp-fixture-key-allowed',
  revokedKeyId: 'mcp-fixture-key-revoked',
  deniedKeyId: 'mcp-fixture-key-denied',
  // Role-gate fixtures (write-tools phase 1) -- editorUserId's role is 'editor' just like
  // allowedUserId's, kept as a separate row/key so role-gate tests never share state with the
  // generic auth suite's assertions about allowedKeyId.
  editorUserId: 'mcp-fixture-user-editor',
  editorKeyId: 'mcp-fixture-key-editor',
  reviewerUserId: 'mcp-fixture-user-reviewer',
  reviewerKeyId: 'mcp-fixture-key-reviewer',
  outsiderUserId: 'mcp-fixture-outsider-user',
  // Each of these two users leads exactly one team (so each may create projects); neither team has project grants.
  editorTeamId: 'mcp-fixture-editor-team',
  outsiderTeamId: 'mcp-fixture-outsider-team',
  outsiderKeyId: 'mcp-fixture-outsider-key',
  projectId: 'mcp-fixture-project',
  screenId: 'mcp-fixture-screen',
  screenCode: 'MCP_FIXTURE_001',
  sectionAId: 'mcp-fixture-section-a',
  sectionBId: 'mcp-fixture-section-b',
  // designA/designB intentionally share `order: 0` -- the fingerprint tie-breaker case
  // (order carries no DB uniqueness constraint; canonicalizeAgentSpecInput must sort ties by
  // id, not by DB return order).
  designAId: 'mcp-fixture-design-a',
  // Real UUID shape (not a cuid) -- proves get_design_image's zod schema is a plain
  // non-empty-string-with-length-cap, never `.cuid()`/`.uuid()` (Design.id is a `randomUUID()`
  // in the real import path, lib/actions/figma-import.ts:88). Also the >1568px image fixture.
  designBId: 'd6c430a4-5233-4621-af73-ff2e376f57b3',
  // Seeded with no PNG ever written under it -- same observable behavior (ENOENT) as a file
  // that existed and was later deleted, without needing a delete step mid-test.
  designMissingFileId: 'mcp-fixture-design-missing-file',
  // Dense random-noise PNG (2026-08-28-mcp-image-dimensions) -- designA/designB's fixtures are
  // both flat solid colors, whose base64 lands at ~0.6% of MAX_BASE64_BYTES, so `attempt > 0`
  // in encodeImageForAgent's shrink loop never runs against them. This design's PNG is
  // incompressible enough to trip that loop, so the reported dimensions are proven correct for
  // whichever attempt actually wins, not just the first.
  designNoiseId: 'mcp-fixture-design-noise',
  // Label deliberately shaped like a divisor-instruction override (2026-08-28-mcp-image-
  // dimensions) -- proves the dimension text content part is never built from/concatenated
  // with `design.label`, which is an uncapped, importer/Figma-author-controlled string.
  designLabelInjectionId: 'mcp-fixture-design-label-injection',
  figmaSnapshotId: 'mcp-fixture-figma-snapshot',
  // item2/item3 intentionally share `badge: 2` -- same tie-breaker rationale as designA/designB.
  nodeUnanchoredId: 'mcp-fixture-node-unanchored', // anchorStatus 'none', badge 1
  nodeSuggestedId: 'mcp-fixture-node-suggested', // anchorStatus 'suggested', badge 2
  nodeConfirmedId: 'mcp-fixture-node-confirmed', // anchorStatus 'confirmed', badge 2
  nodeExcludedId: 'mcp-fixture-node-excluded', // include: false, must never appear in output
  specConfirmedId: 'mcp-fixture-spec-confirmed',
  specSuggestedId: 'mcp-fixture-spec-suggested',

  // Write-tool fixtures (2026-08-27-mcp-write-tools, phase 3) -- a screen graph completely
  // separate from the read-suite's snapshot scope above (mcp-endpoint.test.ts deep-equals
  // SELECT-* snapshots of FIXTURE.screenId; write tests must never touch those rows). This
  // screen is deliberately mutable across the write-tools test files -- each test reads a
  // fresh contentFingerprint via get_screen_spec rather than relying on a hard-coded one, so
  // file-order mutation from an earlier test never breaks a later one.
  writeProjectId: 'mcp-write-fixture-project',
  writeScreenId: 'mcp-write-fixture-screen',
  writeScreenCode: 'MCP_WRITE_FIXTURE_001',
  writeSectionId: 'mcp-write-fixture-section',
  writeNodeIncludedId: 'mcp-write-fixture-node-included', // include: true, has a Spec row
  writeSpecIncludedId: 'mcp-write-fixture-spec-included',
  writeNodeExcludedId: 'mcp-write-fixture-node-excluded', // include: false, for the include=true write guard
  // A SEPARATE, never-mutated screen already `status: 'approved'` -- every write attempted
  // against it must fail with the screen-locked error, so nothing here can ever change.
  writeLockedScreenId: 'mcp-write-fixture-locked-screen',
  writeLockedScreenCode: 'MCP_WRITE_FIXTURE_LOCKED_001',
  writeLockedNodeId: 'mcp-write-fixture-locked-node',
  writeLockedDesignId: 'mcp-write-fixture-locked-design', // belongs to writeLockedScreenId, not writeScreenId

  // Anchor-tool fixtures (2026-08-27-mcp-write-tools, phase 4) -- on the same mutable
  // writeScreenId graph above.
  writeDesignManualId: 'mcp-write-fixture-design-manual', // no FigmaSnapshot -- poolVersion optional
  writeDesignSnapshotId: 'mcp-write-fixture-design-snapshot', // has a FigmaSnapshot -- poolVersion required
  writeFigmaSnapshotId: 'mcp-write-fixture-figma-snapshot',

  // Candidate-pool fixtures (2026-08-30-mcp-authoring-gaps, phase 2) -- rows under
  // writeFigmaSnapshotId, so list_design_candidates has a real pool to return and
  // anchor_spec_item has real figmaNodeIds to bind to. `candidateCollapsedId` is seeded
  // `collapsed: true` (a table row 2..N) and must NEVER be listed: those are exactly the
  // repeats curation folded away.
  candidateFieldId: 'mcp-write-fixture-candidate-field',
  candidateFieldFigmaNodeId: '1:100',
  candidateButtonId: 'mcp-write-fixture-candidate-button',
  candidateButtonFigmaNodeId: '1:101',
  candidateCollapsedId: 'mcp-write-fixture-candidate-collapsed',
  candidateCollapsedFigmaNodeId: '1:102',
} as const;

export const ITEM_LABELS = {
  unanchored: 'MCP Fixture Unanchored Item',
  suggested: 'MCP Fixture Suggested Item',
  confirmed: 'MCP Fixture Confirmed Item',
  excluded: 'MCP Fixture Excluded Item',
} as const;

// Same expression as tools.ts/background route.ts's UPLOADS_ROOT -- the harness writes fixture
// PNGs to the exact directory the app under test will read them from. Both the webServer
// subprocess and this harness run with cwd = apps/web (playwright.mcp.config.ts's testDir is
// relative to the config file, and Playwright spawns webServer with the same cwd), so this
// resolves to the same absolute path in both processes.
export const UPLOADS_ROOT = path.join(process.cwd(), 'uploads');
export const FIXTURE_UPLOADS_DIR = path.join(UPLOADS_ROOT, FIXTURE.screenId);

// Hands seed-time-only values (generated plaintext API keys, the pre-test DB snapshot) from
// global-setup's process to the test-runner workers' processes -- these are separate Node
// processes under Playwright, so they cannot share module-level state directly. Lives outside
// the repo tree (no .gitignore entry needed, nothing to accidentally commit) and is removed by
// global-teardown.
export const FIXTURE_HANDOFF_PATH = path.join(os.tmpdir(), 'xfs-mcp-test-fixtures.json');

export interface FixtureHandoff {
  allowedKeyPlaintext: string;
  revokedKeyPlaintext: string;
  deniedKeyPlaintext: string;
  editorKeyPlaintext: string;
  reviewerKeyPlaintext: string;
  outsiderKeyPlaintext: string;
  /** Snapshot of every fixture row, captured right after seeding, for the read-only sweep. */
  beforeSnapshot: unknown;
}

/** Hard guard: every destructive operation in this harness (migrate deploy, truncate) must
 * check this first. Protects the real `screenspec` database from ever being touched by a
 * config mistake in this file. */
export function assertTestDatabase(databaseUrl: string): void {
  const dbName = new URL(databaseUrl).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run the MCP test harness against database "${dbName}" -- ` +
        'it must end in "_test". This guard exists so a config mistake can never point ' +
        'migrate/seed/truncate at the real development database.',
    );
  }
}

export async function createTestDbClient(): Promise<PgClient> {
  assertTestDatabase(TEST_DATABASE_URL);
  const client = new PgClient({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  return client;
}

// Duplicated from apps/web/src/lib/api-key.ts (see the module comment above for why it can't
// be imported directly). Must stay byte-for-byte the same algorithm as that file's
// `hashApiKey` -- this is what makes a fixture-generated key authenticate against the real
// running server.
const API_KEY_PREFIX = 'xfs_';

export function generateApiKeyForTest(): string {
  return `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export function hashApiKeyForTest(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

export function localeText(text: string): { vi: string; en: string; ja: string } {
  return { vi: text, en: text, ja: text };
}

/**
 * create_project now gives a project English only. Tests that write `localeText` (vi/en/ja)
 * into a project they created over MCP widen it back to the three languages they write in.
 */
export async function useThreeLanguages(projectId: string): Promise<void> {
  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Project" SET languages = ARRAY['vi','en','ja']::TEXT[], "primaryLanguage" = 'vi' WHERE id = $1`, [projectId]);
  } finally {
    await db.end();
  }
}

// Read-only sweep support: a snapshot of every row this harness seeds, normalized so it can be
// deep-equal-compared before/after the test suite runs. `ApiKey."lastUsedAt"` is intentionally
// excluded -- it is the one field `requireApiKey` legitimately writes on every authenticated
// call (Phase 1, fire-and-forget), so the whole point of this snapshot is to prove nothing
// *else* changed.
export async function snapshotFixtureRows(db: PgClient): Promise<unknown> {
  // Sequential, not Promise.all: a single `pg.Client` connection serves one query at a time --
  // firing several concurrently on it only queues them internally (with a deprecation warning
  // as of pg 8.23), never actually parallelizes.
  const rows = async (sql: string, params: unknown[] = []): Promise<unknown[]> => (await db.query(sql, params)).rows;

  const users = await rows(`SELECT * FROM "User" WHERE id = ANY($1::text[]) ORDER BY id ASC`, [[FIXTURE.allowedUserId, FIXTURE.deniedUserId]]);
  const apiKeys = await rows(
    `SELECT id, "userId", name, "keyHash", "createdAt", "revokedAt" FROM "ApiKey" WHERE id = ANY($1::text[]) ORDER BY id ASC`,
    [[FIXTURE.allowedKeyId, FIXTURE.revokedKeyId, FIXTURE.deniedKeyId]],
  );
  const project = await rows(`SELECT * FROM "Project" WHERE id = $1`, [FIXTURE.projectId]);
  const screen = await rows(`SELECT * FROM "Screen" WHERE id = $1`, [FIXTURE.screenId]);
  const sections = await rows(`SELECT * FROM "Section" WHERE "screenId" = $1 ORDER BY id ASC`, [FIXTURE.screenId]);
  const designs = await rows(`SELECT * FROM "Design" WHERE "screenId" = $1 ORDER BY id ASC`, [FIXTURE.screenId]);
  const figmaSnapshots = await rows(`SELECT * FROM "FigmaSnapshot" WHERE id = $1`, [FIXTURE.figmaSnapshotId]);
  const nodes = await rows(`SELECT * FROM "Node" WHERE "screenId" = $1 ORDER BY id ASC`, [FIXTURE.screenId]);
  const specs = await rows(`SELECT * FROM "Spec" WHERE id = ANY($1::text[]) ORDER BY id ASC`, [
    [FIXTURE.specConfirmedId, FIXTURE.specSuggestedId],
  ]);
  // JSON round-trip: Date objects compare fine with deepStrictEqual after JSON.parse(JSON.stringify(...))
  // on BOTH snapshots (this function is the only place either one is produced), which is all
  // the read-only sweep needs -- it never compares against a live Date instance.
  return JSON.parse(
    JSON.stringify({ users, apiKeys, project, screen, sections, designs, figmaSnapshots, nodes, specs }),
  );
}
