// Integration tests for the narrative write tools over MCP (2026-10-07-project-flows-overview,
// Task 14), run via `pnpm test:mcp`. Seeds a bare project (two screens, no overview, no flows)
// and builds the narrative through the tools themselves, reading it back with the Task 13 reads.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

const F = {
  projectId: 'mcp-flows-write-project',
  otherProjectId: 'mcp-flows-write-other',
  screenA: 'mcp-flows-write-screen-a',
  screenB: 'mcp-flows-write-screen-b',
  foreignScreen: 'mcp-flows-write-foreign-screen',
} as const;

const WRITE_TOOLS = ['create_flow', 'update_flow', 'set_flow_steps', 'update_project_overview', 'upsert_actor', 'submit_flow_for_review'];

let handoff: FixtureHandoff;
let editor: Client;
let reviewer: Client;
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
  await db(async (c) => {
    for (const id of [F.projectId, F.otherProjectId]) {
      await c.query(`INSERT INTO "Project" (id, name, languages, "primaryLanguage") VALUES ($1, 'MCP Flows Write', ARRAY['vi','en'], 'vi')`, [id]);
      await grantLegacyRoles(c, id);
    }
    const insertScreen = `INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, $3, $4, 'draft')`;
    await c.query(insertScreen, [F.screenA, F.projectId, 'FLW_WA', 'Đăng ký']);
    await c.query(insertScreen, [F.screenB, F.projectId, 'FLW_WB', 'Hoàn tất']);
    await c.query(insertScreen, [F.foreignScreen, F.otherProjectId, 'FLW_WX', 'Khác']);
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
  editor = await connect(handoff.editorKeyPlaintext, 'narrative-write-editor');
  reviewer = await connect(handoff.reviewerKeyPlaintext, 'narrative-write-reviewer');
  outsider = await connect(handoff.outsiderKeyPlaintext, 'narrative-write-outsider');
});

test.afterAll(async () => {
  await editor.close();
  await reviewer.close();
  await outsider.close();
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Result = Awaited<ReturnType<Client['callTool']>>;
const call = (name: string, args: Json) => editor.callTool({ name, arguments: args });
const structured = (r: Result) => r.structuredContent as Json;
const text = (r: Result) => (r.content?.[0] as { text: string } | undefined)?.text ?? '';
const both = (vi: string, en: string) => ({ vi, en });

test.describe.serial('narrative write tools', () => {
  let flowId = '';
  let candidateId = '';
  let hrId = '';

  test('are listed with input and output schemas, and say users are not project members', async () => {
    const { tools } = await editor.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const name of WRITE_TOOLS) {
      expect(byName.get(name)?.inputSchema, name).toBeTruthy();
      expect(byName.get(name)?.outputSchema, name).toBeTruthy();
    }
    for (const name of ['set_flow_steps', 'upsert_actor']) expect(byName.get(name)?.description ?? '').toMatch(/not project members/);
    expect(byName.get('set_flow_steps')?.description ?? '').toMatch(/payment gateway/);
  });

  test('a reviewer cannot create a flow; an outsider sees an unknown project', async () => {
    const r = await reviewer.callTool({ name: 'create_flow', arguments: { projectId: F.projectId, name: both('Đăng ký', 'Sign up') } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^forbidden:/);
    const o = await outsider.callTool({ name: 'create_flow', arguments: { projectId: F.projectId, name: both('Đăng ký', 'Sign up') } });
    expect(o.isError).toBe(true);
    expect(text(o)).toBe('unknown project id');
  });

  test('create_flow: every project language is required, then FL-01 is minted', async () => {
    const half = await call('create_flow', { projectId: F.projectId, name: { vi: 'Đăng ký' } });
    expect(half.isError).toBe(true);
    expect(text(half)).toContain('missing en');

    const r = await call('create_flow', { projectId: F.projectId, name: both('Đăng ký', 'Sign up') });
    expect(r.isError).toBeFalsy();
    const s = structured(r);
    expect(s.flow.code).toBe('FL-01');
    flowId = s.flow.id;
  });

  test('update_flow: patches purpose, reports a broken ref, refuses an unknown language', async () => {
    const r = await call('update_flow', { flowId, purpose: { vi: 'Người dùng tạo tài khoản, xem [@X](spec:screen/no-such-screen)' } });
    expect(r.isError).toBeFalsy();
    expect(structured(r)).toEqual({ flowId, brokenRefs: [{ key: 'screen:no-such-screen', label: 'X' }] });

    const fixed = await call('update_flow', { flowId, purpose: both('Người dùng tạo tài khoản', 'A user creates an account') });
    expect(structured(fixed)).toEqual({ flowId });

    const bad = await call('update_flow', { flowId, name: { fr: 'Inscription' } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain('not a language this project writes in: fr');
  });

  test('upsert_actor: creates without an id, updates with one', async () => {
    const created = await call('upsert_actor', { projectId: F.projectId, name: both('Ứng viên', 'Candidate'), description: both('Người nộp hồ sơ', 'Applies') });
    expect(created.isError).toBeFalsy();
    expect(structured(created)).toMatchObject({ created: true });
    candidateId = structured(created).actorId;

    const hr = await call('upsert_actor', { projectId: F.projectId, name: both('HR', 'HR') });
    hrId = structured(hr).actorId;

    const noName = await call('upsert_actor', { projectId: F.projectId, description: both('x', 'x') });
    expect(noName.isError).toBe(true);

    const updated = await call('upsert_actor', {
      projectId: F.projectId,
      actorId: hrId,
      name: { en: 'Recruiter' },
      description: { vi: 'Tuyển dụng, xem [@?](spec:flow/missing-flow)' },
    });
    expect(structured(updated)).toEqual({ actorId: hrId, created: false, brokenRefs: [{ key: 'flow:missing-flow', label: '?' }] });
    const overview = structured(await call('get_project_overview', { projectId: F.projectId, locale: 'en' }));
    expect(overview.actors.map((a: Json) => a.name)).toEqual(['Candidate', 'Recruiter']);
  });

  test("upsert_actor: another project's user is not found and nothing is written", async () => {
    const foreign = structured(await call('upsert_actor', { projectId: F.otherProjectId, name: both('Khách', 'Guest') }));
    const r = await call('upsert_actor', { projectId: F.projectId, actorId: foreign.actorId, name: { en: 'Hijacked' } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^not found/);
    const other = structured(await call('get_project_overview', { projectId: F.otherProjectId, locale: 'en' }));
    expect(other.actors).toEqual([{ id: foreign.actorId, name: 'Guest', description: '' }]);
    const own = structured(await call('get_project_overview', { projectId: F.projectId }));
    expect(own.actors.map((a: Json) => a.id)).toEqual([candidateId, hrId]);
  });

  test('update_project_overview: writes the body and reports broken refs', async () => {
    const r = await call('update_project_overview', {
      projectId: F.projectId,
      body: both(`Hệ thống tuyển dụng, bắt đầu ở [@FLW_WA](spec:screen/${F.screenA}) [@?](spec:flow/nope)`, 'A hiring system'),
    });
    expect(r.isError).toBeFalsy();
    expect(structured(r)).toEqual({ projectId: F.projectId, status: 'draft', brokenRefs: [{ key: 'flow:nope', label: '?' }] });
    const overview = structured(await call('get_project_overview', { projectId: F.projectId, locale: 'en' }));
    expect(overview.overview.body).toBe('A hiring system');
  });

  test('set_flow_steps: three steps in order, read back by get_flow', async () => {
    const r = await call('set_flow_steps', {
      flowId,
      steps: [
        { kind: 'screen', screenDbId: F.screenA, actorIds: [candidateId], note: both('Điền form', 'Fill in the form') },
        { kind: 'external', title: both('Email xác nhận', 'Confirmation email'), actorIds: [hrId, candidateId], note: both('Hệ thống gửi [@?](spec:node/ghost)', 'The system sends it') },
        { kind: 'screen', screenDbId: F.screenB, note: both('Xong', 'Done') },
      ],
    });
    expect(r.isError).toBeFalsy();
    const s = structured(r);
    expect(s.flowId).toBe(flowId);
    expect(s.steps.map((st: Json) => st.kind)).toEqual(['screen', 'external', 'screen']);
    expect(s.brokenRefs).toEqual([{ key: 'node:ghost', label: '?' }]);

    const flow = structured(await call('get_flow', { flowId }));
    expect(flow.steps.map((st: Json) => [st.n, st.kind, st.screen?.id ?? null, st.actors.map((a: Json) => a.id)])).toEqual([
      [1, 'screen', F.screenA, [candidateId]],
      [2, 'external', null, [candidateId, hrId]],
      [3, 'screen', F.screenB, []],
    ]);
    expect(flow.steps[1].title).toBe('Email xác nhận');
  });

  test('set_flow_steps: a foreign screen refuses the whole list and keeps the old steps', async () => {
    const r = await call('set_flow_steps', { flowId, steps: [{ kind: 'screen', screenDbId: F.foreignScreen }] });
    expect(r.isError).toBe(true);
    const flow = structured(await call('get_flow', { flowId }));
    expect(flow.steps).toHaveLength(3);
  });

  test('set_flow_steps: a new external step needs a primary-language title; unknown languages are refused', async () => {
    const noPrimary = await call('set_flow_steps', { flowId, steps: [{ kind: 'external', title: { en: 'English only' } }] });
    expect(noPrimary.isError).toBe(true);
    expect(text(noPrimary)).toContain('needs a title in');
    const fr = await call('set_flow_steps', { flowId, steps: [{ kind: 'external', title: { vi: 'x', fr: 'x' } }] });
    expect(fr.isError).toBe(true);
    expect(text(fr)).toContain('not a language this project writes in: fr');
    expect(structured(await call('get_flow', { flowId })).steps).toHaveLength(3);
  });

  test('set_flow_steps: a vi-only round trip reorders and edits without losing the English text', async () => {
    const before = structured(await call('get_flow', { flowId }));
    const [s1, s2, s3] = before.steps.map((st: Json) => st.id);
    const r = await call('set_flow_steps', {
      flowId,
      steps: [{ stepId: s3 }, { stepId: s1, note: { vi: 'Điền form đăng ký' } }, { stepId: s2, title: { vi: 'Email xác nhận tài khoản' } }],
    });
    expect(r.isError).toBeFalsy();
    expect(structured(r).steps.map((st: Json) => st.id)).toEqual([s3, s1, s2]);

    const en = structured(await call('get_flow', { flowId, locale: 'en' }));
    expect(en.steps.map((st: Json) => [st.id, st.title, st.note, st.actors.map((a: Json) => a.id), st.untranslated])).toEqual([
      [s3, null, 'Done', [], []],
      [s1, null, 'Fill in the form', [candidateId], []],
      [s2, 'Confirmation email', 'The system sends it', [candidateId, hrId], []],
    ]);
    const vi = structured(await call('get_flow', { flowId }));
    expect(vi.steps[1].note).toBe('Điền form đăng ký');
    expect(vi.steps[2].title).toBe('Email xác nhận tài khoản');
  });

  test('get_flow names the texts that fell back to the primary language', async () => {
    const ids = structured(await call('get_flow', { flowId })).steps.map((st: Json) => ({ stepId: st.id }));
    await call('set_flow_steps', { flowId, steps: [...ids, { kind: 'external', title: { vi: 'Chỉ tiếng Việt' }, note: { vi: 'Ghi chú' } }] });
    const en = structured(await call('get_flow', { flowId, locale: 'en' }));
    expect(en.steps[3]).toMatchObject({ title: 'Chỉ tiếng Việt', note: 'Ghi chú', untranslated: ['title', 'note'] });
    expect(structured(await call('get_flow', { flowId })).steps[3].untranslated).toEqual([]);
    // Back to the three steps. Leaving the new step out is refused (naming it); deleteStepIds removes it.
    const newId = en.steps[3].id;
    const leftOut = await call('set_flow_steps', { flowId, steps: ids });
    expect(leftOut.isError).toBe(true);
    expect(text(leftOut)).toContain(`1 step(s) of this flow are neither listed nor in deleteStepIds: ${newId}`);
    expect(structured(await call('get_flow', { flowId })).steps).toHaveLength(4);
    const removed = await call('set_flow_steps', { flowId, steps: ids, deleteStepIds: [newId] });
    expect(removed.isError).toBeFalsy();
    expect(structured(removed).steps.map((st: Json) => st.id)).toEqual(ids.map((x: Json) => x.stepId));
  });

  test('set_flow_steps: re-sending a screen step without designDbId keeps its design; null clears it', async () => {
    const designId = 'mcp-flows-write-design-a';
    await db((c) =>
      c.query(`INSERT INTO "Design" (id, "screenId", label, "order", "backgroundImage", width, height) VALUES ($1, $2, 'Main', 0, '/x.png', 10, 10)`, [
        designId,
        F.screenA,
      ]),
    );
    const steps = structured(await call('get_flow', { flowId })).steps;
    const screenStep = steps.find((st: Json) => st.screen?.id === F.screenA).id;
    const rest = steps.filter((st: Json) => st.id !== screenStep).map((st: Json) => ({ stepId: st.id }));
    const designOf = async () => structured(await call('get_flow', { flowId })).steps.find((st: Json) => st.id === screenStep).designId;

    await call('set_flow_steps', { flowId, steps: [{ stepId: screenStep, kind: 'screen', screenDbId: F.screenA, designDbId: designId }, ...rest] });
    expect(await designOf()).toBe(designId);
    const resent = await call('set_flow_steps', { flowId, steps: [{ stepId: screenStep, kind: 'screen', screenDbId: F.screenA }, ...rest] });
    expect(resent.isError).toBeFalsy();
    expect(await designOf()).toBe(designId);
    const cleared = await call('set_flow_steps', { flowId, steps: [{ stepId: screenStep, kind: 'screen', screenDbId: F.screenA, designDbId: null }, ...rest] });
    expect(cleared.isError).toBeFalsy();
    expect(await designOf()).toBeNull();
    // Restore the original order (the screen step first).
    await call('set_flow_steps', { flowId, steps: steps.map((st: Json) => ({ stepId: st.id })) });
  });

  test('set_flow_steps: a broken step is kept by stepId, and only deleteStepIds removes it', async () => {
    const brokenId = 'mcp-flows-write-broken-step';
    await db((c) =>
      c.query(`INSERT INTO "FlowStep" (id, "flowId", "order", "targetLabel", note) VALUES ($1, $2, 9, 'OLD_01 Màn cũ', $3::jsonb)`, [
        brokenId,
        flowId,
        JSON.stringify({ vi: 'Màn đã xoá' }),
      ]),
    );
    const ids = structured(await call('get_flow', { flowId })).steps.map((st: Json) => st.id).filter((id: string) => id !== brokenId);

    const dropped = await call('set_flow_steps', { flowId, steps: ids.map((stepId: string) => ({ stepId })) });
    expect(dropped.isError).toBe(true);
    expect(text(dropped)).toContain(`neither listed nor in deleteStepIds: ${brokenId}`);

    const kept = await call('set_flow_steps', { flowId, steps: [{ stepId: brokenId }, ...ids.map((stepId: string) => ({ stepId }))] });
    expect(kept.isError).toBeFalsy();
    const flow = structured(await call('get_flow', { flowId }));
    expect(flow.steps[0]).toMatchObject({ id: brokenId, kind: 'broken', targetLabel: 'OLD_01 Màn cũ', note: 'Màn đã xoá' });

    const acked = await call('set_flow_steps', { flowId, steps: ids.map((stepId: string) => ({ stepId })), deleteStepIds: [brokenId] });
    expect(acked.isError).toBeFalsy();
    expect(structured(acked).steps.map((st: Json) => st.id)).toEqual(ids);
  });

  test('submit_flow_for_review: unapproved screens need acknowledgeIncomplete', async () => {
    const reviewerTry = await reviewer.callTool({ name: 'submit_flow_for_review', arguments: { flowId } });
    expect(reviewerTry.isError).toBe(true);
    expect(text(reviewerTry)).toBe('Your role does not allow this transition.');

    const r = await call('submit_flow_for_review', { flowId });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('submit_needs_ack');

    const acked = await call('submit_flow_for_review', { flowId, acknowledgeIncomplete: true });
    expect(acked.isError).toBeFalsy();
    expect(structured(acked)).toEqual({ flowId, status: 'review' });
  });

  test('an approved flow refuses every content write', async () => {
    await db((c) => c.query(`UPDATE "Flow" SET status = 'approved' WHERE id = $1`, [flowId]));
    const all = structured(await call('get_flow', { flowId })).steps.map((st: Json) => st.id);
    const steps = await call('set_flow_steps', { flowId, steps: [], deleteStepIds: all });
    expect(steps.isError).toBe(true);
    expect(text(steps)).toContain('approved');
    const update = await call('update_flow', { flowId, name: { vi: 'Khác' } });
    expect(update.isError).toBe(true);
    // The agent's wording (narrative-lock.ts NARRATIVE_LOCKED_MCP_MESSAGE), not the app's "reopen it".
    expect(text(update)).toBe('This is approved. Ask the person first; to change it, put it in a change request (`create_change_request`), or a person reopens it in the app.');
    expect(structured(await call('get_flow', { flowId })).steps).toHaveLength(3);
  });

  test('an approved overview refuses the body and its users', async () => {
    await db((c) => c.query(`UPDATE "ProjectOverview" SET status = 'approved' WHERE "projectId" = $1`, [F.projectId]));
    const body = await call('update_project_overview', { projectId: F.projectId, body: { vi: 'Khác' } });
    expect(body.isError).toBe(true);
    expect(text(body)).toContain('approved');
    const actor = await call('upsert_actor', { projectId: F.projectId, actorId: candidateId, name: { vi: 'Khác' } });
    expect(actor.isError).toBe(true);
    expect(text(actor)).toContain('approved');
  });
});
