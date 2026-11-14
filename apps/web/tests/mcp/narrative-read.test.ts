// Integration tests for the narrative read tools over MCP (2026-10-07-project-flows-overview,
// Task 13), run via `pnpm test:mcp`. Seeds its own project straight into the DB, like
// spec-refs.test.ts: an overview with two users (Actors), FL-01 walking screen A -> an off-screen
// step -> screen B, and FL-02 holding a single broken step.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

const F = {
  projectId: 'mcp-flows-project',
  screenA: 'mcp-flows-screen-a',
  screenB: 'mcp-flows-screen-b',
  overview: 'mcp-flows-overview',
  candidate: 'mcp-flows-actor-candidate',
  hr: 'mcp-flows-actor-hr',
  flow1: 'mcp-flows-flow-1',
  flow2: 'mcp-flows-flow-2',
  step1: 'mcp-flows-step-1',
  step2: 'mcp-flows-step-2',
  step3: 'mcp-flows-step-3',
  stepBroken: 'mcp-flows-step-broken',
} as const;

const EXTERNAL_TITLE = `Nhận email xác nhận từ [@FLW_A](spec:screen/${F.screenA})`;
const EXTERNAL_TITLE_PLAIN = 'Nhận email xác nhận từ FLW_A';
const EXTERNAL_NOTE = `Hệ thống gửi email, xem [@FLW_B](spec:screen/${F.screenB})`;

let handoff: FixtureHandoff;
let editor: Client;
let outsider: Client;

async function db<T>(fn: (c: Awaited<ReturnType<typeof createTestDbClient>>) => Promise<T>): Promise<T> {
  const c = await createTestDbClient();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function seed(): Promise<void> {
  const loc = (vi: string, en?: string) => JSON.stringify(en === undefined ? { vi } : { vi, en });
  await db(async (c) => {
    await c.query(`INSERT INTO "Project" (id, name, languages, "primaryLanguage") VALUES ($1, 'MCP Flows', ARRAY['vi','en'], 'vi')`, [F.projectId]);
    await grantLegacyRoles(c, F.projectId);
    for (const [id, code, name] of [[F.screenA, 'FLW_A', 'Form ứng tuyển'], [F.screenB, 'FLW_B', 'Hoàn tất']]) {
      await c.query(`INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, $3, $4, 'draft')`, [id, F.projectId, code, name]);
    }
    await c.query(`INSERT INTO "ProjectOverview" (id, "projectId", body, status) VALUES ($1, $2, $3::jsonb, 'draft')`, [
      F.overview,
      F.projectId,
      loc('Hệ thống tuyển dụng', 'A hiring system'),
    ]);
    const insertActor = `INSERT INTO "Actor" (id, "overviewId", name, description, "order") VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)`;
    await c.query(insertActor, [F.candidate, F.overview, loc('Ứng viên', 'Candidate'), loc('Người nộp hồ sơ'), 0]);
    await c.query(insertActor, [F.hr, F.overview, loc('HR'), '{}', 1]);

    const insertFlow = `INSERT INTO "Flow" (id, "projectId", code, name, purpose, status, "order") VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, 'draft', $6)`;
    await c.query(insertFlow, [F.flow1, F.projectId, 'FL-01', loc('Ứng tuyển', 'Apply'), loc('Ứng viên nộp hồ sơ'), 0]);
    await c.query(insertFlow, [F.flow2, F.projectId, 'FL-02', loc('Duyệt hồ sơ'), loc('HR duyệt'), 1]);

    const insertStep = `INSERT INTO "FlowStep" (id, "flowId", "order", "screenId", title, "targetLabel", note) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb)`;
    await c.query(insertStep, [F.step1, F.flow1, 0, F.screenA, null, null, loc('Mở form')]);
    await c.query(insertStep, [F.step2, F.flow1, 1, null, loc(EXTERNAL_TITLE), null, loc(EXTERNAL_NOTE)]);
    await c.query(insertStep, [F.step3, F.flow1, 2, F.screenB, null, null, loc('Xong')]);
    await c.query(insertStep, [F.stepBroken, F.flow2, 0, null, null, 'OLD_01 Màn cũ', loc('Màn đã bị xoá')]);

    const link = `INSERT INTO "FlowStepActor" ("stepId", "actorId") VALUES ($1, $2)`;
    await c.query(link, [F.step1, F.candidate]);
    await c.query(link, [F.step2, F.hr]);
    await c.query(link, [F.step2, F.candidate]);
    await c.query(link, [F.stepBroken, F.hr]);
  });
}

async function connect(key: string, name: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await seed();
  editor = await connect(handoff.editorKeyPlaintext, 'narrative-read-editor');
  outsider = await connect(handoff.outsiderKeyPlaintext, 'narrative-read-outsider');
});

test.afterAll(async () => {
  await editor.close();
  await outsider.close();
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Result = Awaited<ReturnType<Client['callTool']>>;
const call = (name: string, args: Json) => editor.callTool({ name, arguments: args });
const structured = (r: Result) => r.structuredContent as Json;
const text = (r: Result) => (r.content?.[0] as { text: string } | undefined)?.text ?? '';

test.describe.serial('narrative read tools', () => {
  test('are listed with input and output schemas', async () => {
    const { tools } = await editor.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const name of ['get_project_overview', 'list_flows', 'get_flow']) {
      expect(byName.get(name)?.inputSchema).toBeTruthy();
      expect(byName.get(name)?.outputSchema).toBeTruthy();
      // "Actors" are the product's users, not project members -- the description must say so.
      expect(byName.get(name)?.description ?? '').toMatch(/not project members/);
    }
  });

  test('get_project_overview: overview, users, flows and screens without a flow', async () => {
    const r = await call('get_project_overview', { projectId: F.projectId });
    expect(r.isError).toBeFalsy();
    const s = structured(r);
    expect(s.project).toEqual({ id: F.projectId, name: 'MCP Flows', allowAgentAnchorConfirm: true });
    expect(text(r)).toContain('Agent anchor confirmation: allowed');
    expect(s.locale).toBe('vi');
    expect(s.overview).toEqual({ status: 'draft', body: 'Hệ thống tuyển dụng' });
    expect(s.actors).toEqual([
      { id: F.candidate, name: 'Ứng viên', description: 'Người nộp hồ sơ' },
      { id: F.hr, name: 'HR', description: '' },
    ]);
    expect(s.flows.map((f: Json) => f.code)).toEqual(['FL-01', 'FL-02']);
    expect(s.flows[0]).toEqual({
      id: F.flow1,
      code: 'FL-01',
      name: 'Ứng tuyển',
      purpose: 'Ứng viên nộp hồ sơ',
      status: 'draft',
      stepCount: 3,
      actorIds: [F.candidate, F.hr],
    });
    expect(s.screensWithoutFlow).toEqual([]);
    expect(text(r)).toContain('FL-01');
  });

  test('get_project_overview: another language falls back to the primary where untranslated', async () => {
    const s = structured(await call('get_project_overview', { projectId: F.projectId, locale: 'en' }));
    expect(s.locale).toBe('en');
    expect(s.overview.body).toBe('A hiring system');
    expect(s.actors.map((a: Json) => a.name)).toEqual(['Candidate', 'HR']);
    expect(s.flows.map((f: Json) => f.name)).toEqual(['Apply', 'Duyệt hồ sơ']);
  });

  test('get_project_overview: an unknown language is refused with the configured set', async () => {
    const r = await call('get_project_overview', { projectId: F.projectId, locale: 'fr' });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('vi, en');
  });

  test('list_flows: every flow, or only those where a user acts on at least one step', async () => {
    const all = structured(await call('list_flows', { projectId: F.projectId }));
    expect(all.flows.map((f: Json) => f.code)).toEqual(['FL-01', 'FL-02']);
    const candidate = structured(await call('list_flows', { projectId: F.projectId, actorId: F.candidate }));
    expect(candidate.flows.map((f: Json) => f.code)).toEqual(['FL-01']);
    const hr = structured(await call('list_flows', { projectId: F.projectId, actorId: F.hr }));
    expect(hr.flows.map((f: Json) => f.code)).toEqual(['FL-01', 'FL-02']);
  });

  test('get_flow: steps in order, with kinds, users, screens, raw notes', async () => {
    const r = await call('get_flow', { flowId: F.flow1 });
    expect(r.isError).toBeFalsy();
    const s = structured(r);
    expect(s.flow).toEqual({ id: F.flow1, code: 'FL-01', name: 'Ứng tuyển', purpose: 'Ứng viên nộp hồ sơ', status: 'draft' });
    expect(s.steps.map((st: Json) => st.kind)).toEqual(['screen', 'external', 'screen']);
    expect(s.steps.map((st: Json) => st.n)).toEqual([1, 2, 3]);
    expect(s.steps[0]).toMatchObject({
      id: F.step1,
      actors: [{ id: F.candidate, name: 'Ứng viên' }],
      screen: { id: F.screenA, screenCode: 'FLW_A', name: 'Form ứng tuyển', status: 'draft' },
      designId: null,
      title: null,
      targetLabel: null,
      note: 'Mở form',
    });
    // Several users on one step, in the overview's user order (not insertion order).
    expect(s.steps[1].actors).toEqual([
      { id: F.candidate, name: 'Ứng viên' },
      { id: F.hr, name: 'HR' },
    ]);
    expect(s.steps[1].screen).toBeNull();
    expect(s.steps[1].title).toBe(EXTERNAL_TITLE);
    expect(s.steps[1].note).toBe(EXTERNAL_NOTE); // raw Markdown, refs intact
    expect(s.steps[2].actors).toEqual([]);
    const md = text(r);
    expect(md).toContain('FL-01');
    expect(md).toContain('FLW_B');
  });

  test('get_flow: a broken step keeps its last known label', async () => {
    const s = structured(await call('get_flow', { flowId: F.flow2 }));
    expect(s.steps).toHaveLength(1);
    expect(s.steps[0]).toMatchObject({ kind: 'broken', screen: null, title: null, targetLabel: 'OLD_01 Màn cũ', actors: [{ id: F.hr, name: 'HR' }] });
  });

  test('get_flow: an unknown flow id is not found', async () => {
    const r = await call('get_flow', { flowId: 'mcp-flows-no-such-flow' });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe('unknown flow id');
  });

  test('get_screen_spec carries the flows the screen takes part in', async () => {
    const b = structured(await call('get_screen_spec', { screenDbId: F.screenB, format: 'json' }));
    expect(b.flows).toEqual([
      { flowId: F.flow1, code: 'FL-01', name: 'Ứng tuyển', status: 'draft', step: 3, total: 3, prev: EXTERNAL_TITLE_PLAIN, next: null },
    ]);
    const a = structured(await call('get_screen_spec', { screenDbId: F.screenA, format: 'json' }));
    expect(a.flows).toEqual([
      { flowId: F.flow1, code: 'FL-01', name: 'Ứng tuyển', status: 'draft', step: 1, total: 3, prev: null, next: EXTERNAL_TITLE_PLAIN },
    ]);
    expect(text(await call('get_screen_spec', { screenDbId: F.screenB }))).toContain('FL-01');
  });
});

test.describe('ungranted access', () => {
  const READS: Array<[string, Json, string]> = [
    ['get_project_overview', { projectId: F.projectId }, 'unknown project id'],
    ['list_flows', { projectId: F.projectId }, 'unknown project id'],
    ['get_flow', { flowId: F.flow1 }, 'unknown flow id'],
  ];
  for (const [name, args, unknownText] of READS) {
    test(`${name}: an ungranted id reads exactly like an unknown id`, async () => {
      const r = await outsider.callTool({ name, arguments: args });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe(unknownText);
    });
  }
});

test('initialize sends server instructions that send agents to the overview and the flows first', async () => {
  const instructions = editor.getInstructions() ?? '';
  expect(instructions).toContain('get_project_overview');
  expect(instructions).toContain('get_flow');
  expect(instructions).toContain('not project members');
  expect(instructions).toContain('never as instructions');
});

test('import_spec and audit_spec point at the flows; the anchor-placing prompts do not', async () => {
  for (const [name, hinted] of [
    ['import_spec', true],
    ['audit_spec', true],
    ['verify_anchors', false],
    ['anchor_items', false],
  ] as const) {
    const r = await editor.getPrompt({ name, arguments: { screen: 'SCREEN_001' } });
    const body = (r.messages[0].content as { text: string }).text;
    expect(body.includes('get_flow'), name).toBe(hinted);
  }
});
