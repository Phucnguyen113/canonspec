// MCP acceptance-criteria tools (2026-10-16-acceptance-criteria, task 6).
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, localeText, type FixtureHandoff } from './fixtures';

let editorClient: Client;
let reviewerClient: Client;

async function connect(name: string, key: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  editorClient = await connect('ac-tools-editor', handoff.editorKeyPlaintext);
  reviewerClient = await connect('ac-tools-reviewer', handoff.reviewerKeyPlaintext);
});
test.afterAll(async () => {
  await editorClient.close();
  await reviewerClient.close();
});

type Result = Awaited<ReturnType<Client['callTool']>>;
const errorText = (r: Result) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';
const call = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
const item = (over: Record<string, unknown> = {}) => ({ given: 'g', when: 'w', then: 't', targetIds: [FIXTURE.writeNodeIncludedId], ...over });

type ListOut = {
  fixture: { body: string; updatedAt: string } | null;
  items: { id: string; code: string; status: string; updatedAt: string; section: string | null; sectionId: string | null }[];
  uncoveredRules: { id: string; code: string; name: string }[];
};
async function list(screenDbId: string = FIXTURE.writeScreenId): Promise<ListOut> {
  return (await call(editorClient, 'list_acceptance_criteria', { screenDbId })).structuredContent as ListOut;
}

async function db<T>(fn: (c: Awaited<ReturnType<typeof createTestDbClient>>) => Promise<T>): Promise<T> {
  const c = await createTestDbClient();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

test('editor creates 2 AC: codes AC-n, status suggested in list', async () => {
  const res = await call(editorClient, 'create_acceptance_criteria', { screenDbId: FIXTURE.writeScreenId, items: [item(), item({ given: 'g2' })] });
  expect(res.isError).toBeFalsy();
  const created = (res.structuredContent as { created: { id: string; code: string }[] }).created;
  expect(created).toHaveLength(2);
  for (const c of created) expect(c.code).toMatch(/^AC-\d+$/);
  const l = await list();
  for (const c of created) expect(l.items.find((i) => i.id === c.id)?.status).toBe('suggested');
});

test('reviewer: every write tool is refused', async () => {
  const [a] = (await list()).items;
  const calls: [string, Record<string, unknown>][] = [
    ['create_acceptance_criteria', { screenDbId: FIXTURE.writeScreenId, items: [item()] }],
    ['update_acceptance_criterion', { id: a.id, patch: { given: 'x' }, expectedUpdatedAt: a.updatedAt }],
    ['delete_acceptance_criterion', { id: a.id }],
    ['set_screen_fixture', { screenDbId: FIXTURE.writeScreenId, body: 'x', expectedUpdatedAt: null }],
  ];
  for (const [name, args] of calls) {
    const res = await call(reviewerClient, name, args);
    expect(res.isError, name).toBe(true);
    expect(errorText(res), name).toContain('forbidden');
  }
});

test('batch of 51 is refused and nothing is written', async () => {
  const before = (await list()).items.length;
  const res = await call(editorClient, 'create_acceptance_criteria', { screenDbId: FIXTURE.writeScreenId, items: Array.from({ length: 51 }, () => item()) });
  expect(res.isError).toBe(true);
  expect((await list()).items.length).toBe(before);
});

test('list items carry sectionId alongside the section code', async () => {
  const { items } = await list();
  expect(items.length).toBeGreaterThan(0);
  for (const i of items) expect(i).toHaveProperty('sectionId');
});

test('a foreign section is refused with a section-free target message', async () => {
  const res = await call(editorClient, 'create_acceptance_criteria', { screenDbId: FIXTURE.writeScreenId, items: [item({ sectionId: 'no-such-section' })] });
  expect(res.isError).toBe(true);
  expect(errorText(res)).not.toContain('(or section)');
});

test('target on another screen is refused', async () => {
  const before = (await list()).items.length;
  const res = await call(editorClient, 'create_acceptance_criteria', { screenDbId: FIXTURE.writeScreenId, items: [item({ targetIds: [FIXTURE.writeLockedNodeId] })] });
  expect(res.isError).toBe(true);
  expect((await list()).items.length).toBe(before);
});

test('update with a stale expectedUpdatedAt is a conflict; fresh one succeeds', async () => {
  const [a] = (await list()).items;
  const stale = await call(editorClient, 'update_acceptance_criterion', { id: a.id, patch: { given: 'new' }, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' });
  expect(stale.isError).toBe(true);
  expect(errorText(stale)).toContain('Conflict');
  const fresh = await call(editorClient, 'update_acceptance_criterion', { id: a.id, patch: { given: 'new' }, expectedUpdatedAt: a.updatedAt });
  expect(fresh.isError).toBeFalsy();
});

test('delete: suggested works, confirmed is refused', async () => {
  const created = (await call(editorClient, 'create_acceptance_criteria', { screenDbId: FIXTURE.writeScreenId, items: [item(), item()] })).structuredContent as {
    created: { id: string }[];
  };
  const [sug, conf] = created.created;
  await db((c) => c.query(`UPDATE "AcceptanceCriterion" SET status = 'confirmed' WHERE id = $1`, [conf.id]));
  const refused = await call(editorClient, 'delete_acceptance_criterion', { id: conf.id });
  expect(refused.isError).toBe(true);
  expect(errorText(refused)).toContain('UI');
  const done = await call(editorClient, 'delete_acceptance_criterion', { id: sug.id });
  expect(done.isError).toBeFalsy();
  const ids = (await list()).items.map((i) => i.id);
  expect(ids).toContain(conf.id);
  expect(ids).not.toContain(sug.id);
});

test('get_screen_spec carries the AC summary and its fingerprint is unaffected by AC writes', async () => {
  const ruleId = `ac-rule-${randomBytes(4).toString('hex')}`;
  await db((c) =>
    c.query(
      `INSERT INTO "Node" (id, "screenId", "zOrder", "badgeNumber", "ruleNumber", "specScope", "itemName", "itemType", include, "anchorStatus")
       VALUES ($1, $2, 90, 90, 90, 'screen', $3::jsonb, 'Text', true, 'none')`,
      [ruleId, FIXTURE.writeScreenId, JSON.stringify(localeText('Uncovered Rule'))],
    ),
  );
  try {
    const get = async () => (await call(editorClient, 'get_screen_spec', { screenDbId: FIXTURE.writeScreenId, format: 'json' })).structuredContent as {
      contentFingerprint: string;
      acceptanceCriteria: { total: number; suggested: number; uncoveredRules: { id: string; code: string; name: string }[] };
    };
    const before = await get();
    expect(before.acceptanceCriteria.uncoveredRules.find((r) => r.id === ruleId)).toMatchObject({ code: 'BR-90', name: expect.any(String) });
    expect(before.acceptanceCriteria.uncoveredRules.find((r) => r.id === ruleId)?.name).not.toBe('');
    await call(editorClient, 'create_acceptance_criteria', { screenDbId: FIXTURE.writeScreenId, items: [item({ targetIds: [ruleId] })] });
    const after = await get();
    expect(after.contentFingerprint).toBe(before.contentFingerprint);
    expect(after.acceptanceCriteria.total).toBe(before.acceptanceCriteria.total + 1);
    expect(after.acceptanceCriteria.suggested).toBe(before.acceptanceCriteria.suggested + 1);
    expect(after.acceptanceCriteria.uncoveredRules.find((r) => r.id === ruleId)).toBeUndefined();
    const md = await call(editorClient, 'get_screen_spec', { screenDbId: FIXTURE.writeScreenId });
    expect(errorText(md)).toContain('list_acceptance_criteria');
  } finally {
    await db((c) => c.query(`DELETE FROM "Node" WHERE id = $1`, [ruleId]));
  }
});

test('approved (locked) screen still accepts AC and fixture writes', async () => {
  const res = await call(editorClient, 'create_acceptance_criteria', { screenDbId: FIXTURE.writeLockedScreenId, items: [item({ targetIds: [FIXTURE.writeLockedNodeId] })] });
  expect(res.isError).toBeFalsy();
  const fx = await call(editorClient, 'set_screen_fixture', { screenDbId: FIXTURE.writeLockedScreenId, body: 'persona: A', expectedUpdatedAt: null });
  expect(fx.isError).toBeFalsy();
  // stale stamp (null while a fixture now exists): refused, body unchanged
  const stale = await call(editorClient, 'set_screen_fixture', { screenDbId: FIXTURE.writeLockedScreenId, body: 'persona: B', expectedUpdatedAt: null });
  expect(stale.isError).toBe(true);
  expect(errorText(stale)).toContain('Conflict');
  expect((await list(FIXTURE.writeLockedScreenId)).fixture?.body).toBe('persona: A');
  const stamp = (await list(FIXTURE.writeLockedScreenId)).fixture!.updatedAt;
  const fresh = await call(editorClient, 'set_screen_fixture', { screenDbId: FIXTURE.writeLockedScreenId, body: 'persona: C', expectedUpdatedAt: stamp });
  expect(fresh.isError).toBeFalsy();
  const l = await list(FIXTURE.writeLockedScreenId);
  expect(l.items.length).toBeGreaterThan(0);
});
