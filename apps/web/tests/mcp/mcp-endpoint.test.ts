// Integration tests for the MCP endpoint (2026-08-27-spec-mcp-agent-access, phase 3), run via
// `pnpm test:mcp` (needs Docker Postgres up -- see fixtures.ts for the dedicated
// `canonspec_test` database this suite migrates/seeds/truncates). Serial execution
// (playwright.mcp.config.ts: fullyParallel: false, workers: 1) -- tests share one seeded
// fixture graph and run in file order, which the read-only sweep at the end depends on.
//
// The MCP client SDK drives every happy-path call (initialize handshake, protocol headers,
// tools/list, tools/call) -- raw POSTs are not conformant against a real 2026-07-28 server and
// must never stand in for what a real client does. Raw `fetch` is reserved for the negative
// cases a conformant client will not emit: missing/malformed auth, and an Origin/Host mismatch.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import sharp from 'sharp';
import {
  FIXTURE,
  FIXTURE_HANDOFF_PATH,
  FIXTURE_UPLOADS_DIR,
  ITEM_LABELS,
  MCP_ENDPOINT_URL,
  createTestDbClient,
  localeText,
  snapshotFixtureRows,
  type FixtureHandoff,
} from './fixtures';

let handoff: FixtureHandoff;
let client: Client;
let stableSnapshotAfterShuffle: unknown;

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;

  client = new Client({ name: 'mcp-endpoint-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), {
    requestInit: { headers: { Authorization: `Bearer ${handoff.allowedKeyPlaintext}` } },
  });
  await client.connect(transport);
});

test.afterAll(async () => {
  await client.close();
});

test('initialize names the server canonspec', async () => {
  expect(client.getServerVersion()?.name).toBe('canonspec');
});

// ---- Negative paths: auth (raw fetch -- no conformant client emits these) -----------------

async function rawPost(headers: Record<string, string>): Promise<Response> {
  return fetch(MCP_ENDPOINT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
}

async function bodyAndShape(response: Response): Promise<{ status: number; wwwAuthenticate: string | null; body: unknown }> {
  return { status: response.status, wwwAuthenticate: response.headers.get('www-authenticate'), body: await response.json() };
}

test('no Authorization header -> 401', async () => {
  const res = await rawPost({});
  expect(res.status).toBe(401);
});

test('all four 401 paths return the identical response shape (no oracle)', async () => {
  const [noAuth, badKey, revokedKey, deniedUserKey] = await Promise.all([
    rawPost({}).then(bodyAndShape),
    rawPost({ Authorization: 'Bearer this-key-does-not-exist' }).then(bodyAndShape),
    rawPost({ Authorization: `Bearer ${handoff.revokedKeyPlaintext}` }).then(bodyAndShape),
    rawPost({ Authorization: `Bearer ${handoff.deniedKeyPlaintext}` }).then(bodyAndShape),
  ]);

  for (const result of [noAuth, badKey, revokedKey, deniedUserKey]) {
    expect(result.status).toBe(401);
    expect(result.wwwAuthenticate).toBe('Bearer');
  }
  // Deep-equal across all four: a client must never be able to tell "key unknown" apart from
  // "key revoked" apart from "user deactivated" from the response alone.
  expect(badKey.body).toEqual(noAuth.body);
  expect(revokedKey.body).toEqual(noAuth.body);
  expect(deniedUserKey.body).toEqual(noAuth.body);
});

test('a malformed Authorization header is rejected the same way', async () => {
  const res = await rawPost({ Authorization: 'Basic dXNlcjpwYXNz' });
  expect(res.status).toBe(401);
});

test('Origin/Host mismatch is rejected before auth runs (valid key, bad Origin)', async () => {
  const res = await rawPost({
    Authorization: `Bearer ${handoff.allowedKeyPlaintext}`,
    Origin: 'http://evil.example.com',
  });
  // A valid key alone would succeed -- getting rejected here proves the Origin check runs
  // first and short-circuits before requireApiKey ever executes.
  expect(res.status).toBe(403);
  const body = await res.json();
  expect(body.error?.message ?? '').not.toContain('Unauthorized');
});

// ---- Happy paths (MCP client) --------------------------------------------------------------

test('tools/list returns the 4 read tools (plus write tools registered elsewhere) with schemas', async () => {
  const { tools } = await client.listTools();
  // Not an exact-equals: write-content-tools.test.ts (2026-08-27-mcp-write-tools, phase 3)
  // registers additional tools on the same server. This suite only owns the read-tool
  // contract -- it asserts those 4 are present and schema'd, not that they're the only ones.
  const names = tools.map((tool) => tool.name);
  expect(names).toEqual(
    expect.arrayContaining(['get_design_image', 'get_design_image_annotated', 'get_screen_spec', 'list_projects', 'list_screens']),
  );

  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  expect(byName.get('get_design_image_annotated')?.inputSchema).toBeTruthy();
  expect(byName.get('list_screens')?.inputSchema).toBeTruthy();
  expect(byName.get('get_screen_spec')?.inputSchema).toBeTruthy();
  expect(byName.get('get_screen_spec')?.outputSchema).toBeTruthy();
  expect(byName.get('list_screens')?.outputSchema).toBeTruthy();
  expect(byName.get('list_projects')?.outputSchema).toBeTruthy();
  expect(byName.get('get_design_image')?.inputSchema).toBeTruthy();
});

test('create_spec_item advertises the itemType enum', async () => {
  const { tools } = await client.listTools();
  const create = tools.find((tool) => tool.name === 'create_spec_item');
  const itemType = (create?.inputSchema.properties as Record<string, { enum?: string[] }>).itemType;
  expect(itemType.enum).toContain('Textbox');
});

test('tools/list: image-tool and anchor_spec_item descriptions carry the conditional divisor rule, never an unconditional prohibition', async () => {
  const { tools } = await client.listTools();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  const imageDesc = byName.get('get_design_image')?.description ?? '';
  const annotatedDesc = byName.get('get_design_image_annotated')?.description ?? '';
  const screenSpecDesc = byName.get('get_screen_spec')?.description ?? '';
  const anchorBboxDesc =
    (byName.get('anchor_spec_item')?.inputSchema as { properties?: { bbox?: { description?: string } } })?.properties?.bbox
      ?.description ?? '';

  expect(anchorBboxDesc).not.toBe('');
  // 2026-08-28-mcp-image-dimensions: the plan's Critical finding was that these strings said
  // "never measure pixels" unconditionally, contradicting anchor_spec_item's only real use
  // case (a new anchor, which has no stored bbox to reuse). No surviving instance should say so.
  for (const desc of [imageDesc, annotatedDesc, anchorBboxDesc]) {
    expect(desc.toLowerCase()).not.toContain('never measure pixels');
  }
  // Each description states the conditional rule: reuse a stored bbox, or divide by the
  // dimensions of the image actually measured on.
  expect(annotatedDesc).toContain('dimensions');
  expect(anchorBboxDesc).toContain('reported dimensions');
  expect(anchorBboxDesc).not.toContain('compute fractions, never pixels');
  // get_screen_spec is read BEFORE any image request -- its description must name the
  // returned-image divisor for the pixel->fraction direction, not just multiply-by-original.
  expect(screenSpecDesc).toContain('designs[].width/height');
  expect(screenSpecDesc.toLowerCase()).toContain('own reported dimensions');
});

// 2026-09-28-spec-markdown-editor: logic is Markdown and is inserted verbatim under an item's
// `### #N` heading. An agent must be told that a heading inside logic is still that item.
test('tools/list: get_screen_spec says logic is Markdown whose headings stay inside the item', async () => {
  const { tools } = await client.listTools();
  const desc = tools.find((tool) => tool.name === 'get_screen_spec')?.description ?? '';
  expect(desc).toContain('`logic` is Markdown');
  expect(desc).toContain('belongs to that item');
});

// ---- Role-gate fixture keys (write-tools plan, phase 1) ------------------------------------
// Foundation-only regression net: these keys exist for phase 3+'s write-tool role-gate tests,
// but the route restructure that threads the actor through per-request (route.ts) must not
// regress plain authentication for either role on the existing read tools.

test('editor-role and reviewer-role fixture keys both authenticate and can call read tools', async () => {
  for (const keyPlaintext of [handoff.editorKeyPlaintext, handoff.reviewerKeyPlaintext]) {
    const roleClient = new Client({ name: 'mcp-endpoint-test-role', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), {
      requestInit: { headers: { Authorization: `Bearer ${keyPlaintext}` } },
    });
    await roleClient.connect(transport);
    try {
      const result = await roleClient.callTool({ name: 'list_projects', arguments: {} });
      expect(result.isError).toBeFalsy();
    } finally {
      await roleClient.close();
    }
  }
});

test('list_projects lists the fixture project', async () => {
  const result = await client.callTool({ name: 'list_projects', arguments: {} });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as { projects: { id: string; name: string; screenCount: number }[] };
  const project = structured.projects.find((p) => p.id === FIXTURE.projectId);
  expect(project).toMatchObject({ id: FIXTURE.projectId, name: 'MCP Fixture Project', screenCount: 1 });
});

test('list_screens lists the fixture screen with completeness counts', async () => {
  const result = await client.callTool({ name: 'list_screens', arguments: { projectId: FIXTURE.projectId } });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as { screens: { id: string; screenCode: string }[] };
  const screen = structured.screens.find((s) => s.id === FIXTURE.screenId);
  expect(screen).toMatchObject({ id: FIXTURE.screenId, screenCode: FIXTURE.screenCode, name: 'MCP Fixture Screen', status: 'draft' });
});

test('list_screens with an unknown project id -> isError with a clean message', async () => {
  const result = await client.callTool({ name: 'list_screens', arguments: { projectId: 'does-not-exist' } });
  expect(result.isError).toBe(true);
  const text = (result.content[0] as { type: 'text'; text: string }).text;
  expect(text).toBe('unknown project id');
  expect(text.toLowerCase()).not.toContain('prisma');
});

test('get_screen_spec markdown includes unanchored + suggested items, excludes include=false, carries a fingerprint', async () => {
  const result = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId } });
  expect(result.isError).toBeFalsy();
  const text = (result.content[0] as { type: 'text'; text: string }).text;

  expect(text).toContain(ITEM_LABELS.unanchored);
  expect(text).toContain(ITEM_LABELS.suggested);
  expect(text).toContain(ITEM_LABELS.confirmed);
  expect(text).not.toContain(ITEM_LABELS.excluded);

  const structured = result.structuredContent as { contentFingerprint: string };
  expect(structured.contentFingerprint).toMatch(/^[0-9a-f]{16}$/);
  expect(text).toContain(structured.contentFingerprint);
});

test('two consecutive get_screen_spec calls differ only in the generatedAt line', async () => {
  const first = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId } });
  await new Promise((resolve) => setTimeout(resolve, 20)); // ensure the ISO timestamp actually ticks over
  const second = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId } });

  const textOf = (result: typeof first) => (result.content[0] as { type: 'text'; text: string }).text;
  const stripGeneratedAt = (text: string) => text.split('\n').filter((line) => !line.startsWith('- Generated at:')).join('\n');

  expect(textOf(first)).not.toBe(textOf(second)); // the generatedAt line itself must differ
  expect(stripGeneratedAt(textOf(first))).toBe(stripGeneratedAt(textOf(second)));

  const fp1 = (first.structuredContent as { contentFingerprint: string }).contentFingerprint;
  const fp2 = (second.structuredContent as { contentFingerprint: string }).contentFingerprint;
  expect(fp1).toBe(fp2);
});

test('format=json returns structuredContent matching the outputSchema, plus a text fallback', async () => {
  const result = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  expect(result.isError).toBeFalsy();
  const text = (result.content[0] as { type: 'text'; text: string }).text;
  const parsedFromText = JSON.parse(text);
  expect(parsedFromText).toEqual(result.structuredContent);

  const structured = result.structuredContent as {
    project: { id: string };
    screen: { id: string; screenCode: string };
    items: unknown[];
    counts: { total: number };
  };
  expect(structured.project.id).toBe(FIXTURE.projectId);
  expect(structured.screen.id).toBe(FIXTURE.screenId);
  expect(structured.screen.screenCode).toBe(FIXTURE.screenCode);
  expect(Array.isArray(structured.items)).toBe(true);
  expect(structured.counts.total).toBe(structured.items.length);
});

test('get_screen_spec with an unknown screen id -> isError with a clean message', async () => {
  const result = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: 'does-not-exist' } });
  expect(result.isError).toBe(true);
  const text = (result.content[0] as { type: 'text'; text: string }).text;
  expect(text).toBe('unknown screen id');
});

// Content part 1 (0-indexed) of get_design_image's response is the dimension text
// (2026-08-28-mcp-image-dimensions) -- parses the two `WxH` pairs out of it and asserts them
// against the decoded PNG bytes, never a hard-coded pair, since that's what actually proves the
// claim rather than just making it plausible.
function parseDimensionText(text: string): { returned: { w: number; h: number }; source: { w: number; h: number } } {
  const match = text.match(/Returned image is (\d+)x(\d+) px; the source is (\d+)x(\d+)/);
  if (!match) throw new Error(`dimension text did not match the expected shape: ${text}`);
  const [, rw, rh, sw, sh] = match;
  return { returned: { w: Number(rw), h: Number(rh) }, source: { w: Number(sw), h: Number(sh) } };
}

async function assertDimensionTextMatchesBytes(image: { data: string }, dimensionText: string, designDbId: string) {
  const { returned, source } = parseDimensionText(dimensionText);
  const returnedMetadata = await sharp(Buffer.from(image.data, 'base64')).metadata();
  expect(returned).toEqual({ w: returnedMetadata.width, h: returnedMetadata.height });
  // The actual fixture PNG on disk -- the same bytes lookupDesignImage reads -- not a
  // recreated approximation, so this proves the reported source size against the real source.
  const sourceBuffer = await readFile(path.join(FIXTURE_UPLOADS_DIR, `${designDbId}.png`));
  const sourceMetadata = await sharp(sourceBuffer).metadata();
  expect(source).toEqual({ w: sourceMetadata.width, h: sourceMetadata.height });
}

test('get_design_image accepts a UUID-shaped id, downscales the oversized fixture under both caps', async () => {
  const result = await client.callTool({ name: 'get_design_image', arguments: { designDbId: FIXTURE.designBId } });
  expect(result.isError).toBeFalsy(); // proves the zod schema is not `.cuid()`/`.uuid()`-restricted
  const image = result.content[0] as { type: 'image'; data: string; mimeType: string };
  expect(image.type).toBe('image');
  expect(image.mimeType).toBe('image/png');

  expect(Buffer.byteLength(image.data, 'utf8')).toBeLessThanOrEqual(1.5 * 1024 * 1024);

  const buffer = Buffer.from(image.data, 'base64');
  const metadata = await sharp(buffer).metadata();
  expect(Math.max(metadata.width ?? 0, metadata.height ?? 0)).toBeLessThanOrEqual(1568);
});

test('get_design_image returns a second content part reporting exact dimensions, matching the decoded bytes', async () => {
  const [passThrough, downscaled] = await Promise.all([
    client.callTool({ name: 'get_design_image', arguments: { designDbId: FIXTURE.designAId } }),
    client.callTool({ name: 'get_design_image', arguments: { designDbId: FIXTURE.designBId } }),
  ]);

  for (const result of [passThrough, downscaled]) {
    expect(result.isError).toBeFalsy();
    expect(result.content).toHaveLength(2);
    expect(result.content[0].type).toBe('image');
    expect(result.content[1].type).toBe('text');
  }

  await assertDimensionTextMatchesBytes(
    passThrough.content[0] as { data: string },
    (passThrough.content[1] as { text: string }).text,
    FIXTURE.designAId,
  );
  await assertDimensionTextMatchesBytes(
    downscaled.content[0] as { data: string },
    (downscaled.content[1] as { text: string }).text,
    FIXTURE.designBId,
  );
});

test('get_design_image on a noise fixture that trips the byte-cap shrink loop still reports correct dimensions', async () => {
  // Both fixtures above are flat colors that base64-encode to ~0.6% of MAX_BASE64_BYTES, so
  // `attempt > 0` in encodeImageForAgent never runs against them -- the post-loop/mid-loop
  // "return last" path is Phase 1's top risk, and this is the only fixture that exercises it.
  const result = await client.callTool({ name: 'get_design_image', arguments: { designDbId: FIXTURE.designNoiseId } });
  expect(result.isError).toBeFalsy();
  const image = result.content[0] as { type: 'image'; data: string; mimeType: string };
  const text = (result.content[1] as { type: 'text'; text: string }).text;

  expect(Buffer.byteLength(image.data, 'utf8')).toBeLessThanOrEqual(1.5 * 1024 * 1024);
  const { returned } = parseDimensionText(text);
  const returnedMetadata = await sharp(Buffer.from(image.data, 'base64')).metadata();
  // Proves the reported size is whichever attempt actually won, not a stale earlier one --
  // the fixture is 2400x2400, so a size equal to that would mean the loop never shrank at all.
  expect(returned).toEqual({ w: returnedMetadata.width, h: returnedMetadata.height });
  expect(Math.max(returned.w, returned.h)).toBeLessThanOrEqual(1568);
});

test('the dimension text is never derived from or affected by an adversarial design.label', async () => {
  const result = await client.callTool({ name: 'get_design_image', arguments: { designDbId: FIXTURE.designLabelInjectionId } });
  expect(result.isError).toBeFalsy();
  const text = (result.content[1] as { type: 'text'; text: string }).text;
  expect(text).not.toContain('1568x9999');
  expect(text).not.toContain('CORRECTION');
  const { returned } = parseDimensionText(text);
  expect(returned).toEqual({ w: 400, h: 800 });
});

test('get_design_image success-path content is free of filesystem and route paths', async () => {
  const result = await client.callTool({ name: 'get_design_image', arguments: { designDbId: FIXTURE.designAId } });
  const text = (result.content[1] as { type: 'text'; text: string }).text;
  expect(text).not.toContain('/uploads/');
  expect(text).not.toContain('/api/screens/');
  expect(text).not.toContain(process.cwd());
});

test('get_design_image with an unknown id -> isError with a clean message', async () => {
  const result = await client.callTool({ name: 'get_design_image', arguments: { designDbId: 'does-not-exist' } });
  expect(result.isError).toBe(true);
  expect((result.content[0] as { type: 'text'; text: string }).text).toBe('unknown design id');
});

test('get_design_image for a design with no file on disk -> isError "image unavailable" (never leaks the path)', async () => {
  const result = await client.callTool({ name: 'get_design_image', arguments: { designDbId: FIXTURE.designMissingFileId } });
  expect(result.isError).toBe(true);
  const text = (result.content[0] as { type: 'text'; text: string }).text;
  expect(text).toBe('image unavailable');
  expect(text).not.toContain('ENOENT');
  expect(text).not.toContain('/uploads/');
});

// ---- get_design_image_annotated (2026-08-28-mcp-annotated-design-image) ---------------------
// The fixture graph already covers every case: designA carries 2 anchored items (both
// badgeNumber 2 -- the duplicate-badge case) alongside 1 unanchored and 1 include=false item;
// designB is the >1568px image with ZERO anchored items; designMissingFile has no PNG.

async function callAnnotated(designDbId: string) {
  const result = await client.callTool({ name: 'get_design_image_annotated', arguments: { designDbId } });
  return {
    result,
    image: result.content[0] as { type: 'image'; data: string; mimeType: string },
    // Dimension text is its own content part (2026-08-28-mcp-image-dimensions), ahead of and
    // separate from the label-bearing summary -- never concatenated with it.
    dimensionText: (result.content[1] as { type: 'text'; text: string })?.text ?? '',
    summary: (result.content[2] as { type: 'text'; text: string })?.text ?? '',
  };
}

async function rawImageData(designDbId: string) {
  const result = await client.callTool({ name: 'get_design_image', arguments: { designDbId } });
  return (result.content[0] as { type: 'image'; data: string }).data;
}

test('get_design_image_annotated returns an image plus a summary, under the same caps', async () => {
  const { result, image, summary } = await callAnnotated(FIXTURE.designAId);
  expect(result.isError).toBeFalsy();
  expect(image.type).toBe('image');
  expect(image.mimeType).toBe('image/png');
  expect(Buffer.byteLength(image.data, 'utf8')).toBeLessThanOrEqual(1.5 * 1024 * 1024);

  const metadata = await sharp(Buffer.from(image.data, 'base64')).metadata();
  expect(Math.max(metadata.width ?? 0, metadata.height ?? 0)).toBeLessThanOrEqual(1568);
  expect(summary).toContain(FIXTURE.designAId);
});

test('get_design_image_annotated actually draws something -- bytes differ from the unannotated tool', async () => {
  // The one assertion that catches a silently no-op composite: an overlay that never lands
  // still returns a perfectly valid, perfectly clean image.
  const { image } = await callAnnotated(FIXTURE.designAId);
  expect(image.data).not.toBe(await rawImageData(FIXTURE.designAId));
});

test('get_design_image_annotated counts drawn and omitted items against get_screen_spec', async () => {
  const spec = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  const structured = spec.structuredContent as { items: { designId?: string; bbox?: unknown }[] };
  // Derived from the spec response rather than hard-coded, so the assertion tracks the fixture
  // instead of silently passing when the fixture graph changes underneath it.
  const drawable = structured.items.filter((item) => item.designId === FIXTURE.designAId && item.bbox).length;
  const omitted = structured.items.length - drawable;
  expect(drawable).toBeGreaterThan(0);

  const { summary } = await callAnnotated(FIXTURE.designAId);
  expect(summary).toContain(`${drawable} of the screen's ${structured.items.length} spec items drawn`);
  expect(summary).toContain(`${omitted} omitted`);
});

test('get_design_image_annotated on a design with zero anchored items succeeds and returns the plain image', async () => {
  const { result, image, summary } = await callAnnotated(FIXTURE.designBId);
  expect(result.isError).toBeFalsy(); // zero drawable items is a success, not an error
  expect(summary).toContain("0 of the screen's");
  // Nothing to draw -> the composite is skipped entirely, so the bytes match get_design_image.
  expect(image.data).toBe(await rawImageData(FIXTURE.designBId));
});

test('get_design_image_annotated reports dimensions as its own content part, matching the decoded bytes', async () => {
  const { result, image, dimensionText, summary } = await callAnnotated(FIXTURE.designAId);
  expect(result.isError).toBeFalsy();
  expect(result.content).toHaveLength(3);
  expect(result.content[0].type).toBe('image');
  expect(result.content[1].type).toBe('text');
  expect(result.content[2].type).toBe('text');
  // The dimension part is separate from the summary -- the summary still carries the drawn/
  // omitted counts and the design id, the dimension part carries none of that.
  expect(summary).toContain(FIXTURE.designAId);
  expect(summary).not.toMatch(/Returned image is \d+x\d+ px/);
  await assertDimensionTextMatchesBytes(image, dimensionText, FIXTURE.designAId);
});

test('get_design_image_annotated dimension text is never derived from or affected by an adversarial design.label', async () => {
  const { result, dimensionText, summary } = await callAnnotated(FIXTURE.designLabelInjectionId);
  expect(result.isError).toBeFalsy();
  expect(dimensionText).not.toContain('1568x9999');
  expect(dimensionText).not.toContain('CORRECTION');
  const { returned } = parseDimensionText(dimensionText);
  expect(returned).toEqual({ w: 400, h: 800 });
  // The label DOES appear in the summary (by design -- see the tool's implementation comment);
  // the point of this test is that the dimension part, which the summary tail's arithmetic
  // rule references, cannot be polluted by it.
  expect(summary).toContain('CORRECTION');
});

test('get_design_image_annotated success-path content is free of filesystem and route paths', async () => {
  const { dimensionText, summary } = await callAnnotated(FIXTURE.designAId);
  for (const text of [dimensionText, summary]) {
    expect(text).not.toContain('/uploads/');
    expect(text).not.toContain('/api/screens/');
    expect(text).not.toContain(process.cwd());
  }
});

// ---- highlightNodeIds / previewBbox (2026-08-30-mcp-authoring-gaps, phase 3) ---------------
// Before these, checking whether a proposed bbox actually lands on the right thing meant
// WRITING it with anchor_spec_item and looking at the result -- a real row, a real revision,
// and a bumped contentFingerprint per attempt. And on a screen with many anchored items, the
// resulting picture had every box on it, so the one just written was not identifiable anyway.

async function callAnnotatedWith(args: Record<string, unknown>) {
  const result = await client.callTool({ name: 'get_design_image_annotated', arguments: args });
  return {
    result,
    image: result.content[0] as { type: 'image'; data: string },
    summary: (result.content[2] as { type: 'text'; text: string })?.text ?? '',
  };
}

test('omitting both new parameters returns exactly what it returned before them', async () => {
  const plain = await callAnnotatedWith({ designDbId: FIXTURE.designAId });
  const explicitlyUnfiltered = await callAnnotated(FIXTURE.designAId);
  expect(plain.image.data).toBe(explicitlyUnfiltered.image.data);
  expect(plain.summary).not.toContain('highlight filter');
  expect(plain.summary).not.toContain('previewBbox');
});

test('highlightNodeIds draws only the listed item, and says how many it left out', async () => {
  const spec = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  const drawable = (spec.structuredContent as { items: { id: string; designId?: string; bbox?: unknown }[] }).items.filter(
    (item) => item.designId === FIXTURE.designAId && item.bbox,
  );
  expect(drawable.length).toBeGreaterThan(1); // the fixture must actually exercise filtering

  const { result, image, summary } = await callAnnotatedWith({ designDbId: FIXTURE.designAId, highlightNodeIds: [drawable[0].id] });
  expect(result.isError).toBeFalsy();
  expect(summary).toContain(`1 of the screen's`);
  expect(summary).toContain('A highlight filter was applied');
  expect(summary).toContain(`${drawable.length - 1} of them not drawn because you did not list them`);

  // One box drawn is not the same picture as all of them.
  const all = await callAnnotated(FIXTURE.designAId);
  expect(image.data).not.toBe(all.image.data);
});

test('an empty highlightNodeIds means "none", not "all" -- the two must not collapse', async () => {
  const { image, summary } = await callAnnotatedWith({ designDbId: FIXTURE.designAId, highlightNodeIds: [] });
  expect(summary).toContain(`0 of the screen's`);
  // Nothing drawn -> the composite is skipped, so the bytes equal the unannotated image.
  expect(image.data).toBe(await rawImageData(FIXTURE.designAId));
});

test('a highlight id that matches nothing on this design is reported, not silently ignored', async () => {
  const { summary } = await callAnnotatedWith({ designDbId: FIXTURE.designAId, highlightNodeIds: [FIXTURE.nodeUnanchoredId, 'not-a-node'] });
  // Otherwise "I asked for it and saw no box" reads as "it is not anchored here".
  expect(summary).toContain('2 id(s) you listed match no item anchored to this design');
});

test('previewBbox draws an extra box and says plainly that nothing was written', async () => {
  const { result, image, summary } = await callAnnotatedWith({
    designDbId: FIXTURE.designAId,
    previewBbox: { x: 0.6, y: 0.6, w: 0.2, h: 0.1 },
  });
  expect(result.isError).toBeFalsy();
  expect(summary).toContain('NOT stored anywhere');
  expect(summary).toContain('nothing was written by this call');

  const withoutPreview = await callAnnotated(FIXTURE.designAId);
  expect(image.data).not.toBe(withoutPreview.image.data);
});

test('previewBbox renders on a design that has no anchored items at all', async () => {
  const { result, image, summary } = await callAnnotatedWith({
    designDbId: FIXTURE.designBId,
    previewBbox: { x: 0.1, y: 0.1, w: 0.3, h: 0.2 },
  });
  expect(result.isError).toBeFalsy();
  expect(summary).toContain("0 of the screen's");
  // A preview alone is still something to draw -- the composite must not be skipped here.
  expect(image.data).not.toBe(await rawImageData(FIXTURE.designBId));
});

test('an out-of-range previewBbox is drawn verbatim, not rejected or clamped', async () => {
  const { result, image } = await callAnnotatedWith({
    designDbId: FIXTURE.designAId,
    previewBbox: { x: -0.2, y: 0.9, w: 0.5, h: 0.4 },
  });
  // Stored anchors are legitimately out of range for out-of-frame Figma nodes; a preview of one
  // must behave the same way rather than pretending the coordinate is invalid.
  expect(result.isError).toBeFalsy();
  expect(image.data).not.toBe(await rawImageData(FIXTURE.designAId));
});

test('the dry-run combination writes nothing at all', async () => {
  const db = await createTestDbClient();
  try {
    const before = await snapshotFixtureRows(db);
    await callAnnotatedWith({
      designDbId: FIXTURE.designAId,
      highlightNodeIds: [FIXTURE.nodeConfirmedId],
      previewBbox: { x: 0.31, y: 0.31, w: 0.2, h: 0.05 },
    });
    expect(await snapshotFixtureRows(db)).toEqual(before);
  } finally {
    await db.end();
  }
});

test('get_design_image_annotated error parity with get_design_image', async () => {
  const unknown = await client.callTool({ name: 'get_design_image_annotated', arguments: { designDbId: 'does-not-exist' } });
  expect(unknown.isError).toBe(true);
  expect((unknown.content[0] as { type: 'text'; text: string }).text).toBe('unknown design id');

  const missing = await client.callTool({
    name: 'get_design_image_annotated',
    arguments: { designDbId: FIXTURE.designMissingFileId },
  });
  expect(missing.isError).toBe(true);
  const text = (missing.content[0] as { type: 'text'; text: string }).text;
  expect(text).toBe('image unavailable');
  expect(text).not.toContain('ENOENT');
  expect(text).not.toContain('/uploads/');
});

// ---- bbox -----------------------------------------------------------------------------------

test('format=json carries bbox exactly for anchored items, absent for the unanchored one', async () => {
  const result = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as {
    items: { id: string; bbox?: { x: number; y: number; w: number; h: number } }[];
  };
  const byId = new Map(structured.items.map((item) => [item.id, item]));

  expect(byId.get(FIXTURE.nodeSuggestedId)?.bbox).toEqual({ x: 0.1, y: 0.1, w: 0.2, h: 0.05 });
  expect(byId.get(FIXTURE.nodeConfirmedId)?.bbox).toEqual({ x: 0.3, y: 0.3, w: 0.2, h: 0.05 });
  expect('bbox' in (byId.get(FIXTURE.nodeUnanchoredId) ?? {})).toBe(false);
});

test('markdown format renders the coordinate line for anchored items, absent for the unanchored one', async () => {
  const result = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId } });
  const text = (result.content[0] as { type: 'text'; text: string }).text;

  expect(text).toContain('x 10.00% · y 10.00% · w 20.00% · h 5.00% (of design Design A frame)');
  expect(text).toContain('x 30.00% · y 30.00% · w 20.00% · h 5.00% (of design Design A frame)');

  const unanchoredIdx = text.indexOf(ITEM_LABELS.unanchored);
  const nextHeadingIdx = text.indexOf('###', unanchoredIdx + 1);
  const unanchoredBlock = text.slice(unanchoredIdx, nextHeadingIdx === -1 ? undefined : nextHeadingIdx);
  expect(unanchoredBlock).not.toContain('- Position:');
});

test('fingerprint flips on a bbox-only change and returns to the original value on restore', async () => {
  const before = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  const fingerprintBefore = (before.structuredContent as { contentFingerprint: string }).contentFingerprint;

  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Node" SET bbox = $1::jsonb WHERE id = $2`, [JSON.stringify({ x: 0.3, y: 0.3, w: 0.2, h: 0.15 }), FIXTURE.nodeConfirmedId]);

    const mutated = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
    const fingerprintMutated = (mutated.structuredContent as { contentFingerprint: string }).contentFingerprint;
    expect(fingerprintMutated).not.toBe(fingerprintBefore);
  } finally {
    await db.query(`UPDATE "Node" SET bbox = $1::jsonb WHERE id = $2`, [JSON.stringify({ x: 0.3, y: 0.3, w: 0.2, h: 0.05 }), FIXTURE.nodeConfirmedId]);
    await db.end();
  }

  const after = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  const fingerprintAfter = (after.structuredContent as { contentFingerprint: string }).contentFingerprint;
  expect(fingerprintAfter).toBe(fingerprintBefore);
});

test('out-of-range bbox passes through verbatim; a junk-shaped bbox is omitted (designId stays present)', async () => {
  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Node" SET bbox = $1::jsonb WHERE id = $2`, [JSON.stringify({ x: -0.05, y: 0.2, w: 1.4, h: 0.1 }), FIXTURE.nodeConfirmedId]);
    const outOfRange = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
    expect(outOfRange.isError).toBeFalsy();
    const structuredOutOfRange = outOfRange.structuredContent as { items: { id: string; bbox?: { x: number; y: number; w: number; h: number } }[] };
    const outOfRangeItem = structuredOutOfRange.items.find((i) => i.id === FIXTURE.nodeConfirmedId);
    expect(outOfRangeItem?.bbox).toEqual({ x: -0.05, y: 0.2, w: 1.4, h: 0.1 });

    await db.query(`UPDATE "Node" SET bbox = $1::jsonb WHERE id = $2`, [JSON.stringify({ foo: 1 }), FIXTURE.nodeConfirmedId]);
    const junkShaped = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
    expect(junkShaped.isError).toBeFalsy();
    const structuredJunk = junkShaped.structuredContent as {
      items: { id: string; designId?: string; bbox?: unknown }[];
    };
    const junkItem = structuredJunk.items.find((i) => i.id === FIXTURE.nodeConfirmedId);
    expect(junkItem?.designId).toBe(FIXTURE.designAId);
    expect('bbox' in (junkItem ?? {})).toBe(false);
  } finally {
    await db.query(`UPDATE "Node" SET bbox = $1::jsonb WHERE id = $2`, [JSON.stringify({ x: 0.3, y: 0.3, w: 0.2, h: 0.05 }), FIXTURE.nodeConfirmedId]);
    await db.end();
  }
});

test('a row with a valid bbox but no designId (invariant-violating) omits bbox entirely (one-directional contract)', async () => {
  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Node" SET "designId" = NULL WHERE id = $1`, [FIXTURE.nodeConfirmedId]);
    const result = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as { items: { id: string; designId?: string; bbox?: unknown }[] };
    const orphanItem = structured.items.find((i) => i.id === FIXTURE.nodeConfirmedId);
    expect(orphanItem?.designId).toBeUndefined();
    expect('bbox' in (orphanItem ?? {})).toBe(false);
  } finally {
    await db.query(`UPDATE "Node" SET "designId" = $1 WHERE id = $2`, [FIXTURE.designAId, FIXTURE.nodeConfirmedId]);
    await db.end();
  }
});

// ---- Node.status (write-tools plan, phase 1) ------------------------------------------------
// status joins AgentSpecItem/the content fingerprint so `update_spec_item` (phase 3) writing
// status has a way to detect a concurrent status change it never read (see build-input.ts).

test('format=json carries each item\'s Node status; markdown renders it', async () => {
  const result = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as { items: { id: string; status: string }[] };
  const item = structured.items.find((i) => i.id === FIXTURE.nodeConfirmedId);
  expect(item?.status).toBe('draft'); // fixture nodes never set status -> schema default

  const md = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId } });
  const text = (md.content[0] as { type: 'text'; text: string }).text;
  expect(text).toContain('- Status: draft');
});

// ---- Screen.status / screen.writable (2026-09-23-eval-remediation, phase 1 task 7) ---------
// Confirms the fields the tool's outputSchema was updated for (tools.ts's getScreenSpecOutputSchema)
// actually survive onto the wire in structuredContent, not just inside buildAgentSpecJson --
// zod strips any key the schema doesn't declare, so this is the guard against exactly that.

test('get_screen_spec surfaces screen.status and a derived screen.writable on the wire, for both a draft and an approved screen', async () => {
  const draft = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  expect(draft.isError).toBeFalsy();
  const draftScreen = (draft.structuredContent as { screen: { status: string; writable: boolean } }).screen;
  expect(draftScreen).toMatchObject({ status: 'draft', writable: true });

  // FIXTURE.writeLockedScreenId is the shared, never-mutated `status: 'approved'` fixture
  // (fixtures.ts) -- read tools are open to any valid key regardless of role or project, so
  // this file's own read-only `client` can fetch it too.
  const approved = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeLockedScreenId, format: 'json' } });
  expect(approved.isError).toBeFalsy();
  const approvedScreen = (approved.structuredContent as { screen: { status: string; writable: boolean } }).screen;
  expect(approvedScreen).toMatchObject({ status: 'approved', writable: false });

  const approvedMd = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeLockedScreenId } });
  const approvedText = (approvedMd.content[0] as { type: 'text'; text: string }).text;
  expect(approvedText).toContain('- Status: approved — read-only; ask the person before reopening it');
});

test('a status-only pg edit changes the fingerprint; restoring returns it to the original value', async () => {
  const before = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  const fingerprintBefore = (before.structuredContent as { contentFingerprint: string }).contentFingerprint;

  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Node" SET status = 'review' WHERE id = $1`, [FIXTURE.nodeConfirmedId]);

    const mutated = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
    const fingerprintMutated = (mutated.structuredContent as { contentFingerprint: string }).contentFingerprint;
    expect(fingerprintMutated).not.toBe(fingerprintBefore);
  } finally {
    await db.query(`UPDATE "Node" SET status = 'draft' WHERE id = $1`, [FIXTURE.nodeConfirmedId]);
    await db.end();
  }

  const after = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  const fingerprintAfter = (after.structuredContent as { contentFingerprint: string }).contentFingerprint;
  expect(fingerprintAfter).toBe(fingerprintBefore);
});

// ---- Fingerprint stability under DB row-order shuffle --------------------------------------

test('fingerprint is unchanged when tied (badge=2) rows are deleted and re-seeded in reverse order', async () => {
  const before = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  const fingerprintBefore = (before.structuredContent as { contentFingerprint: string }).contentFingerprint;

  const db = await createTestDbClient();
  try {
    // Every test above this one has now run (serial execution, file order -- see the header
    // comment): the earlier ones are read-only, and the bbox tests above mutate-and-restore
    // exactly (try/finally) -- prove none of them left a fixture row changed before this test
    // performs its own DELIBERATE mutation below. Without this, the final sweep only proves this
    // test's own reinsert didn't drift, not that every tool call before it left rows unchanged.
    const snapshotBeforeShuffle = await snapshotFixtureRows(db);
    expect(snapshotBeforeShuffle).toEqual(handoff.beforeSnapshot);

    // Cascade-deletes each Node's Spec automatically (schema.prisma: Spec.node onDelete: Cascade).
    await db.query(`DELETE FROM "Node" WHERE id = $1`, [FIXTURE.nodeSuggestedId]);
    await db.query(`DELETE FROM "Node" WHERE id = $1`, [FIXTURE.nodeConfirmedId]);

    // Re-insert in the OPPOSITE order from the original seed (confirmed first this time),
    // same ids/content -- only the physical row order changes.
    await db.query(
      `INSERT INTO "Node" (id, "screenId", "sectionId", "designId", bbox, "zOrder", "badgeNumber", "itemName", "itemType", include, "anchorStatus")
       VALUES ($1, $2, $3, $4, $5::jsonb, 3, 2, $6::jsonb, 'Button', true, 'confirmed')`,
      [
        FIXTURE.nodeConfirmedId,
        FIXTURE.screenId,
        FIXTURE.sectionBId,
        FIXTURE.designAId,
        JSON.stringify({ x: 0.3, y: 0.3, w: 0.2, h: 0.05 }),
        JSON.stringify(localeText(ITEM_LABELS.confirmed)),
      ],
    );
    await db.query(`INSERT INTO "Spec" (id, "nodeId", required, logic) VALUES ($1, $2, true, $3::jsonb)`, [
      FIXTURE.specConfirmedId,
      FIXTURE.nodeConfirmedId,
      JSON.stringify(localeText('Confirmed item logic.')),
    ]);
    await db.query(
      `INSERT INTO "Node" (id, "screenId", "sectionId", "designId", bbox, "zOrder", "badgeNumber", "itemName", "itemType", include, "anchorStatus")
       VALUES ($1, $2, $3, $4, $5::jsonb, 2, 2, $6::jsonb, 'Text', true, 'suggested')`,
      [
        FIXTURE.nodeSuggestedId,
        FIXTURE.screenId,
        FIXTURE.sectionAId,
        FIXTURE.designAId,
        JSON.stringify({ x: 0.1, y: 0.1, w: 0.2, h: 0.05 }),
        JSON.stringify(localeText(ITEM_LABELS.suggested)),
      ],
    );
    await db.query(`INSERT INTO "Spec" (id, "nodeId", required, logic) VALUES ($1, $2, false, $3::jsonb)`, [
      FIXTURE.specSuggestedId,
      FIXTURE.nodeSuggestedId,
      JSON.stringify(localeText('Suggested item logic.')),
    ]);

    stableSnapshotAfterShuffle = await snapshotFixtureRows(db);
  } finally {
    await db.end();
  }

  const after = await client.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.screenId, format: 'json' } });
  const fingerprintAfter = (after.structuredContent as { contentFingerprint: string }).contentFingerprint;

  expect(fingerprintAfter).toBe(fingerprintBefore);
});

// ---- Read-only guarantee ---------------------------------------------------------------------

test('final sweep: no fixture rows changed except ApiKey.lastUsedAt', async () => {
  const db = await createTestDbClient();
  try {
    const after = await snapshotFixtureRows(db);
    expect(after).toEqual(stableSnapshotAfterShuffle);
  } finally {
    await db.end();
  }
});
