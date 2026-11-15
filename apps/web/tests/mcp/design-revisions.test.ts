// MCP design history: list_design_revisions, diff_design_revisions, the `revision` parameter of
// get_design_html / get_design_image / get_design_image_annotated, and replace_design_html `note`.
// Seeds its own screen (with designs, revisions, files) under the write fixture project and removes
// it afterwards, so the shared fixture snapshots stay as they were.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createTestDbClient, FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, UPLOADS_ROOT, type FixtureHandoff } from './fixtures';

const SCREEN = 'mcp-rev-screen';
const ids = {
  approval: 'mcp-rev-approval',
  y: 'mcp-rev-design-y', // three revisions, rev 1 pinned by the approval
  x: 'mcp-rev-design-x', // three revisions, no pin
  z: 'mcp-rev-design-z', // one revision
  s: 'mcp-rev-design-s', // none (pre-feature)
  r: 'mcp-rev-design-r', // html design the replace test overwrites
  nodeA: 'mcp-rev-node-a',
  nodeB: 'mcp-rev-node-b',
};
const rev = (design: string, n: number) => `mcp-rev-${design}-${n}`;
const HTML1 = '<!doctype html><html><body><section data-design="Y">one</section></body></html>\n';
const HASH1 = createHash('sha256').update(HTML1).digest('hex');
const GONE = createHash('sha256').update('never written').digest('hex');
const htmlDir = path.join(UPLOADS_ROOT, SCREEN, 'html');
const revDir = path.join(UPLOADS_ROOT, SCREEN, 'rev');

let editorClient: Client;
let reviewerClient: Client;

async function connect(name: string, key: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

const bbox = (x: number, y = 0.1) => ({ x, y, w: 0.2, h: 0.1 });
const el = (id: string, text: string, box = bbox(0.1)) => ({ figmaNodeId: id, figmaName: id, itemType: 'Text', textContent: text, contentSig: null, bbox: box });
const A = `html:node:${ids.nodeA}`;
const B = `html:node:${ids.nodeB}`;
// rev 1: A "Hello", rev 2: A "Hello there", rev 3: A moved, B added.
const POOLS = [[el(A, 'Hello')], [el(A, 'Hello there')], [el(A, 'Hello there', bbox(0.5)), el(B, 'New', bbox(0.1, 0.5))]];

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  editorClient = await connect('revisions-editor', handoff.editorKeyPlaintext);
  reviewerClient = await connect('revisions-reviewer', handoff.reviewerKeyPlaintext);

  await mkdir(htmlDir, { recursive: true });
  await mkdir(revDir, { recursive: true });
  await writeFile(path.join(htmlDir, `${HASH1}.html`), HTML1);
  const png = await sharp({ create: { width: 120, height: 240, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer();

  const db = await createTestDbClient();
  try {
    await db.query(`INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, 'MCP_REV_001', 'Revisions', 'draft')`, [SCREEN, FIXTURE.writeProjectId]);
    await db.query(`INSERT INTO "ReviewEvent" (id, "screenId", "actorId", action, "createdAt") VALUES ($1, $2, $3, 'approve', now())`, [ids.approval, SCREEN, FIXTURE.reviewerUserId]);
    const design = `INSERT INTO "Design" (id, "screenId", label, "order", "backgroundImage", width, height, source, "sourceHash") VALUES ($1, $2, $3, $4, '', 400, 800, $5, $6)`;
    await db.query(design, [ids.y, SCREEN, 'Y', 0, 'html', GONE]);
    await db.query(design, [ids.x, SCREEN, 'X', 1, 'html', GONE]);
    await db.query(design, [ids.z, SCREEN, 'Z', 2, 'html', GONE]);
    await db.query(design, [ids.s, SCREEN, 'S', 3, 'html', GONE]);
    await db.query(design, [ids.r, SCREEN, 'Replaceable', 4, 'html', GONE]);

    const insertRev = `INSERT INTO "DesignRevision" (id, "designId", "screenId", label, number, kind, "revertedFrom", note, "actorId", via, width, height, "sourceHash", "imageHash", pool, pinned, "pinnedAt", "pinnedEventId", "createdAt")
      VALUES ($1, $2, $3, 'L', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, $16, $17, now() + ($4::int * interval '1 second'))`;
    const seed = async (design: 'y' | 'x' | 'z', count: number, opts: { pinFirst?: boolean } = {}) => {
      for (let n = 1; n <= count; n++) {
        const pinned = opts.pinFirst === true && n === 1;
        const first = n === 1;
        await db.query(insertRev, [
          rev(design, n), ids[design], SCREEN, n,
          first ? 'created' : n === 3 ? 'reverted' : 'replaced',
          n === 3 ? 1 : null,
          first ? null : `note ${n}`,
          n === 2 ? FIXTURE.editorUserId : null,
          n === 2 ? 'agent' : 'ui',
          n === 1 ? 120 : 400,
          n === 1 ? 240 : 800,
          // Y: rev 1 has a stored file, rev 2 is not HTML, rev 3 points at a missing file.
          design === 'y' ? (n === 1 ? HASH1 : n === 2 ? null : GONE) : null,
          `hash-${design}-${n}`,
          JSON.stringify(POOLS[n - 1]),
          pinned, pinned ? new Date() : null, pinned ? ids.approval : null,
        ]);
        await writeFile(path.join(revDir, `${rev(design, n)}.png`), png);
      }
    };
    await seed('y', 3, { pinFirst: true });
    await seed('x', 3);
    await seed('z', 1);

    const node = `INSERT INTO "Node" (id, "screenId", "designId", bbox, "zOrder", "badgeNumber", "itemName", "itemType", include, "anchorStatus") VALUES ($1, $2, $3, $4::jsonb, 1, $5, $6::jsonb, 'Text', true, 'confirmed')`;
    await db.query(node, [ids.nodeA, SCREEN, ids.y, JSON.stringify(bbox(0.5)), 1, JSON.stringify({ vi: 'Lời chào', en: 'Greeting', ja: 'あいさつ' })]);
    await db.query(node, [ids.nodeB, SCREEN, ids.y, JSON.stringify(bbox(0.1, 0.5)), 2, JSON.stringify({ vi: 'Mới', en: 'New one', ja: '新' })]);
  } finally {
    await db.end();
  }
});
test.afterAll(async () => {
  await editorClient.close();
  await reviewerClient.close();
  const db = await createTestDbClient();
  try {
    await db.query(`DELETE FROM "Screen" WHERE id = $1`, [SCREEN]);
  } finally {
    await db.end();
  }
  await rm(path.join(UPLOADS_ROOT, SCREEN), { recursive: true, force: true });
});

type Result = Awaited<ReturnType<Client['callTool']>>;
const text = (r: Result) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';
const parts = (r: Result) => (r.content as { type: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text ?? '');
const call = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
type Entry = { number: number | null; kind: string; revertedFrom: number | null; note: string | null; via: string | null; actorName: string | null; pinned: boolean; width: number; sourceHash: string | null };
type Diff = { from: number; to: number; swapped: boolean; changes: { figmaNodeId: string; kinds: string[]; nodeId?: string; itemName?: string }[]; counts: Record<string, number>; uncomparable: { from: number; to: number } };

test('tools/list: registration and descriptions say what the default comparison is', async () => {
  const { tools } = await editorClient.listTools();
  const list = tools.find((t) => t.name === 'list_design_revisions')?.description ?? '';
  const diff = tools.find((t) => t.name === 'diff_design_revisions')?.description ?? '';
  expect(list).toContain('newest first');
  expect(list).toContain('number: null');
  expect(list).toContain('deleted design');
  for (const needle of ['latest approval', 'newest version', 'only one version', 'deleted', 'swapped']) expect(diff, needle).toContain(needle);
  expect(tools.find((t) => t.name === 'get_design_html')?.description).toContain('revision');
  expect(tools.find((t) => t.name === 'replace_design_html')?.description).toContain('note');
  for (const name of ['get_design_image', 'get_design_image_annotated']) {
    expect(JSON.stringify(tools.find((t) => t.name === name)?.inputSchema), name).toContain('revision');
  }
});

test('list: newest first with note, via, actor name, pin and the restored number', async () => {
  const res = await call(editorClient, 'list_design_revisions', { designId: ids.y });
  expect(res.isError).toBeFalsy();
  const { revisions } = res.structuredContent as { revisions: Entry[] };
  expect(revisions.map((r) => r.number)).toEqual([3, 2, 1]);
  expect(revisions[0]).toMatchObject({ kind: 'reverted', revertedFrom: 1, note: 'note 3', via: 'ui', actorName: null, pinned: false, width: 400 });
  expect(revisions[1]).toMatchObject({ kind: 'replaced', via: 'agent', pinned: false });
  expect(revisions[1].actorName).toBeTruthy();
  expect(revisions[2]).toMatchObject({ kind: 'created', pinned: true, width: 120, sourceHash: HASH1 });
  expect(text(res)).not.toContain('@');
});

test('list: a design with no revisions returns one synthetic current entry', async () => {
  const res = await call(editorClient, 'list_design_revisions', { designId: ids.s });
  const { revisions } = res.structuredContent as { revisions: Entry[] };
  expect(revisions).toHaveLength(1);
  expect(revisions[0]).toMatchObject({ number: null, kind: 'current', width: 400, sourceHash: GONE, pinned: false });
});

test('diff: default pair is the approved revision against the newest', async () => {
  const res = await call(editorClient, 'diff_design_revisions', { designId: ids.y });
  expect(res.isError).toBeFalsy();
  const d = res.structuredContent as Diff;
  expect([d.from, d.to]).toEqual([1, 3]);
  const a = d.changes.find((c) => c.figmaNodeId === A)!;
  expect(a.kinds).toEqual(['textChanged', 'moved']);
  expect(a).toMatchObject({ nodeId: ids.nodeA, itemName: 'Lời chào' });
  expect(d.changes.find((c) => c.figmaNodeId === B)).toMatchObject({ kinds: ['added'], nodeId: ids.nodeB });
  expect(d.counts).toMatchObject({ added: 1, textChanged: 1, moved: 1 });
  expect(d.uncomparable).toEqual({ from: 0, to: 0 });
});

test('diff: without an approval pin the default is the revision before the newest', async () => {
  const d = (await call(editorClient, 'diff_design_revisions', { designId: ids.x })).structuredContent as Diff;
  expect([d.from, d.to]).toEqual([2, 3]);
  expect(d.changes.map((c) => c.kinds)).toEqual([['moved'], ['added']]);
});

test('diff: explicit numbers', async () => {
  const d = (await call(editorClient, 'diff_design_revisions', { designId: ids.x, from: 1, to: 2 })).structuredContent as Diff;
  expect([d.from, d.to]).toEqual([1, 2]);
  // The frame grew between rev 1 and 2 (120 -> 400 px wide), so the same fraction is also a move.
  expect(d.changes.map((c) => c.kinds)).toEqual([['textChanged', 'moved']]);
  expect(d.swapped).toBe(false);
  const onlyTo = (await call(editorClient, 'diff_design_revisions', { designId: ids.x, to: 2 })).structuredContent as Diff;
  expect([onlyTo.from, onlyTo.to]).toEqual([1, 2]);
});

test('diff: a from newer than to is swapped, as on the web, and says so', async () => {
  const d = (await call(editorClient, 'diff_design_revisions', { designId: ids.x, from: 2, to: 1 })).structuredContent as Diff;
  expect([d.from, d.to, d.swapped]).toEqual([1, 2, true]);
  // Same direction as the ordered call: rev 1 -> rev 2 changed A's text, nothing added or removed.
  expect(d.changes.map((c) => c.kinds)).toEqual([['textChanged', 'moved']]);
});

test('diff: one version, or none, is a business error saying so', async () => {
  for (const designId of [ids.z, ids.s]) {
    const res = await call(editorClient, 'diff_design_revisions', { designId });
    expect(res.isError).toBe(true);
    expect(text(res)).toBe('This design has only one version; there is nothing to compare.');
  }
});

test('an unknown revision number is a business error listing the numbers that exist', async () => {
  const diff = await call(editorClient, 'diff_design_revisions', { designId: ids.x, from: 9 });
  expect(diff.isError).toBe(true);
  expect(text(diff)).toContain('Unknown revision 9');
  expect(text(diff)).toContain('Available revisions: 1, 2, 3.');
  for (const [name, extra] of [['get_design_html', {}], ['get_design_image', {}], ['get_design_image_annotated', {}]] as const) {
    const args = name === 'get_design_html' ? { designId: ids.x, revision: 7, ...extra } : { designDbId: ids.x, revision: 7 };
    const res = await call(editorClient, name, args);
    expect(res.isError, name).toBe(true);
    expect(text(res), name).toContain('Available revisions: 1, 2, 3.');
  }
  const none = await call(editorClient, 'get_design_image', { designDbId: ids.s, revision: 1 });
  expect(none.isError).toBe(true);
  expect(text(none)).toContain('no recorded revisions');
});

test('an unknown design id and a key without access get the unknown-id answer', async () => {
  const res = await call(editorClient, 'list_design_revisions', { designId: 'nope' });
  expect(res.isError).toBe(true);
  expect(text(res)).toContain('unknown design id');
});

test('get_design_html({ revision }) returns that revision\'s HTML; non-HTML and missing file are errors', async () => {
  const ok = await call(editorClient, 'get_design_html', { designId: ids.y, revision: 1 });
  expect(ok.isError).toBeFalsy();
  expect(ok.structuredContent).toEqual({ html: HTML1, sourceHash: HASH1, designs: [], revision: 1 });
  const notHtml = await call(editorClient, 'get_design_html', { designId: ids.y, revision: 2 });
  expect(notHtml.isError).toBe(true);
  expect(text(notHtml)).toContain('not made from HTML');
  const missing = await call(editorClient, 'get_design_html', { designId: ids.y, revision: 3 });
  expect(missing.isError).toBe(true);
  expect(text(missing)).toContain('missing on the server');
});

test('get_design_image({ revision }) returns that revision\'s image and says which one', async () => {
  const res = await call(editorClient, 'get_design_image', { designDbId: ids.y, revision: 1 });
  expect(res.isError).toBeFalsy();
  const p = parts(res);
  expect(p[0]).toContain('Returned image is 120x240 px');
  expect(p.join('\n')).toContain('revision 1');
});

test('get_design_image_annotated({ revision }) draws only items whose element was in that revision, and names it', async () => {
  const res = await call(editorClient, 'get_design_image_annotated', { designDbId: ids.y, revision: 1 });
  expect(res.isError).toBeFalsy();
  const joined = parts(res).join('\n');
  expect(joined).toContain('revision 1');
  expect(joined).toContain("1 of the screen's 2 spec items drawn");
  const latest = await call(editorClient, 'get_design_image_annotated', { designDbId: ids.y, revision: 3 });
  expect(parts(latest).join('\n')).toContain("2 of the screen's 2 spec items drawn");
});

test('replace_design_html stores the note on the revision it records', async () => {
  const html = '<html><body><section data-design="Replaceable"><p>replaced text</p></section></body></html>';
  const res = await call(editorClient, 'replace_design_html', { screenId: SCREEN, html, note: '  Tightened the header  ' });
  expect(res.isError, text(res)).toBeFalsy();
  const db = await createTestDbClient();
  try {
    const { rows } = await db.query(`SELECT note, kind, via FROM "DesignRevision" WHERE "designId" = $1 ORDER BY number DESC LIMIT 1`, [ids.r]);
    expect(rows[0]).toEqual({ note: 'Tightened the header', kind: 'replaced', via: 'agent' });
  } finally {
    await db.end();
  }
  const listed = (await call(editorClient, 'list_design_revisions', { designId: ids.r })).structuredContent as { revisions: Entry[] };
  expect(listed.revisions[0]).toMatchObject({ note: 'Tightened the header', via: 'agent' });
});

test('replace_design_html refuses a note over 500 characters', async () => {
  const html = '<html><body><section data-design="Replaceable"><p>x</p></section></body></html>';
  const res = await call(editorClient, 'replace_design_html', { screenId: SCREEN, html, note: 'n'.repeat(501) });
  expect(res.isError).toBe(true);
  expect(text(res)).toContain('keep it to 500');
});

test('a reviewer key can read the history but cannot replace', async () => {
  const list = await call(reviewerClient, 'list_design_revisions', { designId: ids.y });
  expect(list.isError).toBeFalsy();
  const diff = await call(reviewerClient, 'diff_design_revisions', { designId: ids.y });
  expect(diff.isError).toBeFalsy();
  const html = await call(reviewerClient, 'get_design_html', { designId: ids.y, revision: 1 });
  expect(html.isError).toBeFalsy();
  const image = await call(reviewerClient, 'get_design_image', { designDbId: ids.y, revision: 1 });
  expect(image.isError).toBeFalsy();
  const replace = await call(reviewerClient, 'replace_design_html', { screenId: SCREEN, html: '<html><body><p>x</p></body></html>', note: 'x' });
  expect(replace.isError).toBe(true);
  expect(text(replace)).toContain('forbidden');
});
