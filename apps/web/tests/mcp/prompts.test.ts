// Integration tests for the MCP prompt surface (2026-09-07-mcp-workflow-prompts).
//
// Prompts read nothing and write nothing, so this file touches no fixture row -- it is safe
// anywhere in the serial file order this suite runs in. It still drives a real client over the
// real transport, for the same reason mcp-endpoint.test.ts does: a raw POST is not conformant
// against a real 2026-07-28 server and must never stand in for what a client actually sends.
//
// Two of these tests assert the ORDER of sentences inside a script, not its wording. That is
// deliberate: the scripts get reworded often (they are prompt text, tuned by hand), and a
// whole-text snapshot would fail on every comma while protecting nothing. What must not drift
// is the dry-run coming before the write, and the read-only scripts never naming a write tool.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, type FixtureHandoff } from './fixtures';

let client: Client;

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  client = new Client({ name: 'mcp-prompts-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), {
      requestInit: { headers: { Authorization: `Bearer ${handoff.editorKeyPlaintext}` } },
    }),
  );
});

test.afterAll(async () => {
  await client.close();
});

async function promptText(name: string, args: Record<string, string>): Promise<string> {
  const result = await client.getPrompt({ name, arguments: args });
  expect(result.messages).toHaveLength(1);
  const [message] = result.messages;
  expect(message.role).toBe('user');
  expect(message.content.type).toBe('text');
  return (message.content as { type: 'text'; text: string }).text;
}

test('find_shared_spec is listed with exactly one required argument', async () => {
  const { prompts } = await client.listPrompts();
  const found = prompts.find((prompt) => prompt.name === 'find_shared_spec');
  expect(found).toBeDefined();
  expect(found?.description ?? '').not.toBe('');
  expect(found?.arguments).toEqual([expect.objectContaining({ name: 'project', required: true })]);
});

test('find_shared_spec interpolates the project it was given', async () => {
  const text = await promptText('find_shared_spec', { project: 'Checkout Redesign' });
  expect(text).toContain('Checkout Redesign');
  expect(text).toContain('list_shared_specs');
});

test('anchor_items puts the free dry-run ahead of the write that costs a revision', async () => {
  const text = await promptText('anchor_items', { screen: 'SCREEN_001' });
  expect(text).toContain('SCREEN_001');

  const preview = text.indexOf('previewBbox');
  const write = text.indexOf('anchor_spec_item');
  expect(preview).toBeGreaterThan(-1);
  expect(write).toBeGreaterThan(-1);
  // The whole point of the script: look before you write. If an edit ever moves the preview
  // step below the anchor step -- or names `anchor_spec_item` earlier, in passing -- this
  // fails, which is exactly when a human should be re-reading the script.
  expect(preview).toBeLessThan(write);
});

test('anchor_items tells the model it cannot confirm its own anchors', async () => {
  const text = await promptText('anchor_items', { screen: 'SCREEN_001' });
  expect(text).toContain('suggested');
  expect(text).toContain('confirm');
});

// Every write tool the MCP surface exposes (write-tools.ts). A read-only script must not name
// one: naming it is how a script quietly grows a write step.
const WRITE_TOOL_NAMES = [
  'update_spec_item',
  'create_spec_item',
  'delete_spec_item',
  'create_section',
  'write_screen_spec',
  'anchor_spec_item',
  'unanchor_spec_item',
  'create_project',
  'create_screen',
  'create_shared_spec',
  'link_shared_spec',
  'update_shared_spec',
  'add_node_comment',
  'resolve_node_comment',
  'submit_screen_for_review',
];

const READ_ONLY_PROMPTS: Array<{ name: string; args: Record<string, string> }> = [
  { name: 'verify_anchors', args: { screen: 'SCREEN_001' } },
  { name: 'audit_spec', args: { screen: 'SCREEN_001' } },
  { name: 'find_shared_spec', args: { project: 'Checkout Redesign' } },
];

for (const { name, args } of READ_ONLY_PROMPTS) {
  test(`${name} never names a write tool`, async () => {
    const text = await promptText(name, args);
    expect(WRITE_TOOL_NAMES.filter((tool) => text.includes(tool))).toEqual([]);
  });
}

test('verify_anchors keeps the annotated image readable by batching', async () => {
  const text = await promptText('verify_anchors', { screen: 'SCREEN_001' });
  expect(text).toContain('get_design_image_annotated');
  expect(text).toContain('10');
});

test('audit_spec offers both a file and the codebase as the other side', async () => {
  const text = await promptText('audit_spec', { screen: 'SCREEN_001' });
  expect(text).toContain('FILE');
  expect(text).toContain('CODEBASE');
});

test('the prompt surface is exactly the six workflow commands', async () => {
  const { prompts } = await client.listPrompts();
  expect(prompts.map((prompt) => prompt.name).sort()).toEqual([
    'anchor_items',
    'audit_spec',
    'draft_acceptance_criteria',
    'find_shared_spec',
    'import_spec',
    'verify_anchors',
  ]);
  for (const prompt of prompts) {
    expect(prompt.description ?? '').not.toBe('');
    expect(prompt.arguments?.[0]).toEqual(expect.objectContaining({ required: true }));
    expect(prompt.arguments).toHaveLength(prompt.name === 'draft_acceptance_criteria' ? 2 : 1);
  }
});

// The epic's headline promise is "look again after you write" -- step 8 sends the model back
// to `get_design_image_annotated` after `anchor_spec_item` has already run. Deleting that step
// would leave every other test green (they only check the dry-run-before-write order), so pin
// it separately: the LAST mention of the annotated-image tool must still come after the FIRST
// mention of the write, otherwise the verify-after-write step silently fell out of the script.
test('anchor_items still looks again after it writes, not only before', async () => {
  const text = await promptText('anchor_items', { screen: 'SCREEN_001' });
  const firstWrite = text.indexOf('anchor_spec_item');
  const lastPreview = text.lastIndexOf('get_design_image_annotated');
  expect(firstWrite).toBeGreaterThan(-1);
  expect(lastPreview).toBeGreaterThan(-1);
  expect(lastPreview).toBeGreaterThan(firstWrite);
});

test('import_spec looks for an existing shared rule before it writes any item', async () => {
  const text = await promptText('import_spec', { screen: 'SCREEN_001' });
  expect(text).toContain('SCREEN_001');
  const lookup = text.indexOf('list_shared_specs');
  const write = text.indexOf('write_screen_spec');
  expect(lookup).toBeGreaterThan(-1);
  expect(write).toBeGreaterThan(-1);
  expect(lookup).toBeLessThan(write);
});

test('screen workflow prompts tell the agent to check related specs before answering or editing', async () => {
  for (const name of ['import_spec', 'verify_anchors', 'audit_spec', 'anchor_items']) {
    expect(await promptText(name, { screen: 'SCREEN_001' })).toContain('get_related_specs');
  }
});

test('draft_acceptance_criteria is listed with an optional rules argument and names no spec write tool', async () => {
  const { prompts } = await client.listPrompts();
  const found = prompts.find((prompt) => prompt.name === 'draft_acceptance_criteria');
  expect(found?.arguments).toEqual([
    expect.objectContaining({ name: 'screen', required: true }),
    expect.objectContaining({ name: 'rules', required: false }),
  ]);
  const text = await promptText('draft_acceptance_criteria', { screen: 'SCREEN_001' });
  expect(text).toContain('create_acceptance_criteria');
  expect(WRITE_TOOL_NAMES.filter((tool) => text.includes(tool))).toEqual([]);
});
