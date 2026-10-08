// Integration tests for list_design_candidates, for anchor_spec_item's `figmaNodeId` param,
// and for the link-safety guard that stops a machine from dropping a Figma link by accident
// (2026-08-30-mcp-authoring-gaps, phase 2).
//
// The behaviour under test used to be the opposite: `anchor_spec_item` had no way to name a
// Figma layer, so EVERY anchor an agent placed was hand-drawn, and re-anchoring an item that a
// human had bound to a layer silently erased that binding -- after which resync stopped
// refreshing the item's position (reconcile.ts branches on `figmaNodeId === null`) and drift
// check filed it under manualNeedsReview.
//
// File name sorts between mcp-endpoint.test.ts and the write-*.test.ts files; it uses the
// mutable write-fixture screen and creates its own throwaway nodes, like the other write files.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, localeText, type FixtureHandoff } from './fixtures';

let handoff: FixtureHandoff;
let editorClient: Client;

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  editorClient = new Client({ name: 'read-design-candidates-test-editor', version: '1.0.0' });
  await editorClient.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), {
      requestInit: { headers: { Authorization: `Bearer ${handoff.editorKeyPlaintext}` } },
    }),
  );
});

test.afterAll(async () => {
  await editorClient.close();
});

function errorText(result: Awaited<ReturnType<Client['callTool']>>): string {
  return (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
}

async function currentFingerprint(screenDbId: string): Promise<string> {
  const result = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId, format: 'json' } });
  return (result.structuredContent as { contentFingerprint: string }).contentFingerprint;
}

async function createThrowawayNode(nameSuffix: string): Promise<string> {
  const result = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: {
      screenDbId: FIXTURE.writeScreenId,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
      itemName: localeText(`Candidate Fixture ${nameSuffix}`),
      itemType: 'Text',
    },
  });
  return (result.structuredContent as { nodeId: string }).nodeId;
}

interface CandidatePool {
  designDbId: string;
  poolVersion: string;
  totalCount: number;
  truncated: boolean;
  candidates: {
    figmaNodeId: string;
    figmaName: string;
    itemType: string;
    textContent?: string;
    bbox: { x: number; y: number; w: number; h: number };
    badge: number;
    figmaComponentId?: string;
    anchoredByNodeId?: string;
  }[];
}

async function listCandidates(designDbId = FIXTURE.writeDesignSnapshotId, limit?: number): Promise<CandidatePool> {
  const result = await editorClient.callTool({
    name: 'list_design_candidates',
    arguments: { designDbId, ...(limit ? { limit } : {}) },
  });
  return result.structuredContent as CandidatePool;
}

/** Reads the anchor-provenance columns straight from the DB -- the point of most of this file
 * is what happens to figmaName/textContent/figmaComponentId, none of which any tool returns. */
async function anchorColumns(nodeId: string) {
  const db = await createTestDbClient();
  try {
    const { rows } = await db.query(
      `SELECT "figmaNodeId", "figmaName", "textContent", "figmaComponentId", "anchorStatus", "designId", bbox, "zOrder" FROM "Node" WHERE id = $1`,
      [nodeId],
    );
    return rows[0] as {
      figmaNodeId: string | null;
      figmaName: string | null;
      textContent: string | null;
      figmaComponentId: string | null;
      anchorStatus: string;
      designId: string | null;
      bbox: { x: number; y: number; w: number; h: number } | null;
      zOrder: number;
    };
  } finally {
    await db.end();
  }
}

// ---- tools/list ---------------------------------------------------------------------------

test('tools/list exposes list_design_candidates and anchor_spec_item accepts figmaNodeId', async () => {
  const { tools } = await editorClient.listTools();
  const byName = new Map(tools.map((t) => [t.name, t]));

  const candidates = byName.get('list_design_candidates');
  expect(candidates).toBeTruthy();
  expect(candidates!.inputSchema).toBeTruthy();
  expect(candidates!.outputSchema).toBeTruthy();

  const anchor = byName.get('anchor_spec_item')!;
  expect(Object.keys((anchor.inputSchema as { properties: Record<string, unknown> }).properties)).toContain('figmaNodeId');
  // The description has to point at the pool, or an agent keeps measuring pixels off an image.
  expect(anchor.description).toContain('list_design_candidates');
});

// ---- list_design_candidates ---------------------------------------------------------------

test('returns the pool in reading order, omitting collapsed repeats, with the poolVersion anchoring needs', async () => {
  const pool = await listCandidates();

  expect(pool.designDbId).toBe(FIXTURE.writeDesignSnapshotId);
  expect(pool.candidates.map((c) => c.figmaNodeId)).toEqual([
    FIXTURE.candidateFieldFigmaNodeId,
    FIXTURE.candidateButtonFigmaNodeId,
  ]);
  // The collapsed row 2..N is curation noise -- listing it would invite an agent to anchor a
  // spec item onto a repeat instead of the representative.
  expect(pool.candidates.map((c) => c.figmaNodeId)).not.toContain(FIXTURE.candidateCollapsedFigmaNodeId);
  expect(pool.totalCount).toBe(2);
  expect(pool.truncated).toBe(false);

  const field = pool.candidates[0];
  expect(field).toMatchObject({ figmaName: 'Email Field', itemType: 'Textbox', textContent: 'Email', badge: 1 });
  // Already fractions of the frame -- the exact unit anchor_spec_item takes, so no measuring.
  expect(field.bbox).toStrictEqual({ x: 0.1, y: 0.1, w: 0.8, h: 0.05 });
  expect(field).not.toHaveProperty('figmaComponentId');
  expect(pool.candidates[1].figmaComponentId).toBe('mcp-fixture-component');

  // poolVersion is returned so an agent can go straight from this call to anchor_spec_item.
  const spec = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeScreenId, format: 'json' } });
  const design = (spec.structuredContent as { designs: { id: string; poolVersion?: string }[] }).designs.find(
    (d) => d.id === FIXTURE.writeDesignSnapshotId,
  )!;
  expect(pool.poolVersion).toBe(design.poolVersion);
});

test('truncation is reported, never silent', async () => {
  const pool = await listCandidates(FIXTURE.writeDesignSnapshotId, 1);
  expect(pool.candidates).toHaveLength(1);
  expect(pool.totalCount).toBe(2);
  expect(pool.truncated).toBe(true);
});

test('a manually uploaded design says it has no pool instead of returning an empty one', async () => {
  const result = await editorClient.callTool({ name: 'list_design_candidates', arguments: { designDbId: FIXTURE.writeDesignManualId } });
  expect(result.isError).toBe(true);
  // An empty array would read as "Figma has no layers here", which is a different fact.
  expect(errorText(result)).toContain('no Figma candidate pool');
  expect(errorText(result)).toContain('hand-drawn');
});

test('unknown design id is a business error', async () => {
  const result = await editorClient.callTool({ name: 'list_design_candidates', arguments: { designDbId: 'no-such-design' } });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('unknown design id');
});

// ---- anchor_spec_item with figmaNodeId ----------------------------------------------------

test('anchoring with figmaNodeId binds the layer and copies its provenance, still landing suggested', async () => {
  const pool = await listCandidates();
  const candidate = pool.candidates[0];
  const nodeId = await createThrowawayNode('bound');

  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: candidate.bbox,
      figmaNodeId: candidate.figmaNodeId,
      poolVersion: pool.poolVersion,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });
  expect(result.isError).toBeFalsy();

  const row = await anchorColumns(nodeId);
  expect(row.figmaNodeId).toBe(candidate.figmaNodeId);
  expect(row.figmaName).toBe('Email Field');
  expect(row.textContent).toBe('Email');
  expect(row.bbox).toStrictEqual(candidate.bbox);
  // Naming a Figma layer is not confirmation -- no MCP path may produce a 'confirmed' anchor.
  expect(row.anchorStatus).toBe('suggested');

  // ...and the read side now reports the link, which is what makes the guard below usable.
  const spec = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeScreenId, format: 'json' } });
  const item = (spec.structuredContent as { items: { id: string; figmaNodeId?: string }[] }).items.find((i) => i.id === nodeId)!;
  expect(item.figmaNodeId).toBe(candidate.figmaNodeId);
});

test('a candidate already anchored to another item is reported as taken, and anchoring it again is rejected', async () => {
  const pool = await listCandidates();
  const button = pool.candidates.find((c) => c.figmaNodeId === FIXTURE.candidateButtonFigmaNodeId)!;
  const firstNodeId = await createThrowawayNode('occupier');

  await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId: firstNodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: button.bbox,
      figmaNodeId: button.figmaNodeId,
      poolVersion: pool.poolVersion,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });

  const afterPool = await listCandidates();
  expect(afterPool.candidates.find((c) => c.figmaNodeId === button.figmaNodeId)!.anchoredByNodeId).toBe(firstNodeId);

  const secondNodeId = await createThrowawayNode('rejected');
  const clash = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId: secondNodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: button.bbox,
      figmaNodeId: button.figmaNodeId,
      poolVersion: afterPool.poolVersion,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });
  expect(clash.isError).toBe(true);
  expect(errorText(clash)).toBe('This Figma candidate is already anchored to another spec item.');
  // A curated business message, never a raw Prisma constraint name.
  expect(errorText(clash)).not.toContain('P2002');
});

test('a figmaNodeId that is not in the pool still anchors the bbox, with no invented provenance', async () => {
  const pool = await listCandidates();
  const nodeId = await createThrowawayNode('ghost-layer');

  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 },
      figmaNodeId: '9:999',
      poolVersion: pool.poolVersion,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });
  expect(result.isError).toBeFalsy();

  const row = await anchorColumns(nodeId);
  expect(row.figmaNodeId).toBe('9:999');
  expect(row.figmaName).toBeNull();
  expect(row.textContent).toBeNull();
  expect(row.figmaComponentId).toBeNull();
});

// ---- Hand-drawn anchoring: unchanged ------------------------------------------------------

test('anchoring without figmaNodeId on an unlinked item behaves exactly as before', async () => {
  const nodeId = await createThrowawayNode('hand-drawn');
  const result = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId,
      designDbId: FIXTURE.writeDesignManualId,
      bbox: { x: 0.4, y: 0.4, w: 0.2, h: 0.1 },
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });
  expect(result.isError).toBeFalsy();

  const row = await anchorColumns(nodeId);
  expect(row.figmaNodeId).toBeNull();
  expect(row.designId).toBe(FIXTURE.writeDesignManualId);
  expect(row.anchorStatus).toBe('suggested');

  // The markdown read surface names it as hand-drawn rather than staying silent about it.
  const markdown = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeScreenId } });
  expect((markdown.content?.[0] as { text: string }).text).toContain('- Figma node: none (hand-drawn anchor');
});

// ---- The link-safety guard ----------------------------------------------------------------

test('re-anchoring a Figma-linked item without figmaNodeId is rejected and changes nothing', async () => {
  const pool = await listCandidates();
  const field = pool.candidates.find((c) => c.figmaNodeId === FIXTURE.candidateFieldFigmaNodeId)!;

  // Bind it first (the field candidate may already be taken by an earlier test in this file,
  // so use a layer id of our own -- the guard cares about the link existing, not its origin).
  const nodeId = await createThrowawayNode('guarded');
  await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: field.bbox,
      figmaNodeId: '7:700',
      poolVersion: pool.poolVersion,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });
  const before = await anchorColumns(nodeId);
  expect(before.figmaNodeId).toBe('7:700');

  const dropped = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: { x: 0.11, y: 0.11, w: 0.8, h: 0.05 },
      poolVersion: pool.poolVersion,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });
  expect(dropped.isError).toBe(true);
  expect(errorText(dropped)).toContain('7:700');
  expect(errorText(dropped)).toContain('unanchor_spec_item');

  // Rejected means rejected: not one column moved, including the bbox nudge that was asked for.
  expect(await anchorColumns(nodeId)).toStrictEqual(before);
});

test('dropping a Figma link stays possible -- it just has to be said out loud', async () => {
  const pool = await listCandidates();
  const nodeId = await createThrowawayNode('deliberate-drop');
  await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 },
      figmaNodeId: '7:701',
      poolVersion: pool.poolVersion,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });

  // Route 1: unanchor first, then draw by hand.
  const unanchored = await editorClient.callTool({
    name: 'unanchor_spec_item',
    arguments: { nodeId, expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId) },
  });
  expect(unanchored.isError).toBeFalsy();
  expect((await anchorColumns(nodeId)).figmaNodeId).toBeNull();

  const redrawn = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: { x: 0.6, y: 0.6, w: 0.1, h: 0.1 },
      poolVersion: pool.poolVersion,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });
  expect(redrawn.isError).toBeFalsy();
  expect((await anchorColumns(nodeId)).figmaNodeId).toBeNull();

  // Route 2: move the link to a different layer in one call.
  await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: { x: 0.7, y: 0.7, w: 0.1, h: 0.1 },
      figmaNodeId: '7:702',
      poolVersion: pool.poolVersion,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });
  const moved = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: {
      nodeId,
      designDbId: FIXTURE.writeDesignSnapshotId,
      bbox: { x: 0.8, y: 0.8, w: 0.1, h: 0.1 },
      figmaNodeId: '7:703',
      poolVersion: pool.poolVersion,
      expectedFingerprint: await currentFingerprint(FIXTURE.writeScreenId),
    },
  });
  expect(moved.isError).toBeFalsy();
  expect((await anchorColumns(nodeId)).figmaNodeId).toBe('7:703');
});

// ---- Read-only posture --------------------------------------------------------------------

test('list_design_candidates writes nothing', async () => {
  const db = await createTestDbClient();
  try {
    const snapshot = async () =>
      JSON.parse(
        JSON.stringify(
          (await db.query(`SELECT * FROM "FigmaCandidate" WHERE "snapshotId" = $1 ORDER BY id ASC`, [FIXTURE.writeFigmaSnapshotId])).rows,
        ),
      );

    const before = await snapshot();
    await listCandidates();
    await listCandidates(FIXTURE.writeDesignSnapshotId, 1);
    expect(await snapshot()).toEqual(before);
  } finally {
    await db.end();
  }
});
