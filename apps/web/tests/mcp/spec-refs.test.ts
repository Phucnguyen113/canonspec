// Integration tests for spec references over MCP (2026-09-30-spec-references), run via
// `pnpm test:mcp`. Seeds its own project straight into the DB, like search-spec.test.ts:
// references live inside logic text, which is exactly what the seed writes.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

const R = {
  projectId: 'mcp-refs-project',
  screenA: 'mcp-refs-screen-a',
  screenB: 'mcp-refs-screen-b',
  screenC: 'mcp-refs-screen-c',
  nodeA1: 'mcp-refs-node-a1',
  nodeB5: 'mcp-refs-node-b5',
  nodeC1: 'mcp-refs-node-c1',
  nodeC2: 'mcp-refs-node-c2',
  sharedId: 'mcp-refs-shared',
} as const;

let handoff: FixtureHandoff;
let editor: Client;

async function db<T>(fn: (c: Awaited<ReturnType<typeof createTestDbClient>>) => Promise<T>): Promise<T> {
  const c = await createTestDbClient();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function seed(): Promise<void> {
  const loc = (vi: string, en = '') => JSON.stringify({ vi, en });
  await db(async (c) => {
    await c.query(`INSERT INTO "Project" (id, name, languages, "primaryLanguage") VALUES ($1, 'MCP Refs', ARRAY['vi','en'], 'vi')`, [R.projectId]);
    await grantLegacyRoles(c, R.projectId);
    for (const [id, code] of [[R.screenA, 'REF_A'], [R.screenB, 'REF_B'], [R.screenC, 'REF_C']]) {
      await c.query(`INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, $3, $3, 'draft')`, [id, R.projectId, code]);
    }
    const insertNode = `INSERT INTO "Node" (id, "screenId", "zOrder", "badgeNumber", "itemName", "itemType", include, "anchorStatus", status, "specScope")
                        VALUES ($1, $2, 1, $3, $4::jsonb, 'Button', true, 'none', 'draft', 'node')`;
    await c.query(insertNode, [R.nodeA1, R.screenA, 1, loc('Nút gửi')]);
    await c.query(insertNode, [R.nodeB5, R.screenB, 5, loc('Nút xác nhận')]);
    await c.query(insertNode, [R.nodeC1, R.screenC, 1, loc('Nút huỷ')]);
    await c.query(insertNode, [R.nodeC2, R.screenC, 2, loc('Nút phụ')]);
    await c.query(`INSERT INTO "SharedSpec" (id, "projectId", code, name, logic, "updatedAt") VALUES ($1, $2, 'CS-01', 'Múi giờ', $3::jsonb, now())`, [
      R.sharedId,
      R.projectId,
      loc(`Theo [@REF_B](spec:screen/${R.screenB})`),
    ]);
    const insertSpec = `INSERT INTO "Spec" (id, "nodeId", logic, "sharedSpecId") VALUES ($1, $2, $3::jsonb, $4)`;
    await c.query(insertSpec, [`${R.nodeA1}-spec`, R.nodeA1, loc(`Bấm thì chuyển sang [@REF_B #5](spec:node/${R.nodeB5}) và [@cũ](spec:node/mcp-refs-gone)`), null]);
    await c.query(insertSpec, [`${R.nodeB5}-spec`, R.nodeB5, loc('Xác nhận đơn'), null]);
    await c.query(insertSpec, [`${R.nodeC1}-spec`, R.nodeC1, loc(`Theo [@REF_B](spec:screen/${R.screenB})`), R.sharedId]);
  });
}

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await seed();
  editor = new Client({ name: 'spec-refs-test', version: '1.0.0' });
  await editor.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${handoff.editorKeyPlaintext}` } } }),
  );
});

test.afterAll(async () => {
  await editor.close();
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const call = (name: string, args: Json) => editor.callTool({ name, arguments: args });
const structured = (r: Awaited<ReturnType<Client['callTool']>>) => r.structuredContent as Json;
const text = (r: Awaited<ReturnType<Client['callTool']>>) => (r.content?.[0] as { text: string } | undefined)?.text ?? '';

test.describe.serial('get_screen_spec refs', () => {
  test('carries references (live labels, broken flag) and referencedBy with context', async () => {
    const a = structured(await call('get_screen_spec', { screenDbId: R.screenA, format: 'json' }));
    const a1 = a.items.find((i: Json) => i.id === R.nodeA1);
    expect(a1.spec.logic).toContain(`](spec:node/${R.nodeB5})`); // raw Markdown, refs intact
    expect(a1.references).toEqual([
      { key: `node:${R.nodeB5}`, label: 'Nút xác nhận ·REF_B · #5' },
      { key: 'node:mcp-refs-gone', label: 'cũ', broken: true },
    ]);

    const b = structured(await call('get_screen_spec', { screenDbId: R.screenB, format: 'json' }));
    const b5 = b.items.find((i: Json) => i.id === R.nodeB5);
    expect(b5.referencedBy).toEqual([{ key: `node:${R.nodeA1}`, label: 'Nút gửi ·REF_A · #1', context: expect.stringContaining('@REF_B #5') }]);

    const c = structured(await call('get_screen_spec', { screenDbId: R.screenC, format: 'json' }));
    expect(c.items.find((i: Json) => i.id === R.nodeC1).references).toEqual([
      { key: `screen:${R.screenB}`, label: 'REF_B ·REF_B', viaShared: `shared:${R.sharedId}` },
    ]);
  });

  test('markdown prints the same relations', async () => {
    const md = text(await call('get_screen_spec', { screenDbId: R.screenA }));
    expect(md).toContain(`- References: Nút xác nhận ·REF_B · #5 \`node:${R.nodeB5}\``);
  });

  // Review Focus 5: an inbound ref added on ANOTHER screen must not stale this screen's fingerprint.
  test('fingerprint is unchanged when another screen adds a ref to this one', async () => {
    const before = structured(await call('get_screen_spec', { screenDbId: R.screenB, format: 'json' })).contentFingerprint;
    await db((c) =>
      c.query(`INSERT INTO "Spec" (id, "nodeId", logic) VALUES ($1, $2, $3::jsonb)`, [
        `${R.nodeC2}-spec`,
        R.nodeC2,
        JSON.stringify({ vi: `Xem [@B](spec:node/${R.nodeB5})` }),
      ]),
    );
    const after = structured(await call('get_screen_spec', { screenDbId: R.screenB, format: 'json' }));
    expect(after.contentFingerprint).toBe(before);
    expect(after.items.find((i: Json) => i.id === R.nodeB5).referencedBy.map((b: Json) => b.key)).toContain(`node:${R.nodeC2}`);
  });
});

test.describe.serial('get_related_specs', () => {
  test('is listed with schemas', async () => {
    const { tools } = await editor.listTools();
    const tool = tools.find((t) => t.name === 'get_related_specs');
    expect(tool?.outputSchema).toBeTruthy();
    expect(tool?.description).toContain('referencedBy');
  });

  test('returns depth-1 neighbours both ways with their content and links', async () => {
    const r = structured(await call('get_related_specs', { projectId: R.projectId, target: { kind: 'node', id: R.nodeB5 } }));
    expect(r.target).toMatchObject({ key: `node:${R.nodeB5}`, label: 'Nút xác nhận ·REF_B · #5' });
    expect(r.edges.map((e: Json) => `${e.from}>${e.to}@${e.depth}${e.direction}`).sort()).toEqual(
      [`node:${R.nodeA1}>node:${R.nodeB5}@1in`, `node:${R.nodeC2}>node:${R.nodeB5}@1in`].sort(),
    );
    const a1 = r.nodes.find((n: Json) => n.key === `node:${R.nodeA1}`);
    expect(a1).toMatchObject({ kind: 'node', screen: { code: 'REF_A', status: 'draft' }, badge: 1, itemName: 'Nút gửi' });
    expect(a1.logic).toContain('Bấm thì chuyển sang');
    expect(a1.url).toContain(`/screens/${R.screenA}/curate?item=${R.nodeA1}`);
    expect(r.truncated).toBe(false);
  });

  test('follows depth 2 through a shared spec to its consumers', async () => {
    const r = structured(await call('get_related_specs', { projectId: R.projectId, target: { kind: 'screen', id: R.screenB }, direction: 'in', depth: 2 }));
    expect(r.edges.map((e: Json) => `${e.from}@${e.depth}`)).toEqual([`shared:${R.sharedId}@1`, `node:${R.nodeC1}@2`]);
  });

  test('omits logic when includeContent is false, and refuses an unknown target', async () => {
    const r = structured(await call('get_related_specs', { projectId: R.projectId, target: { kind: 'node', id: R.nodeB5 }, includeContent: false }));
    expect(r.nodes.every((n: Json) => n.logic === undefined)).toBe(true);
    const bad = await call('get_related_specs', { projectId: R.projectId, target: { kind: 'node', id: 'nope' } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain('unknown target');
  });
});

test.describe.serial('write and delete guards', () => {
  const fingerprint = async (screenDbId: string) =>
    structured(await call('get_screen_spec', { screenDbId, format: 'json' })).contentFingerprint as string;

  test('update_spec_item reports broken refs in the logic it wrote, but still writes', async () => {
    const r = await call('update_spec_item', {
      nodeId: R.nodeB5,
      expectedFingerprint: await fingerprint(R.screenB),
      spec: { logic: { vi: `Xem [@A1](spec:node/${R.nodeA1}) và [@mất](spec:node/mcp-refs-missing)` } },
    });
    expect(r.isError).toBeFalsy();
    expect(structured(r).brokenRefs).toEqual([{ key: 'node:mcp-refs-missing', label: 'mất' }]);
  });

  test('delete_spec_item refuses an item others reference unless acknowledged', async () => {
    const refused = await call('delete_spec_item', { nodeId: R.nodeB5, expectedFingerprint: await fingerprint(R.screenB) });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain('This item is referenced by');
    expect(text(refused)).toContain(`node:${R.nodeA1}`);

    const ok = await call('delete_spec_item', { nodeId: R.nodeB5, expectedFingerprint: await fingerprint(R.screenB), acknowledgeIncomingRefs: true });
    expect(ok.isError).toBeFalsy();
    const a = structured(await call('get_screen_spec', { screenDbId: R.screenA, format: 'json' }));
    expect(a.items.find((i: Json) => i.id === R.nodeA1).references[0]).toMatchObject({ key: `node:${R.nodeB5}`, broken: true, label: 'REF_B #5' });
  });
});
