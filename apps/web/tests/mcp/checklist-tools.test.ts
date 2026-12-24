// Integration tests for the agent-first tools over MCP (2026-11-25-agent-first, contract C3), run
// via `pnpm test:mcp`: checklist_inspect / _import / _export / _update with the synthetic checklist
// workbook, get_project_brief, confirm_acceptance_criteria, set_project_languages. One project
// seeded straight in pg.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import ExcelJS from 'exceljs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';
import { ADMIN_PROFILE, buildSyntheticChecklist } from '../unit/checklist/fixtures/synthetic-workbook';

const F = {
  projectId: 'mcp-checklist-project',
  ord: 'mcp-checklist-screen-ord',
  prf: 'mcp-checklist-screen-prf',
} as const;

let editor: Client;
let reviewer: Client;
let outsider: Client;
let fileBase64: string;

async function seed(): Promise<void> {
  const c = await createTestDbClient();
  try {
    await c.query(`DELETE FROM "Project" WHERE id = $1`, [F.projectId]);
    await c.query(`INSERT INTO "Project" (id, name, languages, "primaryLanguage") VALUES ($1, 'MCP Checklist', ARRAY['en'], 'en')`, [F.projectId]);
    await grantLegacyRoles(c, F.projectId);
    // The editor also maintains this project (set_project_languages needs it); the reviewer does not.
    await c.query(`UPDATE "ProjectMemberGrant" SET roles = ARRAY['editor','maintainer']::TEXT[] WHERE "projectId" = $1 AND "userId" = $2`, [F.projectId, FIXTURE.editorUserId]);
    for (const [id, code] of [[F.ord, 'ORD_002'], [F.prf, 'PRF_003']]) {
      await c.query(`INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, $3, $3, 'draft')`, [id, F.projectId, code]);
      for (let n = 1; n <= 5; n++) {
        await c.query(
          `INSERT INTO "AcceptanceCriterion" (id, "screenId", number, given, "when", "then", "order", status, "updatedAt") VALUES ($1, $2, $3, 'g', 'w', 't', $3, $4, now())`,
          [`${id}-ac-${n}`, id, n, n === 5 ? 'suggested' : 'confirmed'],
        );
      }
    }
    await c.query(`INSERT INTO "ScreenVersion" (id, "screenId", number, data, fingerprint, source) VALUES ('mcp-checklist-v4', $1, 4, '{}', 'f', 'web')`, [F.ord]);
    await c.query(`INSERT INTO "Question" (id, "projectId", number, body, "updatedAt") VALUES ('mcp-checklist-q1', $1, 1, '{"en":"Max length?"}', now())`, [F.projectId]);
  } finally {
    await c.end();
  }
}

async function connect(key: string, name: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await seed();
  fileBase64 = (await buildSyntheticChecklist()).toString('base64');
  editor = await connect(handoff.editorKeyPlaintext, 'checklist-editor');
  reviewer = await connect(handoff.reviewerKeyPlaintext, 'checklist-reviewer');
  outsider = await connect(handoff.outsiderKeyPlaintext, 'checklist-outsider');
});

test.afterAll(async () => {
  await editor.close();
  await reviewer.close();
  await outsider.close();
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Result = Awaited<ReturnType<Client['callTool']>>;
const text = (r: Result) => (r.content?.[0] as { text: string } | undefined)?.text ?? '';
const call = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
const file = () => ({ projectId: F.projectId, fileBase64, fileName: 'release.xlsx' });

async function query<T>(sql: string, params: unknown[]): Promise<T[]> {
  const c = await createTestDbClient();
  try {
    return (await c.query(sql, params)).rows as T[];
  } finally {
    await c.end();
  }
}

test('the new tools are listed with output schemas; the read ones read-only; no prompts', async () => {
  const { tools } = await editor.listTools();
  const readOnly = ['checklist_inspect', 'checklist_export', 'checklist_update', 'get_project_brief'];
  for (const name of [...readOnly, 'checklist_import', 'confirm_acceptance_criteria', 'set_project_languages']) {
    const t = tools.find((x) => x.name === name);
    expect(t, name).toBeTruthy();
    expect(t!.outputSchema, name).toBeTruthy();
    expect(!!t!.annotations?.readOnlyHint, name).toBe(readOnly.includes(name));
  }
  expect(editor.getServerCapabilities()?.prompts).toBeUndefined();
});

test('checklist_inspect: a viewer reads the layouts; with a profile, sheets resolve to screens; text is a short report', async () => {
  const res = await call(reviewer, 'checklist_inspect', { ...file(), profile: ADMIN_PROFILE });
  expect(res.isError).toBeFalsy();
  const sc = res.structuredContent as Json;
  expect(sc.sheets.map((s: Json) => [s.name, s.headerRow])).toEqual([
    ['Members', null],
    ['Schedule', null],
    ['LG_001 ログイン', 6],
    ['ORD_002', 8],
    ['ORD_002 (old)', 8],
    ['PRF_003', 10],
  ]);
  expect(sc.profile.sheets.map((s: Json) => [s.name, s.screenCode, s.rows])).toEqual([['ORD_002', 'ORD_002', 5], ['PRF_003', 'PRF_003', 5]]);
  expect(text(res)).toContain('PRF_003: header row 10, 5 data rows, 1 group rows, 5 AC refs');
  expect(text(res).length).toBeLessThan(4000);

  const out = await call(outsider, 'checklist_inspect', file());
  expect(out.isError).toBe(true);
  expect(text(out)).toContain('unknown project id');
});

test('checklist_inspect: an unreadable file or a bad profile pattern is a business error', async () => {
  const bad = await call(reviewer, 'checklist_inspect', { ...file(), fileBase64: Buffer.from('nope').toString('base64') });
  expect(bad.isError).toBe(true);
  expect(text(bad)).toContain('not an .xlsx file');
  const re = await call(reviewer, 'checklist_inspect', { ...file(), profile: { ...ADMIN_PROFILE, refs: { ac: '(a+)+' } } });
  expect(re.isError).toBe(true);
  expect(text(re)).toContain('refs.ac: nested quantifiers');
});

test('checklist_import: dry run for a viewer, recording needs editor; results land on the criteria', async () => {
  const dry = await call(reviewer, 'checklist_import', { ...file(), profile: ADMIN_PROFILE, dryRun: true });
  expect(dry.isError).toBeFalsy();
  const report = dry.structuredContent as Json;
  expect(report.recorded).toBeUndefined();
  expect(report.screens.find((s: Json) => s.screenCode === 'ORD_002').ac.find((a: Json) => a.code === 'AC-3')).toEqual({ code: 'AC-3', result: 'ng', rows: 2, failing: ['VP-LOGIC-078'] });
  expect(text(dry)).toContain('Dry run: nothing recorded.');

  const refused = await call(reviewer, 'checklist_import', { ...file(), profile: ADMIN_PROFILE });
  expect(refused.isError).toBe(true);
  expect(text(refused)).toContain('forbidden');

  const res = await call(editor, 'checklist_import', { ...file(), profile: ADMIN_PROFILE });
  expect(res.isError).toBeFalsy();
  expect((res.structuredContent as Json).recorded.updated).toHaveLength(7);
  const rows = await query<{ number: number; lastResult: string | null }>(
    `SELECT number, "lastResult" FROM "AcceptanceCriterion" WHERE "screenId" = $1 ORDER BY number`,
    [F.ord],
  );
  expect(rows.map((r) => r.lastResult)).toEqual(['ok', 'hold', 'ng', 'ok', null]);
});

test('checklist_export: from the criteria, file only when asked for, never in the text', async () => {
  const plain = await call(reviewer, 'checklist_export', { projectId: F.projectId, profile: ADMIN_PROFILE, fromAc: { screens: ['ORD_002'] } });
  expect(plain.isError).toBeFalsy();
  expect(plain.structuredContent).toMatchObject({ fileName: 'checklist-admin-cl.xlsx', sheets: ['ORD_002'], rows: 5 });
  expect((plain.structuredContent as Json).base64).toBeUndefined();

  const res = await call(reviewer, 'checklist_export', { projectId: F.projectId, profile: ADMIN_PROFILE, fromAc: {}, includeFile: true, templateBase64: fileBase64, templateSheet: 'ORD_002' });
  const sc = res.structuredContent as Json;
  expect(sc.sheets).toEqual(['ORD_002', 'PRF_003']);
  expect(text(res)).not.toContain(sc.base64.slice(0, 40));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(sc.base64, 'base64') as unknown as ArrayBuffer);
  expect(wb.getWorksheet('ORD_002')!.getCell('A9').value).toBe('ORD_002-AC-1');
  expect(wb.getWorksheet('ORD_002')!.getCell('N9').value).toBe('Spec v4 · AC-1');
  expect(wb.getWorksheet('PRF_003')!.getCell('N9').value).toBe('AC-1');

  const both = await call(reviewer, 'checklist_export', { projectId: F.projectId, profile: ADMIN_PROFILE });
  expect(both.isError).toBe(true);
  expect(text(both)).toContain('exactly one of rows or fromAc');
});

test('checklist_update: writes results into the file and returns it', async () => {
  const res = await call(reviewer, 'checklist_update', { ...file(), profile: ADMIN_PROFILE, updates: [{ id: 'VP-LOGIC-078', result: 'pass', date: '2026-11-20' }, { id: 'X-9', result: 'pass' }] });
  expect(res.isError).toBeFalsy();
  const sc = res.structuredContent as Json;
  expect(sc).toMatchObject({ updated: 1, notFound: ['X-9'] });
  expect(text(res)).toBe('Updated 1 rows.\nNot found: X-9');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(sc.base64, 'base64') as unknown as ArrayBuffer);
  expect(wb.getWorksheet('ORD_002')!.getCell('K12').value).toBe('Pass');
});

test('get_project_brief: counts and lines', async () => {
  const res = await call(reviewer, 'get_project_brief', { projectId: F.projectId });
  expect(res.isError).toBeFalsy();
  const sc = res.structuredContent as Json;
  expect(sc).toMatchObject({ openQuestions: 1, ng: 1, hold: 2, suggestedAc: 2 });
  expect(text(res)).toContain('Questions waiting for the client: 1 (Q-1)');
  expect(text(res)).toContain('Failing tests (NG): ORD_002: AC-3');
});

test('confirm_acceptance_criteria: confirms suggested ones, reports already confirmed and unknown codes; editor only', async () => {
  const refused = await call(reviewer, 'confirm_acceptance_criteria', { projectId: F.projectId, screenCode: 'ORD_002', codes: ['AC-5'] });
  expect(refused.isError).toBe(true);
  expect(text(refused)).toContain('forbidden');

  const res = await call(editor, 'confirm_acceptance_criteria', { projectId: F.projectId, screenCode: 'ORD_002', codes: ['AC-5', 'AC-1', 'AC-9', 'x'] });
  expect(res.isError).toBeFalsy();
  // Unknown codes in the order they were given (resolveAcCodes keeps input order).
  expect(res.structuredContent).toEqual({ confirmed: ['AC-5'], already: ['AC-1'], unknown: ['AC-9', 'x'] });
  const [row] = await query<{ status: string }>(`SELECT status FROM "AcceptanceCriterion" WHERE id = $1`, [`${F.ord}-ac-5`]);
  expect(row!.status).toBe('confirmed');

  const noScreen = await call(editor, 'confirm_acceptance_criteria', { projectId: F.projectId, screenCode: 'NOPE', codes: ['AC-1'] });
  expect(text(noScreen)).toContain('unknown screen code');
});

test('set_project_languages: maintainer only, validated like the settings page', async () => {
  const refused = await call(reviewer, 'set_project_languages', { projectId: F.projectId, languages: ['ja', 'en'], primaryLanguage: 'ja' });
  expect(refused.isError).toBe(true);
  expect(text(refused)).toContain('maintainer');

  const invalid = await call(editor, 'set_project_languages', { projectId: F.projectId, languages: ['en'], primaryLanguage: 'ja' });
  expect(invalid.isError).toBe(true);
  expect(text(invalid)).toContain('Change the primary language before removing "ja"');

  const res = await call(editor, 'set_project_languages', { projectId: F.projectId, languages: ['ja', 'en'], primaryLanguage: 'ja' });
  expect(res.isError).toBeFalsy();
  expect(res.structuredContent).toEqual({ languages: ['ja', 'en'], primaryLanguage: 'ja' });
  const [p] = await query<{ languages: string[]; primaryLanguage: string }>(`SELECT languages, "primaryLanguage" FROM "Project" WHERE id = $1`, [F.projectId]);
  expect(p).toEqual({ languages: ['ja', 'en'], primaryLanguage: 'ja' });
});
