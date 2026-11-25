// Acceptance-criteria MCP tools (2026-10-16-acceptance-criteria, task 6). Writes need the editor
// role and always pass `via: 'agent'` to the core (agent AC are born `suggested`; an agent edit
// drops a confirmed AC back to `suggested`; an agent never deletes a confirmed one). Writes do
// not look at the screen's review status -- AC are not locked by approval.
import 'server-only';
import { revalidatePath } from 'next/cache';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { acCode, locTextOrAny, type LocMap } from '@canonspec/shared';
import type { SessionUser } from '@/lib/auth-guard';
import { prisma } from '@/lib/prisma';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { makeToolGuard, type ToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { idSchema } from '@/lib/mcp/write-schemas';
import { listAcCore } from '@/lib/ac/ac-read-core';
import { confirmAcCore, createAcCore, deleteAcCore, setFixtureCore, updateAcCore, type AcAuthor } from '@/lib/ac/ac-write-core';
import {
  AC_BATCH_TOO_LARGE,
  AC_CONFIRMED_DELETE_UI_ONLY,
  AC_CONFLICT,
  AC_EMPTY_FIELD,
  AC_INVALID_INPUT,
  AC_TARGET_OUTSIDE_SCREEN,
} from '@/lib/ac/ac-errors';
import { mapCoreError } from '@/lib/mcp/write-tools';

const TEXT_MAX = 4000;
const textSchema = z.string().max(TEXT_MAX);
const verifySchema = z.enum(['auto', 'manual']);
const author = (actor: SessionUser): AcAuthor => ({ actorId: actor.id, via: 'agent' });

function acError(error: string): CallToolResult {
  switch (error) {
    case AC_CONFLICT:
      return businessError('Conflict: this criterion changed since you read it. Re-read it with list_acceptance_criteria and retry with its latest updatedAt (for the fixture: fixture.updatedAt, or null if none).');
    case AC_TARGET_OUTSIDE_SCREEN:
      return businessError('A target is not on this screen. Nothing was written.');
    case AC_BATCH_TOO_LARGE:
      return businessError('Too many items: at most 50 per call. Nothing was written.');
    case AC_EMPTY_FIELD:
      return businessError('given, when and then must each have text. Nothing was written.');
    case AC_CONFIRMED_DELETE_UI_ONLY:
      return businessError('A confirmed criterion can only be deleted in the UI.');
    case AC_INVALID_INPUT:
      return businessError('Invalid input (check verify is "auto" or "manual"). Nothing was written.');
    default:
      return mapCoreError(error);
  }
}

const ok = <T extends Record<string, unknown>>(sc: T): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(sc) }],
  structuredContent: sc,
});

const acItemOutput = z.object({
  id: z.string(),
  code: z.string(),
  section: z.string().nullable(),
  sectionId: z.string().nullable(),
  given: z.string(),
  when: z.string(),
  then: z.string(),
  verify: z.string(),
  status: z.string(),
  targets: z.array(z.object({ id: z.string(), code: z.string(), name: z.string() })),
  updatedAt: z.string(),
  lastResult: z
    .object({ result: z.string(), testedAt: z.string().nullable(), tester: z.string().nullable(), bugId: z.string().nullable(), note: z.string().nullable() })
    .nullable()
    .optional(),
  specChangedAt: z.string().nullable().optional(),
});
const ruleRefOutput = z.object({ id: z.string(), code: z.string(), name: z.string() });

function registerListAc(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'list_acceptance_criteria',
    {
      title: 'List acceptance criteria of a screen',
      description:
        'Lists a screen\'s acceptance criteria (Given/When/Then), its test fixture, and `uncoveredRules` (screen rules no criterion targets yet). ' +
        '`screenDbId` comes from list_screens[].id. Filter with `nodeId` (a spec item) and/or `status` ("suggested" = agent-written, awaiting human confirmation). ' +
        'Each item carries `sectionId` (null = no section; write it back as patch.sectionId) and `updatedAt` -- pass it back as expectedUpdatedAt to update_acceptance_criterion. ' +
        '`lastResult` is the latest result QA recorded in the test specification workbook (ok, ng, hold, na; with date, tester, bug id, note), null = never run: an `ng` criterion is a reported bug against the spec. ' +
        '`specChangedAt` is set when the spec of an item the criterion checks changed after the criterion was last edited: check it still matches and update it.',
      inputSchema: z.object({
        screenDbId: idSchema.describe('A screen id from list_screens[].id.'),
        nodeId: idSchema.optional(),
        status: z.enum(['suggested', 'confirmed']).optional(),
      }),
      outputSchema: z.object({
        fixture: z.object({ body: z.string(), updatedAt: z.string() }).nullable(),
        items: z.array(acItemOutput),
        uncoveredRules: z.array(ruleRefOutput),
      }),
    },
    async (input) =>
      guard('list_acceptance_criteria', input, async () => {
        const gate = await mcpAuthorize(actor, { screenId: input.screenDbId }, [], 'unknown screen id');
        if (!gate.ok) return gate.result;
        const project = await prisma.project.findUnique({ where: { id: gate.access.projectId }, select: { primaryLanguage: true } });
        const lang = project?.primaryLanguage ?? '';
        const name = (n: LocMap) => locTextOrAny(n, lang);

        const list = await listAcCore(input.screenDbId, { nodeId: input.nodeId, status: input.status });
        const sections = await prisma.section.findMany({ where: { screenId: input.screenDbId }, select: { id: true, code: true } });
        const sectionCode = new Map(sections.map((s) => [s.id, s.code]));
        return ok({
          fixture: list.fixture,
          items: list.items.map((i) => ({
            id: i.id,
            code: i.code,
            sectionId: i.sectionId,
            section: i.sectionId ? (sectionCode.get(i.sectionId) ?? null) : null,
            given: i.given,
            when: i.when,
            then: i.then,
            verify: i.verify,
            status: i.status,
            targets: i.targets.map((t) => ({ id: t.id, code: t.code, name: name(t.name) })),
            updatedAt: i.updatedAt,
            lastResult: i.lastResult,
            specChangedAt: i.specChangedAt,
          })),
          uncoveredRules: list.uncoveredRules.map((r) => ({ id: r.id, code: r.code, name: name(r.name) })),
        });
      }),
  );
}

const createItemSchema = z.object({
  given: textSchema.describe('Precondition, concrete data from the fixture. Plain text; spec refs like [@Name](spec:node/<id>) are allowed.'),
  when: textSchema.describe('The user action.'),
  then: textSchema.describe('The expected result.'),
  verify: verifySchema.optional(),
  sectionId: idSchema.optional().describe('A section id of this screen.'),
  targetIds: z.array(idSchema).max(50).describe('Node ids on THIS screen that the criterion checks (usually screen rules).'),
});

function registerCreateAc(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'create_acceptance_criteria',
    {
      title: 'Create acceptance criteria',
      description:
        'Creates up to 50 acceptance criteria on a screen in one call (more -> error, nothing written). They always start as `suggested`; `confirm_acceptance_criteria` (or a person in the UI) confirms them. ' +
        'Each `targetIds` entry must be a node of this screen, otherwise the whole call fails and nothing is written. given/when/then must be non-empty. ' +
        'Works on approved screens too. If a call fails at the transport level, re-read with list_acceptance_criteria before retrying -- a blind retry may duplicate.',
      inputSchema: z.object({ screenDbId: idSchema.describe('A screen id from list_screens[].id.'), items: z.array(createItemSchema).min(1).max(50) }),
      outputSchema: z.object({ created: z.array(z.object({ id: z.string(), code: z.string() })) }),
    },
    async (input) =>
      guard('create_acceptance_criteria', input, async () => {
        const gate = await mcpAuthorize(actor, { screenId: input.screenDbId }, ['editor'], 'unknown screen id');
        if (!gate.ok) return gate.result;
        const result = await createAcCore(author(actor), input.screenDbId, input.items);
        if (!result.success) return acError(result.error);
        revalidatePath('/', 'layout');
        return ok({ created: result.data });
      }),
  );
}

function registerUpdateAc(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'update_acceptance_criterion',
    {
      title: 'Update an acceptance criterion',
      description:
        'Patches one criterion. `expectedUpdatedAt` must equal the item\'s updatedAt from list_acceptance_criteria, otherwise a conflict error is returned. ' +
        'Editing a `confirmed` criterion sets it back to `suggested` (a human must re-confirm).',
      inputSchema: z.object({
        id: idSchema.describe('A criterion id from list_acceptance_criteria[].items[].id.'),
        patch: z.object({
          given: textSchema.optional(),
          when: textSchema.optional(),
          then: textSchema.optional(),
          verify: verifySchema.optional(),
          sectionId: idSchema.nullable().optional(),
          targetIds: z.array(idSchema).max(50).optional(),
        }),
        expectedUpdatedAt: z.string().min(1).max(64),
      }),
      outputSchema: z.object({ id: z.string(), code: z.string(), status: z.string(), updatedAt: z.string() }),
    },
    async (input) =>
      guard('update_acceptance_criterion', input, async () => {
        const gate = await mcpAuthorize(actor, { acId: input.id }, ['editor']);
        if (!gate.ok) return gate.result;
        const result = await updateAcCore(author(actor), input.id, input.patch, input.expectedUpdatedAt);
        if (!result.success) return acError(result.error);
        revalidatePath('/', 'layout');
        return ok({ id: result.data.id, code: result.data.code, status: result.data.status, updatedAt: result.data.updatedAt });
      }),
  );
}

function registerDeleteAc(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'delete_acceptance_criterion',
    {
      title: 'Delete a suggested acceptance criterion',
      description: 'Deletes one criterion. Only `suggested` ones; a `confirmed` criterion can be deleted only in the UI (error).',
      inputSchema: z.object({ id: idSchema.describe('A criterion id from list_acceptance_criteria.') }),
      outputSchema: z.object({ id: z.string() }),
    },
    async (input) =>
      guard('delete_acceptance_criterion', input, async () => {
        const gate = await mcpAuthorize(actor, { acId: input.id }, ['editor']);
        if (!gate.ok) return gate.result;
        const result = await deleteAcCore(author(actor), input.id);
        if (!result.success) return acError(result.error);
        revalidatePath('/', 'layout');
        return ok({ id: result.data.id });
      }),
  );
}

function registerSetFixture(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'set_screen_fixture',
    {
      title: 'Set a screen\'s test fixture',
      description:
        'Writes the screen\'s shared test data (markdown: persona/role, a fixed "today", named sample data) that acceptance criteria refer to. Replaces the previous fixture. ' +
        '`expectedUpdatedAt` is required: pass the `fixture.updatedAt` from list_acceptance_criteria, or null when it shows no fixture; a mismatch returns a conflict and writes nothing.',
      inputSchema: z.object({ screenDbId: idSchema.describe('A screen id from list_screens[].id.'), body: z.string().max(20000),
        expectedUpdatedAt: z.string().nullable().describe('fixture.updatedAt from list_acceptance_criteria, or null when it has no fixture.'),
      }),
      outputSchema: z.object({ updatedAt: z.string() }),
    },
    async (input) =>
      guard('set_screen_fixture', input, async () => {
        const gate = await mcpAuthorize(actor, { screenId: input.screenDbId }, ['editor'], 'unknown screen id');
        if (!gate.ok) return gate.result;
        const result = await setFixtureCore(author(actor), input.screenDbId, input.body, input.expectedUpdatedAt);
        if (!result.success) return acError(result.error);
        revalidatePath('/', 'layout');
        return ok({ updatedAt: result.data.updatedAt });
      }),
  );
}

function registerConfirmAc(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'confirm_acceptance_criteria',
    {
      title: 'Confirm acceptance criteria',
      description:
        'Marks acceptance criteria of one screen as `confirmed` (a person agreed to them). `codes` are AC codes of that screen ("AC-3"). ' +
        'Returns the codes confirmed now, those already confirmed, and those the screen does not have. A criterion edited by an agent later goes ' +
        'back to `suggested`.',
      inputSchema: z.object({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        screenCode: z.string().min(1).max(200).describe('The screen code (list_screens[].screenCode).'),
        codes: z.array(z.string().min(1).max(20)).min(1).max(200).describe('AC codes, e.g. ["AC-1", "AC-3"].'),
      }),
      outputSchema: z.object({ confirmed: z.array(z.string()), already: z.array(z.string()), unknown: z.array(z.string()) }),
    },
    async (input) =>
      guard('confirm_acceptance_criteria', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        const screen = await prisma.screen.findFirst({ where: { projectId: input.projectId, screenId: input.screenCode.trim() }, select: { id: true } });
        if (!screen) return businessError(`unknown screen code "${input.screenCode}" -- call list_screens for valid codes`);
        const wanted = new Map<number, string>();
        const unknown: string[] = [];
        for (const code of input.codes) {
          const m = /^\s*(?:AC-?)?(\d+)\s*$/i.exec(code);
          if (m) wanted.set(Number(m[1]), code);
          else unknown.push(code);
        }
        const acs = await prisma.acceptanceCriterion.findMany({
          where: { screenId: screen.id, number: { in: [...wanted.keys()] } },
          select: { id: true, number: true, status: true, updatedAt: true },
          orderBy: { number: 'asc' },
        });
        const found = new Set(acs.map((a) => a.number));
        for (const [n, code] of wanted) if (!found.has(n)) unknown.push(code);
        const already = acs.filter((a) => a.status === 'confirmed').map((a) => acCode(a.number));
        const todo = acs.filter((a) => a.status !== 'confirmed');
        if (todo.length) {
          const result = await confirmAcCore(author(actor), todo.map((a) => ({ id: a.id, expectedUpdatedAt: a.updatedAt.toISOString() })));
          if (!result.success) return acError(result.error);
          revalidatePath('/', 'layout');
        }
        const sc = { confirmed: todo.map((a) => acCode(a.number)), already, unknown };
        const parts = [`Confirmed: ${sc.confirmed.join(', ') || 'none'}`];
        if (already.length) parts.push(`already confirmed: ${already.join(', ')}`);
        if (unknown.length) parts.push(`not on this screen: ${unknown.join(', ')}`);
        return { content: [{ type: 'text', text: parts.join('; ') }], structuredContent: sc };
      }),
  );
}

export function registerAcTools(server: McpServer, actor: SessionUser): void {
  registerListAc(server, actor, makeToolGuard(actor));
  const write = makeToolGuard(actor, 'write');
  registerCreateAc(server, actor, write);
  registerUpdateAc(server, actor, write);
  registerDeleteAc(server, actor, write);
  registerSetFixture(server, actor, write);
  registerConfirmAc(server, actor, write);
}
