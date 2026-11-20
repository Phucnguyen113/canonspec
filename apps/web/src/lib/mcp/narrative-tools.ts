// Read tools for the project narrative (2026-10-07-project-flows-overview, Task 13): the project
// overview, its users (Actors) and its business flows, so an agent can learn what a project is
// for and which journeys a screen belongs to before it implements that screen. Read-only, like
// tools.ts; the loaders are the same ones the /guide page, the flow reader and the screen view
// use, so the agent and a person reading the app see the same flows in the same order.
//
// Write tools (Task 14) follow write-tools.ts's shape: mcpAuthorize with the editor role (submit
// leaves the role to the review core, like the UI), language check, core, mapCoreError,
// revalidate, brokenRefs for any text that may carry refs. The approved-lock lives in the cores.
//
// Naming: the schema calls them Actors, the UI calls them "Người dùng" / "User". Either way they
// are the PRODUCT's user types (Candidate, HR, Admin, System...), never the people on the project
// -- every description below says so, because "actor" reads like "who did this" to an agent.
import 'server-only';
import { revalidatePath } from 'next/cache';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { SessionUser } from '@/lib/auth-guard';
import { specMarkdownToText } from '@/lib/export/render-flow-html';
import { loadFlowPage } from '@/lib/flows/load-flow';
import { loadGuide, type GuideData } from '@/lib/flows/load-guide';
import { loadScreenFlows, type ScreenFlowStep } from '@/lib/flows/screen-flows';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { changeRequestAnnotationSchema, idSchema, resolveReadLanguage } from '@/lib/mcp/read-shared';
import { changeRequestAnnotation, changeRequestAnnotations } from '@/lib/change-request/read';
import { prisma } from '@/lib/prisma';
import type { ToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { brokenRefsFor, brokenRefsSchema, checkLocLanguages, mapCoreError } from '@/lib/mcp/write-tools';
import { locSchema, logicLocSchema, proseFieldSchema } from '@/lib/mcp/write-schemas';
import { createFlowCore, setFlowStepsCore, updateFlowCore, type FlowStepSync } from '@/lib/spec-write/flows-core';
import { createActorCore, updateActorCore, updateOverviewCore } from '@/lib/spec-write/overview-core';
import { loadFlowReadiness, transitionFlowStatusCore } from '@/lib/spec-write/narrative-review-core';
import { SUBMIT_BLOCKED_ERROR, SUBMIT_NEEDS_ACK_ERROR, flowStepKind, locHasText, locText, type LocMap } from '@canonspec/shared';

const USERS_ARE_ROLES =
  '"Actors" are the users of the product being specified -- its user types / business roles, e.g. Candidate, HR, ' +
  'Admin, System (the app UI calls them "Người dùng" / "User"). They are not project members and have nothing to do ' +
  'with who may edit this project.';

const localeInput = z
  .string()
  .optional()
  .describe("Which of the project's spec languages to read in. Defaults to the project's primary language; untranslated text falls back to it.");

/** Text in the asked language, else the primary, else ''. Verbatim -- Markdown and refs intact. */
function pickText(loc: LocMap | null | undefined, language: string, primaryLanguage: string): string {
  if (!loc) return '';
  return locText(loc, language) ?? locText(loc, primaryLanguage) ?? '';
}

/** Which of `fields` read in `language` fell back to the primary language (has primary text, none in `language`). */
function untranslatedFields<K extends string>(fields: Record<K, LocMap | null | undefined>, language: string, primaryLanguage: string): K[] {
  if (language === primaryLanguage) return [];
  return (Object.keys(fields) as K[]).filter((k) => {
    const loc = fields[k];
    return !!loc && !locHasText(loc, language) && locHasText(loc, primaryLanguage);
  });
}

/** A step as one line of plain text -- the same label the screen view's flow panel shows: the
 * screen for a screen step, the title (refs read by their label) for an off-screen step, the
 * remembered label for a broken one. */
function stepLabel(step: ScreenFlowStep, language: string, primaryLanguage: string): string {
  if (step.title) return specMarkdownToText(pickText(step.title, language, primaryLanguage), (_kind, _id, label) => label);
  if (step.screenCode) return [step.screenCode, step.screenName].filter(Boolean).join(' ');
  return step.targetLabel ?? '';
}

// ---- flows on get_screen_spec ----------------------------------------------------------------

export const screenFlowsOutputSchema = z
  .array(
    z.object({
      flowId: z.string(),
      code: z.string(),
      name: z.string(),
      status: z.string(),
      step: z.number().describe('1-based position of this screen in the flow (its first occurrence).'),
      total: z.number(),
      prev: z.string().nullable().describe('The step before, as a one-line label; null at the start.'),
      next: z.string().nullable().describe('The step after, as a one-line label; null at the end.'),
    }),
  )
  .optional()
  .describe('Every business flow this screen is a step of. Read the whole flow with get_flow({ flowId }).');

export type ScreenFlowSummary = NonNullable<z.infer<typeof screenFlowsOutputSchema>>[number];

/** For get_screen_spec. The caller has already authorized the screen; flows never cross projects
 * (a step's screen and its flow share a project), so nothing here widens what the caller sees. */
export async function screenFlowsFor(screenDbId: string, language: string, primaryLanguage: string): Promise<ScreenFlowSummary[]> {
  const { entries } = await loadScreenFlows(screenDbId);
  return entries.map((e) => ({
    flowId: e.flowId,
    code: e.code,
    name: pickText(e.name, language, primaryLanguage),
    status: e.status,
    step: e.position.index + 1,
    total: e.position.total,
    prev: e.position.prev ? stepLabel(e.position.prev, language, primaryLanguage) : null,
    next: e.position.next ? stepLabel(e.position.next, language, primaryLanguage) : null,
  }));
}

export function renderScreenFlowsMarkdown(flows: ScreenFlowSummary[]): string {
  if (flows.length === 0) return '';
  const lines = ['## Flows', ''];
  for (const f of flows) {
    const around = [f.prev ? `after: ${f.prev}` : null, f.next ? `before: ${f.next}` : null].filter(Boolean).join(' · ');
    lines.push(`- ${f.code} ${f.name} [${f.status}] -- step ${f.step} of ${f.total}${around ? ` (${around})` : ''} \`flow:${f.flowId}\``);
  }
  return lines.join('\n');
}

// ---- shared flow summary ---------------------------------------------------------------------

const flowSummarySchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  purpose: z.string(),
  status: z.string(),
  stepCount: z.number(),
  actorIds: z.array(z.string()).describe('The users (actors[].id) acting in at least one step, first appearance first.'),
  changeRequest: changeRequestAnnotationSchema.optional(),
});
type FlowSummary = z.infer<typeof flowSummarySchema>;

async function flowSummaries(guide: GuideData, language: string): Promise<FlowSummary[]> {
  const primary = guide.project.primaryLanguage;
  const held = await changeRequestAnnotations(prisma, 'flow', guide.flows.map((f) => f.id));
  return guide.flows.map((f) => ({
    id: f.id,
    code: f.code,
    name: pickText(f.name, language, primary),
    purpose: pickText(f.purpose, language, primary),
    status: f.status,
    stepCount: f.stepCount,
    actorIds: f.actorIds,
    ...(held.has(f.id) ? { changeRequest: held.get(f.id) } : {}),
  }));
}

function renderFlowList(flows: FlowSummary[], actorName: (id: string) => string): string[] {
  if (flows.length === 0) return ['(no flows yet)'];
  return flows.map((f) => {
    const users = f.actorIds.length ? ` · users: ${f.actorIds.map(actorName).join(', ')}` : '';
    const purpose = f.purpose ? `\n  ${f.purpose.replace(/\n/g, '\n  ')}` : '';
    const inCr = f.changeRequest ? ` · in ${f.changeRequest.code} (${f.changeRequest.status}), not approved yet` : '';
    return `- ${f.code} ${f.name} [${f.status}] -- ${f.stepCount} step(s)${users}${inCr} \`flowId: ${f.id}\`${purpose}`;
  });
}

// ---- get_project_overview / list_flows -------------------------------------------------------

const projectInput = z.object({
  projectId: idSchema.describe('A project id from list_projects[].id.'),
  locale: localeInput,
});

const actorSchema = z.object({ id: z.string(), name: z.string(), description: z.string() });

const overviewOutputSchema = z.object({
  project: z.object({
    id: z.string(),
    name: z.string(),
    allowAgentAnchorConfirm: z.boolean().describe('Whether confirm_anchors may confirm agent-reviewed anchors in this project.'),
  }),
  locale: z.string(),
  overview: z
    .object({ status: z.string(), body: z.string().describe('Markdown; may contain spec refs `[@label](spec:<kind>/<id>)`.') })
    .nullable()
    .describe('null when nobody has written an overview yet.'),
  actors: z.array(actorSchema).describe(USERS_ARE_ROLES),
  flows: z.array(flowSummarySchema),
  screensWithoutFlow: z.array(z.object({ id: z.string(), screenCode: z.string(), name: z.string() })),
  overviewChangeRequest: changeRequestAnnotationSchema
    .optional()
    .describe('Present = the overview text (`overview`, `actors`) is being changed in that open change request and is not approved yet.'),
});

const listFlowsInput = projectInput.extend({
  actorId: idSchema.optional().describe('Only flows where this user (an actors[].id from get_project_overview) acts in at least one step.'),
});
const listFlowsOutputSchema = z.object({ flows: z.array(flowSummarySchema) });

function registerProjectOverview(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'get_project_overview',
    {
      title: 'Get the project overview',
      description:
        'The place to start in an unfamiliar project: what the product is (`overview.body`, Markdown), who uses it ' +
        '(`actors`), the business flows through it (`flows`, in the team\'s order) and which screens no flow covers ' +
        'yet. ' + USERS_ARE_ROLES + ' Read one flow step by step with get_flow({ flowId }); a screen\'s own flows ' +
        'also come back on get_screen_spec as `flows`. `overviewChangeRequest` / `flows[].changeRequest` = being changed in an open change request, not approved yet.',
      inputSchema: projectInput,
      outputSchema: overviewOutputSchema,
    },
    async (input) =>
      guard('get_project_overview', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
        if (!gate.ok) return gate.result;

        const guide = await loadGuide(gate.access.projectId);
        if (!guide) return businessError('unknown project id');
        const language = resolveReadLanguage(input.locale, guide.project);
        if (!language.ok) return businessError(language.error);
        const lang = language.language;
        const primary = guide.project.primaryLanguage;

        const actors = (guide.overview?.actors ?? []).map((a) => ({
          id: a.id,
          name: pickText(a.name, lang, primary),
          description: pickText(a.description, lang, primary),
        }));
        const overviewCr = guide.overview ? await changeRequestAnnotation(prisma, { kind: 'overview', targetId: guide.overview.id }) : undefined;
        const structuredContent = {
          project: { id: guide.project.id, name: guide.project.name, allowAgentAnchorConfirm: guide.project.allowAgentAnchorConfirm },
          locale: lang,
          overview: guide.overview ? { status: guide.overview.status, body: pickText(guide.overview.body, lang, primary) } : null,
          actors,
          flows: await flowSummaries(guide, lang),
          screensWithoutFlow: guide.screensWithoutFlow.map((s) => ({ id: s.id, screenCode: s.screenId, name: s.name })),
          ...(overviewCr ? { overviewChangeRequest: overviewCr } : {}),
        };

        const nameOf = new Map(actors.map((a) => [a.id, a.name]));
        const lines = [`# ${guide.project.name} -- project overview (${lang})`, ''];
        if (overviewCr) lines.push(`> Overview in ${overviewCr.code} (${overviewCr.status}) "${overviewCr.title}": being changed, not approved yet.`, '');
        if (structuredContent.overview) lines.push(`Status: ${structuredContent.overview.status}`, '', structuredContent.overview.body || '(empty)');
        else lines.push('(no overview written yet)');
        lines.push(
          '',
          guide.project.allowAgentAnchorConfirm
            ? 'Agent anchor confirmation: allowed (confirm_anchors, after a fresh-context review; draft screens only).'
            : 'Agent anchor confirmation: not allowed -- only people confirm anchors in this project.',
        );
        lines.push('', '## Users (business roles of the product, not project members)', '');
        if (actors.length === 0) lines.push('(none yet)');
        for (const a of actors) lines.push(`- ${a.name}${a.description ? ` -- ${a.description}` : ''} \`actorId: ${a.id}\``);
        lines.push('', '## Flows', '', ...renderFlowList(structuredContent.flows, (id) => nameOf.get(id) ?? id));
        lines.push('', '## Screens without a flow', '');
        if (structuredContent.screensWithoutFlow.length === 0) lines.push('(none)');
        for (const s of structuredContent.screensWithoutFlow) lines.push(`- ${s.screenCode} ${s.name} \`screenDbId: ${s.id}\``);

        return { content: [{ type: 'text', text: lines.join('\n') }], structuredContent };
      }),
  );

  server.registerTool(
    'list_flows',
    {
      title: 'List business flows',
      description:
        "Lists a project's business flows in the team's order, each with its purpose, step count and the users " +
        '(`actorIds`) acting in it. Pass `actorId` to keep only the flows that user acts in. ' + USERS_ARE_ROLES +
        ' Get user names and ids from get_project_overview; read one flow with get_flow({ flowId }).',
      inputSchema: listFlowsInput,
      outputSchema: listFlowsOutputSchema,
    },
    async (input) =>
      guard('list_flows', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
        if (!gate.ok) return gate.result;

        const guide = await loadGuide(gate.access.projectId);
        if (!guide) return businessError('unknown project id');
        const language = resolveReadLanguage(input.locale, guide.project);
        if (!language.ok) return businessError(language.error);

        const all = await flowSummaries(guide, language.language);
        const flows = input.actorId ? all.filter((f) => f.actorIds.includes(input.actorId as string)) : all;
        const primary = guide.project.primaryLanguage;
        const nameOf = new Map((guide.overview?.actors ?? []).map((a) => [a.id, pickText(a.name, language.language, primary)]));
        const structuredContent = { flows };
        const text = [`# ${guide.project.name} -- flows (${language.language})`, '', ...renderFlowList(flows, (id) => nameOf.get(id) ?? id)].join('\n');
        return { content: [{ type: 'text', text }], structuredContent };
      }),
  );
}

// ---- get_flow -------------------------------------------------------------------------------

const getFlowInput = z.object({
  flowId: idSchema.describe('A flow id from get_project_overview flows[].id, list_flows, or get_screen_spec flows[].flowId.'),
  locale: localeInput,
});

const getFlowOutputSchema = z.object({
  changeRequest: changeRequestAnnotationSchema.optional(),
  flow: z.object({ id: z.string(), code: z.string(), name: z.string(), purpose: z.string(), status: z.string() }),
  steps: z.array(
    z.object({
      id: z.string(),
      n: z.number().describe('1-based position in the flow.'),
      kind: z
        .enum(['screen', 'external', 'broken'])
        .describe('"screen" = happens on `screen`; "external" = happens off-screen (email, another system...), described by `title`; "broken" = its screen was deleted, `targetLabel` is the last known "<screenCode> <name>".'),
      actors: z.array(z.object({ id: z.string(), name: z.string() })).describe('The users acting in this step (0..n). ' + USERS_ARE_ROLES),
      screen: z.object({ id: z.string(), screenCode: z.string(), name: z.string(), status: z.string() }).nullable(),
      designId: z.string().nullable().describe('The design of that screen this step shows, when one was chosen.'),
      title: z.string().nullable().describe('External steps only. Markdown; may contain spec refs.'),
      targetLabel: z.string().nullable(),
      note: z.string().describe('What happens in this step. Markdown; may contain spec refs `[@label](spec:<kind>/<id>)`.'),
      untranslated: z
        .array(z.enum(['title', 'note']))
        .describe('Which of this step\'s texts have no translation in `locale` and were returned in the primary language instead. Always [] in the primary language.'),
    }),
  ),
});

function registerGetFlow(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'get_flow',
    {
      title: 'Get a business flow',
      description:
        'Reads one business flow step by step: who acts (`actors`), on which screen (`screen.id` is a screenDbId for ' +
        'get_screen_spec) or off-screen (`title`), and what happens (`note`). Read the flows a screen belongs to before ' +
        'implementing it -- they say where the user comes from and where they go next. ' + USERS_ARE_ROLES +
        ' Notes and titles are Markdown and may contain spec refs `[@label](spec:<kind>/<id>)`, same as item logic. Read in ' +
        'another `locale`, a text with no translation comes back in the primary language and is named in that step\'s ' +
        '`untranslated` -- never write such a fallback back as the translation. Step ids (`steps[].id`) are what set_flow_steps ' +
        'takes as `stepId`. `changeRequest` present = this flow is being changed in that open change request and is not approved yet.',
      inputSchema: getFlowInput,
      outputSchema: getFlowOutputSchema,
    },
    async (input) =>
      guard('get_flow', input, async () => {
        const gate = await mcpAuthorize(actor, { flowId: input.flowId }, [], 'unknown flow id');
        if (!gate.ok) return gate.result;

        const page = await loadFlowPage(gate.access.projectId, input.flowId);
        if (!page) return businessError('unknown flow id');
        const language = resolveReadLanguage(input.locale, page.project);
        if (!language.ok) return businessError(language.error);
        const lang = language.language;
        const primary = page.project.primaryLanguage;
        const nameOf = new Map(page.actors.map((a) => [a.id, pickText(a.name, lang, primary)]));

        const { flow } = page;
        const changeRequest = await changeRequestAnnotation(prisma, { kind: 'flow', targetId: flow.id });
        const structuredContent = {
          ...(changeRequest ? { changeRequest } : {}),
          flow: { id: flow.id, code: flow.code, name: pickText(flow.name, lang, primary), purpose: pickText(flow.purpose, lang, primary), status: flow.status },
          steps: flow.steps.map((s, i) => ({
            id: s.id,
            n: i + 1,
            kind: s.kind,
            actors: s.actorIds.filter((id) => nameOf.has(id)).map((id) => ({ id, name: nameOf.get(id) as string })),
            screen: s.screen ? { id: s.screen.id, screenCode: s.screen.screenId, name: s.screen.name, status: s.screen.status } : null,
            designId: s.designId,
            title: s.title == null ? null : pickText(s.title, lang, primary),
            targetLabel: s.targetLabel,
            note: pickText(s.note, lang, primary),
            untranslated: untranslatedFields({ title: s.title, note: s.note }, lang, primary),
          })),
        };

        const lines = [`# ${flow.code} ${structuredContent.flow.name} [${flow.status}] (${lang})`, ''];
        if (changeRequest) lines.push(`> In ${changeRequest.code} (${changeRequest.status}) "${changeRequest.title}": being changed, not approved yet.`, '');
        if (structuredContent.flow.purpose) lines.push(structuredContent.flow.purpose, '');
        if (structuredContent.steps.length === 0) lines.push('(no steps yet)');
        for (const s of structuredContent.steps) {
          const where =
            s.kind === 'screen' && s.screen
              ? `${s.screen.screenCode} ${s.screen.name} \`screenDbId: ${s.screen.id}\``
              : s.kind === 'external'
                ? `(off-screen) ${s.title ?? ''}`
                : `(broken: screen deleted) ${s.targetLabel ?? ''}`;
          const users = s.actors.length ? ` -- users: ${s.actors.map((a) => a.name).join(', ')}` : '';
          lines.push(`${s.n}. ${where}${users}`);
          if (s.note) lines.push(`   ${s.note.replace(/\n/g, '\n   ')}`);
        }
        return { content: [{ type: 'text', text: lines.join('\n') }], structuredContent };
      }),
  );
}

export function registerNarrativeReadTools(server: McpServer, guard: ToolGuard, actor: SessionUser): void {
  registerProjectOverview(server, guard, actor);
  registerGetFlow(server, guard, actor);
}

// ---- write tools -----------------------------------------------------------------------------

const NARRATIVE_RETRY_RULE =
  'If the transport fails after this call, the write may have already committed -- re-read with get_project_overview / ' +
  'get_flow before retrying, never retry blindly.';

const NARRATIVE_REF_NOTE =
  ' Text may reference specs with `[@label](spec:<kind>/<id>)` (kind: node, screen, section, design, shared, flow, actor); refs to ' +
  'ids that do not exist are written anyway and reported back in `brokenRefs`.';

const APPROVED_LOCK_NOTE = ' Refused while the flow is approved -- a human must reopen it in the app first.';

const CREATE_LANGS = 'Every language this project writes in, all non-empty (list_projects says which). Translate; never copy one language into another.';
const PATCH_LANGS = 'Only the languages you are changing -- the rest are left as they are.';

/** Every Loc that may carry refs, flattened into one map for brokenRefsFor (keys are just unique). */
function refTexts(locs: (Record<string, string> | undefined)[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  locs.forEach((loc, i) => {
    for (const [language, text] of Object.entries(loc ?? {})) out[`${i}.${language}`] = text;
  });
  return Object.keys(out).length ? out : undefined;
}

function written<T extends Record<string, unknown>>(structuredContent: T) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }], structuredContent };
}

const withBrokenRefs = (brokenRefs: { key: string; label: string }[]) => (brokenRefs.length ? { brokenRefs } : {});

// ---- create_flow / update_flow ---------------------------------------------------------------

const createFlowInput = z.object({
  projectId: idSchema.describe('A project id from list_projects[].id.'),
  name: locSchema.describe(CREATE_LANGS),
  changeRequestId: idSchema.optional().describe('Optional: a change request id (get_change_request / list_change_requests). The new flow joins it as a new member in the same call, and is reviewed and approved with it.'),
});
const createFlowOutput = z.object({ flow: z.object({ id: z.string(), code: z.string().describe('FL-xx, assigned by the app.') }) });

const updateFlowInput = z.object({
  flowId: idSchema.describe('A flow id from get_project_overview flows[].id, list_flows or create_flow.'),
  name: locSchema.optional().describe(PATCH_LANGS),
  purpose: logicLocSchema.optional().describe(`What the flow achieves and for whom. Markdown. ${PATCH_LANGS}`),
});
const updateFlowOutput = z.object({ flowId: z.string(), brokenRefs: brokenRefsSchema });

function registerFlowWrites(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'create_flow',
    {
      title: 'Create a business flow',
      description:
        'Creates an empty business flow (a user journey through the product) at the end of the project\'s flow list; the ' +
        'app assigns its code FL-xx. Then write its purpose with update_flow and its steps with set_flow_steps. Requires ' +
        'the editor role on the project. ' +
        '`changeRequestId` creates it directly inside that change request (it is then approved with the CR). ' +
        NARRATIVE_RETRY_RULE,
      inputSchema: createFlowInput,
      outputSchema: createFlowOutput,
    },
    async (input) =>
      guard('create_flow', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        const languageError = await checkLocLanguages({ projectId: gate.access.projectId }, [{ loc: input.name, mode: 'create' }]);
        if (languageError) return businessError(languageError);

        const result = await createFlowCore(actor, { projectId: gate.access.projectId, name: input.name }, { via: 'agent', changeRequestId: input.changeRequestId });
        if (!result.success) return mapCoreError(result.error);
        revalidatePath('/', 'layout');
        return written({ flow: { id: result.data.id, code: result.data.code } });
      }),
  );

  server.registerTool(
    'update_flow',
    {
      title: 'Update a business flow',
      description:
        'Patches a flow\'s `name` and/or `purpose`; an omitted field, or an omitted language, is left as it is. Requires the ' +
        'editor role.' + APPROVED_LOCK_NOTE + NARRATIVE_REF_NOTE + ' ' + NARRATIVE_RETRY_RULE,
      inputSchema: updateFlowInput,
      outputSchema: updateFlowOutput,
    },
    async (input) =>
      guard('update_flow', input, async () => {
        const gate = await mcpAuthorize(actor, { flowId: input.flowId }, ['editor'], 'unknown flow id');
        if (!gate.ok) return gate.result;
        if (!input.name && !input.purpose) return businessError('nothing to change -- send `name` and/or `purpose`');
        const languageError = await checkLocLanguages({ projectId: gate.access.projectId }, [
          { loc: input.name, mode: 'patch' },
          { loc: input.purpose, mode: 'patch' },
        ]);
        if (languageError) return businessError(languageError);

        const result = await updateFlowCore(actor, { flowId: input.flowId, name: input.name, purpose: input.purpose });
        if (!result.success) return mapCoreError(result.error);
        revalidatePath('/', 'layout');
        const brokenRefs = await brokenRefsFor(gate.access.projectId, refTexts([input.name, input.purpose]));
        return written({ flowId: input.flowId, ...withBrokenRefs(brokenRefs) });
      }),
  );
}

// ---- set_flow_steps -------------------------------------------------------------------------

const stepInput = z.object({
  stepId: idSchema
    .optional()
    .describe('An existing step of THIS flow (get_flow steps[].id): it is updated in place and moved to this position. Omit for a new step.'),
  kind: z
    .enum(['screen', 'external'])
    .optional()
    .describe(
      '"screen" = happens on one of this project\'s screens (send `screenDbId`). "external" = a step without a screen: an email, ' +
        'a payment gateway, a batch job, another system (send `title`). Required for a new step; with `stepId`, omit to keep ' +
        'the step\'s current target -- the only way to keep a broken step (its screen was deleted). Re-sending "screen" with the ' +
        'step\'s current screenDbId and no designDbId keeps its chosen design.',
    ),
  screenDbId: idSchema.optional().describe('kind "screen" only: a screen of this project, from list_screens[].id.'),
  designDbId: idSchema
    .nullable()
    .optional()
    .describe(
      'kind "screen" only, optional: which design of that screen the step shows (get_screen_spec designs[].id). Omitted: an ' +
        'existing step on the same screen keeps its design, a new step or a changed screen gets none. null: clear the design.',
    ),
  title: locSchema
    .optional()
    .describe(`External steps only: what happens off-screen, e.g. "Confirmation email sent". Merged per language: ${PATCH_LANGS} A new external step needs at least the primary language.`),
  actorIds: z
    .array(idSchema)
    .max(50)
    .optional()
    .describe(
      'The users acting in this step, 0..n -- ids from get_project_overview actors[].id (create one with upsert_actor). Replaces ' +
        'the step\'s users when sent ([] clears them); omit to keep them. ' +
        USERS_ARE_ROLES,
    ),
  note: logicLocSchema.optional().describe(`What happens in this step. Markdown. Merged per language: ${PATCH_LANGS}`),
});

const setFlowStepsInput = z.object({
  flowId: idSchema.describe('A flow id from get_project_overview flows[].id, list_flows or create_flow.'),
  steps: z
    .array(stepInput)
    .max(200)
    .describe('The whole flow, first step first: every step you keep (by stepId) plus the new ones. Never leave a step out to delete it.'),
  deleteStepIds: z
    .array(idSchema)
    .max(200)
    .optional()
    .describe(
      'The steps to delete (get_flow steps[].id of THIS flow) -- the only way to delete one, broken steps included. A step of ' +
        'the flow that is neither in `steps` nor here refuses the whole call.',
    ),
});
const setFlowStepsOutput = z.object({
  flowId: z.string(),
  steps: z.array(z.object({ id: z.string(), n: z.number(), kind: z.enum(['screen', 'external', 'broken']) })),
  brokenRefs: brokenRefsSchema,
});

function registerSetFlowSteps(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'set_flow_steps',
    {
      title: 'Set the steps of a business flow',
      description:
        'Sets a flow\'s step list, in order. Read the flow with get_flow first and send back its steps by `stepId`: a listed ' +
        'step is updated in place and moved to its new position, keeping whatever you do not send -- its target when `kind` is ' +
        'omitted, its users when `actorIds` is omitted, and every language of `title`/`note` you leave out. So a reorder is just ' +
        'the stepIds in the new order, and a fix in one language never touches the others. Entries without `stepId` are new ' +
        'steps. A step is "screen" (happens on one of this project\'s screens) or "external" (a step without a screen: an ' +
        'email, a payment gateway, a batch job, another system). Every deletion is explicit: list every step you keep and put ' +
        'the ones to remove in `deleteStepIds`. A step of the flow that is in neither -- e.g. one a person added after your ' +
        'get_flow -- refuses the whole call (the error names it): read the flow again and decide. A broken step (its screen ' +
        'was deleted) is kept by listing its stepId alone. Write only the languages ' +
        'the project uses (list_projects); translate, never copy one language into another. ' +
        USERS_ARE_ROLES +
        ' All or nothing: a screen, design, user or stepId that is not this flow\'s project\'s refuses the whole call and the ' +
        'flow stays as it was. Requires the editor role.' +
        APPROVED_LOCK_NOTE +
        NARRATIVE_REF_NOTE +
        ' ' +
        NARRATIVE_RETRY_RULE,
      inputSchema: setFlowStepsInput,
      outputSchema: setFlowStepsOutput,
    },
    async (input) =>
      guard('set_flow_steps', input, async () => {
        const gate = await mcpAuthorize(actor, { flowId: input.flowId }, ['editor'], 'unknown flow id');
        if (!gate.ok) return gate.result;

        const steps: FlowStepSync[] = [];
        for (const [i, s] of input.steps.entries()) {
          if (s.kind === 'screen' && !s.screenDbId) return businessError(`steps[${i}]: kind "screen" needs screenDbId`);
          if (s.kind !== 'screen' && (s.screenDbId || s.designDbId !== undefined)) return businessError(`steps[${i}]: screenDbId/designDbId need kind "screen"`);
          const target: FlowStepSync['target'] =
            s.kind === 'screen' ? { kind: 'screen', screenId: s.screenDbId as string, designId: s.designDbId } : s.kind === 'external' ? { kind: 'external' } : undefined;
          steps.push({ stepId: s.stepId, target, title: s.title, actorIds: s.actorIds, note: s.note });
        }
        const languageError = await checkLocLanguages(
          { projectId: gate.access.projectId },
          input.steps.flatMap((s) => [
            { loc: s.title, mode: 'patch' as const },
            { loc: s.note, mode: 'patch' as const },
          ]),
        );
        if (languageError) return businessError(languageError);

        const result = await setFlowStepsCore(actor, { flowId: input.flowId, steps, deleteStepIds: input.deleteStepIds });
        if (!result.success) return mapCoreError(result.error);
        revalidatePath('/', 'layout');
        const brokenRefs = await brokenRefsFor(gate.access.projectId, refTexts(input.steps.flatMap((s) => [s.title, s.note])));
        return written({
          flowId: input.flowId,
          steps: result.data.steps.map((s, i) => ({ id: s.id, n: i + 1, kind: flowStepKind(s) })),
          ...withBrokenRefs(brokenRefs),
        });
      }),
  );
}

// ---- update_project_overview / upsert_actor --------------------------------------------------

const updateOverviewInput = z.object({
  projectId: idSchema.describe('A project id from list_projects[].id.'),
  body: logicLocSchema.describe(`What the product is, for whom, and why. Markdown. ${PATCH_LANGS}`),
});
const updateOverviewOutput = z.object({ projectId: z.string(), status: z.string(), brokenRefs: brokenRefsSchema });

const upsertActorInput = z.object({
  projectId: idSchema.describe('A project id from list_projects[].id.'),
  actorId: idSchema.optional().describe('Omit to create a new user; pass an actors[].id from get_project_overview to update that one.'),
  name: locSchema
    .optional()
    .describe(`Required when creating: ${CREATE_LANGS} When updating: ${PATCH_LANGS}`),
  description: logicLocSchema.optional().describe(`Optional. Who they are and what they do in the product. Same language rules as \`name\`.`),
});
const upsertActorOutput = z.object({ actorId: z.string(), created: z.boolean(), brokenRefs: brokenRefsSchema });

const OVERVIEW_LOCK_NOTE = ' Refused while the project overview is approved -- a human must reopen it in the app first.';

function registerOverviewWrites(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'update_project_overview',
    {
      title: 'Update the project overview',
      description:
        'Writes the project overview body (what the product is, who it is for, the big picture), merged per language: a ' +
        'language you leave out keeps its text. Creates the overview if the project has none yet. Requires the editor ' +
        'role.' +
        OVERVIEW_LOCK_NOTE +
        NARRATIVE_REF_NOTE +
        ' ' +
        NARRATIVE_RETRY_RULE,
      inputSchema: updateOverviewInput,
      outputSchema: updateOverviewOutput,
    },
    async (input) =>
      guard('update_project_overview', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        const projectId = gate.access.projectId;
        const languageError = await checkLocLanguages({ projectId }, [{ loc: input.body, mode: 'patch' }]);
        if (languageError) return businessError(languageError);

        const result = await updateOverviewCore(actor, { projectId, body: input.body });
        if (!result.success) return mapCoreError(result.error);
        revalidatePath('/', 'layout');
        const brokenRefs = await brokenRefsFor(projectId, input.body);
        return written({ projectId, status: result.data.status, ...withBrokenRefs(brokenRefs) });
      }),
  );

  server.registerTool(
    'upsert_actor',
    {
      title: 'Create or update a user of the product',
      description:
        'Creates a user (no `actorId`) or patches one (`actorId`). ' +
        USERS_ARE_ROLES +
        ' Users belong to the project overview: they are listed by get_project_overview and named on flow steps through ' +
        'set_flow_steps `actorIds`. Requires the editor role.' +
        OVERVIEW_LOCK_NOTE +
        NARRATIVE_REF_NOTE +
        ' ' +
        NARRATIVE_RETRY_RULE,
      inputSchema: upsertActorInput,
      outputSchema: upsertActorOutput,
    },
    async (input) =>
      guard('upsert_actor', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        const projectId = gate.access.projectId;
        const creating = !input.actorId;
        if (creating && !input.name) return businessError('`name` is required to create a user');
        if (!creating && !input.name && !input.description) return businessError('nothing to change -- send `name` and/or `description`');
        const mode = creating ? 'create' : 'patch';
        const languageError = await checkLocLanguages({ projectId }, [
          { loc: input.name, mode },
          { loc: input.description, mode },
        ]);
        if (languageError) return businessError(languageError);

        let actorId: string;
        if (creating) {
          const result = await createActorCore(actor, { projectId, name: input.name as LocMap, description: input.description });
          if (!result.success) return mapCoreError(result.error);
          actorId = result.data.createdActorId;
        } else {
          const result = await updateActorCore(actor, { projectId, actorId: input.actorId as string, name: input.name, description: input.description });
          if (!result.success) return mapCoreError(result.error);
          actorId = input.actorId as string;
        }
        revalidatePath('/', 'layout');
        const brokenRefs = await brokenRefsFor(projectId, input.description);
        return written({ actorId, created: creating, ...withBrokenRefs(brokenRefs) });
      }),
  );
}

// ---- submit_flow_for_review -----------------------------------------------------------------
// The only review transition MCP exposes for a flow: approve, reject and reopen stay human
// actions in the app (screens differ: reopen_screen, and approve_screen on a local install). Which roles may submit is the review core's rule
// (resolveReviewTransition), so the gate here only checks the flow is visible.

const submitFlowInput = z.object({
  flowId: idSchema.describe('A flow id from get_project_overview flows[].id or list_flows.'),
  acknowledgeIncomplete: z
    .boolean()
    .optional()
    .describe('Send for review even though some steps are on screens not yet approved, or lost their screen. Omit to be told first.'),
  note: proseFieldSchema.optional(),
});
const submitFlowOutput = z.object({ flowId: z.string(), status: z.string() });

function registerSubmitFlow(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'submit_flow_for_review',
    {
      title: 'Submit a business flow for review',
      description:
        'Moves a flow from draft to review -- the only flow review transition exposed through MCP (approve, reject and reopen stay ' +
        'human actions in the app). Requires the editor role. Refused (submit_blocked) while the flow has no steps or its ' +
        'name, purpose, step titles or notes are not written in the primary language. If steps are on screens not yet ' +
        'approved, or lost their screen, it is refused with submit_needs_ack: tell the person, and call again with ' +
        'acknowledgeIncomplete: true only if they still want it reviewed. ' +
        NARRATIVE_RETRY_RULE,
      inputSchema: submitFlowInput,
      outputSchema: submitFlowOutput,
    },
    async (input) =>
      guard('submit_flow_for_review', input, async () => {
        const gate = await mcpAuthorize(actor, { flowId: input.flowId }, [], 'unknown flow id');
        if (!gate.ok) return gate.result;

        const result = await transitionFlowStatusCore(actor, input.flowId, 'submit', input.note, { acknowledgeIncomplete: input.acknowledgeIncomplete });
        if (!result.success && (result.error === SUBMIT_BLOCKED_ERROR || result.error === SUBMIT_NEEDS_ACK_ERROR)) {
          const readiness = await loadFlowReadiness(input.flowId);
          if (result.error === SUBMIT_BLOCKED_ERROR) {
            return businessError(
              `${SUBMIT_BLOCKED_ERROR}: ${readiness?.stepCount === 0 ? 'the flow has no steps' : `${readiness?.missingTexts ?? '?'} text(s) are not written in the primary language`} -- ` +
                'write them (update_flow, set_flow_steps) before submitting.',
            );
          }
          return businessError(
            `${SUBMIT_NEEDS_ACK_ERROR}: ${readiness?.unapprovedScreens ?? '?'} screen(s) in this flow are not approved yet and ` +
              `${readiness?.brokenSteps ?? '?'} step(s) lost their screen. Tell the person; call again with acknowledgeIncomplete: true only if they still want it reviewed.`,
          );
        }
        if (!result.success) return mapCoreError(result.error);
        revalidatePath('/', 'layout');
        return written({ flowId: input.flowId, status: result.data.status });
      }),
  );
}

export function registerNarrativeWriteTools(server: McpServer, guard: ToolGuard, actor: SessionUser): void {
  registerFlowWrites(server, guard, actor);
  registerSetFlowSteps(server, guard, actor);
  registerOverviewWrites(server, guard, actor);
  registerSubmitFlow(server, guard, actor);
}
