// Integration tests for search_spec and get_screen_spec's per-item url (2026-09-28-spec-search-mcp),
// run via `pnpm test:mcp`. Seeds its OWN project straight into the DB: the matcher's ranking and
// link choice depend on screen status, anchor state and item status, which the write tools cannot
// all set (approving a screen goes through the review gate). global-setup truncates every table at
// the start of each run, so these rows never outlive a run. File sorts after mcp-endpoint.test.ts,
// whose read-only sweep covers FIXTURE.* rows only.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, TEST_BASE_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

const S = {
  projectId: 'mcp-search-project',
  approvedScreenId: 'mcp-search-screen-approved',
  draftScreenId: 'mcp-search-screen-draft',
  designId: 'mcp-search-design',
  confirmedNodeId: 'mcp-search-node-confirmed',
  logicNodeId: 'mcp-search-node-logic',
  draftNodeId: 'mcp-search-node-draft',
  excludedNodeId: 'mcp-search-node-excluded',
} as const;

type Hit = {
  screen: { id: string; code: string; name: string; status: string };
  node: { id: string; badge: number; itemName: string; itemType: string; status: string; specScope: string };
  section: string | null;
  matchedTerms: string[];
  matchedFields: string[];
  snippet: string;
  snippetLanguage?: string;
  url: string;
  linkTarget: 'view' | 'curate';
};

let handoff: FixtureHandoff;
let client: Client;

async function seed(): Promise<void> {
  const db = await createTestDbClient();
  const loc = (vi: string, ja = '', en = '') => JSON.stringify({ vi, en, ja });
  try {
    await db.query(`INSERT INTO "Project" (id, name) VALUES ($1, 'MCP Search Project')`, [S.projectId]);
    await grantLegacyRoles(db, S.projectId);
    await db.query(`INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, 'SEARCH_A', 'Job Fair detail', 'approved')`, [
      S.approvedScreenId,
      S.projectId,
    ]);
    await db.query(`INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, 'SEARCH_B', 'Draft screen', 'draft')`, [
      S.draftScreenId,
      S.projectId,
    ]);
    await db.query(
      `INSERT INTO "Design" (id, "screenId", label, "order", "backgroundImage", width, height) VALUES ($1, $2, 'Main', 0, '/none.png', 400, 800)`,
      [S.designId, S.approvedScreenId],
    );
    // A rule (specScope 'screen') always holds a BR number in the app, so the seed gives it one too.
    const insertNode = `INSERT INTO "Node" (id, "screenId", "designId", bbox, "zOrder", "badgeNumber", "itemName", "itemType", include, "anchorStatus", status, "specScope", "ruleNumber")
                        VALUES ($1, $2, $3, $4::jsonb, 1, $5, $6::jsonb, $7, $8, $9, $10, $11, $12)`;
    const bbox = JSON.stringify({ x: 0.1, y: 0.1, w: 0.2, h: 0.1 });
    await db.query(insertNode, [S.confirmedNodeId, S.approvedScreenId, S.designId, bbox, 1, loc('Số vòng phỏng vấn'), 'Text', true, 'confirmed', 'approved', 'node', null]);
    await db.query(insertNode, [S.logicNodeId, S.approvedScreenId, null, null, 2, loc('Điều kiện tham gia'), 'Text', true, 'none', 'review', 'screen', 4]);
    await db.query(insertNode, [S.draftNodeId, S.draftScreenId, null, null, 1, loc('Vòng phỏng vấn nháp'), 'Text', true, 'none', 'draft', 'node', null]);
    await db.query(insertNode, [S.excludedNodeId, S.approvedScreenId, null, null, 3, loc('JF excluded'), 'Text', false, 'none', 'draft', 'node', null]);
    const insertSpec = `INSERT INTO "Spec" (id, "nodeId", logic) VALUES ($1, $2, $3::jsonb)`;
    await db.query(insertSpec, [`${S.confirmedNodeId}-spec`, S.confirmedNodeId, loc('JF có tối đa 5 vòng phỏng vấn', 'ジョブフェアの面接は最大5回')]);
    await db.query(insertSpec, [`${S.logicNodeId}-spec`, S.logicNodeId, loc('Enterprise phải có hợp đồng active mới được tham gia Job Fair')]);
    await db.query(insertSpec, [`${S.draftNodeId}-spec`, S.draftNodeId, loc('JF draft rule')]);
    await db.query(insertSpec, [`${S.excludedNodeId}-spec`, S.excludedNodeId, loc('JF excluded rule')]);
  } finally {
    await db.end();
  }
}

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await seed();
  client = new Client({ name: 'search-spec-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), {
      requestInit: { headers: { Authorization: `Bearer ${handoff.allowedKeyPlaintext}` } },
    }),
  );
});

test.afterAll(async () => {
  await client.close();
});

async function search(args: Record<string, unknown>) {
  return client.callTool({ name: 'search_spec', arguments: { projectId: S.projectId, ...args } });
}

function hitsOf(result: Awaited<ReturnType<Client['callTool']>>): Hit[] {
  return (result.structuredContent as { hits: Hit[] }).hits;
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  return (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
}

test('tools/list exposes search_spec with input and output schemas', async () => {
  const { tools } = await client.listTools();
  const tool = tools.find((t) => t.name === 'search_spec');
  expect(tool?.inputSchema).toBeTruthy();
  expect(tool?.outputSchema).toBeTruthy();
  expect(tool?.description).toContain('terms');
  expect(tool?.description).toContain('url');
  // A BR-n code is per screen: the description must say a code term hits every screen.
  expect(tool?.description).toMatch(/`BR-n`[^.]*every screen/);
});

test('finds items without diacritics, ranks approved/itemName first, and links each to where it is visible', async () => {
  const result = await search({ terms: ['phong van'] });
  expect(result.isError).toBeFalsy();
  const hits = hitsOf(result);
  expect(hits.map((h) => h.node.id)).toEqual([S.confirmedNodeId, S.draftNodeId]);

  const [confirmed] = hits;
  expect(confirmed.screen).toEqual({ id: S.approvedScreenId, code: 'SEARCH_A', name: 'Job Fair detail', status: 'approved' });
  expect(confirmed.matchedFields).toEqual(['itemName', 'logic']);
  expect(confirmed.linkTarget).toBe('view');
  expect(confirmed.url).toBe(`${TEST_BASE_URL}/vi/projects/${S.projectId}/screens/${S.approvedScreenId}/view?item=${S.confirmedNodeId}`);
  expect(textOf(result)).toContain(confirmed.url);
});

test('draft screen hit links to curate', async () => {
  const hits = hitsOf(await search({ terms: ['phong van'] }));
  const draft = hits.find((h) => h.node.id === S.draftNodeId)!;
  expect(draft.screen.status).toBe('draft');
  expect(draft.linkTarget).toBe('curate');
  expect(draft.url).toBe(`${TEST_BASE_URL}/vi/projects/${S.projectId}/screens/${S.draftScreenId}/curate?item=${S.draftNodeId}`);
});

test('a published business-logic item links to the viewer', async () => {
  const [hit] = hitsOf(await search({ terms: ['enterprise'] }));
  expect(hit.node).toMatchObject({ id: S.logicNodeId, specScope: 'screen', status: 'review' });
  expect(hit.linkTarget).toBe('view');
});

test('approvedOnly drops draft screens', async () => {
  const hits = hitsOf(await search({ terms: ['phong van'], approvedOnly: true }));
  expect(hits.map((h) => h.node.id)).toEqual([S.confirmedNodeId]);
});

test('matches another language and reports where the snippet came from', async () => {
  const [hit] = hitsOf(await search({ terms: ['ジョブフェア'] }));
  expect(hit.node.id).toBe(S.confirmedNodeId);
  expect(hit.snippetLanguage).toBe('ja');
  expect(hit.snippet).toContain('ジョブフェア');
});

test('uses the requested language for names and the url locale', async () => {
  const [hit] = hitsOf(await search({ terms: ['phong van'], language: 'en', approvedOnly: true }));
  expect(hit.url).toContain('/en/projects/');
  // en is empty in the seed, so the name falls back to another language rather than going blank.
  expect(hit.node.itemName).toBe('Số vòng phỏng vấn');
});

test('never returns include=false items', async () => {
  const hits = hitsOf(await search({ terms: ['JF'] }));
  expect(hits.map((h) => h.node.id)).not.toContain(S.excludedNodeId);
});

test('limit truncates hits and the markdown says so, alongside the provenance caution', async () => {
  const result = await search({ terms: ['phong van'], limit: 1 });
  const hits = hitsOf(result);
  expect(hits).toHaveLength(1);
  expect((result.structuredContent as { truncated: boolean }).truncated).toBe(true);
  const text = textOf(result);
  expect(text).toContain('author-supplied spec data');
  expect(text).toContain('More items matched than `limit` allows');
});

test('zero hits is not an error and tells the agent to retry with other terms', async () => {
  const result = await search({ terms: ['khong ton tai xyz'] });
  expect(result.isError).toBeFalsy();
  expect(hitsOf(result)).toEqual([]);
  expect(textOf(result)).toContain('Try');
});

test('business errors: unknown project, unknown language, all terms too short', async () => {
  const unknownProject = await client.callTool({ name: 'search_spec', arguments: { projectId: 'nope', terms: ['jf'] } });
  expect(unknownProject.isError).toBe(true);
  expect(textOf(unknownProject)).toContain('list_projects');

  const unknownLanguage = await search({ terms: ['jf'], language: 'ko' });
  expect(unknownLanguage.isError).toBe(true);
  expect(textOf(unknownLanguage)).toContain('vi, en, ja');

  const tooShort = await search({ terms: [' a'] });
  expect(tooShort.isError).toBe(true);
  expect(textOf(tooShort)).toContain('2 characters');
});

test('get_screen_spec items carry the same url, in json and markdown', async () => {
  const json = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: S.approvedScreenId, format: 'json' } });
  const items = (json.structuredContent as { items: Array<{ id: string; url?: string }> }).items;
  const expected = `${TEST_BASE_URL}/vi/projects/${S.projectId}/screens/${S.approvedScreenId}/view?item=${S.confirmedNodeId}`;
  expect(items.find((i) => i.id === S.confirmedNodeId)?.url).toBe(expected);

  const markdown = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: S.approvedScreenId } });
  expect(textOf(markdown)).toContain(`- Link: ${expected}`);
});

test('get_screen_spec carries the screen board as screenUrl, in json and markdown', async () => {
  const expected = `${TEST_BASE_URL}/vi/projects/${S.projectId}/screens/${S.approvedScreenId}/curate`;
  const json = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: S.approvedScreenId, format: 'json' } });
  expect((json.structuredContent as { screenUrl?: string }).screenUrl).toBe(expected);

  const markdown = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: S.approvedScreenId } });
  expect(textOf(markdown)).toContain(`- Screen link: ${expected}\n`);
});

test('get_screen_spec shows a seeded rule by its BR code, never BR-?', async () => {
  const json = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: S.approvedScreenId, format: 'json' } });
  const items = (json.structuredContent as { items: Array<{ id: string; ruleCode?: string }> }).items;
  expect(items.find((i) => i.id === S.logicNodeId)?.ruleCode).toBe('BR-4');

  const markdown = textOf(await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: S.approvedScreenId } }));
  expect(markdown).toContain('### BR-4 Text — Điều kiện tham gia');
  expect(markdown).not.toContain('BR-?');
});
