// import_screen_bundle / import_project_bundle over MCP (2026-12-14-spec-folder-import, task 8).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, UPLOADS_ROOT, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

const P = 'mcp-import-project';
// finish_source_sync removes screens, so it gets a project of its own.
const PF = 'mcp-import-finish';
const OLD = 'This bundle comes from an older canonspec CLI. Update it and import again.';

let editor: Client;
let reviewer: Client;
let outsider: Client;

async function connect(key: string, name: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

async function db<T>(fn: (c: Awaited<ReturnType<typeof createTestDbClient>>) => Promise<T>): Promise<T> {
  const c = await createTestDbClient();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function seed(): Promise<void> {
  await db(async (c) => {
    for (const id of [P, PF]) {
      await c.query(`DELETE FROM "Project" WHERE id = $1`, [id]);
      await c.query(`INSERT INTO "Project" (id, name, languages, "primaryLanguage") VALUES ($1, 'MCP Import', ARRAY['vi','ja'], 'vi')`, [id]);
      await grantLegacyRoles(c, id);
    }
  });
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await seed();
  editor = await connect(handoff.editorKeyPlaintext, 'import-editor');
  reviewer = await connect(handoff.reviewerKeyPlaintext, 'import-reviewer');
  outsider = await connect(handoff.outsiderKeyPlaintext, 'import-outsider');
});
test.afterAll(async () => {
  await editor.close();
  await reviewer.close();
  await outsider.close();
});

const call = (c: Client, name: string, args: Record<string, unknown>) => c.callTool({ name, arguments: args });
const text = (r: Awaited<ReturnType<Client['callTool']>>) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';

async function files(dir = UPLOADS_ROOT): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(p)));
    else out.push(p);
  }
  return out.sort();
}

const piece = (key: string, kind: string, file = 'specs/sc1/sc1_SPEC.md') => ({ key, kind, path: file, lineStart: 1, lineEnd: 1, text: `text of ${key}` });
const sync = (runId: string = randomUUID(), commit = 'abc1234') => ({ runId, commit, dirty: false });
const SCREEN_PIECES: [string, string][] = [['meta', 'meta'], ['area:A', 'area'], ['item:A1', 'item'], ['BR-1', 'rule'], ['AC-1', 'ac'], ['Q1', 'question'], ['Q1#state', 'question-state']];

async function screenBundle(opts: { noise?: boolean; runId?: string } = {}) {
  const bytes = opts.noise
    ? await sharp(randomBytes(1400 * 800 * 3), { raw: { width: 1400, height: 800, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer()
    : await sharp({ create: { width: 120, height: 80, channels: 3, background: '#abc' } }).png().toBuffer();
  return {
    format: 'ssot',
    formatVersion: 2,
    sync: sync(opts.runId),
    pieces: SCREEN_PIECES.map(([key, kind]) => piece(key, kind)),
    source: { path: 'specs/sc1/sc1_SPEC.md', sha256: 'a'.repeat(64) },
    screen: { screenId: 'imp-sc1', name: 'Search', version: '0.1', description: 'About', pieces: ['meta'] },
    designs: [{ key: 'list', label: 'list', imageBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex') }],
    sections: [{ code: 'A', name: 'Header', pieces: ['area:A'] }],
    items: [{ key: 'A1', section: 'A', name: { vi: 'Tìm' }, type: 'Button', designKey: 'list', bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, spec: { logic: 'See [@loan](key:shared/_common/loan)' }, pieces: ['item:A1'] }],
    rules: [{ key: 'BR-1', name: 'Rule', logic: 'text', pieces: ['BR-1'] }],
    acs: [{ key: 'AC-1', section: 'A', given: 'g', when: 'w', then: 't', targets: ['A1'], pieces: ['AC-1'] }],
    questions: [{ key: 'imp-sc1/Q1', body: 'why?', priority: 'Cao', status: 'Open', itemKey: 'A1', pieces: ['Q1', 'Q1#state'] }],
  };
}

const projectBundle = () => ({
  sync: sync(),
  pieces: [
    piece('_common/loan#top', 'shared', '_common/loan.md'),
    piece('docs/project-overview#top', 'shared', 'docs/project-overview.md'),
    piece('docs/project-overview#roles', 'shared', 'docs/project-overview.md'),
  ],
  files: ['_common/loan.md', 'docs/project-overview.md'],
  complete: true,
  sharedSpecs: [{ key: '_common/loan', name: 'Loan', logic: 'Loan logic', pieces: ['_common/loan#top'] }],
  overview: { body: 'Overview', actors: [{ name: 'Admin', pieces: ['docs/project-overview#roles'] }], pieces: ['docs/project-overview#top', 'docs/project-overview#roles'] },
});

test('import_project_bundle: works, idempotent, dryRun leaves nothing', async () => {
  const dry = await call(editor, 'import_project_bundle', { projectId: P, bundle: projectBundle(), dryRun: true });
  expect(dry.isError).toBeFalsy();
  expect((dry.structuredContent as { sharedSpecs: { created: number }; dryRun: boolean }).sharedSpecs.created).toBe(1);
  expect(await db((c) => c.query(`SELECT 1 FROM "SharedSpec" WHERE "projectId" = $1`, [P]))).toMatchObject({ rowCount: 0 });

  const first = await call(editor, 'import_project_bundle', { projectId: P, bundle: projectBundle() });
  expect(first.isError).toBeFalsy();
  expect(first.structuredContent).toMatchObject({ sharedSpecs: { created: 1 }, actors: { created: 1 }, overview: 'created', dryRun: false });
  const second = await call(editor, 'import_project_bundle', { projectId: P, bundle: projectBundle() });
  expect(second.structuredContent).toMatchObject({ sharedSpecs: { created: 0, unchanged: 1 }, actors: { unchanged: 1 }, overview: 'unchanged' });
  const rows = await db((c) => c.query(`SELECT "externalKey" FROM "SharedSpec" WHERE "projectId" = $1`, [P]));
  expect(rows.rows.map((r) => r.externalKey)).toEqual(['_common/loan']);
});

test('import_screen_bundle: counts and historyUrl, shared ref resolved', async () => {
  const res = await call(editor, 'import_screen_bundle', { projectId: P, bundle: await screenBundle() });
  expect(res.isError, text(res)).toBeFalsy();
  const sc = res.structuredContent as { screenDbId: string; counts: Record<string, { created: number }>; unresolved: string[]; historyUrl: string; dryRun: boolean; source: { added: string[] }; stale: unknown[] };
  expect([...sc.source.added].sort()).toEqual(SCREEN_PIECES.map(([key]) => key).sort());
  expect(sc.stale).toEqual([]);
  expect(sc.counts).toMatchObject({ designs: { created: 1 }, sections: { created: 1 }, items: { created: 1 }, rules: { created: 1 }, acs: { created: 1 }, questions: { created: 1 } });
  expect(sc.unresolved).toEqual([]);
  expect(sc.historyUrl).toContain(`/projects/${P}/screens/${sc.screenDbId}/curate`);
  const again = await call(editor, 'import_screen_bundle', { projectId: P, bundle: await screenBundle() });
  expect((again.structuredContent as { counts: Record<string, { created: number; unchanged: number }> }).counts.items).toMatchObject({ created: 0, unchanged: 1 });
});

test('import_screen_bundle: dryRun gives the counts, writes no row and leaves no image file', async () => {
  const bundle = await screenBundle();
  bundle.screen.screenId = 'imp-dry';
  bundle.questions = [];
  bundle.acs = [];
  const before = await files();
  const res = await call(editor, 'import_screen_bundle', { projectId: P, bundle, dryRun: true });
  expect(res.isError, text(res)).toBeFalsy();
  expect((res.structuredContent as { counts: { items: { created: number } }; dryRun: boolean }).counts.items.created).toBe(1);
  expect(await db((c) => c.query(`SELECT 1 FROM "Screen" WHERE "projectId" = $1 AND "screenId" = 'imp-dry'`, [P]))).toMatchObject({ rowCount: 0 });
  expect(await files()).toEqual(before);
});

test('import_screen_bundle: a ~3 MB bundle goes through the endpoint', async () => {
  const bundle = await screenBundle({ noise: true });
  bundle.screen.screenId = 'imp-big';
  bundle.questions = [];
  bundle.acs = [];
  expect(JSON.stringify(bundle).length).toBeGreaterThan(2_500_000);
  const res = await call(editor, 'import_screen_bundle', { projectId: P, bundle, dryRun: true });
  expect(res.isError, text(res).slice(0, 300)).toBeFalsy();
});

test('an invalid bundle is a readable error', async () => {
  const bundle = await screenBundle();
  (bundle as { format: string }).format = 'other';
  const res = await call(editor, 'import_screen_bundle', { projectId: P, bundle });
  expect(res.isError).toBe(true);
  expect(text(res)).toMatch(/format/);
});

test('an approved screen is refused with the reopen message', async () => {
  await db((c) => c.query(`UPDATE "Screen" SET status = 'approved' WHERE "projectId" = $1 AND "screenId" = 'imp-sc1'`, [P]));
  const res = await call(editor, 'import_screen_bundle', { projectId: P, bundle: await screenBundle() });
  expect(res.isError).toBe(true);
  expect(text(res)).toMatch(/approved/);
  await db((c) => c.query(`UPDATE "Screen" SET status = 'draft' WHERE "projectId" = $1 AND "screenId" = 'imp-sc1'`, [P]));
});

test('a reviewer-role key (no editor role) and an outsider are refused', async () => {
  const r = await call(reviewer, 'import_project_bundle', { projectId: P, bundle: projectBundle() });
  expect(r.isError).toBe(true);
  expect(text(r)).toMatch(/forbidden|unknown project/);
  const s = await call(reviewer, 'import_screen_bundle', { projectId: P, bundle: await screenBundle() });
  expect(s.isError).toBe(true);
  const o = await call(outsider, 'import_project_bundle', { projectId: P, bundle: projectBundle() });
  expect(o.isError).toBe(true);
  expect(text(o)).toMatch(/unknown project id/);
});

test('a version 1 bundle gets the update message and nothing else', async () => {
  // What a version-1 CLI sends: no sync or pieces, and `force` on every call.
  const v1: Record<string, unknown> = { ...(await screenBundle()), formatVersion: 1 };
  delete v1.sync;
  delete v1.pieces;
  const screen = await call(editor, 'import_screen_bundle', { projectId: P, bundle: v1, dryRun: false, force: false });
  expect(screen.isError).toBe(true);
  expect(text(screen)).toContain(OLD);
  expect(text(screen)).not.toMatch(/sync|pieces|expected|force/);

  const project = await call(editor, 'import_project_bundle', { projectId: P, bundle: { sharedSpecs: [{ key: '_common/loan', name: 'Loan', logic: 'x' }], overview: { body: 'b', actors: [{ name: 'Admin' }] } }, dryRun: false, force: false });
  expect(project.isError).toBe(true);
  expect(text(project)).toContain(OLD);
  expect(text(project)).not.toMatch(/sync|pieces|expected|force/);
});

test('the listed input schemas still name their fields', async () => {
  const { tools } = await editor.listTools();
  for (const name of ['import_screen_bundle', 'import_project_bundle']) {
    const schema = tools.find((tool) => tool.name === name)!.inputSchema;
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(['bundle', 'dryRun', 'projectId']);
    expect(schema.required).toEqual(['projectId', 'bundle']);
  }
});

test('force is rejected as an unknown key', async () => {
  const s = await call(editor, 'import_screen_bundle', { projectId: P, bundle: await screenBundle(), force: true });
  expect(s.isError).toBe(true);
  expect(text(s)).toMatch(/force/);
  const p = await call(editor, 'import_project_bundle', { projectId: P, bundle: projectBundle(), force: false });
  expect(p.isError).toBe(true);
  expect(text(p)).toMatch(/force/);
});

async function importScreen(screenId: string, runId: string, commit = 'abc1234') {
  const bundle = await screenBundle({ runId });
  bundle.sync.commit = commit;
  bundle.screen.screenId = screenId;
  bundle.questions = [];
  bundle.acs = [];
  bundle.designs = [];
  for (const item of bundle.items as Partial<(typeof bundle.items)[number]>[]) {
    delete item.designKey;
    delete item.bbox;
  }
  const r = await call(editor, 'import_screen_bundle', { projectId: PF, bundle });
  expect(r.isError, text(r)).toBeFalsy();
}

type Finish = { syncId: string; commit: string | null; previousCommit: string | null; removedScreens: string[] };
const finish = (c: Client, args: { runId: string; complete: boolean; screenIds: string[] }) =>
  call(c, 'finish_source_sync', { projectId: PF, report: { screens: args.screenIds.length }, ...args });
const removedPieces = (scope: string) =>
  db(async (c) => (await c.query(`SELECT COUNT(*)::int AS n FROM "SourcePiece" WHERE "projectId" = $1 AND scope = $2 AND "removedInSyncId" IS NOT NULL`, [PF, scope])).rows[0].n as number);

test('finish_source_sync: closes the run and, on a complete one, removes the screens it did not list', async () => {
  const first = randomUUID();
  await importScreen('sc1', first, 'aaaaaaa');
  await importScreen('sc2', first, 'aaaaaaa');

  const partial = await finish(editor, { runId: first, complete: false, screenIds: ['sc1'] });
  expect(partial.isError, text(partial)).toBeFalsy();
  expect(partial.structuredContent).toMatchObject({ commit: 'aaaaaaa', previousCommit: null, removedScreens: [] });
  expect(await removedPieces('sc2')).toBe(0);

  const second = randomUUID();
  await importScreen('sc1', second, 'bbbbbbb');
  const full = await finish(editor, { runId: second, complete: true, screenIds: ['sc1'] });
  expect(full.isError, text(full)).toBeFalsy();
  const res = full.structuredContent as Finish;
  expect(res).toMatchObject({ commit: 'bbbbbbb', previousCommit: 'aaaaaaa', removedScreens: ['sc2'] });
  expect(await removedPieces('sc1')).toBe(0);
  expect(await removedPieces('sc2')).toBe(SCREEN_PIECES.length);
  const revisions = await db(async (c) => (await c.query(`SELECT COUNT(*)::int AS n FROM "SourcePieceRevision" WHERE "syncId" = $1 AND removed`, [res.syncId])).rows[0].n);
  expect(revisions).toBe(SCREEN_PIECES.length);
  const row = await db(async (c) => (await c.query(`SELECT "finishedAt", report FROM "SourceSync" WHERE id = $1`, [res.syncId])).rows[0]);
  expect(row.finishedAt).not.toBeNull();
  expect(row.report).toEqual({ screens: 1 });

  // Already removed: not named again.
  const again = await finish(editor, { runId: second, complete: true, screenIds: ['sc1'] });
  expect((again.structuredContent as Finish).removedScreens).toEqual([]);
});

test('finish_source_sync: an unknown run is a business error and removes nothing', async () => {
  const res = await finish(editor, { runId: randomUUID(), complete: true, screenIds: [] });
  expect(res.isError).toBe(true);
  expect(text(res)).toMatch(/no import with this runId/);
  expect(await removedPieces('sc1')).toBe(0);
});

test('finish_source_sync needs the editor role', async () => {
  const r = await finish(reviewer, { runId: randomUUID(), complete: true, screenIds: [] });
  expect(r.isError).toBe(true);
  expect(text(r)).toMatch(/forbidden|unknown project/);
  const o = await finish(outsider, { runId: randomUUID(), complete: true, screenIds: [] });
  expect(text(o)).toMatch(/unknown project id/);
});
