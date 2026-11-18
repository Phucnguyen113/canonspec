// Integration tests for `export_spec_files` (2026-11-18-canonspec-sync), run via `pnpm test:mcp`.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

const F = { projectId: 'mcp-sync-project', screenA: 'mcp-sync-screen-a', screenB: 'mcp-sync-screen-b' } as const;

let editor: Client;
let outsider: Client;

async function seed(): Promise<void> {
  const c = await createTestDbClient();
  try {
    await c.query(`INSERT INTO "Project" (id, name, languages, "primaryLanguage") VALUES ($1, 'MCP Sync', ARRAY['en'], 'en')`, [F.projectId]);
    await grantLegacyRoles(c, F.projectId);
    for (const [id, code, name] of [[F.screenA, 'SYN_A', 'Login'], [F.screenB, 'SYN_B', 'Dashboard']]) {
      await c.query(`INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, $3, $4, 'draft')`, [id, F.projectId, code, name]);
    }
  } finally {
    await c.end();
  }
}

async function connect(key: string, name: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await seed();
  editor = await connect(handoff.editorKeyPlaintext, 'export-spec-editor');
  outsider = await connect(handoff.outsiderKeyPlaintext, 'export-spec-outsider');
});

test.afterAll(async () => {
  await editor.close();
  await outsider.close();
});

type Files = { projectName: string; folderName: string; files: { path: string; content: string }[] };
const text = (r: Awaited<ReturnType<Client['callTool']>>) => (r.content?.[0] as { text: string } | undefined)?.text ?? '';

test.describe('export_spec_files', () => {
  test('returns README, _shared and one file per screen, identically on repeat', async () => {
    const r = await editor.callTool({ name: 'export_spec_files', arguments: { projectId: F.projectId } });
    expect(r.isError).toBeFalsy();
    const s = r.structuredContent as Files;
    expect(s.projectName).toBe('MCP Sync');
    expect(s.folderName).toBeTruthy();
    const paths = s.files.map((f) => f.path);
    expect(paths).toContain('README.md');
    expect(paths).toContain('_shared.md');
    expect(s.files).toHaveLength(4);
    for (const code of ['SYN_A', 'SYN_B']) expect(paths.some((p) => p.includes(code.toLowerCase()) || p.includes(code))).toBe(true);
    for (const f of s.files) expect(f.content).not.toContain('http');
    const again = (await editor.callTool({ name: 'export_spec_files', arguments: { projectId: F.projectId } })).structuredContent as Files;
    expect(again.files).toEqual(s.files);
  });

  test('a user outside the project gets a business error', async () => {
    const r = await outsider.callTool({ name: 'export_spec_files', arguments: { projectId: F.projectId } });
    expect(r.isError).toBe(true);
  });

  test('an unknown project id is reported', async () => {
    const r = await editor.callTool({ name: 'export_spec_files', arguments: { projectId: 'mcp-sync-nope' } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('unknown project id');
  });
});
