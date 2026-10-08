// Ba outcome chỉ phân biệt được ở transport thật: `business` là một CallToolResult có
// isError:true trả về BÌNH THƯỜNG (không phải throw), nên chỉ một client thật gọi qua HTTP mới
// chứng minh được guard đọc đúng nó. Một unit test gọi thẳng hàm sẽ bỏ lọt đúng phần này.
//
// `create_section`'s input schema (write-tools.ts) requires `expectedFingerprint` (exactly 16
// chars, write-schemas.ts's `expectedFingerprintSchema`) and `code` alongside `screenDbId` and
// `name` -- all four are validated by the MCP SDK BEFORE our tool body (and therefore `guard`)
// ever runs (@modelcontextprotocol/server's `validateToolInput` throws on a schema mismatch,
// short-circuiting the call entirely). A role-gate rejection is only observable AFTER that
// validation passes, so this test sends a fully valid, schema-shaped payload -- the exact
// fingerprint value never matters because `requireWriteRole` runs before it is ever read.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';

let handoff: FixtureHandoff;

async function connectAs(key: string): Promise<Client> {
  const client = new Client({ name: 'mcp-usage-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
    }),
  );
  return client;
}

async function eventsFor(name: string): Promise<Array<{ outcome: string; actorId: string | null; screenId: string | null }>> {
  const db = await createTestDbClient();
  try {
    const result = await db.query(
      'SELECT outcome, "actorId", "screenId" FROM "UsageEvent" WHERE surface = $1 AND name = $2 ORDER BY "createdAt"',
      ['mcp_tool', name],
    );
    return result.rows;
  } finally {
    await db.end();
  }
}

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
});

test('một lời gọi thành công ghi outcome ok kèm actor', async () => {
  const client = await connectAs(handoff.editorKeyPlaintext);
  await client.callTool({ name: 'list_projects', arguments: {} });
  await client.close();

  const events = await eventsFor('list_projects');
  expect(events.length).toBeGreaterThan(0);
  expect(events.at(-1)?.outcome).toBe('ok');
  expect(events.at(-1)?.actorId).not.toBeNull();
});

test('một lời gọi có screenDbId ghi lại screenId', async () => {
  const client = await connectAs(handoff.editorKeyPlaintext);
  await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId } });
  await client.close();

  const events = await eventsFor('get_screen_spec');
  expect(events.at(-1)?.screenId).toBe(FIXTURE.screenId);
});

test('một lời gọi bị chặn vì role ghi outcome business, không phải internal', async () => {
  const client = await connectAs(handoff.reviewerKeyPlaintext);
  const result = await client.callTool({
    name: 'create_section',
    arguments: {
      screenDbId: FIXTURE.screenId,
      // 16 chars -- shape only, never actually read: requireWriteRole rejects before any
      // fingerprint comparison happens.
      expectedFingerprint: '0000000000000000',
      code: 'USAGE_TEST',
      name: { vi: 'x' },
    },
  });
  await client.close();

  expect(result.isError).toBe(true);
  const events = await eventsFor('create_section');
  expect(events.at(-1)?.outcome).toBe('business');
});

test('lấy một prompt ghi event mcp_prompt kèm actor', async () => {
  const client = await connectAs(handoff.editorKeyPlaintext);
  await client.getPrompt({ name: 'find_shared_spec', arguments: { project: 'bất kỳ' } });
  await client.close();

  const db = await createTestDbClient();
  try {
    const result = await db.query(
      'SELECT outcome, "actorId" FROM "UsageEvent" WHERE surface = $1 AND name = $2',
      ['mcp_prompt', 'find_shared_spec'],
    );
    expect(result.rows.length).toBeGreaterThan(0);
    expect(result.rows.at(-1)?.outcome).toBe('ok');
    expect(result.rows.at(-1)?.actorId).not.toBeNull();
  } finally {
    await db.end();
  }
});
