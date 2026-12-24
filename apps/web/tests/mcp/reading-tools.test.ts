// The reading layer tools over MCP (2026-12-22-spec-rewrite parts 2–3): get_source.
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

const P = 'mcp-reading-project';
const COMMIT = 'abc1234';
const REPO = 'https://github.example/acme/spec';

let editor: Client;
let reviewer: Client;
let outsider: Client;

async function connect(key: string, name: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

async function db<T>(fn: (c: Awaited<ReturnType<typeof createTestDbClient>>) => Promise<T>): Promise<T> {
  const c = await createTestDbClient();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const call = (c: Client, name: string, args: Record<string, unknown>) => c.callTool({ name, arguments: args });
const text = (r: Awaited<ReturnType<Client['callTool']>>) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';

const PATH = 'specs/rd-sc1/rd-sc1_SPEC.md';
const LOAN = '_common/loan#top';
const SCREEN_PIECES: [string, string][] = [
  ['meta', 'meta'],
  ['area:A', 'area'],
  ['item:A1', 'item'],
  ['BR-1', 'rule'],
  ['AC-1', 'ac'],
  ['Q1', 'question'],
  ['Q1#state', 'question-state'],
  ['text:note', 'text'],
];

async function screenBundle(runId: string) {
  const bytes = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#abc' } }).png().toBuffer();
  return {
    format: 'ssot',
    formatVersion: 2,
    sync: { runId, commit: COMMIT, repoUrl: REPO, dirty: false },
    pieces: SCREEN_PIECES.map(([key, kind], i) => ({ key, kind, path: PATH, lineStart: i + 1, lineEnd: i + 2, text: `text of ${key}` })),
    source: { path: PATH, sha256: 'a'.repeat(64) },
    screen: { screenId: 'rd-sc1', name: 'Search', version: '0.1', description: 'About', pieces: ['meta'] },
    designs: [{ key: 'list', label: 'list', imageBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex') }],
    sections: [{ code: 'A', name: 'Header', pieces: ['area:A'] }],
    items: [{ key: 'A1', section: 'A', name: { vi: 'Tìm' }, type: 'Button', designKey: 'list', bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, spec: { logic: 'Search' }, pieces: ['item:A1'] }],
    rules: [{ key: 'BR-1', name: 'Rule', logic: 'text', pieces: ['BR-1'] }],
    acs: [{ key: 'AC-1', section: 'A', given: 'g', when: 'w', then: 't', targets: ['A1'], pieces: ['AC-1'] }],
    questions: [{ key: 'rd-sc1/Q1', body: 'why?', priority: 'Cao', status: 'Open', itemKey: 'A1', pieces: ['Q1', 'Q1#state'] }],
  };
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await db(async (c) => {
    await c.query(`DELETE FROM "Project" WHERE id = $1`, [P]);
    await c.query(`INSERT INTO "Project" (id, name, languages, "primaryLanguage") VALUES ($1, 'MCP Reading', ARRAY['vi','ja'], 'vi')`, [P]);
    await grantLegacyRoles(c, P);
  });
  editor = await connect(handoff.editorKeyPlaintext, 'reading-editor');
  reviewer = await connect(handoff.reviewerKeyPlaintext, 'reading-reviewer');
  outsider = await connect(handoff.outsiderKeyPlaintext, 'reading-outsider');

  const runId = randomUUID();
  const project = await call(editor, 'import_project_bundle', {
    projectId: P,
    bundle: {
      sync: { runId, commit: COMMIT, repoUrl: REPO, dirty: false },
      pieces: [{ key: LOAN, kind: 'shared', path: '_common/loan.md', lineStart: 1, lineEnd: 1, text: 'Loan logic' }],
      files: ['_common/loan.md'],
      complete: true,
      sharedSpecs: [{ key: '_common/loan', name: 'Loan', logic: 'Loan logic', pieces: [LOAN] }],
    },
  });
  expect(project.isError, text(project)).toBeFalsy();
  const imported = await call(editor, 'import_screen_bundle', { projectId: P, bundle: await screenBundle(runId) });
  expect(imported.isError, text(imported)).toBeFalsy();
  const finished = await call(editor, 'finish_source_sync', { projectId: P, runId, complete: false, screenIds: ['rd-sc1'], report: null });
  expect(finished.isError, text(finished)).toBeFalsy();
  // The reading layer owns item A1: its link becomes rewritten at the piece's hash.
  await db((c) =>
    c.query(
      `UPDATE "SourceLink" l SET mode = 'rewritten', "hashAtWrite" = p.hash FROM "SourcePiece" p
       WHERE l."pieceId" = p.id AND p."projectId" = $1 AND p.key = 'item:A1' AND l."nodeId" IS NOT NULL`,
      [P],
    ),
  );
  // As write_reading_screen leaves it: a screen version with source `rewrite` (the screen's reading layer is written).
  await db((c) =>
    c.query(
      `INSERT INTO "ScreenVersion" (id, "screenId", number, data, fingerprint, source)
       SELECT 'rd-rewrite-version', s.id, 1000, '{}', 'rewrite', 'rewrite' FROM "Screen" s WHERE s."projectId" = $1 AND s."screenId" = 'rd-sc1'`,
      [P],
    ),
  );
  // A1 was also written from the `_common/loan` piece, which has changed since (an old hash).
  await db((c) =>
    c.query(
      `INSERT INTO "SourceLink" (id, "projectId", "pieceId", mode, "hashAtWrite", "nodeId", "updatedAt")
       SELECT 'rd-link-loan', $1, p.id, 'rewritten', 'old', n.id, now() FROM "SourcePiece" p, "Node" n JOIN "Screen" s ON s.id = n."screenId"
       WHERE p."projectId" = $1 AND p.scope = '' AND p.key = $2 AND s."projectId" = $1 AND n."externalKey" = 'A1'`,
      [P, LOAN],
    ),
  );
});
test.afterAll(async () => {
  await editor.close();
  await reviewer.close();
  await outsider.close();
});

type Piece = { scope: string; key: string; url: string | null; removed: boolean; links: { kind: string; key: string; mode: string; current: boolean }[] };
type Result = { scope: string; sync: { commit: string | null; repoUrl: string | null } | null; pieces: Piece[]; stale: unknown[]; counts: Record<string, number> };

test('get_source: all pieces with links and urls at the sync commit', async () => {
  const r = await call(reviewer, 'get_source', { projectId: P, screen: 'rd-sc1' });
  expect(r.isError, text(r)).toBeFalsy();
  const sc = r.structuredContent as Result;
  expect(sc.scope).toBe('rd-sc1');
  expect(sc.sync).toMatchObject({ commit: COMMIT, repoUrl: REPO });
  // The screen's pieces, then the project piece its stale A1 names.
  expect(sc.pieces.map((p) => [p.scope, p.key])).toEqual([...SCREEN_PIECES.map(([k]) => ['rd-sc1', k]), ['', LOAN]]);
  const a1 = sc.pieces.find((p) => p.key === 'item:A1')!;
  expect(a1.url).toBe(`${REPO}/blob/${COMMIT}/${PATH}?plain=1#L3-L4`);
  expect(a1.links).toEqual([{ kind: 'item', key: 'A1', mode: 'rewritten', current: true }]);
  for (const p of sc.pieces) expect(p.url).toContain(`/blob/${COMMIT}/`);
  expect(sc.pieces.at(-1)!.url).toBe(`${REPO}/blob/${COMMIT}/_common/loan.md?plain=1#L1`);
  expect(sc.stale).toEqual([
    {
      kind: 'item',
      key: 'A1',
      screen: 'rd-sc1',
      pieces: [{ scope: '', key: LOAN, removed: false, oldText: null, newText: 'Loan logic', oldCommit: null, newCommit: COMMIT }],
    },
  ]);
  expect(sc.counts).toEqual({ pieces: 8, stale: 1, notShown: 1, notRewritten: 5, dropped: 0 });
});

test('get_source filter stale: a screen element stale through a project piece brings that piece', async () => {
  const r = await call(reviewer, 'get_source', { projectId: P, screen: 'rd-sc1', filter: 'stale' });
  expect(r.isError, text(r)).toBeFalsy();
  const sc = r.structuredContent as Result;
  expect(sc.pieces.map((p) => [p.scope, p.key])).toEqual([['', LOAN]]);
  expect(sc.pieces[0].links).toContainEqual({ kind: 'item', key: 'A1', mode: 'rewritten', current: false });
});

test('get_source filter uncovered: only the pieces not shown and not rewritten', async () => {
  const r = await call(reviewer, 'get_source', { projectId: P, screen: 'rd-sc1', filter: 'uncovered' });
  expect(r.isError, text(r)).toBeFalsy();
  const sc = r.structuredContent as Result;
  expect(sc.pieces.map((p) => p.key).sort()).toEqual(['AC-1', 'BR-1', 'Q1', 'area:A', 'meta', 'text:note']);
  expect(sc.counts.pieces).toBe(8);
});

test('get_source: the project scope, and an unknown screen', async () => {
  const project = await call(reviewer, 'get_source', { projectId: P });
  expect(project.isError, text(project)).toBeFalsy();
  expect(project.structuredContent).toMatchObject({ scope: '', pieces: [{ scope: '', key: LOAN }], stale: [{ kind: 'item', key: 'A1', screen: 'rd-sc1' }], counts: { pieces: 1 } });
  const unknown = await call(reviewer, 'get_source', { projectId: P, screen: 'nope' });
  expect(unknown.isError).toBe(true);
  expect(text(unknown)).toMatch(/unknown screen/);
});

test('get_source: a non-member is refused', async () => {
  const r = await call(outsider, 'get_source', { projectId: P, screen: 'rd-sc1' });
  expect(r.isError).toBe(true);
  expect(text(r)).toMatch(/unknown project id/);
});

test.describe('write_reading_screen', () => {
  const SC2 = 'rd-sc2';
  test.beforeAll(async () => {
    const runId = randomUUID();
    const b = await screenBundle(runId);
    const path = `specs/${SC2}/${SC2}_SPEC.md`;
    const bundle = {
      ...b,
      pieces: b.pieces.map((p) => ({ ...p, path })),
      source: { ...b.source, path },
      screen: { ...b.screen, screenId: SC2 },
      questions: b.questions.map((q) => ({ ...q, key: `${SC2}/Q1` })),
    };
    const imported = await call(editor, 'import_screen_bundle', { projectId: P, bundle });
    expect(imported.isError, text(imported)).toBeFalsy();
    const finished = await call(editor, 'finish_source_sync', { projectId: P, runId, complete: false, screenIds: [SC2], report: null });
    expect(finished.isError, text(finished)).toBeFalsy();
  });

  const input = {
    projectId: P,
    screen: SC2,
    reason: 'viết lại',
    sections: [{ code: 'A', name: 'Đầu trang', sources: ['area:A'] }],
    items: [{ key: 'A1', name: { vi: 'Nút tìm' }, type: 'Button', logic: 'Bấm để tìm.', facts: '- Luôn bật', sources: ['item:A1'] }],
    parts: [
      { key: 'BR-1', name: 'Quy tắc', logic: 'Một quy tắc.', sources: ['BR-1'] },
      { key: 'COMMON', name: 'Rule chung', logic: 'Áp dụng chung.', added: 'gom các rule chung' },
    ],
    dropped: [{ piece: 'text:note', reason: 'ghi chú nội bộ' }],
  };

  test('a reviewer (no editor role) is refused', async () => {
    const r = await call(reviewer, 'write_reading_screen', input);
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/forbidden/);
  });

  test('an editor writes the screen: written in input order, the check result, nothing left unshown', async () => {
    const r = await call(editor, 'write_reading_screen', input);
    expect(r.isError, text(r)).toBeFalsy();
    const sc = r.structuredContent as { written: unknown[]; deleted: unknown[]; notShown: string[]; reimport: string | null; newFingerprint: string; check: { errors: unknown[]; counts: Record<string, number> } };
    expect(sc.written).toEqual([
      { kind: 'section', key: 'A', action: 'updated' },
      { kind: 'item', key: 'A1', action: 'updated' },
      { kind: 'part', key: 'BR-1', action: 'updated' },
      { kind: 'part', key: 'COMMON', action: 'created' },
    ]);
    expect(sc.deleted).toEqual([]);
    expect(sc.notShown).toEqual([]);
    expect(sc.reimport).toBeNull();
    expect(sc.newFingerprint).toHaveLength(16);
    expect(sc.check).toMatchObject({ errors: [], counts: { cards: 1, parts: 2, notShown: 0 } });

    const source = await call(reviewer, 'get_source', { projectId: P, screen: SC2 });
    const pieces = (source.structuredContent as Result).pieces;
    expect(pieces.find((p) => p.key === 'item:A1')!.links).toEqual([{ kind: 'item', key: 'A1', mode: 'rewritten', current: true }]);
    expect(pieces.find((p) => p.key === 'text:note')!.links).toEqual([{ kind: 'none', key: '', mode: 'dropped', current: true }]);

    // The agent reads the facts back through get_screen_spec, in both formats.
    const screenDbId = await db(async (c) => (await c.query(`SELECT id FROM "Screen" WHERE "projectId" = $1 AND "screenId" = $2`, [P, SC2])).rows[0].id as string);
    const json = await call(reviewer, 'get_screen_spec', { screenDbId, format: 'json' });
    expect(json.isError, text(json)).toBeFalsy();
    const items = (json.structuredContent as { items: { code?: string; spec?: { facts?: string } }[] }).items;
    expect(items.find((i) => i.code === 'A1')!.spec).toMatchObject({ logic: 'Bấm để tìm.', facts: '- Luôn bật' });
    expect(text(await call(reviewer, 'get_screen_spec', { screenDbId }))).toContain('Facts:\n\n- Luôn bật');
  });

  test('an unknown source key is refused with its entry, nothing written', async () => {
    const r = await call(editor, 'write_reading_screen', { ...input, parts: [{ key: 'ERRORS', name: 'Lỗi', logic: 'x', sources: ['msg:9'] }] });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe('parts[0]: unknown source piece "msg:9"');
  });

  test('an AC with its title and wait question, and a spec issue whose quote is pinned to its piece', async () => {
    const r = await call(editor, 'write_reading_screen', {
      projectId: P,
      screen: SC2,
      acs: [{ key: 'AC-1.1', title: 'Bấm tìm', given: 'Ở màn tìm', when: 'Bấm Tìm', then: 'Hiện kết quả', target: 'A1', waitQuestion: 'I-1', sources: ['AC-1'] }],
      questions: [
        {
          key: 'I-1',
          body: 'Quy tắc và câu hỏi nói khác nhau',
          item: 'A1',
          sources: ['BR-1', 'Q1'],
          issue: {
            title: 'Hai chỗ khác nhau',
            context: 'Nút tìm',
            impact: 'Không viết được AC',
            sides: [
              { label: 'Quy tắc', quote: 'text  of BR-1', piece: 'BR-1' },
              { label: 'Figma', quote: 'Tìm kiếm', url: 'https://figma.example/x' },
            ],
          },
        },
      ],
    });
    expect(r.isError, text(r)).toBeFalsy();
    const sc = r.structuredContent as { written: unknown[]; deleted: unknown[]; check: { counts: Record<string, number> } };
    expect(sc.written).toEqual([
      { kind: 'ac', key: 'AC-1.1', action: 'created' },
      { kind: 'question', key: 'I-1', action: 'created' },
    ]);
    expect(sc.deleted).toEqual([{ kind: 'ac', key: 'AC-1', why: 'covered' }]);
    expect(sc.check.counts).toMatchObject({ acs: 1, acsTestableNow: 0, issues: 1 });
    const row = await db(
      async (c) =>
        (
          await c.query(
            `SELECT q."createdVia", q.issue, a.title, a."waitQuestionId" = q.id AS waits FROM "Question" q JOIN "AcceptanceCriterion" a ON a."externalKey" = 'AC-1.1' AND a."screenId" = q."screenId" WHERE q."projectId" = $1 AND q."externalKey" = $2`,
            [P, `${SC2}/I-1`],
          )
        ).rows[0],
    );
    expect(row).toMatchObject({ createdVia: 'agent', title: 'Bấm tìm', waits: true });
    expect(row.issue.sides[0]).toMatchObject({ piece: 'BR-1', path: `specs/${SC2}/${SC2}_SPEC.md`, lineStart: expect.any(Number) });
    expect(row.issue.sides[1]).toEqual({ label: 'Figma', quote: 'Tìm kiếm', url: 'https://figma.example/x' });
  });

  test('check_reading: a reviewer reads the checks of the screen and of the project; an unknown screen and a non-member are refused', async () => {
    const r = await call(reviewer, 'check_reading', { projectId: P, screen: SC2 });
    expect(r.isError, text(r)).toBeFalsy();
    const sc = r.structuredContent as { errors: unknown[]; warnings: { check: string; key: string }[]; counts: Record<string, number> };
    expect(sc.errors).toEqual([]);
    expect(sc.counts).toMatchObject({ cards: 1, parts: 2, acs: 1, acsTestableNow: 0, issues: 1, acksWaitingReview: 0 });
    // COMMON has no box to draw, A1 has its imported box; the AC-1.1 card has an AC.
    expect(sc.warnings.filter((f) => f.check === 'item-box')).toEqual([]);

    const project = await call(reviewer, 'check_reading', { projectId: P });
    expect(project.isError, text(project)).toBeFalsy();
    expect(project.structuredContent).toMatchObject({ errors: [], counts: { cards: 0, acs: 0 } });

    const unknown = await call(reviewer, 'check_reading', { projectId: P, screen: 'nope' });
    expect(unknown.isError).toBe(true);
    expect(text(unknown)).toMatch(/unknown screen "nope"/);
    const outside = await call(outsider, 'check_reading', { projectId: P, screen: SC2 });
    expect(outside.isError).toBe(true);
    expect(text(outside)).toMatch(/unknown project id/);
  });
});

test.describe('ack_source_change, list_source_acks, mark_source_acks_reviewed, revert_to_verbatim', () => {
  const SC3 = 'rd-sc3';
  const NOTE = 'chỉ sửa lỗi chính tả, nghĩa không đổi';
  async function importSc3(texts: Record<string, string> = {}) {
    const runId = randomUUID();
    const b = await screenBundle(runId);
    const path = `specs/${SC3}/${SC3}_SPEC.md`;
    const bundle = {
      ...b,
      pieces: b.pieces.map((p) => ({ ...p, path, text: texts[p.key] ?? p.text })),
      source: { ...b.source, path },
      screen: { ...b.screen, screenId: SC3 },
      questions: b.questions.map((q) => ({ ...q, key: `${SC3}/Q1` })),
    };
    const imported = await call(editor, 'import_screen_bundle', { projectId: P, bundle });
    expect(imported.isError, text(imported)).toBeFalsy();
    const finished = await call(editor, 'finish_source_sync', { projectId: P, runId, complete: false, screenIds: [SC3], report: null });
    expect(finished.isError, text(finished)).toBeFalsy();
  }
  const ackA1 = { projectId: P, screen: SC3, elements: [{ kind: 'item', key: 'A1' }], note: NOTE };

  test.beforeAll(async () => {
    await importSc3();
    const w = await call(editor, 'write_reading_screen', {
      projectId: P,
      screen: SC3,
      items: [{ key: 'A1', name: { vi: 'Nút tìm' }, type: 'Button', logic: 'Bấm để tìm.', sources: ['item:A1'] }],
    });
    expect(w.isError, text(w)).toBeFalsy();
    // The same commit with a typo fixed in A1's row.
    await importSc3({ 'item:A1': 'text of item:A1 (typo fixed)' });
  });

  test('a reviewer cannot ack; a short note is refused', async () => {
    const r = await call(reviewer, 'ack_source_change', ackA1);
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/forbidden/);
    const short = await call(editor, 'ack_source_change', { ...ackA1, note: 'typo' });
    expect(short.isError).toBe(true);
    expect(text(short)).toBe('Say in the note why the source change does not affect the text (at least 10 characters).');
  });

  test('agent ack waits for review: A1 current again, one agent ack counted until an editor marks it reviewed', async () => {
    const r = await call(editor, 'ack_source_change', ackA1);
    expect(r.isError, text(r)).toBeFalsy();
    const sc = r.structuredContent as { acknowledged: unknown[]; ackIds: string[] };
    expect(sc.acknowledged).toEqual([{ kind: 'item', key: 'A1', piece: 'item:A1' }]);
    expect(sc.ackIds).toHaveLength(1);
    const again = await call(editor, 'ack_source_change', ackA1);
    expect(text(again)).toBe('item A1 is not stale');

    const source = await call(reviewer, 'get_source', { projectId: P, screen: SC3 });
    expect((source.structuredContent as Result).stale).toEqual([]);
    const check = await call(reviewer, 'check_reading', { projectId: P, screen: SC3 });
    expect((check.structuredContent as { counts: { acksWaitingReview: number } }).counts.acksWaitingReview).toBe(1);

    const list = await call(reviewer, 'list_source_acks', { projectId: P, screen: SC3, waiting: true });
    expect(list.isError, text(list)).toBeFalsy();
    const acks = (list.structuredContent as { acks: Record<string, unknown>[] }).acks;
    expect(acks).toEqual([
      expect.objectContaining({ id: sc.ackIds[0], elementKind: 'item', elementKey: `${SC3}/A1`, pieceKey: 'item:A1', note: NOTE, via: 'agent', reviewedAt: null }),
    ]);

    const forbidden = await call(reviewer, 'mark_source_acks_reviewed', { projectId: P, ackIds: sc.ackIds });
    expect(forbidden.isError).toBe(true);
    const marked = await call(editor, 'mark_source_acks_reviewed', { projectId: P, ackIds: sc.ackIds });
    expect(marked.isError, text(marked)).toBeFalsy();
    expect(marked.structuredContent).toEqual({ reviewed: sc.ackIds });
    const after = await call(reviewer, 'check_reading', { projectId: P, screen: SC3 });
    expect((after.structuredContent as { counts: { acksWaitingReview: number } }).counts.acksWaitingReview).toBe(0);
    const waiting = await call(reviewer, 'list_source_acks', { projectId: P, screen: SC3, waiting: true });
    expect((waiting.structuredContent as { acks: unknown[] }).acks).toEqual([]);
  });

  test('revert_to_verbatim: A1 deleted and not shown until the next import; a verbatim AC is refused', async () => {
    const refused = await call(editor, 'revert_to_verbatim', { projectId: P, screen: SC3, elements: [{ kind: 'ac', key: 'AC-1' }] });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toBe('ac AC-1 is already verbatim');
    const r = await call(editor, 'revert_to_verbatim', { projectId: P, screen: SC3, elements: [{ kind: 'item', key: 'A1' }] });
    expect(r.isError, text(r)).toBeFalsy();
    const sc = r.structuredContent as { deleted: unknown[]; notShown: string[]; reimport: string; check: { errors: unknown[] } };
    expect(sc.deleted).toEqual([{ kind: 'item', key: 'A1' }]);
    expect(sc.notShown).toContain('item:A1');
    expect(sc.reimport).toMatch(new RegExp(`^canonspec import .+ --ref ${COMMIT}$`));
    const version = await db(
      async (c) =>
        (
          await c.query(
            `SELECT v.source, v.reason FROM "ScreenVersion" v JOIN "Screen" s ON s.id = v."screenId" WHERE s."projectId" = $1 AND s."screenId" = $2 ORDER BY v.number DESC LIMIT 1`,
            [P, SC3],
          )
        ).rows[0],
    );
    expect(version).toEqual({ source: 'rewrite', reason: 'revert to verbatim' });
  });
});

test.describe('write_reading_project', () => {
  const FLOW = { key: 'tim-sach', name: 'Tìm sách', steps: [{ screen: 'rd-sc1', note: 'Tìm theo từ khoá.' }, { external: 'Quầy mượn', note: '' }], added: 'the screen flow file is not in this fixture' };

  test('a reviewer (no editor role) is refused', async () => {
    const r = await call(reviewer, 'write_reading_project', { projectId: P, shared: [{ key: '_common/loan', name: 'Mượn', logic: 'Quy tắc mượn.', sources: [LOAN] }] });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/forbidden/);
  });

  test('an editor writes a shared spec and a flow; an unknown screen in a step is refused with its entry', async () => {
    const bad = await call(editor, 'write_reading_project', { projectId: P, flows: [{ ...FLOW, steps: [{ screen: 'nope', note: 'x' }] }] });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(/flows\[0\]\.steps\[0\]\.screen: unknown screen "nope"/);

    const r = await call(editor, 'write_reading_project', {
      projectId: P,
      shared: [{ key: '_common/loan', name: 'Quy tắc mượn', logic: 'Mỗi bạn đọc mượn tối đa 5 cuốn.', sources: [LOAN] }],
      flows: [FLOW],
    });
    expect(r.isError, text(r)).toBeFalsy();
    expect(r.structuredContent).toMatchObject({
      written: [
        { kind: 'shared', key: '_common/loan', action: 'updated' },
        { kind: 'flow', key: 'tim-sach', action: 'created' },
      ],
      deleted: [],
      notShown: [],
      reimport: null,
      check: { errors: [] },
    });
    const source = await call(reviewer, 'get_source', { projectId: P });
    expect(source.isError, text(source)).toBeFalsy();
    const piece = (source.structuredContent as Result).pieces.find((p) => p.key === LOAN)!;
    expect(piece.links).toContainEqual({ kind: 'shared', key: '_common/loan', mode: 'rewritten', current: true });
  });
});
