// Integration tests for anchor_spec_item / unanchor_spec_item (2026-08-27-mcp-write-tools,
// phase 4). File name sorts after mcp-endpoint.test.ts (alphabetical order under workers:1),
// same posture as write-content-tools.test.ts. Every test creates its own throwaway node via
// create_spec_item rather than sharing writeNodeIncludedId with write-content-tools.test.ts --
// the two write-*.test.ts files' relative execution order is not guaranteed, so sharing a
// mutable fixture node across files would make tests here depend on that ordering.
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

  editorClient = new Client({ name: 'write-anchor-tools-test-editor', version: '1.0.0' });
  await editorClient.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${handoff.editorKeyPlaintext}` } } }),
  );

  reviewerClient = new Client({ name: 'write-anchor-tools-test-reviewer', version: '1.0.0' });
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

/** Creates a fresh, unanchored throwaway node on the write-fixture screen for one test to
 * anchor/unanchor in isolation, returning its id and the fingerprint right after creation. */
async function createThrowawayNode(nameSuffix: string): Promise<{ nodeId: string; fingerprint: string }> {
  const before = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: before, itemName: localeText(`Anchor Fixture ${nameSuffix}`), itemType: 'Text' },
  });
  const structured = result.structuredContent as { nodeId: string; newFingerprint: string };
  return { nodeId: structured.nodeId, fingerprint: structured.newFingerprint };
}

// ---- Role gate ----------------------------------------------------------------------------

test('reviewer key is forbidden on anchor_spec_item and unanchor_spec_item', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);

  const anchorResult = await reviewerClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0, y: 0, w: 1, h: 1 }, expectedFingerprint: fingerprint },
  });
  expect(anchorResult.isError).toBe(true);
  expect(errorText(anchorResult)).toContain('forbidden');

  const unanchorResult = await reviewerClient.callTool({
    name: 'unanchor_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fingerprint },
  });
  expect(unanchorResult.isError).toBe(true);
  expect(errorText(unanchorResult)).toContain('forbidden');
});

// ---- anchor_spec_item -----------------------------------------------------------------------

test('anchor_spec_item: happy path on a manual design lands anchorStatus suggested (never confirmed), chains the fingerprint', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('happy-manual');

  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.05 }, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as { nodeId: string; newFingerprint: string };
  const after = await currentFingerprint(FIXTURE.writeScreenId);
  expect(structured.newFingerprint).toBe(after);

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "designId", bbox, "anchorStatus", "figmaNodeId" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0]).toMatchObject({ designId: FIXTURE.writeDesignManualId, anchorStatus: 'suggested', figmaNodeId: null });
    expect(rows.rows[0].bbox).toEqual({ x: 0.1, y: 0.2, w: 0.3, h: 0.05 });
  } finally {
    await db.end();
  }
});

test('anchor_spec_item: a Figma-snapshotted design without poolVersion is rejected with an actionable message', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('missing-pool-version');
  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignSnapshotId, bbox: { x: 0, y: 0, w: 1, h: 1 }, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('Missing pool version for the anchored design. Reload the page and try again.');
});

test('anchor_spec_item: a matching poolVersion (read from get_screen_spec) succeeds against a Figma-snapshotted design', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('matching-pool-version');

  const spec = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeScreenId, format: 'json' } });
  const designs = (spec.structuredContent as { designs: { id: string; poolVersion?: string }[] }).designs;
  const poolVersion = designs.find((d) => d.id === FIXTURE.writeDesignSnapshotId)?.poolVersion;
  expect(poolVersion).toBeTruthy();

  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignSnapshotId, bbox: { x: 0, y: 0, w: 1, h: 1 }, poolVersion, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBeFalsy();

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "designId", "anchorStatus" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0]).toMatchObject({ designId: FIXTURE.writeDesignSnapshotId, anchorStatus: 'suggested' });
  } finally {
    await db.end();
  }
});

test('anchor_spec_item: a stale poolVersion is rejected with a reload message', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('stale-pool-version');
  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: { x: 0, y: 0, w: 1, h: 1 },
      poolVersion: new Date('2000-01-01').toISOString(),
      expectedFingerprint: fingerprint,
    },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('This design was resynced from Figma since you loaded the page. Reload before anchoring.');
});

test('anchor_spec_item: a manual design (no snapshot) succeeds without poolVersion', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('manual-no-poolversion');
  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0, y: 0, w: 1, h: 1 }, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBeFalsy();
});

test('anchor_spec_item: a designId belonging to a different screen is rejected', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('wrong-screen-design');
  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.designAId, bbox: { x: 0, y: 0, w: 1, h: 1 }, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('That design does not belong to this screen.');
});

test('anchor_spec_item: an out-of-range bbox round-trips (read-then-write-back-unchanged is accepted, not clamped/rejected)', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('out-of-range-bbox');
  const outOfRange = { x: -0.05, y: 0.2, w: 1.4, h: 0.1 };

  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: outOfRange, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBeFalsy();

  const spec = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeScreenId, format: 'json' } });
  const items = (spec.structuredContent as { items: { id: string; bbox?: { x: number; y: number; w: number; h: number } }[] }).items;
  const item = items.find((i) => i.id === nodeId);
  expect(item?.bbox).toEqual(outOfRange);

  // Re-anchor with the SAME (still out-of-range) bbox read back -- must be accepted, proving
  // no clamp/range validation exists on this schema (a range constraint would make this
  // read-then-write-back-unchanged round-trip impossible for real out-of-frame anchors).
  const newFingerprint = (result.structuredContent as { newFingerprint: string }).newFingerprint;
  const roundTrip = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: item!.bbox!, expectedFingerprint: newFingerprint },
  });
  expect(roundTrip.isError).toBeFalsy();
});

test('anchor_spec_item: NaN/Infinity bbox values are rejected by input validation before reaching the core', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('nan-infinity-bbox');
  const nanResult = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: NaN, y: 0, w: 1, h: 1 }, expectedFingerprint: fingerprint },
  });
  expect(nanResult.isError).toBe(true);

  const infinityResult = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0, y: 0, w: Infinity, h: 1 }, expectedFingerprint: fingerprint },
  });
  expect(infinityResult.isError).toBe(true);
});

test('anchor_spec_item: a missing bbox component is rejected by input validation', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('missing-bbox-component');
  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0, y: 0, w: 1 }, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBe(true);
});

test('anchor_spec_item: include=false node is rejected with the exact excluded-node message', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeExcludedId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0, y: 0, w: 1, h: 1 }, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('that item is excluded from the spec and cannot be written through the agent API');
});

test('anchor_spec_item: a locked (approved) screen returns the screen-locked error', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeLockedScreenId);
  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId: FIXTURE.writeLockedNodeId, designDbId: FIXTURE.writeLockedDesignId, bbox: { x: 0, y: 0, w: 1, h: 1 }, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe(SCREEN_LOCKED_MCP_TEXT);
});

test('anchor_spec_item: a bbox-only out-of-band pg edit makes a chained write stale (proves bbox is hashed)', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('bbox-hashed-race');
  const anchored = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, expectedFingerprint: fingerprint },
  });
  expect(anchored.isError).toBeFalsy();
  const chainedFingerprint = (anchored.structuredContent as { newFingerprint: string }).newFingerprint;

  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Node" SET bbox = $1::jsonb WHERE id = $2`, [JSON.stringify({ x: 0.5, y: 0.5, w: 0.1, h: 0.1 }), nodeId]);

    const staleWrite = await editorClient.callTool({
      name: 'unanchor_spec_item',
      arguments: { nodeId, expectedFingerprint: chainedFingerprint },
    });
    expect(staleWrite.isError).toBe(true);
    expect(errorText(staleWrite)).toContain('stale fingerprint');
  } finally {
    await db.end();
  }
});

// ---- unanchor_spec_item -----------------------------------------------------------------------

test('unanchor_spec_item: nulls bbox/designId/figmaNodeId and sets anchorStatus to none', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('unanchor-happy');
  const anchored = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, expectedFingerprint: fingerprint },
  });
  const afterAnchor = (anchored.structuredContent as { newFingerprint: string }).newFingerprint;

  const result = await editorClient.callTool({ name: 'unanchor_spec_item', arguments: { nodeId, expectedFingerprint: afterAnchor } });
  expect(result.isError).toBeFalsy();

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "designId", bbox, "figmaNodeId", "anchorStatus" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0]).toMatchObject({ designId: null, bbox: null, figmaNodeId: null, anchorStatus: 'none' });
  } finally {
    await db.end();
  }
});

test('unanchor_spec_item: include=false node is rejected with the exact excluded-node message', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'unanchor_spec_item',
    arguments: { nodeId: FIXTURE.writeNodeExcludedId, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('that item is excluded from the spec and cannot be written through the agent API');
});

test('unanchor_spec_item: a locked (approved) screen returns the screen-locked error', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeLockedScreenId);
  const result = await editorClient.callTool({
    name: 'unanchor_spec_item',
    arguments: { nodeId: FIXTURE.writeLockedNodeId, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe(SCREEN_LOCKED_MCP_TEXT);
});

// ---- Business-logic scope ---------------------------------------------------------------------

test('create_spec_item honours specScope "screen" and lands it unanchored and unpublished', async () => {
  const before = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: before,
      itemName: localeText('Timezone rule'),
      itemType: 'Other',
      specScope: 'screen',
    },
  });
  const structured = result.structuredContent as { nodeId: string };

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "specScope", "anchorStatus", status, bbox, "designId" FROM "Node" WHERE id = $1`, [structured.nodeId]);
    // status 'draft' is what keeps it out of buildBundle -- see the property test in
    // apps/web/tests/unit/build-bundle.test.ts, which is where that is actually asserted.
    expect(rows.rows[0]).toMatchObject({ specScope: 'screen', anchorStatus: 'none', status: 'draft', bbox: null, designId: null });
  } finally {
    await db.end();
  }
});

test('anchor_spec_item refuses a business-logic item and leaves the row untouched', async () => {
  const before = await currentFingerprint(FIXTURE.writeScreenId);
  const created = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: before,
      itemName: localeText('Unanchorable rule'),
      itemType: 'Other',
      specScope: 'screen',
    },
  });
  const { nodeId, newFingerprint } = created.structuredContent as { nodeId: string; newFingerprint: string };

  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 }, expectedFingerprint: newFingerprint },
  });

  expect(result.isError).toBe(true);
  expect(errorText(result)).toMatch(/business-logic item/);

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "anchorStatus", bbox, "designId" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0]).toMatchObject({ anchorStatus: 'none', bbox: null, designId: null });
  } finally {
    await db.end();
  }
  // A rejected write must not advance the fingerprint, or the agent's next legitimate write
  // fails a staleness check for a change that never happened.
  expect(await currentFingerprint(FIXTURE.writeScreenId)).toBe(newFingerprint);
});

test('update_spec_item cannot publish a business-logic item by writing its status', async () => {
  const before = await currentFingerprint(FIXTURE.writeScreenId);
  const created = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: before,
      itemName: localeText('Machine published rule'),
      itemType: 'Other',
      specScope: 'screen',
    },
  });
  const { nodeId, newFingerprint } = created.structuredContent as { nodeId: string; newFingerprint: string };

  const result = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: {
      nodeId,
      expectedFingerprint: newFingerprint,
      status: 'review',
      spec: { required: false, logic: localeText('machine authored, unreviewed') },
    },
  });

  expect(result.isError).toBe(true);
  expect(errorText(result)).toMatch(/only be published by a person/);

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT status FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0].status).toBe('draft');
  } finally {
    await db.end();
  }
});

// ---- No path to `confirmed` ------------------------------------------------------------------

test('no MCP code path can produce anchorStatus "confirmed" -- anchor_spec_item always yields "suggested"', async () => {
  const { nodeId, fingerprint } = await createThrowawayNode('never-confirmed');
  await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0.2, y: 0.2, w: 0.2, h: 0.2 }, expectedFingerprint: fingerprint },
  });

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "anchorStatus" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0].anchorStatus).toBe('suggested');
    expect(rows.rows[0].anchorStatus).not.toBe('confirmed');
  } finally {
    await db.end();
  }
});

// ---- confirm_anchors ------------------------------------------------------------------------

/** A throwaway node with a suggested anchor on the manual design; returns the fingerprint after. */
async function createSuggestedNode(suffix: string): Promise<{ nodeId: string; fingerprint: string }> {
  const { nodeId, fingerprint } = await createThrowawayNode(suffix);
  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 }, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBeFalsy();
  return { nodeId, fingerprint: (result.structuredContent as { newFingerprint: string }).newFingerprint };
}

test('confirm_anchors confirms with the note and changes the fingerprint', async () => {
  const { nodeId, fingerprint } = await createSuggestedNode('confirm-happy');
  const reviewNote = 'Round 1: two boxes off, fixed. Round 2 clean.';
  const result = await editorClient.callTool({
    name: 'confirm_anchors',
    arguments: { screenDbId: FIXTURE.writeScreenId, nodeIds: [nodeId], reviewNote, expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as { screenDbId: string; confirmedNodeIds: string[]; newFingerprint: string };
  expect(structured.confirmedNodeIds).toEqual([nodeId]);
  expect(structured.newFingerprint).not.toBe(fingerprint);
  expect(structured.newFingerprint).toBe(await currentFingerprint(FIXTURE.writeScreenId));

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "anchorStatus", "anchorConfirmedVia", "anchorReviewNote" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0]).toMatchObject({ anchorStatus: 'confirmed', anchorConfirmedVia: 'agent', anchorReviewNote: reviewNote });
  } finally {
    await db.end();
  }

  const spec = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeScreenId, format: 'json' } });
  const items = (spec.structuredContent as { items: { id: string; anchorConfirmedVia?: string | null; anchorReviewNote?: string | null }[] }).items;
  expect(items.find((i) => i.id === nodeId)).toMatchObject({ anchorConfirmedVia: 'agent', anchorReviewNote: reviewNote });

  // Markdown names the agent as the confirmer, in the full view and in the outline.
  const md = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeScreenId } });
  expect((md.content as { text: string }[])[0].text).toContain('Anchor: confirmed (agent)');
  const outline = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeScreenId, outline: true } });
  expect((outline.content as { text: string }[])[0].text).toContain('anchor confirmed (agent)');
});

test('confirm_anchors refuses the whole batch when one id is foreign', async () => {
  const { nodeId, fingerprint } = await createSuggestedNode('confirm-foreign');
  const result = await editorClient.callTool({
    name: 'confirm_anchors',
    arguments: { screenDbId: FIXTURE.writeScreenId, nodeIds: [nodeId, FIXTURE.writeLockedNodeId], reviewNote: 'checked', expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain(FIXTURE.writeLockedNodeId);
  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "anchorStatus" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0].anchorStatus).toBe('suggested');
  } finally {
    await db.end();
  }
});

test('confirm_anchors refuses without a note', async () => {
  const { nodeId, fingerprint } = await createSuggestedNode('confirm-no-note');
  for (const reviewNote of ['', '   ']) {
    const result = await editorClient.callTool({
      name: 'confirm_anchors',
      arguments: { screenDbId: FIXTURE.writeScreenId, nodeIds: [nodeId], reviewNote, expectedFingerprint: fingerprint },
    });
    expect(result.isError).toBe(true);
  }
});

test('confirm_anchors: reviewer key is forbidden', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await reviewerClient.callTool({
    name: 'confirm_anchors',
    arguments: { screenDbId: FIXTURE.writeScreenId, nodeIds: [FIXTURE.writeNodeIncludedId], reviewNote: 'x', expectedFingerprint: fingerprint },
  });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('forbidden');
});

test('confirm_anchors refuses when the project disallows agent confirmation', async () => {
  const { nodeId, fingerprint } = await createSuggestedNode('confirm-flag-off');
  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Project" SET "allowAgentAnchorConfirm" = false WHERE id = $1`, [FIXTURE.writeProjectId]);
    const result = await editorClient.callTool({
      name: 'confirm_anchors',
      arguments: { screenDbId: FIXTURE.writeScreenId, nodeIds: [nodeId], reviewNote: 'checked', expectedFingerprint: fingerprint },
    });
    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('only lets people confirm');
    const rows = await db.query(`SELECT "anchorStatus" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0].anchorStatus).toBe('suggested');
  } finally {
    await db.query(`UPDATE "Project" SET "allowAgentAnchorConfirm" = true WHERE id = $1`, [FIXTURE.writeProjectId]);
    await db.end();
  }
});

test('anchor_spec_item still lands suggested with no confirmer recorded', async () => {
  const { nodeId } = await createSuggestedNode('still-suggested');
  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "anchorStatus", "anchorConfirmedVia" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0]).toMatchObject({ anchorStatus: 'suggested', anchorConfirmedVia: null });
  } finally {
    await db.end();
  }
});

test('acknowledgement does not change the fingerprint', async () => {
  const { nodeId, fingerprint } = await createSuggestedNode('ack-fingerprint');
  const confirm = await editorClient.callTool({
    name: 'confirm_anchors',
    arguments: { screenDbId: FIXTURE.writeScreenId, nodeIds: [nodeId], reviewNote: 'checked', expectedFingerprint: fingerprint },
  });
  expect(confirm.isError).toBeFalsy();
  const before = await currentFingerprint(FIXTURE.writeScreenId);
  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Node" SET "anchorConfirmedVia" = 'human' WHERE id = $1`, [nodeId]);
  } finally {
    await db.end();
  }
  expect(await currentFingerprint(FIXTURE.writeScreenId)).toBe(before);
});
