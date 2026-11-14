// MCP get_design_html: returns the stored file byte for byte with its hash and the sibling designs,
// refuses non-html designs and a missing file in words, and follows project access (reviewer reads,
// a key without access gets the unknown-id answer). Seeds its own rows on the write-fixture screen
// and removes them afterwards, so the shared fixture snapshots stay as they were.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createTestDbClient, FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, UPLOADS_ROOT, type FixtureHandoff } from './fixtures';

const HTML = '<!doctype html><html><body><section data-design="Home">héllo</section><section data-design="Cart">x</section></body></html>\n';
const HASH = createHash('sha256').update(HTML).digest('hex');
const MISSING_HASH = createHash('sha256').update('never written').digest('hex');
const ids = { home: 'mcp-html-read-home', cart: 'mcp-html-read-cart', missing: 'mcp-html-read-missing' };
const htmlDir = path.join(UPLOADS_ROOT, FIXTURE.writeScreenId, 'html');

let editorClient: Client;
let reviewerClient: Client;
let outsiderClient: Client;

async function connect(name: string, key: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  editorClient = await connect('get-html-editor', handoff.editorKeyPlaintext);
  reviewerClient = await connect('get-html-reviewer', handoff.reviewerKeyPlaintext);
  outsiderClient = await connect('get-html-outsider', handoff.outsiderKeyPlaintext);

  await mkdir(htmlDir, { recursive: true });
  await writeFile(path.join(htmlDir, `${HASH}.html`), HTML);
  const db = await createTestDbClient();
  try {
    const insert = `INSERT INTO "Design" (id, "screenId", label, "order", "backgroundImage", width, height, source, "sourceHash") VALUES ($1, $2, $3, $4, '', 400, 800, 'html', $5)`;
    // Inserted out of order on purpose: the result is ordered by `order`.
    await db.query(insert, [ids.cart, FIXTURE.writeScreenId, 'Cart', 11, HASH]);
    await db.query(insert, [ids.home, FIXTURE.writeScreenId, 'Home', 10, HASH]);
    await db.query(insert, [ids.missing, FIXTURE.writeScreenId, 'Gone', 12, MISSING_HASH]);
  } finally {
    await db.end();
  }
});
test.afterAll(async () => {
  await editorClient.close();
  await reviewerClient.close();
  await outsiderClient.close();
  const db = await createTestDbClient();
  try {
    await db.query(`DELETE FROM "Design" WHERE id = ANY($1)`, [Object.values(ids)]);
  } finally {
    await db.end();
  }
  await rm(path.join(htmlDir, `${HASH}.html`), { force: true });
});

type Result = Awaited<ReturnType<Client['callTool']>>;
const text = (r: Result) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';
const call = (client: Client, designId: string) => client.callTool({ name: 'get_design_html', arguments: { designId } });

test('tools/list: description names sourceHash, expectedSourceHash and the shared file', async () => {
  const { tools } = await editorClient.listTools();
  const d = tools.find((t) => t.name === 'get_design_html')?.description ?? '';
  for (const needle of ['exact HTML', 'sourceHash', 'expectedSourceHash', 'replace_design_html', 'several designs']) expect(d, needle).toContain(needle);
});

test('returns the exact stored bytes, the hash and every design from the same file in order', async () => {
  const res = await call(editorClient, ids.cart);
  expect(res.isError).toBeFalsy();
  expect(res.structuredContent).toEqual({
    html: HTML,
    sourceHash: HASH,
    designs: [
      { id: ids.home, label: 'Home' },
      { id: ids.cart, label: 'Cart' },
    ],
  });
});

test('a reviewer key may read it', async () => {
  const res = await call(reviewerClient, ids.home);
  expect(res.isError).toBeFalsy();
  expect((res.structuredContent as { sourceHash: string }).sourceHash).toBe(HASH);
});

test('a key without access to the project gets the unknown-id answer', async () => {
  const res = await call(outsiderClient, ids.home);
  expect(res.isError).toBe(true);
  expect(text(res)).toContain('unknown design id');
  expect(text(res)).not.toContain('héllo');
});

test('a figma design: business error naming its source', async () => {
  const res = await call(editorClient, FIXTURE.writeDesignManualId);
  expect(res.isError).toBe(true);
  expect(text(res)).toContain('This design was not made from HTML (source: ');
  expect(text(res)).toContain('there is no HTML to read.');
});

test('a missing file: business error, not an internal one', async () => {
  const res = await call(editorClient, ids.missing);
  expect(res.isError).toBe(true);
  expect(text(res)).toBe('The HTML file behind this design is missing on the server. Push the design again.');
});
