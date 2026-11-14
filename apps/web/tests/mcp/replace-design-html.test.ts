// MCP replace_design_html and preview_design_html: registration, role gate and the refusals that
// happen before any render (the renderer-backed behavior is in tests/render/mcp-tool.test.ts).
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
  editorClient = await connect('replace-html-editor', handoff.editorKeyPlaintext);
  reviewerClient = await connect('replace-html-reviewer', handoff.reviewerKeyPlaintext);
});
test.afterAll(async () => {
  await editorClient.close();
  await reviewerClient.close();
});

type Result = Awaited<ReturnType<Client['callTool']>>;
const text = (r: Result) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';
const call = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
const HTML = '<html><body><section data-design="Login"><p>a</p></section></body></html>';
const BAD = '<html><body><p>x</p><script>fetch("/a")</script></body></html>';
const TOOLS = ['replace_design_html', 'preview_design_html'];

test('tools/list: both tools are registered and teach data-spec-id and expectedSourceHash', async () => {
  const { tools } = await editorClient.listTools();
  for (const name of [...TOOLS, 'create_design_from_html']) {
    const tool = tools.find((t) => t.name === name);
    expect(tool, name).toBeTruthy();
    expect(tool?.description, name).toContain('data-spec-id');
  }
  expect(tools.find((t) => t.name === 'create_design_from_html')?.description).toContain('`data-spec-id="<spec item id>"` anchors that spec item to the element (suggested');
  for (const name of TOOLS) {
    expect(tools.find((t) => t.name === name)?.description, name).toContain('expectedSourceHash');
  }
  expect(tools.find((t) => t.name === 'replace_design_html')?.description).toContain('get_design_html');
});

for (const name of TOOLS) {
  test(`${name}: reviewer (no editor role) is refused`, async () => {
    const res = await call(reviewerClient, name, { screenId: FIXTURE.writeScreenId, html: HTML });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('forbidden');
  });

  test(`${name}: an approved screen is refused before the HTML is looked at`, async () => {
    const res = await call(editorClient, name, { screenId: FIXTURE.writeLockedScreenId, html: BAD });
    expect(res.isError).toBe(true);
    expect(text(res)).not.toContain('forbidden_script_api');
    expect(text(res).toLowerCase()).toMatch(/approved|locked/);
  });

  test(`${name}: a scan refusal comes first and never spends the render rate limit`, async () => {
    // More calls than the html_render budget (10): every one is still the scan error.
    for (let i = 0; i < 12; i++) {
      const res = await call(editorClient, name, { screenId: FIXTURE.writeScreenId, html: BAD });
      expect(res.isError).toBe(true);
      expect(text(res)).toContain('forbidden_script_api');
      expect(text(res)).not.toContain('rate limited');
    }
  });

  test(`${name}: a malformed expectedSourceHash is refused by the input schema`, async () => {
    const res = await call(editorClient, name, { screenId: FIXTURE.writeScreenId, html: HTML, expectedSourceHash: 'abc' });
    expect(res.isError).toBe(true);
    expect(text(res).toLowerCase()).toContain('validation');
  });
}

test('preview_design_html: expectedSourceHash without mode replace is refused', async () => {
  const res = await call(editorClient, 'preview_design_html', { screenId: FIXTURE.writeScreenId, html: HTML, expectedSourceHash: 'a'.repeat(64) });
  expect(res.isError).toBe(true);
  expect(text(res)).toContain('replace');
});
