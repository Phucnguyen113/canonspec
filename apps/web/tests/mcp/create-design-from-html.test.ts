// MCP create_design_from_html: registration, role gate and the refusals that happen before any
// render (the success path needs the renderer and lives in tests/render/mcp-tool.test.ts).
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, type FixtureHandoff } from './fixtures';

let editorClient: Client;
let reviewerClient: Client;

async function connect(name: string, key: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  editorClient = await connect('design-html-editor', handoff.editorKeyPlaintext);
  reviewerClient = await connect('design-html-reviewer', handoff.reviewerKeyPlaintext);
});
test.afterAll(async () => {
  await editorClient.close();
  await reviewerClient.close();
});

type Result = Awaited<ReturnType<Client['callTool']>>;
const text = (r: Result) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';
const call = (client: Client, args: Record<string, unknown>) => client.callTool({ name: 'create_design_from_html', arguments: args });

const SECTIONS_HTML = '<html><body><section data-design="Login"><p>a</p></section><section data-design="Cart"><p>b</p></section></body></html>';

test('tools/list: the tool teaches the HTML conventions, the allowlist and the bans', async () => {
  const { tools } = await editorClient.listTools();
  const tool = tools.find((t) => t.name === 'create_design_from_html');
  expect(tool).toBeTruthy();
  const d = tool?.description ?? '';
  for (const needle of ['data-design', 'data-width', 'data-spec-name', 'data-spec-type', 'data-spec-ignore', 'cdn.tailwindcss.com', 'fetch', 'iframe', 'form action', '5MB', '8000', '1440', 'history.pushState', 'location.hash']) {
    expect(d, needle).toContain(needle);
  }
});

test('reviewer (no editor role) is refused', async () => {
  const res = await call(reviewerClient, { screenId: FIXTURE.writeScreenId, html: SECTIONS_HTML });
  expect(res.isError).toBe(true);
  expect(text(res)).toContain('forbidden');
});

test('fetch( in the HTML: error names the rule and how to fix it', async () => {
  const res = await call(editorClient, { screenId: FIXTURE.writeScreenId, html: '<html><body><p>x</p><script>fetch("/a")</script></body></html>' });
  expect(res.isError).toBe(true);
  expect(text(res)).toContain('forbidden_script_api');
  expect(text(res)).toContain('Fix these');
});

test('unknown section label lists the available ones', async () => {
  const res = await call(editorClient, { screenId: FIXTURE.writeScreenId, html: SECTIONS_HTML, sections: ['Nope'] });
  expect(res.isError).toBe(true);
  expect(text(res)).toContain('"Nope"');
  expect(text(res)).toContain('"Login"');
  expect(text(res)).toContain('"Cart"');
});

test('an approved screen is refused before the HTML is looked at', async () => {
  const res = await call(editorClient, { screenId: FIXTURE.writeLockedScreenId, html: '<html><body><script>fetch("/a")</script></body></html>' });
  expect(res.isError).toBe(true);
  expect(text(res)).not.toContain('forbidden_script_api');
  expect(text(res).toLowerCase()).toMatch(/approved|locked/);
});

test('width out of range is refused', async () => {
  const res = await call(editorClient, { screenId: FIXTURE.writeScreenId, html: SECTIONS_HTML, width: 100 });
  expect(res.isError).toBe(true);
});

test('an empty sections list is refused by the input schema', async () => {
  const res = await call(editorClient, { screenId: FIXTURE.writeScreenId, html: SECTIONS_HTML, sections: [] });
  expect(res.isError).toBe(true);
  expect(text(res).toLowerCase()).toContain('validation');
});
