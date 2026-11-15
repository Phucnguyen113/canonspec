// Integration tests for create_shared_spec / link_shared_spec / update_shared_spec
// (2026-08-29-shared-spec-reuse, phase 7). File name sorts after mcp-endpoint.test.ts
// (alphabetical order under workers:1), same posture as write-content-tools.test.ts and
// write-anchor-tools.test.ts. Every test creates its own throwaway node/project via
// create_spec_item/create_project rather than sharing mutable state with other write-*.test.ts
// files, whose relative execution order is not guaranteed.
//
// The one exception is FIXTURE.writeLockedNodeId/writeLockedScreenId (already-approved, never
// mutated) -- linking it to a SharedSpec ahead of the actual test-under-test requires bypassing
// link_shared_spec's own approved-screen guard (that guard is exactly what's under test
// elsewhere), so this file seeds that one Spec row directly via raw SQL, mirroring how
// global-setup.ts itself seeds Spec rows for read-only fixtures.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, localeText, type FixtureHandoff, useThreeLanguages } from './fixtures';

let handoff: FixtureHandoff;
let editorClient: Client;
let reviewerClient: Client;

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;

  editorClient = new Client({ name: 'write-shared-spec-tools-test-editor', version: '1.0.0' });
  await editorClient.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${handoff.editorKeyPlaintext}` } } }),
  );

  reviewerClient = new Client({ name: 'write-shared-spec-tools-test-reviewer', version: '1.0.0' });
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

/** Creates a fresh, throwaway node on the write-fixture screen (draft, mutable) for one test to
 * link in isolation. Mirrors write-anchor-tools.test.ts's createThrowawayNode. */
async function createThrowawayNode(nameSuffix: string, specScope?: 'node' | 'screen'): Promise<string> {
  const before = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: before, itemName: localeText(`Shared Spec Fixture ${nameSuffix}`), itemType: 'Text', specScope },
  });
  return (result.structuredContent as { nodeId: string }).nodeId;
}

async function createThrowawaySharedSpec(nameSuffix: string, projectId: string = FIXTURE.writeProjectId): Promise<{ sharedSpecId: string; code: string; updatedAt: string }> {
  const result = await editorClient.callTool({
    name: 'create_shared_spec',
    arguments: { projectId, name: `Shared Spec Fixture ${nameSuffix}`, logic: localeText(`shared logic ${nameSuffix}`) },
  });
  return result.structuredContent as { sharedSpecId: string; code: string; updatedAt: string };
}

// ---- tools/list ---------------------------------------------------------------------------

test('tools/list shows the 3 shared-spec write tools, with complete descriptions', async () => {
  const { tools } = await editorClient.listTools();
  const names = tools.map((t) => t.name);
  expect(names).toEqual(expect.arrayContaining(['create_shared_spec', 'link_shared_spec', 'update_shared_spec']));
  // No delete tool this round (plan.md's locked scope: deleting stays a UI-only, human action).
  expect(names).not.toContain('delete_shared_spec');

  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const name of ['create_shared_spec', 'link_shared_spec', 'update_shared_spec']) {
    const tool = byName.get(name)!;
    expect(tool.inputSchema).toBeTruthy();
    expect(tool.outputSchema).toBeTruthy();
  }
  expect(byName.get('update_shared_spec')!.description).toContain('expectedSharedSpecVersion');
});

// ---- Role gate ----------------------------------------------------------------------------

test('reviewer key is forbidden on all 3 shared-spec write tools, with a message naming the role', async () => {
  const created = await createThrowawaySharedSpec('role-gate');
  const nodeId = await createThrowawayNode('role-gate');

  const calls: { name: string; arguments: Record<string, unknown> }[] = [
    { name: 'create_shared_spec', arguments: { projectId: FIXTURE.writeProjectId, name: 'x', logic: localeText('x') } },
    { name: 'link_shared_spec', arguments: { nodeId, sharedSpecId: created.sharedSpecId } },
    { name: 'update_shared_spec', arguments: { sharedSpecId: created.sharedSpecId, expectedSharedSpecVersion: created.updatedAt, name: 'y' } },
  ];

  for (const call of calls) {
    const result = await reviewerClient.callTool(call);
    expect(result.isError).toBe(true);
    const text = errorText(result);
    expect(text).toContain('forbidden');
    expect(text).toContain('editor role');
  }
});

// ---- create_shared_spec ---------------------------------------------------------------------

test('create_shared_spec: creates a row and returns code + updatedAt', async () => {
  const result = await editorClient.callTool({
    name: 'create_shared_spec',
    arguments: { projectId: FIXTURE.writeProjectId, name: 'Timezone rule', logic: localeText('Interpret all dates in the user\'s local timezone.') },
  });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as { sharedSpecId: string; code: string; updatedAt: string };
  expect(structured.code).toMatch(/^CS-\d{2}$/);
  expect(structured.updatedAt).toBeTruthy();

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "projectId", name, logic FROM "SharedSpec" WHERE id = $1`, [structured.sharedSpecId]);
    expect(rows.rows[0].projectId).toBe(FIXTURE.writeProjectId);
    expect(rows.rows[0].name).toBe('Timezone rule');
    expect(rows.rows[0].logic.en).toBe('Interpret all dates in the user\'s local timezone.');
  } finally {
    await db.end();
  }
});

// ---- link_shared_spec -----------------------------------------------------------------------

test('link_shared_spec: copies logic onto the node and writes a SpecRevision with the editor actorId', async () => {
  const created = await createThrowawaySharedSpec('link-happy');
  const nodeId = await createThrowawayNode('link-happy');

  const result = await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId, sharedSpecId: created.sharedSpecId } });
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toEqual({ nodeId, sharedSpecId: created.sharedSpecId });

  const db = await createTestDbClient();
  try {
    const spec = await db.query(`SELECT "sharedSpecId", logic FROM "Spec" WHERE "nodeId" = $1`, [nodeId]);
    expect(spec.rows[0].sharedSpecId).toBe(created.sharedSpecId);
    expect(spec.rows[0].logic.en).toBe('shared logic link-happy');

    // Two, not one: create_spec_item (createThrowawayNode) already wrote its own initial
    // SpecRevision on creation -- link_shared_spec adds a second, it doesn't start the count.
    const revisions = await db.query(`SELECT "actorId" FROM "SpecRevision" WHERE "nodeId" = $1 ORDER BY "createdAt" DESC`, [nodeId]);
    expect(revisions.rows).toHaveLength(2);
    expect(revisions.rows[0].actorId).toBe(FIXTURE.editorUserId);
  } finally {
    await db.end();
  }
});

test('link_shared_spec: rejects linking to a SharedSpec from a different project', async () => {
  const otherProject = await editorClient.callTool({ name: 'create_project', arguments: { name: 'Shared Spec Fixture Other Project' } });
  const otherProjectId = (otherProject.structuredContent as { projectId: string }).projectId;
  await useThreeLanguages(otherProjectId);
  const created = await createThrowawaySharedSpec('cross-project', otherProjectId);
  const nodeId = await createThrowawayNode('cross-project');

  const result = await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId, sharedSpecId: created.sharedSpecId } });
  expect(result.isError).toBe(true);

  const db = await createTestDbClient();
  try {
    const spec = await db.query(`SELECT "sharedSpecId" FROM "Spec" WHERE "nodeId" = $1`, [nodeId]);
    expect(spec.rows).toHaveLength(0); // never even created
  } finally {
    await db.end();
  }
});

test('link_shared_spec: rejects linking on an approved (locked) screen', async () => {
  const created = await createThrowawaySharedSpec('locked-screen');

  const result = await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId: FIXTURE.writeLockedNodeId, sharedSpecId: created.sharedSpecId } });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('approved');
});

test('link_shared_spec: links a specScope "screen" (business-logic) node without touching Node.status', async () => {
  const created = await createThrowawaySharedSpec('business-logic');
  const nodeId = await createThrowawayNode('business-logic', 'screen');

  const result = await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId, sharedSpecId: created.sharedSpecId } });
  expect(result.isError).toBeFalsy();

  const db = await createTestDbClient();
  try {
    const node = await db.query(`SELECT status, "specScope" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(node.rows[0].status).toBe('draft');
    expect(node.rows[0].specScope).toBe('screen');
  } finally {
    await db.end();
  }
});

test('link_shared_spec: rejects an excluded (include=false) item -- MCP always opts into the include=true guard', async () => {
  const created = await createThrowawaySharedSpec('excluded-item');

  const result = await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId: FIXTURE.writeNodeExcludedId, sharedSpecId: created.sharedSpecId } });
  expect(result.isError).toBe(true);

  const db = await createTestDbClient();
  try {
    const spec = await db.query(`SELECT "sharedSpecId" FROM "Spec" WHERE "nodeId" = $1`, [FIXTURE.writeNodeExcludedId]);
    expect(spec.rows).toHaveLength(0); // never even created
  } finally {
    await db.end();
  }
});

// ---- update_shared_spec ---------------------------------------------------------------------

test('update_shared_spec: missing expectedSharedSpecVersion is rejected at the schema layer', async () => {
  const created = await createThrowawaySharedSpec('missing-version');

  // The MCP SDK reports a tool-input schema-validation failure as a normal `isError: true`
  // result, NOT a thrown/rejected call -- ProtocolError from validateToolInput is caught
  // inside the SDK's own tools/call handler and converted via createToolError.
  const result = await editorClient.callTool({ name: 'update_shared_spec', arguments: { sharedSpecId: created.sharedSpecId, name: 'renamed' } });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('expectedSharedSpecVersion');

  const db = await createTestDbClient();
  try {
    const row = await db.query(`SELECT name FROM "SharedSpec" WHERE id = $1`, [created.sharedSpecId]);
    expect(row.rows[0].name).not.toBe('renamed'); // never reached the core
  } finally {
    await db.end();
  }
});

test('update_shared_spec: stale expectedSharedSpecVersion is rejected, no field changes, message names no internal detail', async () => {
  const created = await createThrowawaySharedSpec('stale-version');
  // Advance the real version once via a legitimate update.
  await editorClient.callTool({ name: 'update_shared_spec', arguments: { sharedSpecId: created.sharedSpecId, expectedSharedSpecVersion: created.updatedAt, name: 'renamed once' } });

  const result = await editorClient.callTool({
    name: 'update_shared_spec',
    arguments: { sharedSpecId: created.sharedSpecId, expectedSharedSpecVersion: created.updatedAt, name: 'renamed twice' },
  });
  expect(result.isError).toBe(true);
  const text = errorText(result);
  expect(text.toLowerCase()).toContain('stale');
  expect(text).not.toMatch(/prisma|P2\d{3}|localhost|postgres/i);

  const db = await createTestDbClient();
  try {
    const row = await db.query(`SELECT name FROM "SharedSpec" WHERE id = $1`, [created.sharedSpecId]);
    expect(row.rows[0].name).toBe('renamed once');
  } finally {
    await db.end();
  }
});

test('update_shared_spec: correct version fans out logic to every consumer, one SpecRevision each, and chains the version', async () => {
  const created = await createThrowawaySharedSpec('fan-out');
  const nodeA = await createThrowawayNode('fan-out-a');
  const nodeB = await createThrowawayNode('fan-out-b');
  await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId: nodeA, sharedSpecId: created.sharedSpecId } });
  await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId: nodeB, sharedSpecId: created.sharedSpecId } });

  const result = await editorClient.callTool({
    name: 'update_shared_spec',
    arguments: { sharedSpecId: created.sharedSpecId, expectedSharedSpecVersion: created.updatedAt, logic: localeText('new fan-out text') },
  });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as { updatedAt: string; updatedNodeIds: string[] };
  expect(structured.updatedNodeIds.sort()).toEqual([nodeA, nodeB].sort());
  expect(structured.updatedAt).not.toBe(created.updatedAt); // chains to a fresh version

  const db = await createTestDbClient();
  try {
    for (const nodeId of [nodeA, nodeB]) {
      const spec = await db.query(`SELECT logic FROM "Spec" WHERE "nodeId" = $1`, [nodeId]);
      expect(spec.rows[0].logic.en).toBe('new fan-out text');
      // one from create_spec_item + one from link_shared_spec + one from this fan-out
      const revisions = await db.query(`SELECT id FROM "SpecRevision" WHERE "nodeId" = $1`, [nodeId]);
      expect(revisions.rows).toHaveLength(3);
      const lastRevision = await db.query(`SELECT "actorId" FROM "SpecRevision" WHERE "nodeId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [nodeId]);
      expect(lastRevision.rows[0].actorId).toBe(FIXTURE.editorUserId);
    }
  } finally {
    await db.end();
  }
});

test('update_shared_spec: an approved consumer screen rejects the whole update -- no screen changes, message names the screen', async () => {
  const created = await createThrowawaySharedSpec('approved-consumer');
  const draftNode = await createThrowawayNode('approved-consumer-draft');
  await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId: draftNode, sharedSpecId: created.sharedSpecId } });

  // Seed the locked-screen consumer directly -- link_shared_spec itself would (correctly)
  // reject linking onto an approved screen, which is exactly the guard this test needs to get
  // PAST in order to test update_shared_spec's own screen check. Leaving this row in place
  // afterward doesn't affect any other test -- writeLockedNodeId is never read by the
  // read-suite's fixture snapshot sweep (mcp-endpoint.test.ts only covers FIXTURE.screenId).
  const db = await createTestDbClient();
  try {
    await db.query(`INSERT INTO "Spec" (id, "nodeId", required, logic, "sharedSpecId") VALUES ($1, $2, false, $3::jsonb, $4)`, [
      randomUUID(),
      FIXTURE.writeLockedNodeId,
      JSON.stringify(localeText('shared logic approved-consumer')),
      created.sharedSpecId,
    ]);

    const result = await editorClient.callTool({
      name: 'update_shared_spec',
      arguments: { sharedSpecId: created.sharedSpecId, expectedSharedSpecVersion: created.updatedAt, logic: localeText('should never land') },
    });
    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('MCP Write Fixture Locked Screen'); // the screen's NAME, not its opaque id

    const draftSpec = await db.query(`SELECT logic FROM "Spec" WHERE "nodeId" = $1`, [draftNode]);
    expect(draftSpec.rows[0].logic.en).toBe('shared logic approved-consumer');
    const lockedSpec = await db.query(`SELECT logic FROM "Spec" WHERE "nodeId" = $1`, [FIXTURE.writeLockedNodeId]);
    expect(lockedSpec.rows[0].logic.en).toBe('shared logic approved-consumer');
    const shared = await db.query(`SELECT logic FROM "SharedSpec" WHERE id = $1`, [created.sharedSpecId]);
    expect(shared.rows[0].logic.en).toBe('shared logic approved-consumer');
  } finally {
    await db.end();
  }
});

// Which languages a create must fill is the project's own list, not a constant. These use a
// project narrowed to two so the old rule and the new one give different answers -- against a
// vi/en/ja project they would be indistinguishable.
test('create demands exactly the languages the project writes in, no more and no fewer', async () => {
  const created = await editorClient.callTool({ name: 'create_project', arguments: { name: 'Two Language Project' } });
  const narrowProjectId = (created.structuredContent as { projectId: string }).projectId;

  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Project" SET languages = ARRAY['vi','ja']::TEXT[], "primaryLanguage" = 'vi' WHERE id = $1`, [narrowProjectId]);

    // English is not one of this project's languages, so demanding it would be wrong -- and
    // supplying it is a mistake worth naming rather than storing.
    const withEnglish = await editorClient.callTool({
      name: 'create_shared_spec',
      arguments: { projectId: narrowProjectId, name: 'Has English', logic: { vi: 'a', en: 'b', ja: 'c' } },
    });
    expect(withEnglish.isError).toBe(true);
    expect(errorText(withEnglish)).toContain('en');

    // Japanese missing, and this project does write Japanese.
    const missingJa = await editorClient.callTool({
      name: 'create_shared_spec',
      arguments: { projectId: narrowProjectId, name: 'Missing Japanese', logic: { vi: 'a' } },
    });
    expect(missingJa.isError).toBe(true);
    expect(errorText(missingJa)).toContain('ja');

    const exact = await editorClient.callTool({
      name: 'create_shared_spec',
      arguments: { projectId: narrowProjectId, name: 'Exactly right', logic: { vi: 'quy tắc', ja: 'ルール' } },
    });
    expect(exact.isError).toBeFalsy();
  } finally {
    await db.end();
  }
});
