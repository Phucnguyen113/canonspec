// Screen versions over MCP (2026-11-20 screen versions, task 5), run via `pnpm test:mcp`:
// `reason` on writes, list_screen_versions, get_screen_spec `version`/`at`, diff_screen_spec
// `fromVersion`/`toVersion`. Seeds its own two-language project; the editor key writes, the
// reviewer key stands in for a read-only member.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

test.describe.configure({ mode: 'serial' });

const PROJECT = 'mcp-versions-project';
const SCREEN = { main: 'mcp-versions-screen', fresh: 'mcp-versions-screen-fresh' } as const;
const CODE = 'VER_MAIN';
const FRESH_CODE = 'VER_FRESH';
const node = (n: number) => `mcp-versions-node-${n}`;
const loc = (vi: string, en = vi) => ({ vi, en });
const REASON = 'QA: newest first';
const LONG_AGO = '2000-01-01T00:00:00Z';

let editor: Client;
let viewer: Client;

async function withDb<T>(fn: (db: Awaited<ReturnType<typeof createTestDbClient>>) => Promise<T>): Promise<T> {
  const db = await createTestDbClient();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

async function connect(key: string, name: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }),
  );
  return client;
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await withDb(async (db) => {
    await db.query(`INSERT INTO "Project" (id, name, languages, "primaryLanguage") VALUES ($1, 'Versions Project', ARRAY['vi','en'], 'vi')`, [PROJECT]);
    await grantLegacyRoles(db, PROJECT);
    const screen = `INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, $3, $4, 'draft')`;
    await db.query(screen, [SCREEN.main, PROJECT, CODE, 'Versions main']);
    await db.query(screen, [SCREEN.fresh, PROJECT, FRESH_CODE, 'Versions fresh']);
    for (const [screenId, suffix] of [[SCREEN.main, ''], [SCREEN.fresh, '-fresh']] as const) {
      for (let n = 1; n <= 2; n++) {
        const id = `${node(n)}${suffix}`;
        await db.query(
          `INSERT INTO "Node" (id, "screenId", "zOrder", "badgeNumber", "itemName", "itemType", include, "anchorStatus", status, "specScope")
           VALUES ($1, $2, $3, $3, $4::jsonb, 'Text', true, 'none', 'draft', 'node')`,
          [id, screenId, n, JSON.stringify(loc(`Item ${n}`))],
        );
        await db.query(`INSERT INTO "Spec" (id, "nodeId", required, logic) VALUES ($1, $2, false, $3::jsonb)`, [`${id}-spec`, id, JSON.stringify(loc(`Logic ${n}`))]);
      }
    }
  });
  editor = await connect(handoff.editorKeyPlaintext, 'screen-versions-test');
  viewer = await connect(handoff.reviewerKeyPlaintext, 'screen-versions-test-viewer');
});

test.afterAll(async () => {
  await editor.close();
  await viewer.close();
});

type Result = Awaited<ReturnType<Client['callTool']>>;
const call = (name: string, args: Record<string, unknown>, client: Client = editor): Promise<Result> => client.callTool({ name, arguments: args });
const textOf = (r: Result) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';
const fingerprintOf = async () =>
  ((await call('get_screen_spec', { screenCode: CODE, format: 'json' })).structuredContent as { contentFingerprint: string }).contentFingerprint;

type VersionList = {
  screenCode: string;
  name: string;
  total: number;
  versions: Array<{
    number: number;
    source: string;
    reason: string | null;
    actorName: string | null;
    changes: { itemsAdded: number; itemsRemoved: number; itemsChanged: number } | null;
  }>;
};
type Spec = {
  items: Array<{ id: string; spec?: { logic: string } }>;
  historical?: { version: number; createdAt: string; updatedAt: string; reason: string | null; actorName: string | null };
};
type Diff = { unchanged: boolean; items: { changed: Array<{ id: string; fields: Array<{ field: string }> }> }; counts: { changed: number } };

async function versionCount(screenId: string): Promise<number> {
  return withDb(async (db) => Number((await db.query(`SELECT count(*)::int AS n FROM "ScreenVersion" WHERE "screenId" = $1`, [screenId])).rows[0].n));
}

test('calls without the new parameters return what they did before', async () => {
  const read = await call('get_screen_spec', { screenCode: CODE, format: 'json' });
  expect(read.isError).toBeFalsy();
  const spec = read.structuredContent as Spec;
  expect(spec.historical).toBeUndefined();
  expect(spec.items.find((i) => i.id === node(1))?.spec?.logic).toBe('Logic 1');
  const md = await call('get_screen_spec', { screenCode: CODE });
  expect(textOf(md).startsWith('# Versions main')).toBe(true);

  const fp = (read.structuredContent as { contentFingerprint: string }).contentFingerprint;
  const d = await call('diff_screen_spec', { screenCode: CODE, format: 'json', sinceFingerprint: fp });
  expect(d.isError).toBeFalsy();
  expect((d.structuredContent as Diff).unchanged).toBe(true);
  const none = await call('diff_screen_spec', { screenCode: CODE, format: 'json' });
  expect(none.isError).toBe(true);
  expect(textOf(none)).toContain('exactly one of sinceFingerprint, sinceApproved or fromVersion');
});

test('a reason over 500 characters is a validation error and writes nothing', async () => {
  const r = await call('update_spec_item', { nodeId: node(1), expectedFingerprint: await fingerprintOf(), spec: { logic: loc('Too long') }, reason: 'x'.repeat(501) });
  expect(r.isError).toBe(true);
  expect(textOf(r).toLowerCase()).toContain('validation');
  expect(await versionCount(SCREEN.main)).toBe(0);
  const spec = (await call('get_screen_spec', { screenCode: CODE, format: 'json' })).structuredContent as Spec;
  expect(spec.items.find((i) => i.id === node(1))?.spec?.logic).toBe('Logic 1');
});

test('update_spec_item with a reason lands as version 2 over the baseline', async () => {
  const r = await call('update_spec_item', { nodeId: node(1), expectedFingerprint: await fingerprintOf(), spec: { logic: loc('Logic 1 changed') }, reason: REASON });
  expect(r.isError).toBeFalsy();

  const list = await call('list_screen_versions', { screenCode: CODE });
  expect(list.isError).toBeFalsy();
  const out = list.structuredContent as VersionList;
  expect(out.screenCode).toBe(CODE);
  expect(out.name).toBe('Versions main');
  expect(out.total).toBe(2);
  expect(out.versions.map((v) => [v.number, v.source, v.reason])).toEqual([
    [2, 'mcp', REASON],
    [1, 'baseline', 'baseline'],
  ]);
  expect(out.versions[0].actorName).toBe('MCP Fixture Editor User');
  expect(out.versions[0].changes).toMatchObject({ itemsAdded: 0, itemsRemoved: 0, itemsChanged: 1 });
  expect(out.versions[1].changes).toBeNull();

  const lines = textOf(list).split('\n');
  expect(lines.some((l) => l.startsWith('v2 · ') && l.includes(`MCP Fixture Editor User · ${REASON} · +0 −0 ~1`))).toBe(true);
  expect(lines.some((l) => l.startsWith('v1 · '))).toBe(true);

  const limited = (await call('list_screen_versions', { screenCode: CODE, limit: 1 })).structuredContent as VersionList;
  expect(limited.total).toBe(2);
  expect(limited.versions.map((v) => v.number)).toEqual([2]);
  const badLimit = await call('list_screen_versions', { screenCode: CODE, limit: 101 });
  expect(badLimit.isError).toBe(true);
});

test('get_screen_spec version shows the old spec, marked historical', async () => {
  const json = await call('get_screen_spec', { screenCode: CODE, version: 1, format: 'json' });
  expect(json.isError).toBeFalsy();
  const spec = json.structuredContent as Spec;
  expect(spec.items.find((i) => i.id === node(1))?.spec?.logic).toBe('Logic 1');
  expect(spec.historical).toMatchObject({ version: 1, reason: 'baseline', actorName: null });

  const md = await call('get_screen_spec', { screenCode: CODE, version: 1 });
  expect(md.isError).toBeFalsy();
  const text = textOf(md);
  expect(text.split('\n')[0]).toMatch(new RegExp(`^> Version 1 of ${CODE} \\(.+\\): historical, not the current spec\\.$`));
  expect(text).toContain('Logic 1');
  expect(text).not.toContain('Logic 1 changed');

  const latest = (await call('get_screen_spec', { screenCode: CODE, at: new Date(Date.now() + 60_000).toISOString(), format: 'json' })).structuredContent as Spec;
  expect(latest.historical?.version).toBe(2);
  expect(latest.items.find((i) => i.id === node(1))?.spec?.logic).toBe('Logic 1 changed');
});

test('get_screen_spec version/at errors', async () => {
  const before = await call('get_screen_spec', { screenCode: CODE, at: LONG_AGO });
  expect(before.isError).toBe(true);
  expect(textOf(before)).toMatch(/history starts at/);
  expect(textOf(before)).toContain(`No version of ${CODE} exists at ${LONG_AGO}`);

  const both = await call('get_screen_spec', { screenCode: CODE, version: 1, at: LONG_AGO });
  expect(both.isError).toBe(true);

  const missing = await call('get_screen_spec', { screenCode: CODE, version: 9 });
  expect(missing.isError).toBe(true);
  expect(textOf(missing)).toBe(`${CODE} has no version 9 (latest is 2).`);
});

test('a never-versioned screen gets its baseline on the first history read', async () => {
  expect(await versionCount(SCREEN.fresh)).toBe(0);
  const r = await call('get_screen_spec', { screenCode: FRESH_CODE, version: 1, format: 'json' });
  expect(r.isError).toBeFalsy();
  expect((r.structuredContent as Spec).historical?.version).toBe(1);
  expect(await versionCount(SCREEN.fresh)).toBe(1);
  const d = await call('diff_screen_spec', { screenCode: FRESH_CODE, format: 'json', fromVersion: 1 });
  expect(d.isError).toBeFalsy();
  expect((d.structuredContent as Diff).counts.changed).toBe(0);
  // The stored baseline compares equal to the live spec it was taken from.
  expect((d.structuredContent as Diff).unchanged).toBe(true);
});

test('diff_screen_spec fromVersion / toVersion', async () => {
  for (const args of [{ fromVersion: 1 }, { fromVersion: 1, toVersion: 2 }]) {
    const r = await call('diff_screen_spec', { screenCode: CODE, format: 'json', ...args });
    expect(r.isError).toBeFalsy();
    const out = r.structuredContent as Diff;
    expect(out.unchanged).toBe(false);
    expect(out.items.changed).toHaveLength(1);
    expect(out.items.changed[0].id).toBe(node(1));
    expect(out.items.changed[0].fields.map((f) => f.field)).toContain('spec.logic');
  }
  const md = await call('diff_screen_spec', { screenCode: CODE, fromVersion: 1 });
  expect(textOf(md)).toContain('## Changed');
  expect(textOf(md)).toContain('Logic 1 changed');

  const same = await call('diff_screen_spec', { screenCode: CODE, format: 'json', fromVersion: 2, toVersion: 2 });
  expect((same.structuredContent as Diff).unchanged).toBe(true);
  // Version 2 is the latest: nothing changed since.
  const sinceLatest = await call('diff_screen_spec', { screenCode: CODE, format: 'json', fromVersion: 2 });
  expect((sinceLatest.structuredContent as Diff).unchanged).toBe(true);
  expect((sinceLatest.structuredContent as Diff & { note?: string }).note).toBeUndefined();

  for (const args of [{ fromVersion: 1, sinceApproved: true }, { toVersion: 2, sinceApproved: true }, { toVersion: 2 }]) {
    const r = await call('diff_screen_spec', { screenCode: CODE, format: 'json', ...args });
    expect(r.isError).toBe(true);
  }
  const missing = await call('diff_screen_spec', { screenCode: CODE, format: 'json', fromVersion: 9 });
  expect(missing.isError).toBe(true);
  expect(textOf(missing)).toBe(`${CODE} has no version 9 (latest is 2).`);
});

test('a read-only member lists versions but cannot write', async () => {
  const list = await call('list_screen_versions', { screenCode: CODE }, viewer);
  expect(list.isError).toBeFalsy();
  expect((list.structuredContent as VersionList).total).toBe(2);
  const fp = await fingerprintOf();
  const w = await call('update_spec_item', { nodeId: node(2), expectedFingerprint: fp, spec: { logic: loc('Nope') }, reason: 'viewer' }, viewer);
  expect(w.isError).toBe(true);
  expect(textOf(w)).toContain('forbidden');
});

test('reason reaches the version from the other write tools', async () => {
  let r = await call('create_section', { screenDbId: SCREEN.main, expectedFingerprint: await fingerprintOf(), code: 'S1', name: loc('Section one'), reason: 'add section' });
  expect(r.isError).toBeFalsy();
  r = await call('write_screen_spec', {
    screenDbId: SCREEN.main,
    expectedFingerprint: (r.structuredContent as { newFingerprint: string }).newFingerprint,
    create: [{ itemName: loc('Batch item'), itemType: 'Text', spec: { required: false, logic: loc('Batch logic') } }],
    reason: 'batch write',
  });
  expect(r.isError).toBeFalsy();
  const out = (await call('list_screen_versions', { screenCode: CODE })).structuredContent as VersionList;
  expect(out.versions.slice(0, 2).map((v) => v.reason)).toEqual(['batch write', 'add section']);
});
