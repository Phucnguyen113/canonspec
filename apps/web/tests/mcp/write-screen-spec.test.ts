// Integration tests for write_screen_spec and create_spec_item's sectionId/spec
// (2026-11-19-mcp-batch-write). File name sorts AFTER mcp-endpoint.test.ts (alphabetical order
// under workers:1) on purpose -- that suite's final "no fixture rows changed" sweep only covers
// FIXTURE.screenId's snapshot scope, and every write here targets the separate
// FIXTURE.writeScreenId graph (see fixtures.ts). Section codes here start with "BW" so they never
// meet the WS* codes write-content-tools.test.ts uses on the same screen.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, localeText, type FixtureHandoff } from './fixtures';

// lib/screen-editable.ts SCREEN_LOCKED_MCP_MESSAGE, as write-content-tools.test.ts pins it.
const SCREEN_LOCKED_MCP_TEXT =
  'This screen is approved and locked. Do not reopen it on your own: ask the person first ' +
  '(reopen_screen needs their yes, the maintainer and editor roles, and a project that allows agents to reopen: list_projects `allowAgentReopen`, which a maintainer turns on in the project settings); otherwise leave a comment with add_node_comment. ' +
  'If the change touches several approved screens, flows or shared specs, propose one change request instead (`create_change_request`).';

type BatchOutput = {
  newFingerprint: string;
  sections: { code: string; sectionId: string }[];
  created: { nodeId: string; ruleCode?: string }[];
  updated: { nodeId: string }[];
  brokenRefs?: { entry: string; key: string; label: string }[];
  warnings?: { entry: string; code: string; suggestion?: { id: string; name: string } }[];
};

let handoff: FixtureHandoff;
let editorClient: Client;
let reviewerClient: Client;

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;

  editorClient = new Client({ name: 'write-screen-spec-test-editor', version: '1.0.0' });
  await editorClient.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${handoff.editorKeyPlaintext}` } } }),
  );

  reviewerClient = new Client({ name: 'write-screen-spec-test-reviewer', version: '1.0.0' });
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

/** Deletes items a test created, so later suites read the write screen as they expect. */
async function deleteNodes(nodeIds: string[]): Promise<void> {
  for (const nodeId of nodeIds) {
    const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
    const result = await editorClient.callTool({ name: 'delete_spec_item', arguments: { nodeId, expectedFingerprint: fingerprint } });
    expect(result.isError).toBeFalsy();
  }
}

// ---- tools/list ---------------------------------------------------------------------------------

test('write_screen_spec is listed with input/output schema; description names expectedFingerprint and re-read', async () => {
  const { tools } = await editorClient.listTools();
  const tool = tools.find((t) => t.name === 'write_screen_spec');
  expect(tool).toBeTruthy();
  expect(tool!.inputSchema).toBeTruthy();
  expect(tool!.outputSchema).toBeTruthy();
  expect(tool!.description).toContain('expectedFingerprint');
  expect(tool!.description).toContain('re-read');
  expect(tool!.description).toContain('all or nothing');
  expect(tool!.description).toContain('in input order');
  expect(tool!.description).toContain('prefer this over create_section + create_spec_item + update_spec_item when writing more than one item');

  const create = tools.find((t) => t.name === 'create_spec_item')!;
  expect(create.description).not.toContain('assign one afterward via update_spec_item');
  expect(Object.keys((create.inputSchema as { properties: Record<string, unknown> }).properties)).toEqual(
    expect.arrayContaining(['sectionId', 'spec']),
  );
});

// ---- Role gate ------------------------------------------------------------------------------------

test('write_screen_spec: reviewer key is forbidden', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await reviewerClient.callTool({
    name: 'write_screen_spec',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, sections: [{ code: 'BWX', name: localeText('x') }] },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('forbidden');
  expect(errorText(result)).toContain('editor role');
});

// ---- write_screen_spec ------------------------------------------------------------------------------

test('write_screen_spec: happy path -- section by code + 2 items with spec + 1 update; ids in input order, fingerprint chains, rows in DB', async () => {
  // The update target: an item with no section and no spec yet.
  let fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const helper = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, itemName: localeText('Batch Update Target'), itemType: 'Text' },
  });
  expect(helper.isError).toBeFalsy();
  const helperId = (helper.structuredContent as { nodeId: string }).nodeId;
  const before = (helper.structuredContent as { newFingerprint: string }).newFingerprint;

  const result = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: before,
      sections: [{ code: 'BW1', name: localeText('Batch Section') }],
      create: [
        { itemName: localeText('Batch Field'), itemType: 'Text', section: { code: 'BW1' }, spec: { required: true, logic: localeText('field logic'), max: '20' } },
        { itemName: localeText('Batch Rule'), itemType: 'Other', specScope: 'screen', spec: { required: false, logic: localeText('rule logic') } },
      ],
      update: [{ nodeId: helperId, status: 'review', section: { code: 'BW1' }, spec: { required: true, logic: localeText('updated logic') } }],
    },
  });
  expect(result.isError, errorText(result)).toBeFalsy();
  const out = result.structuredContent as BatchOutput;

  expect(out.sections).toHaveLength(1);
  expect(out.sections[0].code).toBe('BW1');
  expect(out.created).toHaveLength(2);
  expect(out.created[0].ruleCode).toBeUndefined();
  expect(out.created[1].ruleCode).toMatch(/^BR-\d+$/);
  expect(out.updated).toEqual([{ nodeId: helperId }]);
  expect(out.brokenRefs).toBeUndefined();
  expect(out.warnings).toBeUndefined();

  fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  expect(out.newFingerprint).toBe(fingerprint);
  expect(out.newFingerprint).not.toBe(before);

  const db = await createTestDbClient();
  try {
    const section = await db.query(`SELECT "screenId", code FROM "Section" WHERE id = $1`, [out.sections[0].sectionId]);
    expect(section.rows[0]).toMatchObject({ screenId: FIXTURE.writeScreenId, code: 'BW1' });

    const field = await db.query(
      `SELECT n."itemName", n."sectionId", s.required, s.logic, s.max FROM "Node" n JOIN "Spec" s ON s."nodeId" = n.id WHERE n.id = $1`,
      [out.created[0].nodeId],
    );
    expect(field.rows[0]).toMatchObject({ itemName: localeText('Batch Field'), sectionId: out.sections[0].sectionId, required: true, max: '20' });
    expect(field.rows[0].logic).toEqual(localeText('field logic'));

    const rule = await db.query(
      `SELECT n."itemName", n."specScope", n."sectionId", s.logic FROM "Node" n JOIN "Spec" s ON s."nodeId" = n.id WHERE n.id = $1`,
      [out.created[1].nodeId],
    );
    expect(rule.rows[0]).toMatchObject({ itemName: localeText('Batch Rule'), specScope: 'screen', sectionId: null });

    const updated = await db.query(
      `SELECT n.status, n."sectionId", s.logic FROM "Node" n JOIN "Spec" s ON s."nodeId" = n.id WHERE n.id = $1`,
      [helperId],
    );
    expect(updated.rows[0]).toMatchObject({ status: 'review', sectionId: out.sections[0].sectionId });
    expect(updated.rows[0].logic).toEqual(localeText('updated logic'));

    // Each created item: its baseline revision plus the one its spec write produced.
    const revisions = await db.query(`SELECT "actorId" FROM "SpecRevision" WHERE "nodeId" = $1`, [out.created[0].nodeId]);
    expect(revisions.rows).toHaveLength(2);
    expect(revisions.rows.every((r) => r.actorId === FIXTURE.editorUserId)).toBe(true);
  } finally {
    await db.end();
  }

  await deleteNodes([...out.created.map((c) => c.nodeId), helperId]);
});

test('write_screen_spec: a bad entry fails the whole call -- isError, text starts with create[1]:, fingerprint and rows unchanged', async () => {
  const before = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: before,
      sections: [{ code: 'BW2', name: localeText('Never Written') }],
      create: [
        { itemName: localeText('Rolled Back OK'), itemType: 'Text' },
        { itemName: localeText('Rolled Back Bad'), itemType: 'Text', section: { code: 'BW-NOPE' } },
      ],
    },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toMatch(/^create\[1\]: /);
  expect(errorText(result)).toContain('BW-NOPE');

  expect(await currentFingerprint(FIXTURE.writeScreenId)).toBe(before);
  const db = await createTestDbClient();
  try {
    const nodes = await db.query(`SELECT 1 FROM "Node" WHERE "screenId" = $1 AND "itemName"->>'vi' LIKE 'Rolled Back%'`, [FIXTURE.writeScreenId]);
    expect(nodes.rows).toHaveLength(0);
    const sections = await db.query(`SELECT 1 FROM "Section" WHERE "screenId" = $1 AND code = 'BW2'`, [FIXTURE.writeScreenId]);
    expect(sections.rows).toHaveLength(0);
  } finally {
    await db.end();
  }
});

test('write_screen_spec: language rule -- a created item missing a configured language is refused; an update patch naming one language is allowed', async () => {
  let fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const missing = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: fingerprint,
      create: [
        { itemName: localeText('Complete'), itemType: 'Text' },
        { itemName: { vi: 'thiếu', en: 'missing' }, itemType: 'Text' },
      ],
    },
  });
  expect(missing.isError).toBe(true);
  expect(errorText(missing)).toMatch(/^create\[1\]: /);
  expect(errorText(missing)).toContain('missing ja');
  expect(await currentFingerprint(FIXTURE.writeScreenId)).toBe(fingerprint);

  // New spec logic is created content too.
  const missingLogic = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: fingerprint,
      create: [{ itemName: localeText('Complete'), itemType: 'Text', spec: { required: true, logic: { vi: 'chỉ tiếng Việt' } } }],
    },
  });
  expect(missingLogic.isError).toBe(true);
  expect(errorText(missingLogic)).toMatch(/^create\[0\]: /);
  expect(errorText(missingLogic)).toContain('missing');

  const created = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: fingerprint,
      create: [{ itemName: localeText('Language Target'), itemType: 'Text', spec: { required: false, logic: localeText('logic') } }],
    },
  });
  expect(created.isError, errorText(created)).toBeFalsy();
  const nodeId = (created.structuredContent as BatchOutput).created[0].nodeId;
  fingerprint = (created.structuredContent as BatchOutput).newFingerprint;

  const patch = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: fingerprint,
      update: [{ nodeId, itemName: { ja: '日本語だけ' }, spec: { logic: { en: 'english only' } } }],
    },
  });
  expect(patch.isError, errorText(patch)).toBeFalsy();

  const db = await createTestDbClient();
  try {
    const { rows } = await db.query(`SELECT n."itemName", s.logic FROM "Node" n JOIN "Spec" s ON s."nodeId" = n.id WHERE n.id = $1`, [nodeId]);
    expect(rows[0].itemName).toEqual({ vi: 'Language Target', en: 'Language Target', ja: '日本語だけ' });
    expect(rows[0].logic).toEqual({ vi: 'logic', en: 'english only', ja: 'logic' });
  } finally {
    await db.end();
  }

  await deleteNodes([nodeId]);
});

test('write_screen_spec: a first spec write through update on an item with no Spec row needs every language', async () => {
  let fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const helper = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, itemName: localeText('No Spec Yet'), itemType: 'Text' },
  });
  const nodeId = (helper.structuredContent as { nodeId: string }).nodeId;
  fingerprint = (helper.structuredContent as { newFingerprint: string }).newFingerprint;

  const result = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, update: [{ nodeId, spec: { required: true, logic: { vi: 'một' } } }] },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toMatch(/^update\[0\]: /);
  expect(errorText(result)).toContain('missing');

  await deleteNodes([nodeId]);
});

test('write_screen_spec: a section ref naming both id and code is refused', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: fingerprint,
      create: [{ itemName: localeText('Both Refs'), itemType: 'Text', section: { id: FIXTURE.writeSectionId, code: 'WS1' } }],
    },
  });
  expect(result.isError).toBe(true);
  expect(await currentFingerprint(FIXTURE.writeScreenId)).toBe(fingerprint);
});

test('write_screen_spec: a stale fingerprint refuses the whole call', async () => {
  const result = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: '0000000000000000', sections: [{ code: 'BW3', name: localeText('Stale') }] },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('stale fingerprint');
});

test('write_screen_spec: an approved screen returns the screen-locked error', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeLockedScreenId);
  const result = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: { screenDbId: FIXTURE.writeLockedScreenId, expectedFingerprint: fingerprint, create: [{ itemName: localeText('x'), itemType: 'Text' }] },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe(SCREEN_LOCKED_MCP_TEXT);
});

test('write_screen_spec: brokenRefs reported for a ref to a missing node, tagged with each entry that holds it', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: fingerprint,
      create: [
        { itemName: localeText('No Refs'), itemType: 'Text', spec: { required: false, logic: localeText('plain') } },
        { itemName: localeText('Has Broken Ref'), itemType: 'Text', spec: { required: false, logic: localeText('see [@gone](spec:node/bw-missing-node)') } },
        { itemName: localeText('Two Broken Refs'), itemType: 'Text', spec: { required: false, logic: localeText('[@gone too](spec:node/bw-missing-node) and [@lost](spec:node/bw-missing-other)') } },
      ],
    },
  });
  expect(result.isError, errorText(result)).toBeFalsy();
  const out = result.structuredContent as BatchOutput;
  expect(out.brokenRefs).toEqual([
    { entry: 'create[1]', key: 'node:bw-missing-node', label: 'gone' },
    { entry: 'create[2]', key: 'node:bw-missing-node', label: 'gone too' },
    { entry: 'create[2]', key: 'node:bw-missing-other', label: 'lost' },
  ]);

  await deleteNodes(out.created.map((c) => c.nodeId));
});

test('write_screen_spec: a hand-typed rule code comes back as a warning naming the entry', async () => {
  let fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const rule = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, create: [{ itemName: localeText('Warned Rule'), itemType: 'Other', specScope: 'screen' }] },
  });
  expect(rule.isError, errorText(rule)).toBeFalsy();
  const ruleOut = rule.structuredContent as BatchOutput;
  const code = ruleOut.created[0].ruleCode!;
  fingerprint = ruleOut.newFingerprint;

  const typed = await editorClient.callTool({
    name: 'write_screen_spec',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: fingerprint,
      create: [
        { itemName: localeText('Quiet'), itemType: 'Text' },
        { itemName: localeText('Cites Rule'), itemType: 'Text', spec: { required: false, logic: localeText(`See ${code} here`) } },
      ],
    },
  });
  expect(typed.isError, errorText(typed)).toBeFalsy();
  const out = typed.structuredContent as BatchOutput;
  expect(out.warnings).toEqual([{ entry: 'create[1]', code, suggestion: { id: ruleOut.created[0].nodeId, name: 'Warned Rule' } }]);

  await deleteNodes([...out.created.map((c) => c.nodeId), ruleOut.created[0].nodeId]);
});

// ---- create_spec_item with sectionId / spec ---------------------------------------------------------

test('create_spec_item with sectionId + spec writes both in one call', async () => {
  const before = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: before,
      itemName: localeText('One Call Item'),
      itemType: 'Text',
      sectionId: FIXTURE.writeSectionId,
      spec: { required: true, logic: localeText('one call logic'), min: '1' },
    },
  });
  expect(result.isError, errorText(result)).toBeFalsy();
  const out = result.structuredContent as { nodeId: string; newFingerprint: string; ruleCode?: string };
  expect(Object.keys(out).sort()).toEqual(['newFingerprint', 'nodeId']);
  expect(out.newFingerprint).toBe(await currentFingerprint(FIXTURE.writeScreenId));

  const db = await createTestDbClient();
  try {
    const { rows } = await db.query(
      `SELECT n."sectionId", s.required, s.logic, s.min FROM "Node" n JOIN "Spec" s ON s."nodeId" = n.id WHERE n.id = $1`,
      [out.nodeId],
    );
    expect(rows[0]).toMatchObject({ sectionId: FIXTURE.writeSectionId, required: true, min: '1' });
    expect(rows[0].logic).toEqual(localeText('one call logic'));
  } finally {
    await db.end();
  }

  await deleteNodes([out.nodeId]);
});

test('create_spec_item: an error through the one-call path reads as the single tool always did (no create[0]: prefix)', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint, itemName: localeText('Bad Section'), itemType: 'Text', sectionId: 'bw-no-such-section' },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('That section does not belong to this screen.');
  expect(await currentFingerprint(FIXTURE.writeScreenId)).toBe(fingerprint);
});

test('create_spec_item: spec logic missing a configured language is refused', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: fingerprint,
      itemName: localeText('Half Logic'),
      itemType: 'Text',
      spec: { required: true, logic: { vi: 'chỉ' } },
    },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('missing');
});
