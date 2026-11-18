// Per-project access over MCP (2026-10-02-organization-teams-design, phase 1). The outsider key
// is an active global editor with no grant on any project: every project-scoped tool must
// answer it exactly as it answers an unknown id, and list_projects must not show it anything.
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE, FIXTURE_HANDOFF_PATH, TEST_BASE_URL, createTestDbClient, MCP_ENDPOINT_URL, type FixtureHandoff } from './fixtures';

let handoff: FixtureHandoff;
let outsider: Client;
let editor: Client;

async function connect(key: string, name: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}
const text = (r: Awaited<ReturnType<Client['callTool']>>) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  outsider = await connect(handoff.outsiderKeyPlaintext, 'project-access-outsider');
  editor = await connect(handoff.editorKeyPlaintext, 'project-access-editor');
});
test.afterAll(async () => {
  await outsider.close();
  await editor.close();
});

test('list_projects shows the outsider nothing, the editor the fixture project', async () => {
  const none = await outsider.callTool({ name: 'list_projects', arguments: {} });
  expect((none.structuredContent as { projects: unknown[] }).projects).toEqual([]);
  const some = await editor.callTool({ name: 'list_projects', arguments: {} });
  expect((some.structuredContent as { projects: { id: string }[] }).projects.map((p) => p.id)).toContain(FIXTURE.projectId);
});

// [tool, arguments, the tool's own unknown-id text]
const READS: Array<[string, Record<string, unknown>, string]> = [
  ['list_screens', { projectId: FIXTURE.projectId }, 'unknown project id'],
  ['get_screen_spec', { screenDbId: FIXTURE.screenId, format: 'json' }, 'unknown screen id'],
  ['get_design_image', { designDbId: FIXTURE.designAId }, 'unknown design id'],
  ['list_node_comments', { nodeId: FIXTURE.nodeConfirmedId }, 'unknown node id'],
  ['list_shared_specs', { projectId: FIXTURE.projectId }, 'unknown project id'],
  ['search_spec', { projectId: FIXTURE.projectId, terms: ['aa'] }, 'unknown project id -- call list_projects for valid ids'],
];

for (const [name, args, unknownText] of READS) {
  test(`${name}: an ungranted id reads exactly like an unknown id`, async () => {
    const result = await outsider.callTool({ name, arguments: args });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe(unknownText);
  });
}

test('delete_spec_item on an ungranted node answers not found and lists no refs', async () => {
  const result = await outsider.callTool({ name: 'delete_spec_item', arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: 'x'.repeat(16) } });
  expect(result.isError).toBe(true);
  expect(text(result)).toMatch(/^not found/);
  expect(text(result)).not.toContain('referenced by');
});

test('add_node_comment on an ungranted node is refused as not found and writes nothing', async () => {
  const result = await outsider.callTool({ name: 'add_node_comment', arguments: { nodeId: FIXTURE.nodeConfirmedId, body: 'hello' } });
  expect(result.isError).toBe(true);
  expect(text(result)).toMatch(/^not found/);
});

test('a reviewer-only grant cannot write: forbidden, not not-found', async () => {
  const reviewer = await connect(handoff.reviewerKeyPlaintext, 'project-access-reviewer');
  try {
    const result = await reviewer.callTool({ name: 'create_section', arguments: { screenDbId: FIXTURE.writeScreenId, code: 'Z9', name: { vi: 'z', en: 'z', ja: 'z' }, expectedFingerprint: 'x'.repeat(16) } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^forbidden:/);
  } finally {
    await reviewer.close();
  }
});

test('create_project then list_projects includes it for its creator only', async () => {
  const name = `Access E2E ${randomBytes(4).toString('hex')}`;
  const created = await outsider.callTool({ name: 'create_project', arguments: { name } });
  expect(created.isError).toBeFalsy();
  const projectId = (created.structuredContent as { projectId: string }).projectId;
  const mine = await outsider.callTool({ name: 'list_projects', arguments: {} });
  expect((mine.structuredContent as { projects: { id: string }[] }).projects.map((p) => p.id)).toEqual([projectId]);
  const theirs = await editor.callTool({ name: 'list_projects', arguments: {} });
  expect((theirs.structuredContent as { projects: { id: string }[] }).projects.map((p) => p.id)).not.toContain(projectId);
});

test('list_projects: myRoles reflects the key\'s grants and localMode is false on a team server', async () => {
  const name = `Roles E2E ${randomBytes(4).toString('hex')}`;
  const created = await editor.callTool({ name: 'create_project', arguments: { name } });
  expect(created.isError).toBeFalsy();
  const projectId = (created.structuredContent as { projectId: string }).projectId;
  const res = await editor.callTool({ name: 'list_projects', arguments: {} });
  const sc = res.structuredContent as { localMode: boolean; projects: { id: string; myRoles: string[] }[] };
  expect(sc.localMode).toBe(false);
  expect(sc.projects.find((p) => p.id === projectId)?.myRoles).toEqual(['viewer', 'editor', 'maintainer']);
  const fixture = sc.projects.find((p) => p.id === FIXTURE.writeProjectId);
  expect(fixture?.myRoles).toContain('editor');
  expect(fixture?.myRoles).not.toContain('maintainer');
});

test('list_projects: allowAgentReopen follows the project switch and settingsUrl opens its tab for a maintainer', async () => {
  const name = `Reopen Switch ${randomBytes(4).toString('hex')}`;
  const created = await editor.callTool({ name: 'create_project', arguments: { name } });
  const projectId = (created.structuredContent as { projectId: string }).projectId;
  type Row = { id: string; myRoles: string[]; primaryLanguage: string; allowAgentReopen: boolean; settingsUrl?: string };
  const list = async () => (await editor.callTool({ name: 'list_projects', arguments: {} })).structuredContent as { projects: Row[] };
  const read = async () => (await list()).projects.find((p) => p.id === projectId)!;
  const before = await read();
  expect(before.allowAgentReopen).toBe(false);
  // The creator holds maintainer; `?tab=agents` opens the tab that holds the switch. The locale is
  // the project's primary language (a new project's is 'en').
  expect(before.myRoles).toContain('maintainer');
  expect(before.primaryLanguage).toBe('en');
  expect(before.settingsUrl).toBe(`${TEST_BASE_URL}/en/projects/${projectId}/settings?tab=agents#agent-reopen`);
  // The editor-only fixture project: the settings page would send this key away, so no link.
  const editorOnly = (await list()).projects.find((p) => p.id === FIXTURE.writeProjectId)!;
  expect(editorOnly.myRoles).not.toContain('maintainer');
  expect(editorOnly).not.toHaveProperty('settingsUrl');
  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Project" SET "allowAgentReopen" = true, languages = ARRAY['ja','en']::TEXT[], "primaryLanguage" = 'ja' WHERE id = $1`, [projectId]);
  } finally {
    await db.end();
  }
  const after = await read();
  expect(after.allowAgentReopen).toBe(true);
  // A primary language that is also a UI locale ('ja') moves the link to it.
  expect(after.settingsUrl).toBe(`${TEST_BASE_URL}/ja/projects/${projectId}/settings?tab=agents#agent-reopen`);
});

test('link_shared_spec: a shared spec of an ungranted project reads like a missing id', async () => {
  const db = await createTestDbClient();
  const suffix = randomBytes(4).toString('hex');
  const projectId = `access-foreign-project-${suffix}`;
  const sharedSpecId = `access-foreign-shared-${suffix}`;
  try {
    await db.query(`INSERT INTO "Project" (id, name) VALUES ($1, $2)`, [projectId, 'Foreign project']);
    await db.query(`INSERT INTO "SharedSpec" (id, "projectId", code, name, logic, "updatedAt") VALUES ($1, $2, 'CS-01', 'Rule', '{}'::jsonb, now())`, [sharedSpecId, projectId]);
    const foreign = await editor.callTool({ name: 'link_shared_spec', arguments: { nodeId: FIXTURE.writeNodeIncludedId, sharedSpecId } });
    const missing = await editor.callTool({ name: 'link_shared_spec', arguments: { nodeId: FIXTURE.writeNodeIncludedId, sharedSpecId: `access-missing-${suffix}` } });
    expect(foreign.isError).toBe(true);
    expect(text(foreign)).toBe('Shared spec not found');
    expect(text(missing)).toBe('Shared spec not found');
  } finally {
    await db.query(`DELETE FROM "SharedSpec" WHERE id = $1`, [sharedSpecId]);
    await db.query(`DELETE FROM "Project" WHERE id = $1`, [projectId]);
    await db.end();
  }
});
