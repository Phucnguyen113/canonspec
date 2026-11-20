// Integration tests for the first 4 MCP write tools (2026-08-27-mcp-write-tools, phase 3):
// update_spec_item, create_spec_item, delete_spec_item, create_section. File name sorts
// AFTER mcp-endpoint.test.ts (alphabetical order under workers:1) on purpose -- that suite's
// final "no fixture rows changed" sweep only covers FIXTURE.screenId's snapshot scope, and
// every write here targets the entirely separate FIXTURE.writeScreenId graph (see
// fixtures.ts).
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, localeText, type FixtureHandoff } from './fixtures';

// The agent's wording of the review-gate lock (lib/screen-editable.ts SCREEN_LOCKED_MCP_MESSAGE):
// ask the person before reopen_screen, never "reopen it" as an instruction.
const SCREEN_LOCKED_MCP_TEXT =
  'This screen is approved and locked. Do not reopen it on your own: ask the person first ' +
  '(reopen_screen needs their yes, the maintainer and editor roles, and a project that allows agents to reopen: list_projects `allowAgentReopen`, which a maintainer turns on in the project settings); otherwise leave a comment with add_node_comment. ' +
  'If the change touches several approved screens, flows or shared specs, propose one change request instead (`create_change_request`).';

let handoff: FixtureHandoff;
let editorClient: Client;
let reviewerClient: Client;

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;

  editorClient = new Client({ name: 'write-content-tools-test-editor', version: '1.0.0' });
  await editorClient.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${handoff.editorKeyPlaintext}` } } }),
  );

  reviewerClient = new Client({ name: 'write-content-tools-test-reviewer', version: '1.0.0' });
  await reviewerClient.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${handoff.reviewerKeyPlaintext}` } } }),
  );
});

test.afterAll(async () => {
  await editorClient.close();
  await reviewerClient.close();
});

async function currentFingerprint(screenDbId: string): Promise<string> {
  const result = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId, format: 'json' } });
  return (result.structuredContent as { contentFingerprint: string }).contentFingerprint;
}

function errorText(result: Awaited<ReturnType<Client['callTool']>>): string {
  return (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
}

// ---- tools/list --------------------------------------------------------------------------

test('tools/list shows the 4 content-write tools (alongside the read tools and any other write tools registered elsewhere), with complete descriptions', async () => {
  const { tools } = await editorClient.listTools();
  // Not an exact-equals: write-anchor-tools.test.ts (phase 4) registers additional tools on
  // the same server. This suite only owns the content-write-tool contract.
  const names = tools.map((t) => t.name);
  expect(names).toEqual(
    expect.arrayContaining(['create_section', 'create_spec_item', 'delete_spec_item', 'get_design_image', 'get_screen_spec', 'list_projects', 'list_screens', 'update_spec_item']),
  );

  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const name of ['update_spec_item', 'create_spec_item', 'delete_spec_item', 'create_section']) {
    const tool = byName.get(name)!;
    expect(tool.inputSchema).toBeTruthy();
    expect(tool.outputSchema).toBeTruthy();
    expect(tool.description).toContain('expectedFingerprint');
    expect(tool.description).toContain('re-read');
  }
});

// ---- Role gate ----------------------------------------------------------------------------

test('reviewer key is forbidden on every content-write tool, with a message naming the role', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);

  const calls: { name: string; arguments: Record<string, unknown> }[] = [
    { name: 'update_spec_item', arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fingerprint, status: 'review' } },
    { name: 'create_spec_item', arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, itemName: localeText('x'), itemType: 'Text' } },
    { name: 'delete_spec_item', arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fingerprint } },
    { name: 'create_section', arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, code: 'RX', name: localeText('x') } },
  ];

  for (const call of calls) {
    const result = await reviewerClient.callTool(call);
    expect(result.isError).toBe(true);
    const text = errorText(result);
    expect(text).toContain('forbidden');
    expect(text).toContain('editor role');
  }
});

// ---- update_spec_item -----------------------------------------------------------------------

test('update_spec_item: happy path updates Node+Spec, writes a SpecRevision with the editor actorId, and chains the fingerprint', async () => {
  const before = await currentFingerprint(FIXTURE.writeScreenId);

  const result = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: {
      nodeId: FIXTURE.writeNodeIncludedId,
      expectedFingerprint: before,
      itemName: localeText('Updated Name'),
      status: 'review',
    },
  });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as { nodeId: string; newFingerprint: string };
  expect(structured.nodeId).toBe(FIXTURE.writeNodeIncludedId);

  const after = await currentFingerprint(FIXTURE.writeScreenId);
  expect(structured.newFingerprint).toBe(after);
  expect(structured.newFingerprint).not.toBe(before);

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "itemName", status FROM "Node" WHERE id = $1`, [FIXTURE.writeNodeIncludedId]);
    expect(rows.rows[0].itemName).toEqual(localeText('Updated Name'));
    expect(rows.rows[0].status).toBe('review');

    const revisions = await db.query(`SELECT "actorId", data FROM "SpecRevision" WHERE "nodeId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [
      FIXTURE.writeNodeIncludedId,
    ]);
    expect(revisions.rows[0].actorId).toBe(FIXTURE.editorUserId);
  } finally {
    await db.end();
  }
});

test('update_spec_item: PATCH semantics -- patching only itemType leaves itemName untouched', async () => {
  const db = await createTestDbClient();
  try {
    const before = await db.query(`SELECT "itemName" FROM "Node" WHERE id = $1`, [FIXTURE.writeNodeIncludedId]);
    const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);

    const result = await editorClient.callTool({
      name: 'update_spec_item',
      arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fingerprint, itemType: 'Button' },
    });
    expect(result.isError).toBeFalsy();

    const after = await db.query(`SELECT "itemName", "itemType" FROM "Node" WHERE id = $1`, [FIXTURE.writeNodeIncludedId]);
    expect(after.rows[0].itemName).toEqual(before.rows[0].itemName);
    expect(after.rows[0].itemType).toBe('Button');
  } finally {
    await db.end();
  }
});

test('update_spec_item: naming only the languages you are changing leaves the rest alone', async () => {
  // A patch is silent about the languages it does not mention, and the core merges rather than
  // replaces -- so an agent fixing one language does not have to invent translations for the
  // others, and cannot delete them by omission.
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fingerprint, itemName: { vi: 'chỉ đổi tiếng Việt' } },
  });
  expect(result.isError).toBeFalsy();

  const db = await createTestDbClient();
  try {
    const { rows } = await db.query<{ itemName: Record<string, string> }>('SELECT "itemName" FROM "Node" WHERE id = $1', [
      FIXTURE.writeNodeIncludedId,
    ]);
    expect(rows[0].itemName.vi).toBe('chỉ đổi tiếng Việt');
    // Untouched by a patch that never mentioned them.
    expect(rows[0].itemName.en).toBeTruthy();
    expect(rows[0].itemName.ja).toBeTruthy();
  } finally {
    await db.end();
  }
});

test('update_spec_item: a language the project does not write in is rejected, and the error names the valid ones', async () => {
  // `jp` for `ja` is the typo this bar exists for -- it would otherwise write a key nothing
  // ever reads.
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fingerprint, itemName: { jp: 'typo' } },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('jp');
  for (const language of ['vi', 'en', 'ja']) expect(errorText(result)).toContain(language);
});

test('update_spec_item: include=false node is rejected with the exact excluded-node message', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeExcludedId, expectedFingerprint: fingerprint, status: 'review' },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('that item is excluded from the spec and cannot be written through the agent API');
});

test('update_spec_item: fingerprint chaining -- write2 with the returned newFingerprint succeeds; write2 with the ORIGINAL fingerprint is stale', async () => {
  const original = await currentFingerprint(FIXTURE.writeScreenId);

  // Each step writes a distinct itemName -- status flip-flopping (draft->review->draft) would
  // round-trip the content back to byte-identical with `original`, making the "stale" retry
  // accidentally match again (content-addressed hashing has no notion of "older"/"newer").
  const write1 = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: original, itemName: localeText('Chain Step 1') },
  });
  expect(write1.isError).toBeFalsy();
  const fp1 = (write1.structuredContent as { newFingerprint: string }).newFingerprint;
  expect(fp1).not.toBe(original);

  const write2 = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fp1, itemName: localeText('Chain Step 2') },
  });
  expect(write2.isError).toBeFalsy();

  const staleRetry = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: original, itemName: localeText('Stale Attempt') },
  });
  expect(staleRetry.isError).toBe(true);
  expect(errorText(staleRetry)).toContain('stale fingerprint');
  expect(errorText(staleRetry)).toContain('get_screen_spec');
});

test('chained-stale race: an out-of-band pg edit between two chained writes makes the second write stale', async () => {
  const write1Fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const write1 = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: write1Fingerprint, itemName: localeText('Race Step 1') },
  });
  expect(write1.isError).toBeFalsy();
  const chainedFingerprint = (write1.structuredContent as { newFingerprint: string }).newFingerprint;

  const db = await createTestDbClient();
  try {
    // Simulates a human editing the same screen between the agent's write1 response and its
    // next call -- the agent's chained fingerprint (captured before this edit) must no longer
    // match, proving the gate recomputes from the tx's OWN writes (in-tx recompute), not a
    // post-commit snapshot that could miss this race. A distinct value (not whatever the
    // field already held) is essential -- editing a field back to its current value is a
    // no-op fingerprint-wise, same pitfall as the round-trip note above.
    await db.query(`UPDATE "Node" SET "itemName" = $1::jsonb WHERE id = $2`, [JSON.stringify(localeText('Out Of Band Edit')), FIXTURE.writeNodeIncludedId]);

    const write2 = await editorClient.callTool({
      name: 'update_spec_item',
      arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: chainedFingerprint, itemName: localeText('Race Step 2') },
    });
    expect(write2.isError).toBe(true);
    expect(errorText(write2)).toContain('stale fingerprint');
  } finally {
    await db.query(`UPDATE "Node" SET "itemName" = $1::jsonb WHERE id = $2`, [JSON.stringify(localeText('Race Step 1')), FIXTURE.writeNodeIncludedId]);
    await db.end();
  }
});

test('update_spec_item: PATCH x missing-Spec-row policy on a freshly created node', async () => {
  let fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const created = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, itemName: localeText('Fresh Node'), itemType: 'Text' },
  });
  expect(created.isError).toBeFalsy();
  const freshNodeId = (created.structuredContent as { nodeId: string }).nodeId;
  fingerprint = (created.structuredContent as { newFingerprint: string }).newFingerprint;

  // Node-only patch on a spec-less node succeeds; spec stays absent (no materialization).
  const nodeOnly = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: freshNodeId, expectedFingerprint: fingerprint, status: 'review' },
  });
  expect(nodeOnly.isError).toBeFalsy();
  fingerprint = (nodeOnly.structuredContent as { newFingerprint: string }).newFingerprint;

  const db = await createTestDbClient();
  try {
    expect((await db.query(`SELECT 1 FROM "Spec" WHERE "nodeId" = $1`, [freshNodeId])).rows).toHaveLength(0);
  } finally {
    await db.end();
  }

  // Partial first spec patch (missing logic) -> the "no spec yet" business error.
  const partial = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: freshNodeId, expectedFingerprint: fingerprint, spec: { required: true } },
  });
  expect(partial.isError).toBe(true);
  expect(errorText(partial)).toBe('this item has no spec yet -- the first spec write must include required and logic');

  // Full first spec patch -> Spec row created.
  const full = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: freshNodeId, expectedFingerprint: fingerprint, spec: { required: true, logic: localeText('first logic') } },
  });
  expect(full.isError).toBeFalsy();
  fingerprint = (full.structuredContent as { newFingerprint: string }).newFingerprint;

  // Empty patch and spec:{} are both rejected as no-ops.
  const emptyTop = await editorClient.callTool({ name: 'update_spec_item', arguments: { nodeId: freshNodeId, expectedFingerprint: fingerprint } });
  expect(emptyTop.isError).toBe(true);
  expect(errorText(emptyTop)).toBe('patch contains no fields to update');

  const emptySpec = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: freshNodeId, expectedFingerprint: fingerprint, spec: {} },
  });
  expect(emptySpec.isError).toBe(true);
  expect(errorText(emptySpec)).toBe('patch contains no fields to update');

  // Cleanup: delete the node this test created so it doesn't affect later fingerprint reads.
  await editorClient.callTool({ name: 'delete_spec_item', arguments: { nodeId: freshNodeId, expectedFingerprint: fingerprint } });
});

test('update_spec_item: unknown nodeId is classified as "not found" with no internal leak', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: 'does-not-exist', expectedFingerprint: fingerprint, status: 'review' },
  });
  expect(result.isError).toBe(true);
  const text = errorText(result);
  expect(text).toBe('not found -- that id does not exist (it may have been deleted); re-read before retrying');
  expect(text.toLowerCase()).not.toContain('prisma');
});

test('update_spec_item: a locked (approved) screen returns the screen-locked error', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeLockedScreenId);
  const result = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeLockedNodeId, expectedFingerprint: fingerprint, status: 'review' },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe(SCREEN_LOCKED_MCP_TEXT);
});

// ---- create_spec_item ------------------------------------------------------------------------

test('create_spec_item: happy path creates an unanchored item and chains the fingerprint', async () => {
  const before = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: before, itemName: localeText('New Item'), itemType: 'Icon' },
  });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as { nodeId: string; newFingerprint: string };
  const after = await currentFingerprint(FIXTURE.writeScreenId);
  expect(structured.newFingerprint).toBe(after);

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "itemType", include, "anchorStatus" FROM "Node" WHERE id = $1`, [structured.nodeId]);
    expect(rows.rows[0]).toMatchObject({ itemType: 'Icon', include: true, anchorStatus: 'none' });
  } finally {
    await editorClient.callTool({ name: 'delete_spec_item', arguments: { nodeId: structured.nodeId, expectedFingerprint: after } });
    await db.end();
  }
});

test('create_spec_item: a locked (approved) screen returns the screen-locked error', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeLockedScreenId);
  const result = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeLockedScreenId, expectedFingerprint: fingerprint, itemName: localeText('x'), itemType: 'Text' },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe(SCREEN_LOCKED_MCP_TEXT);
});

// ---- delete_spec_item ------------------------------------------------------------------------

test('delete_spec_item: happy path deletes the node', async () => {
  let fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const created = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, itemName: localeText('To Delete'), itemType: 'Text' },
  });
  const nodeId = (created.structuredContent as { nodeId: string }).nodeId;
  fingerprint = (created.structuredContent as { newFingerprint: string }).newFingerprint;

  const result = await editorClient.callTool({ name: 'delete_spec_item', arguments: { nodeId, expectedFingerprint: fingerprint } });
  expect(result.isError).toBeFalsy();
  expect((result.structuredContent as { deletedNodeId: string }).deletedNodeId).toBe(nodeId);

  const db = await createTestDbClient();
  try {
    expect((await db.query(`SELECT 1 FROM "Node" WHERE id = $1`, [nodeId])).rows).toHaveLength(0);
  } finally {
    await db.end();
  }
});

test('delete_spec_item: include=false node is rejected with the exact excluded-node message', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'delete_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeExcludedId, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('that item is excluded from the spec and cannot be written through the agent API');

  const db = await createTestDbClient();
  try {
    expect((await db.query(`SELECT 1 FROM "Node" WHERE id = $1`, [FIXTURE.writeNodeExcludedId])).rows).toHaveLength(1);
  } finally {
    await db.end();
  }
});

// ---- create_section ---------------------------------------------------------------------------

test('create_section: happy path creates a section, appended after the last order', async () => {
  const before = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'create_section',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: before, code: 'WS2', name: localeText('Second Section') },
  });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as { sectionId: string; newFingerprint: string };

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT code, "order" FROM "Section" WHERE id = $1`, [structured.sectionId]);
    expect(rows.rows[0]).toMatchObject({ code: 'WS2', order: 1 });
  } finally {
    await db.end();
  }
});

test('create_section: a duplicate code on the same screen is rejected', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'create_section',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, code: 'WS1', name: localeText('Duplicate') },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('a section with this code already exists on this screen');
});

test('create_section: a locked (approved) screen returns the screen-locked error', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeLockedScreenId);
  const result = await editorClient.callTool({
    name: 'create_section',
    arguments: { screenDbId: FIXTURE.writeLockedScreenId, expectedFingerprint: fingerprint, code: 'LX', name: localeText('x') },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe(SCREEN_LOCKED_MCP_TEXT);
});


test('update_spec_item: a language sent empty is refused rather than erasing what is stored', async () => {
  // A patch merges, so an empty string is the one way an agent can delete text -- and through
  // update_shared_spec it would delete on every consumer at once. Leaving the language out is
  // how you keep it; there is no way to tell an intended clear from a slip in this shape.
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fingerprint, itemName: { en: '   ' } },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('en');
});

test('update_spec_item: a patch naming only a translation does not have to re-send the primary language', async () => {
  // The core validates the MERGED result, not the patch. Checking the patch alone would force an
  // agent to re-send content it is not touching, which is exactly what merge-patch removes.
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fingerprint, itemName: { ja: '日本語だけ変更' } },
  });
  expect(result.isError).toBeFalsy();

  const db = await createTestDbClient();
  try {
    const { rows } = await db.query<{ itemName: Record<string, string> }>('SELECT "itemName" FROM "Node" WHERE id = $1', [
      FIXTURE.writeNodeIncludedId,
    ]);
    expect(rows[0].itemName.ja).toBe('日本語だけ変更');
    expect(rows[0].itemName.vi).toBeTruthy();
  } finally {
    await db.end();
  }
});

// ---- business rule codes (2026-10-16-business-rules-readable-refs, task 11) ------------------

test('create_spec_item (screen scope) returns ruleCode; update_spec_item warns about a hand-typed code and never rewrites logic', async () => {
  let fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const created = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, itemName: localeText('Hand typed rule'), itemType: 'Other', specScope: 'screen' },
  });
  expect(created.isError).toBeFalsy();
  const createdStructured = created.structuredContent as { nodeId: string; newFingerprint: string; ruleCode?: string };
  expect(createdStructured.ruleCode).toMatch(/^BR-\d+$/);
  fingerprint = createdStructured.newFingerprint;

  const nodeScoped = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, itemName: localeText('Plain node'), itemType: 'Text' },
  });
  expect((nodeScoped.structuredContent as { ruleCode?: string }).ruleCode).toBeUndefined();
  fingerprint = (nodeScoped.structuredContent as { newFingerprint: string }).newFingerprint;

  const code = createdStructured.ruleCode!;
  const typed = localeText(`See ${code} here`);
  const updated = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fingerprint, spec: { logic: typed } },
  });
  expect(updated.isError).toBeFalsy();
  const warnings = (updated.structuredContent as { warnings?: { code: string; suggestion?: { id: string; name: string } }[] }).warnings;
  expect(warnings?.[0].code).toBe(code);
  expect(warnings?.[0].suggestion?.id).toBe(createdStructured.nodeId);
  expect(warnings?.[0].suggestion?.name).toBe('Hand typed rule');

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT logic FROM "Spec" WHERE "nodeId" = $1`, [FIXTURE.writeNodeIncludedId]);
    expect(rows.rows[0].logic).toEqual(typed);
  } finally {
    await db.end();
  }
});
