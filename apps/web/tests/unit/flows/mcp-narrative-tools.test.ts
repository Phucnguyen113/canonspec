// The narrative MCP read tools (lib/mcp/narrative-tools.ts) called directly against the unit DB:
// a fake server captures each registered handler, the guard passes straight through. The HTTP
// contract (schemas, transport, usage events) is tests/mcp/narrative-read.test.ts's job; this
// pins what the handlers answer, including per-project access.
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerNarrativeReadTools, screenFlowsFor } from '@/lib/mcp/narrative-tools';
import type { ToolGuard } from '@/lib/mcp/tool-guard';
import { prisma } from '@/lib/prisma';
import {
  actorFor,
  createTestActor,
  createTestFlow,
  createTestFlowStep,
  createTestOverview,
  createTestProject,
  createTestScreen,
  createTestUser,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

type Handler = (input: Record<string, unknown>) => Promise<CallToolResult>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function toolsFor(user: { id: string; role: string }): Record<string, Handler> {
  const handlers: Record<string, Handler> = {};
  const server = { registerTool: (name: string, _config: unknown, handler: Handler) => void (handlers[name] = handler) } as unknown as McpServer;
  const guard: ToolGuard = (_name, _input, fn) => fn();
  registerNarrativeReadTools(server, guard, actorFor(user));
  return handlers;
}

const text = (r: CallToolResult) => (r.content[0] as { text: string }).text;

async function seed() {
  const project = await prisma.project.update({
    where: { id: (await createTestProject({ name: 'Hiring' })).id },
    data: { languages: ['vi', 'en'], primaryLanguage: 'vi' },
  });
  const a = await createTestScreen(project.id, { screenId: 'FLW_A', name: 'Form' });
  const b = await createTestScreen(project.id, { screenId: 'FLW_B', name: 'Done' });
  const lonely = await createTestScreen(project.id, { screenId: 'FLW_C', name: 'Lonely' });
  const overview = await createTestOverview(project.id, { body: { vi: 'Tuyển dụng', en: 'Hiring' } });
  const candidate = await createTestActor(overview.id, { name: { vi: 'Ứng viên', en: 'Candidate' }, order: 0 });
  const hr = await createTestActor(overview.id, { name: { vi: 'HR' }, order: 1 });
  const flow1 = await createTestFlow(project.id, { code: 'FL-01', name: { vi: 'Ứng tuyển', en: 'Apply' }, purpose: { vi: 'Nộp' }, order: 0 });
  const flow2 = await createTestFlow(project.id, { code: 'FL-02', name: { vi: 'Duyệt' }, purpose: { vi: 'HR duyệt' }, order: 1 });
  await createTestFlowStep(flow1.id, { order: 0, screenId: a.id, actorIds: [candidate.id], note: { vi: 'Mở form' } });
  await createTestFlowStep(flow1.id, {
    order: 1,
    title: { vi: `Nhận **email** từ [@FLW_A](spec:screen/${a.id})` },
    actorIds: [hr.id, candidate.id],
    note: { vi: `Xem [@FLW_B](spec:screen/${b.id})` },
  });
  await createTestFlowStep(flow1.id, { order: 2, screenId: b.id, note: { vi: 'Xong' } });
  await createTestFlowStep(flow2.id, { order: 0, targetLabel: 'OLD_01 Cũ', actorIds: [hr.id], note: { vi: 'Gãy' } });
  return { project, a, b, lonely, candidate, hr, flow1, flow2 };
}

describe('narrative MCP read tools', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('get_project_overview: overview, users, flows (with actorIds) and screens without a flow', async () => {
    const user = await createTestUser();
    const s = await seed();
    const r = await toolsFor(user).get_project_overview({ projectId: s.project.id });
    expect(r.isError).toBeFalsy();
    const out = r.structuredContent as Json;
    expect(out.project).toEqual({ id: s.project.id, name: 'Hiring', allowAgentAnchorConfirm: true });
    expect(out.overview).toEqual({ status: 'draft', body: 'Tuyển dụng' });
    expect(out.actors).toEqual([
      { id: s.candidate.id, name: 'Ứng viên', description: '' },
      { id: s.hr.id, name: 'HR', description: '' },
    ]);
    expect(out.flows.map((f: Json) => [f.code, f.stepCount, f.actorIds])).toEqual([
      ['FL-01', 3, [s.candidate.id, s.hr.id]],
      ['FL-02', 1, [s.hr.id]],
    ]);
    expect(out.screensWithoutFlow).toEqual([{ id: s.lonely.id, screenCode: 'FLW_C', name: 'Lonely' }]);
    expect(text(r)).toContain('not project members');

    const en = (await toolsFor(user).get_project_overview({ projectId: s.project.id, locale: 'en' })).structuredContent as Json;
    expect(en.actors.map((a: Json) => a.name)).toEqual(['Candidate', 'HR']); // HR falls back to vi
    expect(en.flows.map((f: Json) => f.name)).toEqual(['Apply', 'Duyệt']);

    const bad = await toolsFor(user).get_project_overview({ projectId: s.project.id, locale: 'fr' });
    expect(bad.isError).toBe(true);
  });

  it('list_flows filters by a user acting on at least one step', async () => {
    const user = await createTestUser();
    const s = await seed();
    const codes = async (args: Json) => ((await toolsFor(user).list_flows({ projectId: s.project.id, ...args })).structuredContent as Json).flows.map((f: Json) => f.code);
    expect(await codes({})).toEqual(['FL-01', 'FL-02']);
    expect(await codes({ actorId: s.candidate.id })).toEqual(['FL-01']);
    expect(await codes({ actorId: s.hr.id })).toEqual(['FL-01', 'FL-02']);
  });

  it('get_flow: kinds, several users per step in overview order, raw Markdown notes and titles', async () => {
    const user = await createTestUser();
    const s = await seed();
    const r = await toolsFor(user).get_flow({ flowId: s.flow1.id });
    const out = r.structuredContent as Json;
    expect(out.flow).toMatchObject({ id: s.flow1.id, code: 'FL-01', name: 'Ứng tuyển', purpose: 'Nộp' });
    expect(out.steps.map((st: Json) => [st.n, st.kind])).toEqual([[1, 'screen'], [2, 'external'], [3, 'screen']]);
    expect(out.steps[0].screen).toEqual({ id: s.a.id, screenCode: 'FLW_A', name: 'Form', status: 'draft' });
    expect(out.steps[1].actors).toEqual([
      { id: s.candidate.id, name: 'Ứng viên' },
      { id: s.hr.id, name: 'HR' },
    ]);
    expect(out.steps[1].title).toBe(`Nhận **email** từ [@FLW_A](spec:screen/${s.a.id})`);
    expect(out.steps[1].note).toBe(`Xem [@FLW_B](spec:screen/${s.b.id})`);
    expect(out.steps[2].actors).toEqual([]);

    const broken = (await toolsFor(user).get_flow({ flowId: s.flow2.id })).structuredContent as Json;
    expect(broken.steps[0]).toMatchObject({ kind: 'broken', screen: null, title: null, targetLabel: 'OLD_01 Cũ' });
  });

  it('screenFlowsFor: position and plain-text labels of the steps around the screen', async () => {
    await createTestUser();
    const s = await seed();
    expect(await screenFlowsFor(s.b.id, 'vi', 'vi')).toEqual([
      { flowId: s.flow1.id, code: 'FL-01', name: 'Ứng tuyển', status: 'draft', step: 3, total: 3, prev: 'Nhận email từ FLW_A', next: null },
    ]);
    expect(await screenFlowsFor(s.a.id, 'en', 'vi')).toEqual([
      { flowId: s.flow1.id, code: 'FL-01', name: 'Apply', status: 'draft', step: 1, total: 3, prev: null, next: 'Nhận email từ FLW_A' },
    ]);
    expect(await screenFlowsFor(s.lonely.id, 'vi', 'vi')).toEqual([]);
  });

  it('an ungranted user gets not-found, exactly like an unknown id', async () => {
    const s = await seed();
    const outsider = await createTestUser({ role: 'viewer', grantExisting: false });
    const tools = toolsFor(outsider);
    for (const [name, args, msg] of [
      ['get_project_overview', { projectId: s.project.id }, 'unknown project id'],
      ['list_flows', { projectId: s.project.id }, 'unknown project id'],
      ['get_flow', { flowId: s.flow1.id }, 'unknown flow id'],
      ['get_flow', { flowId: 'no-such-flow' }, 'unknown flow id'],
    ] as const) {
      const r = await tools[name](args);
      expect(r.isError, name).toBe(true);
      expect(text(r)).toBe(msg);
    }
  });
});
