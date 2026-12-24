// Tool registrations for the MCP endpoint (2026-08-27-spec-mcp-agent-access, phase 3).
// Separated from route.ts on purpose: the route owns transport security + auth (protocol-level
// concerns), this file owns the read-only business-level tools -- write tools (2026-08-27-
// mcp-write-tools) are registered separately by write-tools.ts's own registrar. Every tool
// body in THIS file is read-only -- the only Prisma write anywhere on the read side is
// auth-guard.ts's fire-and-forget `lastUsedAt` bump, which runs before any of this is reached.
//
// Identifier contract (restated in every tool description so an agent doesn't have to guess):
// screen ids come from `list_screens[].id`; design ids come from `get_screen_spec`'s
// `designs[].id` -- `list_screens` never returns design ids. Every id parameter is validated as
// an opaque non-empty string with a length cap, NEVER `.cuid()`/`.uuid()` -- `Screen.id` is a
// cuid but `Design.id` is a `randomUUID()` (lib/actions/figma-import.ts:88), so either
// validator would reject half of the app's own real ids.
import 'server-only';
import { readFile } from 'node:fs/promises';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import sharp from 'sharp';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { designImagePath, designRevisionImagePath } from '@/lib/uploads-path';
import { findRevision, type RevisionRow } from '@/lib/design-history/mcp-read';
import { buildAgentSpecInput } from '@/lib/agent-spec/build-input';
import { appUrlBase } from '@/lib/app-url';
import { effectiveAllowAgentReopen } from '@/lib/agent-reopen';
import type { SessionUser } from '@/lib/auth-guard';
import { routing } from '@/i18n/routing';
import { CHANGE_REQUEST_ANNOTATION_MEANING, changeRequestAnnotationSchema, changeRequestBanner, idSchema, resolveReadLanguage } from '@/lib/mcp/read-shared';
import { loadProjectSpecGraph } from '@/lib/spec-graph/load-graph';
import { registerRelatedSpecs } from '@/lib/mcp/related-tools';
import { registerSearchSpec } from '@/lib/mcp/search-tools';
import { registerNarrativeReadTools, registerNarrativeWriteTools, renderScreenFlowsMarkdown, screenFlowsFor, screenFlowsOutputSchema } from '@/lib/mcp/narrative-tools';
import { makeToolGuard, type ToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { resolveScreenRef, screenRefInputShape } from '@/lib/mcp/screen-ref';
import { recordScreenSnapshot } from '@/lib/agent-spec/snapshots';
import { accessibleProjectIds, getProjectAccess, projectWhere } from '@/lib/project-access';
import { localModeEnabled } from '@/lib/local-mode';
import { registerWriteTools } from '@/lib/mcp/write-tools';
import { registerDiffTools } from '@/lib/mcp/diff-tools';
import { findScreenVersionForMcp, HISTORY_STARTS_NOTE, registerHistoryTools } from '@/lib/mcp/history-tools';
import { registerAcTools } from '@/lib/mcp/ac-tools';
import { registerChangeRequestTools } from '@/lib/mcp/change-request-tools';
import { changeRequestAnnotation, changeRequestAnnotations } from '@/lib/change-request/read';
import { registerSyncTools } from '@/lib/mcp/sync-tools';
import { registerImportTools } from '@/lib/mcp/import-tools';
import { registerReadingTools } from '@/lib/mcp/reading-tools';
import { registerExcelTools } from '@/lib/mcp/excel-tools';
import { registerQuestionTools } from '@/lib/mcp/question-tools';
import { registerChecklistTools } from '@/lib/mcp/checklist-tools';
import { registerProjectTools } from '@/lib/mcp/project-tools';
import { screenQuestionLines } from '@/lib/questions/core';
import { registerDesignTools } from '@/lib/mcp/design-tools';
import { acSummaryForScreen } from '@/lib/ac/ac-read-core';
import {
  agentItemRefs,
  agentSpecItemInclusion,
  buildAgentSpecJson,
  buildDesignOverlaySvg,
  buildAppUrl,
  buildItemUrl,
  screenBoardPath,
  renderAgentSpecMarkdown,
  resolveAgentSpecView,
  toOutlineItem,
  collapseToPreview,
  itemLinkTarget,
  locTextOrAny,
  pickUrlLocale,
  resolveLoc,
  screenCompleteness,
  type AgentItemRefs,
  type DesignOverlayItem,
  type Loc,
  type LocMap,
  PROJECT_ROLES,
} from '@canonspec/shared';

// ---- list_projects -------------------------------------------------------------------------

const listProjectsOutputSchema = z.object({
  localMode: z.boolean(),
  projects: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      screenCount: z.number(),
      // What this project writes spec content in. Every language-taking parameter on the other
      // tools is validated against this list, and defaults to `primaryLanguage`.
      languages: z.array(z.string()),
      primaryLanguage: z.string(),
      myRoles: z.array(z.string()),
      // Effective value: always true on a local install. Only a person changes the stored switch.
      allowAgentReopen: z.boolean(),
      // Only for a key with `maintainer` here: the settings page sends everyone else away.
      settingsUrl: z.string().optional(),
    }),
  ),
});

function registerListProjects(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description:
        'Lists the projects this API key\'s user can access. Returns each project\'s opaque `id` -- pass it as ' +
        '`projectId` to `list_screens` to see that project\'s screens. Also returns the languages ' +
        'that project writes spec content in, and which of them is primary: content counts as ' +
        'written when the primary language has text, and the rest are translations. ' +
        '`myRoles` is this key\'s role set on the project: `maintainer` and `editor` together allow `reopen_screen` ' +
        'on an approved screen. `localMode: true` means this is a single-user local install, where `approve_screen` exists. ' +
        '`allowAgentReopen`: whether this project lets agents reopen approved screens; always true on a local install. ' +
        'Only a person with the `maintainer` role turns it on, in the app -- no tool changes it. ' +
        '`settingsUrl` (only when `myRoles` has `maintainer`) is the project settings page where they do.',
      outputSchema: listProjectsOutputSchema,
    },
    async () =>
      guard('list_projects', undefined, async () => {
        const visible = await accessibleProjectIds(actor);
        const projects = await prisma.project.findMany({
          where: projectWhere(visible),
          orderBy: { name: 'asc' },
          include: { _count: { select: { screens: true } } },
        });
        const accesses = await Promise.all(projects.map((project) => getProjectAccess(actor, project.id)));
        const base = appUrlBase();
        const structuredContent = {
          localMode: localModeEnabled(),
          projects: projects.map((project, i) => {
            const myRoles = PROJECT_ROLES.filter((r) => accesses[i]?.roles.has(r));
            // `?tab=agents` opens the tab that holds the switch (the page defaults to members);
            // the query survives a sign-in redirect, which the `#` alone would not.
            const urlLocale = pickUrlLocale(project.primaryLanguage, routing.defaultLocale);
            return {
              id: project.id,
              name: project.name,
              screenCount: project._count.screens,
              languages: project.languages,
              primaryLanguage: project.primaryLanguage,
              myRoles,
              allowAgentReopen: effectiveAllowAgentReopen(project),
              ...(myRoles.includes('maintainer')
                ? { settingsUrl: `${base.origin}${base.basePath}/${urlLocale}/projects/${encodeURIComponent(project.id)}/settings?tab=agents#agent-reopen` }
                : {}),
            };
          }),
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
          structuredContent,
        };
      }),
  );
}

// ---- list_screens ---------------------------------------------------------------------------

const listScreensInputSchema = z.object({
  projectId: idSchema.describe("A project id from list_projects[].id."),
});

const listScreensOutputSchema = z.object({
  screens: z.array(
    z.object({
      id: z.string(),
      screenCode: z.string(),
      name: z.string(),
      status: z.string(),
      // Says which axis this is, because the number changed meaning: translations no longer
      // count towards it, so a screen can read 100% with languages still to fill in.
      percentComplete: z
        .number()
        .describe("Authoring progress only -- written in the project's primary language, sectioned and anchored. Translation coverage is not included."),
      itemCounts: z.object({
        total: z.number(),
        complete: z.number(),
      }),
      changeRequest: changeRequestAnnotationSchema.optional(),
    }),
  ),
});

function registerListScreens(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'list_screens',
    {
      title: 'List screens in a project',
      description:
        'Lists every screen in a project. `id` is the opaque database id -- pass it as ' +
        '`screenDbId` to get_screen_spec, or pass `screenCode` there instead (unique within the project). ' +
        `\`changeRequest\` on a row: ${CHANGE_REQUEST_ANNOTATION_MEANING}. ` +
        "This tool does not return design ids.",
      inputSchema: listScreensInputSchema,
      outputSchema: listScreensOutputSchema,
    },
    async (input) =>
      guard('list_screens', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
        if (!gate.ok) return gate.result;

        const { projectId } = input;
        // findUnique + explicit null check, never findUniqueOrThrow -- Prisma's thrown error
        // text is not fit for a client-facing message.
        const project = await prisma.project.findUnique({
          where: { id: projectId },
          include: {
            screens: {
              orderBy: { screenId: 'asc' },
              include: {
                // Completeness only ever looks at include=true items -- same filter the
                // project dashboard applies (app/[locale]/projects/[projectId]/page.tsx).
                _count: { select: { designs: true } },
                nodes: {
                  where: { include: true },
                  select: { id: true, itemName: true, sectionId: true, anchorStatus: true, specScope: true, spec: { select: { logic: true } } },
                },
              },
            },
          },
        });
        if (!project) return businessError('unknown project id');

        const held = await changeRequestAnnotations(prisma, 'screen', project.screens.map((s) => s.id));
        const screens = project.screens.map((screen) => {
          const stats = screenCompleteness(
            screen.nodes.map((node) => ({
              node: {
                id: node.id,
                itemName: node.itemName as unknown as LocMap,
                sectionId: node.sectionId,
                anchorStatus: node.anchorStatus,
                specScope: node.specScope,
              },
              spec: node.spec ? { logic: node.spec.logic as unknown as LocMap } : null,
            })),
            project.primaryLanguage,
            { anchorsRequired: screen._count.designs > 0 },
          );
          return {
            id: screen.id,
            screenCode: screen.screenId,
            name: screen.name,
            status: screen.status,
            percentComplete: stats.percentComplete,
            itemCounts: { total: stats.totalItems, complete: stats.completeItems },
            ...(held.has(screen.id) ? { changeRequest: held.get(screen.id) } : {}),
          };
        });

        const structuredContent = { screens };
        return {
          content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
          structuredContent,
        };
      }),
  );
}

// ---- get_screen_spec ------------------------------------------------------------------------

// Not an enum: the valid set is per-project, so it cannot be known when the tool is registered.
// Validated against the project at call time instead, which is also where a useful error can
// name what the project actually has.
const localeSchema = z.string();
const formatSchema = z.enum(['markdown', 'json']);

const getScreenSpecInputSchema = z.object({
  ...screenRefInputShape,
  outline: z
    .boolean()
    .optional()
    .describe('true = only the outline: every item without spec/bbox/references, plus `hasSpec`. Combine with sections/items to outline a part.'),
  sections: z
    .array(z.string())
    .optional()
    .describe('Only the items of these sections (section id or code). Unioned with `items`.'),
  items: z
    .array(z.union([z.number().int(), z.string()]))
    .optional()
    .describe('Only these items (the `code` of an imported item like `B6`, badge number, rule code like `BR-3`, or node id). Unioned with `sections`.'),
  locale: localeSchema
    .optional()
    .describe(
      "Which of the project's spec languages to render in. Defaults to the project's primary language. " +
        'Use list_projects to see what a project writes in.',
    ),
  format: formatSchema.optional().describe('"markdown" (default, human/agent-readable) or "json" (structured).'),
  version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Read this version of the screen (a number from list_screen_versions) instead of the current spec. Pass this OR `at`, not both.'),
  at: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe('Read the screen as it was at this time (ISO 8601, e.g. 2026-11-20T09:00:00Z): the latest version at or before it. Pass this OR `version`, not both.'),
});

// Mirrors packages/shared/render-agent-spec.ts's AgentSpecJson exactly -- registering this as
// the tool's outputSchema is what makes `structuredContent` show up, typed, in `tools/list`.
// The MCP SDK enforces (verified against @modelcontextprotocol/server 2.0.0's
// validateToolOutput) that ANY tool with a declared outputSchema must return
// `structuredContent` on every non-error result, regardless of which `format` was requested --
// so both formats always carry structuredContent; only the parallel `content` text differs
// (markdown prose vs. the same JSON serialized as text, per the tool result contract).
const specLocSchema = z.string();
const agentSpecJsonSpecSchema = z.object({
  required: z.boolean(),
  min: z.string().optional(),
  max: z.string().optional(),
  default: z.string().optional(),
  formatPlaceholder: z.string().optional(),
  logic: z.string(),
  logicLocaleUsed: specLocSchema.optional(),
  // Reading layer (Markdown), present only when written.
  facts: z.string().optional(),
  gaps: z.string().optional(),
});
// Plain z.number() -- .min(0)/.max(1) is FORBIDDEN. Real stored bboxes are unclamped
// (out-of-frame Figma nodes go negative or >1); a range constraint here would turn one such
// anchor into a whole-screen tool failure under the server's + client's strict structuredContent
// validation. bbox is emitted only alongside designId (one-directional: bbox ⇒ designId).
const agentSpecBboxSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
export const agentSpecJsonItemSchema = z.object({
  id: z.string(),
  badge: z.number(),
  // An imported item's original ID (`B6`): pass it as `items` to name the item.
  code: z.string().optional(),
  ruleCode: z.string().optional(),
  itemType: z.string(),
  name: z.string(),
  nameLocaleUsed: specLocSchema.optional(),
  sectionId: z.string().optional(),
  designId: z.string().optional(),
  anchorStatus: z.enum(['confirmed', 'suggested', 'stale', 'none']),
  status: z.string(),
  specScope: z.string().optional(),
  sharedSpecId: z.string().optional(),
  sharedSpecCode: z.string().optional(),
  figmaNodeId: z.string().optional(),
  spec: agentSpecJsonSpecSchema.optional(),
  bbox: agentSpecBboxSchema.optional(),
  url: z.string().optional(),
  // Full view only, outside the fingerprint: who confirmed a confirmed anchor and the reviewer's note.
  anchorConfirmedVia: z.enum(['human', 'agent']).nullable().optional(),
  anchorReviewNote: z.string().nullable().optional(),
  // Outline view only: whether the item has a spec body (the body itself is omitted there).
  hasSpec: z.boolean().optional(),
  references: z
    .array(z.object({ key: z.string(), label: z.string(), broken: z.boolean().optional(), viaShared: z.string().optional() }))
    .optional(),
  referencedBy: z
    .array(z.object({ key: z.string(), label: z.string(), context: z.string(), consumerCount: z.number().optional() }))
    .optional(),
});
const agentSpecJsonSectionSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  nameLocaleUsed: specLocSchema.optional(),
  order: z.number(),
});
const agentSpecDesignSchema = z.object({
  id: z.string(),
  label: z.string(),
  width: z.number(),
  height: z.number(),
  order: z.number(),
  poolVersion: z.string().optional(),
});
const getScreenSpecOutputSchema = z.object({
  project: z.object({ id: z.string(), name: z.string() }),
  screen: z.object({
    id: z.string(),
    screenCode: z.string(),
    name: z.string(),
    description: z.string().optional(),
    status: z.string(),
    writable: z.boolean(),
  }),
  locale: specLocSchema,
  generatedAt: z.string(),
  contentFingerprint: z.string(),
  suggestedSnapshotPath: z.string(),
  designs: z.array(agentSpecDesignSchema),
  sections: z.array(agentSpecJsonSectionSchema),
  items: z.array(agentSpecJsonItemSchema),
  // The screen's board in the app, where a person reviews it (2026-11-18-open-review-page).
  screenUrl: z.string().optional(),
  // Always sent. Optional in the schema, but the output schema forbids unknown fields, so a client
  // holding the older tool list must reconnect / refetch it before calling this tool.
  view: z
    .object({ partial: z.boolean(), outline: z.boolean(), shownItems: z.number(), totalItems: z.number() })
    .optional(),
  counts: z.object({
    total: z.number(),
    confirmed: z.number(),
    suggested: z.number(),
    stale: z.number(),
    none: z.number(),
    unspecified: z.number(),
  }),
  // Optional so a client validating against an older schema is unaffected; always sent.
  flows: screenFlowsOutputSchema,
  acceptanceCriteria: z
    .object({
      total: z.number(),
      suggested: z.number(),
      uncoveredRules: z.array(z.object({ id: z.string(), code: z.string(), name: z.string() })),
      // Criteria whose latest imported QA result is NG (テスト仕様書): failing tests to fix.
      failing: z.array(z.object({ id: z.string(), code: z.string() })).optional(),
      // Criteria whose targets' spec changed after the criterion was last edited: may no longer match.
      specChangedAfter: z.array(z.object({ id: z.string(), code: z.string() })).optional(),
    })
    .optional(),
  // Only with `version`/`at`: which stored version this is. Such a read leaves out what is not
  // stored with it (flows, acceptance criteria, references, anchor provenance).
  historical: z
    .object({ version: z.number(), createdAt: z.string(), updatedAt: z.string(), reason: z.string().nullable(), actorName: z.string().nullable() })
    .optional(),
  // Only on the current spec of a screen held by an open change request; never on a past version.
  changeRequest: changeRequestAnnotationSchema.optional(),
  // Open questions to the client about this screen ("Q-3 (#2 金額): …"); never on a past version.
  openQuestions: z.array(z.string()).optional(),
  // Answered by the client, not yet applied by the team ("Q-4 (#5 承認者): 誰が？ → 課長"): the spec
  // may still say the old thing on these points. Never on a past version.
  answeredQuestions: z.array(z.string()).optional(),
});

function registerGetScreenSpec(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'get_screen_spec',
    {
      title: 'Get a screen\'s spec',
      description:
        'Returns the spec for one screen -- pass `screenDbId` (from list_screens[].id) OR `screenCode` (the screen code, e.g. from a ticket; add `projectId` if the code exists in several projects). ' +
        'For a screen with many items, call with `outline: true` first, then fetch what you need with `sections` / `items` (badge or node id). ' +
        '`contentFingerprint` and `counts` always describe the whole screen, and `view` says how much of it you got. ' +
        'Without those options it returns the full spec (plus an `acceptanceCriteria` summary: `total`, `suggested`, `uncoveredRules`; list the criteria with list_acceptance_criteria): every `include=true` item regardless of anchor ' +
        "state (unanchored, auto-matched, stale, or confirmed), with a confidence label instead " +
        'of exclusion. Items marked `specScope: "screen"` are business logic: they belong to the ' +
        'whole screen, have no place on the design, and are NOT unfinished work -- do not try to ' +
        'anchor one. `screen.status` and `screen.writable` tell you upfront whether this screen ' +
        'accepts writes -- `writable: false` once `status` is `"approved"` -- so a write is never ' +
        'the first place you learn a screen is locked. `format: "markdown"` (default) ' +
        'returns human-readable prose; `format: "json"` returns the same content structured. ' +
        '`screenUrl` is the screen\'s board in the app, where a person reviews it. ' +
        'The response always carries `designs[].id` -- pass one to get_design_image to see the ' +
        'design background. Anchored items (those with a `designId`) also carry `bbox` -- ' +
        "{x,y,w,h} fractions of that design's ORIGINAL width/height (see designs[].width/" +
        'height), top-left origin, nominally [0,1] but NOT guaranteed in range for out-of-frame ' +
        'anchors. To go from a fraction to full-resolution pixels (fraction->pixel), multiply by ' +
        'designs[].width/height. Going the OTHER way -- you measured a pixel on an image ' +
        'get_design_image or get_design_image_annotated returned and need a fraction for ' +
        'anchor_spec_item -- divide by THAT image\'s own reported dimensions instead (both tools ' +
        'state them in their response); designs[].width/height is the ORIGINAL size, 2-5x larger ' +
        'than what you measured on, and using it there produces a systematically wrong bbox. ' +
        'Every item carries `url`, a link into the app focused on that item -- cite it as the source when answering a person. ' +
        '`logic` is Markdown (bold, `*italic*`, `~~struck out~~`, `-`/`1.` lists, `####` headings, `> ` quotes, pipe tables with `<br>` in a cell, links, `code`); a heading inside a logic block belongs ' +
        'to that item and never starts a new one. Write logic back in the same Markdown.' +
        ' Logic may contain spec references written `[@label](spec:<kind>/<id>)` (kind: node, screen, section, design, shared, flow, actor) -- ' +
        'keep them intact when writing logic back. Each item lists `references` (what its logic points at, with live labels; ' +
        '`broken: true` = the target was deleted) and `referencedBy` (other items whose logic points here, with the sentence ' +
        'around the reference). Call get_related_specs with a key to read those items without reading their whole screens.' +
        ' `flows` lists the business flows this screen is a step of (its position, and the steps just before and after) -- ' +
        'read them with get_flow before implementing the screen, so you know where the user comes from and goes next.' +
        ' Pass `version` (from list_screen_versions) or `at` (a time) to read an earlier version instead: the response then carries ' +
        '`historical` and leaves out flows, acceptance criteria, references and anchor provenance; its `contentFingerprint` names that version ' +
        'and is not a baseline to write against. ' +
        `\`changeRequest\` ${CHANGE_REQUEST_ANNOTATION_MEANING}; ` +
        'while it is being changed, to implement only approved behaviour, read it with `version` from before the change request (see `list_screen_versions`). ' +
        HISTORY_STARTS_NOTE,
      inputSchema: getScreenSpecInputSchema,
      outputSchema: getScreenSpecOutputSchema,
    },
    async (input) =>
      guard('get_screen_spec', input, async () => {
        const ref = await resolveScreenRef(actor, input);
        if (!ref.ok) return ref.result;
        const screenDbId = ref.screenDbId;
        const gate = await mcpAuthorize(actor, { screenId: screenDbId }, [], 'unknown screen id');
        if (!gate.ok) return gate.result;

        const { locale, format } = input;
        if (input.version !== undefined && input.at !== undefined) return businessError('pass at most one of version or at');
        // A stored version (`version`/`at`) renders like the live spec, minus what is not stored
        // with it: flows, AC, references and anchor provenance are today's, not that version's.
        let historical: { version: number; createdAt: string; updatedAt: string; reason: string | null; actorName: string | null } | null = null;
        // Named `agentInput`, not `input` -- this scope's `input` is now the tool's own
        // arguments (captured above for `guard`); shadowing it with a same-named `const` would
        // put every read of the outer `input` above this line into the temporal dead zone.
        let agentInput;
        if (input.version !== undefined || input.at !== undefined) {
          const lookup = await findScreenVersionForMcp(screenDbId, input.version !== undefined ? { number: input.version } : { at: input.at! });
          if (!lookup.ok) return lookup.result;
          const { version } = lookup.found;
          agentInput = lookup.found.input;
          historical = {
            version: version.number,
            createdAt: version.createdAt.toISOString(),
            updatedAt: version.updatedAt.toISOString(),
            reason: version.reason,
            actorName: version.actorName,
          };
        } else {
          agentInput = await buildAgentSpecInput(screenDbId);
          if (!agentInput) return businessError('unknown screen id');
        }

        const language = resolveReadLanguage(locale, agentInput.project);
        if (!language.ok) return businessError(language.error);
        const resolvedLocale = language.language;
        const resolvedFormat = format ?? 'markdown';
        const viewResult = resolveAgentSpecView(agentInput, { outline: input.outline, sections: input.sections, items: input.items }, resolvedLocale);
        if (!viewResult.ok) return businessError(viewResult.error);
        const view = viewResult.view;
        // Fire-and-forget: remember what the agent was shown so diff_screen_spec can compare later.
        // Not for an old version: its status could pin it as the "approved" baseline.
        if (!historical) void recordScreenSnapshot(prisma, agentInput).catch((e) => console.error('[get_screen_spec] snapshot', e));
        const json = buildAgentSpecJson(agentInput, resolvedLocale);

        // Added after buildAgentSpecJson on purpose: the fingerprint is already computed from
        // agentInput, and a URL is deployment config, not content.
        const base = appUrlBase();
        const urlLocale = pickUrlLocale(resolvedLocale, routing.defaultLocale);
        const screenUrl = buildAppUrl(base, screenBoardPath({ projectId: agentInput.project.id, screenId: agentInput.screen.id, locale: urlLocale }));
        const itemUrls: Record<string, string> = {};
        for (const item of agentInput.items) {
          itemUrls[item.id] = buildItemUrl(base, {
            projectId: agentInput.project.id,
            screenId: agentInput.screen.id,
            nodeId: item.id,
            target: itemLinkTarget(agentSpecItemInclusion(item)),
            locale: urlLocale,
          });
        }
        // Tham chiếu spec, added after the fingerprint for the same reason `url` is: they are not
        // this screen's content. `referencedBy` moves when OTHER screens change; `references` is
        // already hashed, as the refs inside `logic`.
        const loaded = historical ? null : await loadProjectSpecGraph(agentInput.project.id);
        const itemRefs: Record<string, AgentItemRefs> = {};
        if (loaded) for (const item of agentInput.items) itemRefs[item.id] = agentItemRefs(loaded.graph, item.id, resolvedLocale);
        // Luồng: after the fingerprint too -- a flow is the project's narrative, not this screen's content.
        const flows = historical ? undefined : await screenFlowsFor(screenDbId, resolvedLocale, agentInput.project.primaryLanguage);
        // Tiêu chí nghiệm thu: outside the fingerprint -- AC do not lock with the screen.
        const changeRequest = historical ? undefined : await changeRequestAnnotation(prisma, { kind: 'screen', targetId: screenDbId });
        const acSummary = historical ? null : await acSummaryForScreen(screenDbId);
        const primaryLanguage = agentInput.project.primaryLanguage;
        const acceptanceCriteria = acSummary
          ? {
              total: acSummary.total,
              suggested: acSummary.suggested,
              ...(acSummary.failing.length ? { failing: acSummary.failing } : {}),
              ...(acSummary.stale.length ? { specChangedAfter: acSummary.stale } : {}),
              uncoveredRules: acSummary.uncoveredRules.map((r) => ({
                id: r.id,
                code: r.code,
                name: locTextOrAny(r.name, primaryLanguage),
              })),
            }
          : undefined;
        // Who confirmed each anchor + the note: not content, so outside the fingerprint too.
        // Read only when something will show it: markdown marks agent-confirmed anchors in both
        // views; the JSON outline drops the provenance fields, so it skips the query.
        const needsConfirmInfo = !historical && (resolvedFormat !== 'json' || !view.outline);
        const confirmRows = needsConfirmInfo
          ? await prisma.node.findMany({
              where: { screenId: screenDbId },
              select: { id: true, anchorConfirmedVia: true, anchorReviewNote: true },
            })
          : [];
        const confirmById = new Map(confirmRows.map((r) => [r.id, r]));
        const snapshotAnchorStatus = new Map(agentInput.items.map((i) => [i.id, i.anchorStatus]));
        // The provenance read is a second query outside the snapshot, so it only counts while the
        // snapshot still says 'confirmed': a re-anchor in between must not show 'suggested' + 'agent'.
        const agentConfirmedIds = new Set(
          confirmRows
            .filter((r) => r.anchorConfirmedVia === 'agent' && snapshotAnchorStatus.get(r.id) === 'confirmed')
            .map((r) => r.id),
        );
        const fullItems = json.items.map((item) => {
          const refs = itemRefs[item.id];
          const confirm = confirmById.get(item.id);
          const confirmed = item.anchorStatus === 'confirmed';
          return {
            ...item,
            url: itemUrls[item.id],
            anchorConfirmedVia: (confirmed ? (confirm?.anchorConfirmedVia ?? null) : null) as 'human' | 'agent' | null,
            anchorReviewNote: confirm?.anchorReviewNote ?? null,
            ...(refs?.references.length ? { references: refs.references } : {}),
            ...(refs?.referencedBy.length ? { referencedBy: refs.referencedBy } : {}),
          };
        });
        const shown = view.itemIds ? fullItems.filter((item) => view.itemIds!.has(item.id)) : fullItems;
        const { open: openQuestions, answered: answeredQuestions } = historical
          ? { open: [], answered: [] }
          : await screenQuestionLines(screenDbId, resolvedLocale);
        const structuredContent = {
          ...json,
          screenUrl,
          items: view.outline ? shown.map(toOutlineItem) : shown,
          view: { partial: view.itemIds !== null, outline: view.outline, shownItems: shown.length, totalItems: fullItems.length },
          ...(flows ? { flows } : {}),
          ...(acceptanceCriteria ? { acceptanceCriteria } : {}),
          ...(historical ? { historical } : {}),
          ...(changeRequest ? { changeRequest } : {}),
          ...(openQuestions.length ? { openQuestions } : {}),
          ...(answeredQuestions.length ? { answeredQuestions } : {}),
        };

        const flowsMarkdown = flows ? renderScreenFlowsMarkdown(flows) : '';
        const questionsMarkdown = openQuestions.length
          ? `\n\n## Open questions to the client\n\nNot decided yet -- do not build these points as if they were settled (list_questions has the details):\n\n${openQuestions.map((q) => `- ${q}`).join('\n')}`
          : '';
        const answeredMarkdown = answeredQuestions.length
          ? `\n\n## Answered by the client, not yet applied\n\nThe spec may still say the old thing here: apply the answer to the spec (and its acceptance criteria) before building on it, then close the question (set_question_status):\n\n${answeredQuestions.map((q) => `- ${q}`).join('\n')}`
          : '';
        const acMarkdown = acceptanceCriteria
          ? `\n\nTiêu chí nghiệm thu: ${acceptanceCriteria.total} (${acceptanceCriteria.suggested} chờ xác nhận) — dùng \`list_acceptance_criteria\`` +
            (acceptanceCriteria.failing?.length
              ? `\nNG in the latest QA run (test specification): ${acceptanceCriteria.failing.map((f) => f.code).join(', ')} -- these behave differently from the spec; list_acceptance_criteria has each one's lastResult (bug id, note).`
              : '') +
            (acceptanceCriteria.specChangedAfter?.length
              ? `\nSpec changed after these criteria were written: ${acceptanceCriteria.specChangedAfter.map((f) => f.code).join(', ')} -- check they still match the spec and update them (update_acceptance_criterion).`
              : '')
          : '';
        const markdown = () => {
          const spec = renderAgentSpecMarkdown(agentInput, resolvedLocale, { itemUrls, itemRefs, view, agentConfirmedIds, screenUrl });
          if (changeRequest) {
            return `${changeRequestBanner(changeRequest, 'this screen')}\n\n${spec}` + (flowsMarkdown ? `\n\n${flowsMarkdown}` : '') + acMarkdown + questionsMarkdown + answeredMarkdown;
          }
          if (historical) {
            return `> Version ${historical.version} of ${agentInput.screen.screenCode} (${historical.updatedAt}): historical, not the current spec.\n\n${spec}`;
          }
          return spec + (flowsMarkdown ? `\n\n${flowsMarkdown}` : '') + acMarkdown + questionsMarkdown + answeredMarkdown;
        };
        const text = resolvedFormat === 'json' ? JSON.stringify(structuredContent) : markdown();

        return {
          content: [{ type: 'text', text }],
          structuredContent,
        };
      }),
  );
}

// ---- get_design_image -----------------------------------------------------------------------

const revisionParam = z
  .number()
  .int()
  .min(1)
  .optional()
  .describe('A revision number from list_design_revisions: returns that older version of the image instead of the current one. Omit for the current image.');

const getDesignImageInputSchema = z.object({
  designDbId: idSchema.describe("A design id from get_screen_spec's designs[].id (list_screens does not return design ids)."),
  revision: revisionParam,
});

// Imports render Figma frames at 2x scale, so raw PNGs can reach several megabytes -- both
// caps are enforced because the dimension cap alone doesn't bound bytes (a huge flat-color
// frame stays small; a busy, detailed one doesn't shrink proportionally to pixel count).
const MAX_LONG_EDGE_PX = 1568;
const MAX_BASE64_BYTES = 1.5 * 1024 * 1024;
const MAX_ENCODE_ATTEMPTS = 6;

/**
 * Builds an SVG overlay for an image of the given FINAL pixel size. Called once per encode
 * attempt (each attempt may downscale further), never once up front -- see the ordering note
 * in `encodeImageForAgent`.
 */
type OverlayBuilder = (width: number, height: number) => string;

export type EncodedImage = { base64: string; width: number; height: number };

export async function encodeImageForAgent(buffer: Buffer, buildOverlay?: OverlayBuilder): Promise<EncodedImage> {
  let scale = 1;
  let quality = 90;
  // Dimensions travel WITH the base64, not just the bytes -- an agent is told these numbers to
  // divide by, so the pair that goes stale together must also be replaced together. Tracking
  // them as one object (rather than a bare string) makes it impossible for the post-loop
  // best-effort return to report attempt N's base64 alongside attempt N-1's size.
  let last: EncodedImage = { base64: '', width: 0, height: 0 };
  for (let attempt = 0; attempt < MAX_ENCODE_ATTEMPTS; attempt++) {
    const targetEdge = Math.max(1, Math.round(MAX_LONG_EDGE_PX * scale));
    const pngOptions = { compressionLevel: 9, palette: attempt > 0, quality: attempt > 0 ? quality : undefined };
    // `resolveWithObject` for `info.width`/`info.height`: the overlay canvas must match the
    // resized image EXACTLY. `fit: 'inside'` applies sharp's own rounding, so recomputing the
    // fit formula by hand risks a one-pixel disagreement that would shift every drawn box.
    const { data: resized, info } = await sharp(buffer)
      .resize(targetEdge, targetEdge, { fit: 'inside', withoutEnlargement: true })
      // `palette` (indexed-color PNG) only kicks in after the first attempt -- the dimension
      // cap alone is tried first since it's lossless; palette quantization is the fallback
      // once a merely-smaller image still doesn't fit the byte cap.
      .png(pngOptions)
      .toBuffer({ resolveWithObject: true });

    // Composite AFTER the resize, never before: the annotated tool draws badge chips at fixed
    // pixel sizes, and a Figma frame imported at 2x downscales by ~0.4 here -- badges drawn on
    // the source would shrink with it and become unreadable. bbox is stored as fractions
    // precisely so the same coordinates render correctly at whatever size this attempt lands on.
    // Palette quantization on later attempts may shift the overlay's colors slightly; that is
    // accepted, not a bug to "fix" by moving the composite earlier.
    const encoded = buildOverlay
      ? await sharp(resized)
          .composite([{ input: Buffer.from(buildOverlay(info.width, info.height)) }])
          .png(pngOptions)
          .toBuffer()
      : resized;

    const base64 = encoded.toString('base64');
    last = { base64, width: info.width, height: info.height };
    // The cap is measured on what is actually returned, overlay included -- a densely annotated
    // design may therefore shrink one step further than the same design unannotated.
    if (Buffer.byteLength(base64, 'utf8') <= MAX_BASE64_BYTES) return last;
    scale *= 0.85;
    quality = Math.max(35, quality - 15);
  }
  // Best effort: after MAX_ENCODE_ATTEMPTS rounds of shrinking, return whatever the last
  // attempt produced rather than fail the call outright -- it is smaller than the original,
  // even if not strictly under the soft byte cap. `last` already carries THAT attempt's own
  // dimensions, never a stale earlier pair.
  return last;
}

// The one place both image tools compute the sentence an agent divides by. Reads the source
// size from the PNG bytes themselves (`sharp().metadata()`), not the `Design` row -- that
// column is `Math.round(frameBBox.width * IMAGE_SCALE)` while Figma ceils the scaled render, a
// documented ≤1px disagreement with what's actually on disk (figma/client.ts). One shared
// implementation is what makes it impossible for the two tools' numbers to drift apart.
export async function buildDimensionText(raw: Buffer, encoded: EncodedImage): Promise<string> {
  const source = await sharp(raw).metadata();
  const sourceWidth = source.width ?? encoded.width;
  const sourceHeight = source.height ?? encoded.height;
  const scale = sourceWidth > 0 ? encoded.width / sourceWidth : 1;
  return (
    `Returned image is ${encoded.width}x${encoded.height} px; the source is ${sourceWidth}x${sourceHeight} ` +
    `(this image is ${scale.toFixed(2)}x). A bbox fraction is scale-free: divide a pixel measured on THIS ` +
    `image by ${encoded.width} (x, w) and ${encoded.height} (y, h) to get it. Do NOT divide by the source ` +
    "dimensions above -- you did not measure on that image, only on the one you were just given."
  );
}

// Shared by both image tools: resolve the row, then read its PNG. Returns the pair on success
// or the ready-made business error on failure, so the two tools can never drift apart on which
// failure maps to which message.
export type DesignImageLookup = { design: { id: string; screenId: string; label: string }; raw: Buffer; revision?: RevisionRow } | { error: CallToolResult };

export async function lookupDesignImage(designDbId: string, revisionNumber?: number): Promise<DesignImageLookup> {
  // findUnique + explicit null check, never findUniqueOrThrow. The file path is built
  // exclusively from this looked-up row's own screenId/id -- never from the raw
  // `designDbId` input directly, so a request can never point the path formula anywhere
  // request input didn't already prove exists as a real Design row.
  const design = await prisma.design.findUnique({ where: { id: designDbId } });
  if (!design) return { error: businessError('unknown design id') };

  if (revisionNumber !== undefined) {
    const found = await findRevision(design.id, revisionNumber);
    if (!found.ok) return { error: businessError(found.message) };
    try {
      const raw = await readFile(designRevisionImagePath(design.screenId, found.revision.id));
      return { design, raw, revision: found.revision };
    } catch {
      return { error: businessError('image unavailable') };
    }
  }

  try {
    // Same helper as the writers and the background route, so UPLOADS_DIR (set by the CLI) is honoured.
    const raw = await readFile(designImagePath(design.screenId, design.id));
    return { design, raw };
  } catch {
    // Never leak ENOENT text or the absolute path -- `"image unavailable"` covers both
    // "file was deleted" and "file was never written" without distinguishing them to
    // the caller.
    return { error: businessError('image unavailable') };
  }
}

function registerGetDesignImage(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'get_design_image',
    {
      title: 'Get a design background image',
      description:
        "Returns a design's background image (downscaled to at most 1568px on the long edge), " +
        "as a base64 PNG, plus a second text part stating that image's exact pixel dimensions. " +
        "`designDbId` comes from get_screen_spec's designs[].id -- list_screens does not return " +
        'design ids. The image is UNANNOTATED -- prefer this one when proposing a NEW anchor ' +
        'via anchor_spec_item, since a pre-marked image biases the choice toward regions that ' +
        'are already claimed. To check existing anchors instead, use get_design_image_annotated. ' +
        'If the item you are anchoring already has a bbox from get_screen_spec, reuse that ' +
        'fraction directly -- do not re-measure. For a NEW anchor, measure pixels on THIS image ' +
        "and divide by the dimensions the text part reports, never by get_screen_spec's " +
        'designs[].width/height. ' +
        'Pass `revision` (from list_design_revisions) to see an older version of the image; a third text part then says which revision it is.',
      inputSchema: getDesignImageInputSchema,
    },
    async (input) =>
      guard('get_design_image', input, async () => {
        const gate = await mcpAuthorize(actor, { designId: input.designDbId }, [], 'unknown design id');
        if (!gate.ok) return gate.result;

        const { designDbId } = input;
        const lookup = await lookupDesignImage(designDbId, input.revision);
        if ('error' in lookup) return lookup.error;

        const encoded = await encodeImageForAgent(lookup.raw);
        const dimensionText = await buildDimensionText(lookup.raw, encoded);
        return {
          content: [
            { type: 'image', data: encoded.base64, mimeType: 'image/png' },
            { type: 'text', text: dimensionText },
            ...(lookup.revision ? [{ type: 'text' as const, text: `This is revision ${lookup.revision.number} of the design, not the current image.` }] : []),
          ],
        };
      }),
  );
}

// ---- get_design_image_annotated (2026-08-28-mcp-annotated-design-image) ---------------------
// The same PNG with every anchored item's bbox stroked and labelled with its get_screen_spec
// badge number. Exists because the join between spec text and design region was otherwise left
// entirely to the model: multiply bbox fractions by designs[].width/height, then locate that
// region in a differently-scaled image -- arithmetic it can do, but silently and unverifiably.
// A read tool like the rest of this file, open to any valid key: it exposes nothing that
// get_screen_spec and get_design_image don't already expose together.

const getDesignImageAnnotatedInputSchema = z.object({
  designDbId: idSchema.describe("A design id from get_screen_spec's designs[].id (list_screens does not return design ids)."),
  revision: revisionParam,
  highlightNodeIds: z
    .array(idSchema)
    .max(200)
    .optional()
    .describe(
      "Node ids from get_screen_spec's items[].id. Omit to draw every item anchored to this design (the default). " +
        'Pass a list to draw ONLY those, which is how you actually see one box on a screen that has seventy. ' +
        'An empty array draws no stored items at all -- useful with previewBbox on a crowded design.',
    ),
  previewBbox: agentSpecBboxSchema
    .optional()
    .describe(
      'A bbox you are CONSIDERING, drawn dashed and in a different colour from the stored anchors. Nothing is ' +
        'written anywhere -- this is how you check a box for drift BEFORE spending an anchor_spec_item call and a ' +
        'fingerprint on it. Same unit as anchor_spec_item: fractions of the design frame.',
    ),
});

function registerGetDesignImageAnnotated(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'get_design_image_annotated',
    {
      title: 'Get a design background image with spec-item badges drawn on it',
      description:
        "Returns the same image as get_design_image, with every spec item anchored TO THIS " +
        'DESIGN drawn as a rectangle labelled with its badge number -- the same `#N` that ' +
        'get_screen_spec prints (an item imported from a spec folder is labelled with its `code`, e.g. B6). Use it to check spec text against what is actually anchored ' +
        '(audit, drift check, "is item #7 really on that button"), and with `previewBbox` to ' +
        'check a box you are about to write BEFORE writing it. Narrow a crowded design with ' +
        '`highlightNodeIds`. Badge numbers may repeat -- they carry no uniqueness ' +
        'constraint, so two boxes can legitimately read #3. Items anchored to another design, ' +
        'or not anchored at all, are not drawn; the accompanying text says how many were left ' +
        'out. A second text part states the returned image\'s exact pixel dimensions. If the ' +
        'item you care about already has a bbox from get_screen_spec, reuse that stored ' +
        'fraction -- do not re-measure. To propose a NEW anchor on a Figma-imported design, ' +
        'take the bbox from list_design_candidates instead of measuring; only when the design ' +
        'has no pool (or the region is not a layer) measure on THIS image and divide by the ' +
        'dimensions that second text part reports, never by designs[].width/height. ' +
        'With `revision` (from list_design_revisions) it shows that older image and draws the items anchored on this design NOW whose element exists in that revision, at the box it had then ' +
        '(items whose element was not in that revision, or whose anchor has no stable element id, are not drawn); the text says which revision it shows. ' +
        'This tool writes nothing, whatever you pass it.',
      inputSchema: getDesignImageAnnotatedInputSchema,
    },
    async (input) =>
      guard('get_design_image_annotated', input, async () => {
        const gate = await mcpAuthorize(actor, { designId: input.designDbId }, [], 'unknown design id');
        if (!gate.ok) return gate.result;

        const { designDbId, highlightNodeIds, previewBbox, revision: revisionNumber } = input;
        const lookup = await lookupDesignImage(designDbId, revisionNumber);
        if ('error' in lookup) return lookup.error;
        const { design, raw, revision } = lookup;

        // Deliberately the same builder get_screen_spec uses, not a narrower query: it carries
        // the `include: true` filter, the badgeNumber ordering, and the malformed-bbox guard,
        // which is exactly what guarantees the numbers drawn here equal the numbers printed
        // there. A hand-rolled select is how those two would drift apart.
        // Named `agentInput`, not `input` -- this scope's `input` is now the tool's own
        // arguments (captured above for `guard`); shadowing it with a same-named `const` would
        // put every read of the outer `input` above this line into the temporal dead zone.
        const agentInput = await buildAgentSpecInput(design.screenId);
        if (!agentInput) {
          // A Design row implies a Screen row through the FK -- defensive only.
          console.error(`[mcp:get_design_image_annotated] design ${design.id} has no screen ${design.screenId}`);
          return businessError('unknown design id');
        }

        // `undefined` (parameter absent) and `[]` (explicitly nothing) mean different things and
        // must not collapse into one: the first is "draw them all", the second is "draw none of
        // them", which is what makes a previewBbox legible on a dense screen.
        const highlightFilter = highlightNodeIds ? new Set(highlightNodeIds) : null;

        // An older revision draws each item at the box its element had in that revision's pool.
        // The element is found by `html:node:<itemId>` or by the item's Figma node id.
        const poolBoxes = new Map<string, DesignOverlayItem['bbox']>();
        const figmaIdOf = new Map<string, string>();
        if (revision) {
          for (const element of revision.pool) poolBoxes.set(element.figmaNodeId, element.bbox);
          const anchored = await prisma.node.findMany({ where: { screenId: design.screenId, designId: design.id, figmaNodeId: { not: null } }, select: { id: true, figmaNodeId: true } });
          for (const n of anchored) figmaIdOf.set(n.id, n.figmaNodeId!);
        }

        const drawableIds = new Set<string>();
        const items: DesignOverlayItem[] = [];
        for (const item of agentInput.items) {
          if (item.designId !== design.id || !item.bbox) continue;
          let box = item.bbox;
          if (revision) {
            const figmaId = figmaIdOf.get(item.id);
            const then = poolBoxes.get(`html:node:${item.id}`) ?? (figmaId ? poolBoxes.get(figmaId) : undefined);
            if (!then) continue;
            box = then;
          }
          drawableIds.add(item.id);
          if (highlightFilter && !highlightFilter.has(item.id)) continue;
          // An imported item's chip shows its original ID (`B6`), the code get_screen_spec prints for it.
          items.push({ badge: item.badge, ...(item.externalKey ? { label: item.externalKey } : {}), bbox: box });
        }
        const omitted = agentInput.items.length - items.length;
        // A highlight id that matches nothing drawable on this design is counted and reported
        // rather than ignored -- otherwise "I asked for that item and saw no box" reads as "it
        // is not anchored here", when the real cause may be a typo or an id from another screen.
        const unmatchedHighlights = highlightNodeIds ? highlightNodeIds.filter((id) => !drawableIds.has(id)).length : 0;

        const overlayItems: DesignOverlayItem[] = previewBbox ? [...items, { bbox: previewBbox, variant: 'preview' }] : items;

        // No items to draw -> skip compositing entirely. Cheaper, and it makes the response
        // byte-identical to get_design_image's for the same design.
        const encoded = await encodeImageForAgent(
          raw,
          overlayItems.length > 0 ? (width, height) => buildDesignOverlaySvg({ width, height, items: overlayItems }) : undefined,
        );
        const dimensionText = await buildDimensionText(raw, encoded);

        // Always state what was NOT drawn. Without this line an agent reads the overlay as the
        // complete picture and concludes that an item it cannot see does not exist. Deliberately
        // kept as ITS OWN content part, never concatenated with `dimensionText` or vice versa --
        // `design.label` below is an uncapped, importer/Figma-author-controlled string, and
        // welding it to the authoritative divisor sentence would let a frame name impersonate a
        // correction to it.
        const filterNote = highlightFilter
          ? ` A highlight filter was applied: ${drawableIds.size} item(s) are anchored to this design, ${drawableIds.size - items.length} of them not drawn because you did not list them` +
            (unmatchedHighlights > 0 ? `, and ${unmatchedHighlights} id(s) you listed match no item anchored to this design` : '') +
            '.'
          : '';
        const previewNote = previewBbox
          ? ' The dashed blue box is the previewBbox you passed: it is NOT stored anywhere -- nothing was written by this call. Anchor it with anchor_spec_item if it looks right.'
          : '';
        const revisionNote = revision
          ? ` This image is revision ${revision.number} of the design, not the current one; boxes are where each item's element was in that revision.`
          : '';
        const summary =
          `Design "${design.label}" (${design.id}): ${items.length} of the screen's ${agentInput.items.length} spec items drawn, ` +
          `${omitted} omitted (not anchored to this design, or filtered out). Numbers match get_screen_spec's #N and may repeat; an item imported from a spec folder shows its code (e.g. B6) instead.` +
          `${revisionNote}${filterNote}${previewNote}` +
          " For an item that already has a bbox, reuse get_screen_spec's stored fraction -- do not re-measure. " +
          'To propose a NEW anchor, prefer list_design_candidates on a Figma-imported design; otherwise measure on ' +
          'this image and divide by the dimensions reported above.';

        return {
          content: [
            { type: 'image', data: encoded.base64, mimeType: 'image/png' },
            { type: 'text', text: dimensionText },
            { type: 'text', text: summary },
          ],
        };
      }),
  );
}

// ---- list_node_comments (2026-08-27-mcp-write-tools, phase 5) ----------------------------
// A read tool, not a write tool -- registered here, not write-tools.ts, and open to any valid
// key (read parity with the other read tools). Added because no other read tool returns
// comments or commentIds: without this, resolve_node_comment could only ever resolve a
// comment the agent itself just created via add_node_comment, never a human reviewer's.
// Comments stay OUT of contentFingerprint -- this tool doesn't change hash semantics.

const listNodeCommentsInputSchema = z
  .object({
    screenDbId: idSchema.optional().describe('A screen id from list_screens[].id -- returns every comment on the screen\'s (include=true) items.'),
    nodeId: idSchema.optional().describe("A node id from get_screen_spec's items[].id -- returns only that item's comments."),
  })
  .refine((value) => (value.screenDbId ? 1 : 0) + (value.nodeId ? 1 : 0) === 1, {
    message: 'exactly one of screenDbId or nodeId is required',
  });

const listNodeCommentsOutputSchema = z.object({
  comments: z.array(
    z.object({
      id: z.string(),
      nodeId: z.string(),
      body: z.string(),
      authorName: z.string().nullable(),
      createdAt: z.string(),
      resolvedAt: z.string().nullable(),
    }),
  ),
});

function registerListNodeComments(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'list_node_comments',
    {
      title: 'List comments on spec items',
      description:
        'Lists comments, oldest first. Pass exactly one of `screenDbId` (every comment on the ' +
        'screen\'s include=true items) or `nodeId` (just that item\'s comments). `id` is the ' +
        'opaque comment id -- pass it as `commentId` to resolve_node_comment.',
      inputSchema: listNodeCommentsInputSchema,
      outputSchema: listNodeCommentsOutputSchema,
    },
    async (input) =>
      guard('list_node_comments', input, async () => {
        const { screenDbId, nodeId } = input;
        // The zod refine guarantees exactly one id; still, never fall through to an unfiltered query.
        if (!nodeId && !screenDbId) return businessError('exactly one of screenDbId or nodeId is required');
        const gate = await mcpAuthorize(actor, nodeId ? { nodeId } : { screenId: screenDbId! }, [], nodeId ? 'unknown node id' : 'unknown screen id');
        if (!gate.ok) return gate.result;

        const comments = await prisma.nodeComment.findMany({
          where: nodeId ? { nodeId } : { node: { screenId: screenDbId, include: true } },
          orderBy: { createdAt: 'asc' },
          include: { author: { select: { name: true } } },
        });

        const structuredContent = {
          comments: comments.map((c) => ({
            id: c.id,
            nodeId: c.nodeId,
            body: c.body,
            authorName: c.author.name,
            createdAt: c.createdAt.toISOString(),
            resolvedAt: c.resolvedAt?.toISOString() ?? null,
          })),
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
          structuredContent,
        };
      }),
  );
}

// ---- list_shared_specs / get_shared_spec (2026-08-30-mcp-authoring-gaps, phase 1) ---------
// Read tools, not write tools -- registered here, open to any valid key, same as the rest of
// this file. They exist because `sharedSpecId` used to be reachable ONLY from
// create_shared_spec's own response: an agent in a fresh session had no way to discover an
// existing SharedSpec, so "is this rule already shared?" always answered "no" and every
// session minted another near-duplicate CS-xx.

// A preview, not the text itself -- `logicLocSchema` (write-schemas.ts) caps a shared rule at
// 20 000 chars PER LOCALE, so a project with a few dozen of them would make a single
// list_shared_specs response megabytes wide. The full text is one get_shared_spec call away.
const SHARED_SPEC_PREVIEW_MAX_CHARS = 240;

// Consumers are capped for the same reason (a rule linked across 30 screens x N items each).
// `consumerCount` is always the true total, so a truncated list can never read as "that's all
// of them".
const SHARED_SPEC_CONSUMER_LIMIT = 200;

/** Every language the project configures, present, so an agent's read-modify-write round-trips.
 *
 * An absent key and an empty string mean the same nothing everywhere else, but an agent reading
 * a value in order to send it back needs to see the shape it is expected to return -- otherwise
 * a language it never saw is a language it silently drops. Padding is to the PROJECT's set, not
 * to a fixed three: a language the project does not configure has no business appearing, and one
 * it dropped keeps whatever text it holds rather than being blanked. */
function padToConfigured(raw: unknown, languages: readonly string[], sharedSpecId: string, toolName = 'get_shared_spec'): Loc {
  const source = (raw ?? {}) as Record<string, unknown>;
  const padded: Loc = {};
  let coerced = false;
  // Non-string values are coerced away rather than passed through: the output schema is a record
  // of strings, so one bad value in a hand-seeded row would fail the entire response instead of
  // degrading one field -- same posture build-input.ts takes for a malformed stored bbox.
  for (const [language, value] of Object.entries(source)) {
    if (typeof value === 'string') padded[language] = value;
    else coerced = true;
  }
  for (const language of languages) {
    if (padded[language] === undefined) padded[language] = '';
  }
  if (coerced) {
    console.error(`[mcp:${toolName}] shared spec ${sharedSpecId} holds a non-string logic value -- dropped from the response`);
  }
  return padded;
}

function previewOf(logic: Loc, locale: string, fallbackOrder: readonly string[]): { text: string; localeUsed?: string; truncated: boolean } {
  const resolved = resolveLoc(logic, locale, '(no logic)', fallbackOrder);
  return { ...collapseToPreview(resolved.text, SHARED_SPEC_PREVIEW_MAX_CHARS), localeUsed: resolved.localeUsed };
}

const listSharedSpecsInputSchema = z.object({
  projectId: idSchema.describe('A project id from list_projects[].id.'),
  locale: localeSchema
    .optional()
    .describe("Which of the project's spec languages `logicPreview` is rendered in. Defaults to its primary language."),
});

const listSharedSpecsOutputSchema = z.object({
  sharedSpecs: z.array(
    z.object({
      id: z.string(),
      code: z.string(),
      name: z.string(),
      updatedAt: z.string(),
      consumerCount: z.number(),
      logicPreview: z.string(),
      logicPreviewLocaleUsed: specLocSchema.optional(),
      logicPreviewTruncated: z.boolean(),
      changeRequest: changeRequestAnnotationSchema.optional(),
    }),
  ),
});

function registerListSharedSpecs(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'list_shared_specs',
    {
      title: 'List a project\'s shared specs',
      description:
        'Lists every SharedSpec in a project, ordered by `code`. Call this BEFORE ' +
        'create_shared_spec: a rule that already exists should be reused via link_shared_spec, ' +
        'not duplicated. `logicPreview` is a whitespace-collapsed, truncated rendering of the ' +
        'rule -- enough to recognise a match; call get_shared_spec for the full text before ' +
        'concluding two rules are the same. `consumerCount` is how many spec items currently ' +
        'copy this rule (the blast radius of an update_shared_spec). `updatedAt` is exactly ' +
        'the value update_shared_spec wants as `expectedSharedSpecVersion`. ' +
        `\`changeRequest\` on a row: ${CHANGE_REQUEST_ANNOTATION_MEANING}.`,
      inputSchema: listSharedSpecsInputSchema,
      outputSchema: listSharedSpecsOutputSchema,
    },
    async (input) =>
      guard('list_shared_specs', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
        if (!gate.ok) return gate.result;

        const { projectId, locale } = input;
        const project = await prisma.project.findUnique({ where: { id: projectId } });
        if (!project) return businessError('unknown project id');

        const language = resolveReadLanguage(locale, project);
        if (!language.ok) return businessError(language.error);
        const resolvedLocale = language.language;
        const sharedSpecs = await prisma.sharedSpec.findMany({
          where: { projectId },
          orderBy: { code: 'asc' },
          include: { _count: { select: { specs: true } } },
        });

        const held = await changeRequestAnnotations(prisma, 'shared_spec', sharedSpecs.map((s) => s.id));
        const structuredContent = {
          sharedSpecs: sharedSpecs.map((sharedSpec) => {
            // Padded for the same reason get_shared_spec is, plus one of its own: resolveLoc
            // trims whatever it finds, so a non-string value in a hand-seeded row would throw
            // and take the whole listing down instead of one preview.
            const preview = previewOf(padToConfigured(sharedSpec.logic, project.languages, sharedSpec.id, 'list_shared_specs'), resolvedLocale, project.languages);
            return {
              id: sharedSpec.id,
              code: sharedSpec.code,
              name: sharedSpec.name,
              updatedAt: sharedSpec.updatedAt.toISOString(),
              consumerCount: sharedSpec._count.specs,
              logicPreview: preview.text,
              ...(preview.localeUsed ? { logicPreviewLocaleUsed: preview.localeUsed } : {}),
              logicPreviewTruncated: preview.truncated,
              ...(held.has(sharedSpec.id) ? { changeRequest: held.get(sharedSpec.id) } : {}),
            };
          }),
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
          structuredContent,
        };
      }),
  );
}

const getSharedSpecInputSchema = z.object({
  sharedSpecId: idSchema.describe('A shared spec id from list_shared_specs[].id (or create_shared_spec\'s response).'),
  locale: localeSchema
    .optional()
    .describe(
      "Which of the project's spec languages consumer item names are rendered in; defaults to its primary language. " +
        '`logic` is returned in every language the project configures, blank where nothing is written yet.',
    ),
});

const getSharedSpecOutputSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  // Keyed by language code -- which codes appear depends on the project, so this cannot be a
  // fixed object. Every configured language is present, blank where nothing is written yet, so
  // a read-modify-write round-trips without silently dropping one.
  logic: z.record(z.string(), z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
  consumerCount: z.number(),
  consumers: z.array(
    z.object({
      nodeId: z.string(),
      itemName: z.string(),
      itemNameLocaleUsed: specLocSchema.optional(),
      screenDbId: z.string(),
      screenCode: z.string(),
      screenName: z.string(),
      screenStatus: z.string(),
      included: z.boolean(),
    }),
  ),
  consumersTruncated: z.boolean(),
  changeRequest: changeRequestAnnotationSchema.optional(),
});

function registerGetSharedSpec(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'get_shared_spec',
    {
      title: 'Get one shared spec, with its consumers',
      description:
        'Returns one SharedSpec\'s `logic` in every language the project configures plus every spec item currently ' +
        'linked to it. Use it to compare a rule you are about to write against one that already ' +
        'exists, and to see what an update_shared_spec would touch before running it. ' +
        '`updatedAt` is the value update_shared_spec wants as `expectedSharedSpecVersion`. ' +
        'The consumer list deliberately includes items whose node is `include: false` (marked ' +
        '`included: false`) -- an update fans out to those rows too, so hiding them would ' +
        'understate the blast radius. `screenStatus: "approved"` on ANY consumer means an ' +
        'update_shared_spec will be rejected outright until a human reopens that screen. ' +
        `\`changeRequest\` ${CHANGE_REQUEST_ANNOTATION_MEANING}.`,
      inputSchema: getSharedSpecInputSchema,
      outputSchema: getSharedSpecOutputSchema,
    },
    async (input) =>
      guard('get_shared_spec', input, async () => {
        const gate = await mcpAuthorize(actor, { sharedSpecId: input.sharedSpecId }, [], 'unknown shared spec id');
        if (!gate.ok) return gate.result;

        const { sharedSpecId, locale } = input;
        const sharedSpec = await prisma.sharedSpec.findUnique({
          where: { id: sharedSpecId },
          include: {
            project: { select: { languages: true, primaryLanguage: true } },
            _count: { select: { specs: true } },
            specs: {
              take: SHARED_SPEC_CONSUMER_LIMIT,
              include: {
                node: {
                  select: {
                    id: true,
                    itemName: true,
                    include: true,
                    screen: { select: { id: true, screenId: true, name: true, status: true } },
                  },
                },
              },
            },
          },
        });
        if (!sharedSpec) return businessError('unknown shared spec id');

        const language = resolveReadLanguage(locale, sharedSpec.project);
        if (!language.ok) return businessError(language.error);
        const resolvedLocale = language.language;

        const consumers = sharedSpec.specs.map((spec) => {
          const resolvedName = resolveLoc(
            spec.node.itemName as unknown as Loc,
            resolvedLocale,
            '(untitled)',
            sharedSpec.project.languages,
          );
          return {
            nodeId: spec.node.id,
            itemName: resolvedName.text,
            ...(resolvedName.localeUsed ? { itemNameLocaleUsed: resolvedName.localeUsed } : {}),
            screenDbId: spec.node.screen.id,
            screenCode: spec.node.screen.screenId,
            screenName: spec.node.screen.name,
            screenStatus: spec.node.screen.status,
            included: spec.node.include,
          };
        });

        const changeRequest = await changeRequestAnnotation(prisma, { kind: 'shared_spec', targetId: sharedSpec.id });
        const structuredContent = {
          id: sharedSpec.id,
          code: sharedSpec.code,
          name: sharedSpec.name,
          logic: padToConfigured(sharedSpec.logic, sharedSpec.project.languages, sharedSpec.id),
          createdAt: sharedSpec.createdAt.toISOString(),
          updatedAt: sharedSpec.updatedAt.toISOString(),
          consumerCount: sharedSpec._count.specs,
          consumers,
          consumersTruncated: sharedSpec._count.specs > consumers.length,
          ...(changeRequest ? { changeRequest } : {}),
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
          structuredContent,
        };
      }),
  );
}

// ---- list_design_candidates (2026-08-30-mcp-authoring-gaps, phase 2) ----------------------
// The Figma candidate pool a design was imported with -- the same hidden pool the curate UI
// picks from. Without it, an agent's only way to place an anchor was to eyeball pixels on a
// downscaled PNG; with it, a candidate's `bbox` is copied verbatim (already fractions of the
// frame, the exact unit anchor_spec_item takes) and its `figmaNodeId` keeps the item tracking
// that layer through a resync.

// Enough for a dense table screen in one call, with `limit` available for the rare design that
// exceeds it. `totalCount`/`truncated` always tell the truth about what was left out -- a
// silently capped list reads as "that is the whole pool", which is how an agent concludes a
// layer does not exist.
const CANDIDATE_DEFAULT_LIMIT = 200;
const CANDIDATE_MAX_LIMIT = 1000;

const listDesignCandidatesInputSchema = z.object({
  designDbId: idSchema.describe("A design id from get_screen_spec's designs[].id (list_screens does not return design ids)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(CANDIDATE_MAX_LIMIT)
    .optional()
    .describe(`How many candidates to return, ordered by reading-order badge. Defaults to ${CANDIDATE_DEFAULT_LIMIT}.`),
});

const listDesignCandidatesOutputSchema = z.object({
  designDbId: z.string(),
  poolVersion: z.string(),
  totalCount: z.number(),
  truncated: z.boolean(),
  candidates: z.array(
    z.object({
      figmaNodeId: z.string(),
      figmaName: z.string(),
      itemType: z.string(),
      textContent: z.string().optional(),
      bbox: agentSpecBboxSchema,
      badge: z.number(),
      figmaComponentId: z.string().optional(),
      anchoredByNodeId: z.string().optional(),
    }),
  ),
});

function registerListDesignCandidates(server: McpServer, guard: ToolGuard, actor: SessionUser) {
  server.registerTool(
    'list_design_candidates',
    {
      title: 'List a design\'s Figma candidate pool',
      description:
        'Lists the Figma layers a design was imported with -- the pool the UI\'s anchor picker ' +
        'chooses from. Use it INSTEAD of measuring pixels on a design image: each candidate\'s ' +
        '`bbox` is already in the exact unit anchor_spec_item takes (fractions of the design ' +
        'frame), so copy it verbatim, and pass the candidate\'s `figmaNodeId` alongside it so the ' +
        'item keeps tracking that layer when the design is resynced. A candidate with ' +
        '`anchoredByNodeId` set is already taken -- one Figma layer anchors at most one spec item, ' +
        'and anchoring a second is rejected. Collapsed repeats (table rows 2..N) are not listed. ' +
        'Returns the design\'s current `poolVersion`, which anchor_spec_item requires for this ' +
        'design. Only Figma-imported designs have a pool; a manually uploaded design has none, and ' +
        'a hand-drawn bbox is the only way to anchor on it.',
      inputSchema: listDesignCandidatesInputSchema,
      outputSchema: listDesignCandidatesOutputSchema,
    },
    async (input) =>
      guard('list_design_candidates', input, async () => {
        const gate = await mcpAuthorize(actor, { designId: input.designDbId }, [], 'unknown design id');
        if (!gate.ok) return gate.result;

        const { designDbId, limit } = input;
        const design = await prisma.design.findUnique({ where: { id: designDbId }, include: { figmaSnapshot: true } });
        if (!design) return businessError('unknown design id');
        if (!design.figmaSnapshot) {
          return businessError(
            'this design has no Figma candidate pool -- it was uploaded manually, so anchors on it are hand-drawn ' +
              '(measure on get_design_image and omit figmaNodeId)',
          );
        }

        const take = limit ?? CANDIDATE_DEFAULT_LIMIT;
        const where = { snapshotId: design.figmaSnapshot.id, collapsed: false };
        const totalCount = await prisma.figmaCandidate.count({ where });
        const candidates = await prisma.figmaCandidate.findMany({
          where,
          // `badge` is reading order and carries no uniqueness constraint (schema.prisma), so id
          // breaks ties -- otherwise two calls could return the same page in different orders.
          orderBy: [{ badge: 'asc' }, { id: 'asc' }],
          take,
        });

        // One query for the whole design rather than one per candidate. Only anchored nodes on
        // THIS design can occupy a candidate -- that is exactly the scope of the
        // @@unique([designId, figmaNodeId]) constraint an agent would otherwise trip.
        const occupied = await prisma.node.findMany({
          where: { designId: design.id, figmaNodeId: { not: null } },
          select: { id: true, figmaNodeId: true },
        });
        const occupiedBy = new Map(occupied.map((node) => [node.figmaNodeId as string, node.id]));

        const structuredContent = {
          designDbId: design.id,
          poolVersion: design.figmaSnapshot.poolVersion.toISOString(),
          totalCount,
          truncated: totalCount > candidates.length,
          candidates: candidates.map((candidate) => {
            const anchoredByNodeId = occupiedBy.get(candidate.figmaNodeId);
            return {
              figmaNodeId: candidate.figmaNodeId,
              figmaName: candidate.figmaName,
              itemType: candidate.itemType,
              ...(candidate.textContent ? { textContent: candidate.textContent } : {}),
              bbox: candidate.bbox as { x: number; y: number; w: number; h: number },
              badge: candidate.badge,
              ...(candidate.figmaComponentId ? { figmaComponentId: candidate.figmaComponentId } : {}),
              ...(anchoredByNodeId ? { anchoredByNodeId } : {}),
            };
          }),
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
          structuredContent,
        };
      }),
  );
}

// `actor` reaches every tool: its id feeds each usage event through `guard`, and every project-scoped
// tool authorizes it with `mcpAuthorize` as its first statement.
export function registerMcpTools(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor);
  registerListProjects(server, guard, actor);
  registerListScreens(server, guard, actor);
  registerGetScreenSpec(server, guard, actor);
  registerDiffTools(server, guard, actor);
  registerHistoryTools(server, guard, actor);
  registerGetDesignImage(server, guard, actor);
  registerGetDesignImageAnnotated(server, guard, actor);
  registerListNodeComments(server, guard, actor);
  registerListSharedSpecs(server, guard, actor);
  registerGetSharedSpec(server, guard, actor);
  registerListDesignCandidates(server, guard, actor);
  registerSearchSpec(server, guard, actor);
  registerRelatedSpecs(server, guard, actor);
  registerNarrativeReadTools(server, guard, actor);
  registerWriteTools(server, actor);
  registerAcTools(server, actor);
  registerSyncTools(server, actor);
  registerImportTools(server, actor);
  registerReadingTools(server, actor);
  registerExcelTools(server, actor);
  registerQuestionTools(server, actor);
  registerChecklistTools(server, actor);
  registerProjectTools(server, actor);
  registerChangeRequestTools(server, actor);
  registerDesignTools(server, actor);
  registerNarrativeWriteTools(server, makeToolGuard(actor, 'write'), actor);
}
