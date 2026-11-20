// diff_screen_spec (2026-11-13-mcp-lookup-partial-diff, task 6), run via `pnpm test:mcp`.
// Seeds its own two-language project and drives the editor key through real write tools.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

test.describe.configure({ mode: 'serial' });

const PROJECT = 'mcp-diff-project';
const SCREEN = { main: 'mcp-diff-screen', other: 'mcp-diff-screen-other' } as const;
const CODE = 'DIFF_MAIN';
const node = (n: number) => `mcp-diff-node-${n}`;
const loc = (vi: string, en = vi) => ({ vi, en });

let client: Client;

async function withDb<T>(fn: (db: Awaited<ReturnType<typeof createTestDbClient>>) => Promise<T>): Promise<T> {
  const db = await createTestDbClient();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await withDb(async (db) => {
    await db.query(`INSERT INTO "Project" (id, name, languages, "primaryLanguage") VALUES ($1, 'Diff Project', ARRAY['vi','en'], 'vi')`, [PROJECT]);
    await grantLegacyRoles(db, PROJECT);
    const screen = `INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, $3, $4, 'draft')`;
    await db.query(screen, [SCREEN.main, PROJECT, CODE, 'Diff main']);
    await db.query(screen, [SCREEN.other, PROJECT, 'DIFF_OTHER', 'Diff other']);
    for (const [screenId, prefix] of [[SCREEN.main, 'm'], [SCREEN.other, 'o']] as const) {
      for (let n = 1; n <= 3; n++) {
        const id = prefix === 'm' ? node(n) : `${node(n)}-other`;
        await db.query(
          `INSERT INTO "Node" (id, "screenId", "zOrder", "badgeNumber", "itemName", "itemType", include, "anchorStatus", status, "specScope")
           VALUES ($1, $2, $3, $3, $4::jsonb, 'Text', true, 'none', 'draft', 'node')`,
          [id, screenId, n, JSON.stringify(loc(`Item ${n}`))],
        );
        await db.query(`INSERT INTO "Spec" (id, "nodeId", required, logic) VALUES ($1, $2, false, $3::jsonb)`, [`${id}-spec`, id, JSON.stringify(loc(`Logic ${n}`))]);
      }
    }
  });
  client = new Client({ name: 'diff-screen-spec-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${handoff.editorKeyPlaintext}` } } }),
  );
});

test.afterAll(async () => {
  await client.close();
});

type Result = Awaited<ReturnType<Client['callTool']>>;
const call = (name: string, args: Record<string, unknown>): Promise<Result> => client.callTool({ name, arguments: args });
const diff = (args: Record<string, unknown>) => call('diff_screen_spec', { screenCode: CODE, format: 'json', ...args });
const textOf = (r: Result) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';
type Diff = {
  baseline: { fingerprint: string; pinned: boolean };
  currentFingerprint: string;
  unchanged: boolean;
  note?: string;
  items: {
    added: Array<{ url?: string }>;
    removed: Array<{ badge: number }>;
    changed: Array<{ fields: Array<{ field: string }> }>;
  };
  counts: { added: number; removed: number; changed: number };
};
const diffOf = (r: Result) => r.structuredContent as unknown as Diff;
const newFp = (r: Result) => (r.structuredContent as { newFingerprint: string }).newFingerprint;

async function snapshotExists(fingerprint: string): Promise<boolean> {
  return withDb(async (db) => (await db.query(`SELECT 1 FROM "ScreenSnapshot" WHERE fingerprint = $1`, [fingerprint])).rowCount === 1);
}

let fp0 = '';
let lastWriteFp = '';
let currentFp = '';

test('since a read fingerprint', async () => {
  const read = await call('get_screen_spec', { screenCode: CODE, format: 'json' });
  fp0 = (read.structuredContent as { contentFingerprint: string }).contentFingerprint;
  await expect.poll(() => snapshotExists(fp0)).toBe(true);

  let r = await call('update_spec_item', { nodeId: node(1), expectedFingerprint: fp0, spec: { logic: loc('Logic 1 changed') } });
  expect(r.isError).toBeFalsy();
  r = await call('delete_spec_item', { nodeId: node(3), expectedFingerprint: newFp(r) });
  expect(r.isError).toBeFalsy();
  r = await call('create_spec_item', { screenDbId: SCREEN.main, expectedFingerprint: newFp(r), itemName: loc('Brand new'), itemType: 'Text' });
  expect(r.isError).toBeFalsy();
  lastWriteFp = newFp(r);

  const d = await diff({ sinceFingerprint: fp0 });
  expect(d.isError).toBeFalsy();
  const out = diffOf(d);
  expect(out.baseline.fingerprint).toBe(fp0);
  expect(out.unchanged).toBe(false);
  expect(out.items.changed[0].fields.map((f) => f.field)).toContain('spec.logic');
  expect(out.items.removed[0].badge).toBe(3);
  expect(out.items.added).toHaveLength(1);
  expect(out.items.added[0].url).toBeTruthy();
  expect(out.currentFingerprint).toBe(lastWriteFp);
  currentFp = out.currentFingerprint;

  const md = await diff({ sinceFingerprint: fp0, format: 'markdown' });
  expect(textOf(md)).toContain('## Added');
  expect(textOf(md)).toContain('## Removed');
  expect(textOf(md)).toContain('## Changed');
});

test('chain from currentFingerprint', async () => {
  const out = diffOf(await diff({ sinceFingerprint: currentFp }));
  expect(out.unchanged).toBe(true);
  expect(out.counts).toEqual({ added: 0, removed: 0, changed: 0 });
});

test('unknown baseline', async () => {
  const r = await diff({ sinceFingerprint: 'deadbeefdeadbeef' });
  expect(r.isError).toBe(true);
  expect(textOf(r)).toContain('sinceApproved');
  expect(textOf(r)).toContain('No approval is recorded');
});

test('fingerprint of another screen', async () => {
  const other = await call('get_screen_spec', { screenDbId: SCREEN.other, format: 'json' });
  const otherFp = (other.structuredContent as { contentFingerprint: string }).contentFingerprint;
  await expect.poll(() => snapshotExists(otherFp)).toBe(true);
  const r = await diff({ sinceFingerprint: otherFp });
  expect(r.isError).toBe(true);
  expect(textOf(r)).toContain('sinceApproved');
  expect(textOf(r)).toContain('No approval is recorded');
});

test('sinceApproved without approval', async () => {
  const r = await diff({ sinceApproved: true });
  expect(r.isError).toBe(true);
  expect(textOf(r)).toContain('no approval recorded');
});

test('exactly one baseline', async () => {
  for (const args of [{ sinceFingerprint: fp0, sinceApproved: true }, {}]) {
    const r = await diff(args);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('exactly one of sinceFingerprint, sinceApproved or fromVersion');
  }
});

test('other-language-only change', async () => {
  const before = await call('get_screen_spec', { screenCode: CODE, format: 'json' });
  const base = (before.structuredContent as { contentFingerprint: string }).contentFingerprint;
  await expect.poll(() => snapshotExists(base)).toBe(true);
  const w = await call('update_spec_item', { nodeId: node(2), expectedFingerprint: base, spec: { logic: { en: 'English only edit' } } });
  expect(w.isError).toBeFalsy();
  const out = diffOf(await diff({ sinceFingerprint: base }));
  expect(out.unchanged).toBe(false);
  expect(out.counts).toEqual({ added: 0, removed: 0, changed: 0 });
  expect(out.note).toBeTruthy();
});

test('sinceApproved', async () => {
  await withDb((db) => db.query(`UPDATE "ScreenSnapshot" SET pinned = true WHERE fingerprint = $1`, [fp0]));
  const out = diffOf(await diff({ sinceApproved: true }));
  expect(out.baseline.pinned).toBe(true);
  expect(out.baseline.fingerprint).toBe(fp0);
  const unknown = await diff({ sinceFingerprint: 'deadbeefdeadbeef' });
  expect(unknown.isError).toBe(true);
  expect(textOf(unknown)).toContain('sinceApproved');
  expect(textOf(unknown)).toContain('has an approved baseline');
});

test('baseline equal to the current fingerprint without a snapshot row', async () => {
  const read = await call('get_screen_spec', { screenCode: CODE, format: 'json' });
  const fp = (read.structuredContent as { contentFingerprint: string }).contentFingerprint;
  await withDb((db) => db.query(`DELETE FROM "ScreenSnapshot" WHERE "screenId" = $1`, [SCREEN.main]));
  const r = await diff({ sinceFingerprint: fp });
  expect(r.isError).toBeFalsy();
  const out = diffOf(r);
  expect(out.unchanged).toBe(true);
  expect(out.baseline.fingerprint).toBe(fp);
  expect(out.currentFingerprint).toBe(fp);
});

test('sinceApproved on a screen approved before snapshots existed', async () => {
  await withDb((db) => db.query(`UPDATE "Screen" SET status = 'approved' WHERE id = $1`, [SCREEN.other]));
  await withDb((db) => db.query(`DELETE FROM "ScreenSnapshot" WHERE "screenId" = $1`, [SCREEN.other]));
  const r = await call('diff_screen_spec', { screenDbId: SCREEN.other, format: 'json', sinceApproved: true });
  expect(r.isError).toBeFalsy();
  const out = diffOf(r);
  expect(out.unchanged).toBe(true);
  expect(out.baseline.pinned).toBe(true);
});
