// Write-tool registrar for the MCP endpoint (2026-08-27-mcp-write-tools, phases 3-5).
// Content-write tools (update_spec_item, create_spec_item, delete_spec_item, create_section, write_screen_spec,
// anchor_spec_item, confirm_anchors, unanchor_spec_item, create_project, create_screen, submit_screen_for_review,
// reopen_screen)
// all follow the same shape: per-project authorize (mcpAuthorize) -> zod-validated input -> call the core -> map the
// core's classified error string to a CallToolResult -> revalidate -> return the minimal
// write-specific output shape. Comment tools (add_node_comment, resolve_node_comment) are the
// deliberate exception: they authorize with no required role (any access to the project may
// comment, mirroring the UI -- comments.ts) and take no fingerprint (comments are not part of
// the content hash). create_project is org-level: createProjectCore holds its rule (admin or team lead).
import 'server-only';
import { revalidatePath } from 'next/cache';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { SessionUser } from '@/lib/auth-guard';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { makeToolGuard, type ToolGuard } from '@/lib/mcp/tool-guard';
import { businessError, staleFingerprintBusinessError, staleSharedSpecVersionBusinessError } from '@/lib/mcp/write-guards';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import { confirmAnchorsByAgentCore, createSpecItemCore, deleteSpecItemCore, reAnchorSpecItemCore, unanchorSpecItemCore } from '@/lib/spec-write/spec-items-core';
import { createSectionCore } from '@/lib/spec-write/sections-core';
import { BATCH_MAX_ITEMS, BATCH_MAX_SECTIONS, writeScreenSpecCore, type ScreenSpecBatchResult } from '@/lib/spec-write/screen-spec-batch-core';
import { languageConfigFor, type LanguageScope } from '@/lib/spec-write/project-language';
import { prisma } from '@/lib/prisma';
import { changeRequestAnnotation } from '@/lib/change-request/read';
import { MEMBER_OF_CHANGE_REQUEST_PATTERN } from '@/lib/change-request/errors';
import { createProjectCore } from '@/lib/spec-write/projects-core';
import { createScreenCore } from '@/lib/spec-write/screens-core';
import { createCommentCore, resolveCommentCore } from '@/lib/spec-write/comments-core';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import { APPROVE_AFTER_SUBMIT_FAILED, approveScreenByAgentCore } from '@/lib/spec-write/agent-approve-core';
import { localModeEnabled } from '@/lib/local-mode-core';
import { AGENT_REOPEN_REFUSED_MESSAGE, effectiveAllowAgentReopen } from '@/lib/agent-reopen';
import { SCREEN_LOCKED_MCP_MESSAGE, SCREEN_LOCKED_MESSAGE } from '@/lib/screen-editable';
import { NARRATIVE_LOCKED_MCP_MESSAGE, NARRATIVE_LOCKED_MESSAGE } from '@/lib/spec-write/narrative-lock';
import { createSharedSpecCore, linkSpecToSharedCore, updateSharedSpecCore } from '@/lib/spec-write/shared-spec-core';
import { extractSpecRefs, itemCodeLabel, locTextOrAny, SUBMIT_BLOCKED_ERROR, SUBMIT_NEEDS_ACK_ERROR, refKey, type PlainRuleCodeHit } from '@canonspec/shared';
import { findBrokenRefs, loadIncomingRefs, projectIdForRefKey } from '@/lib/spec-graph/load-graph';
import {
  bboxSchema,
  expectedFingerprintSchema,
  PROSE_FIELD_MAX_LENGTH,
  expectedSharedSpecVersionSchema,
  idSchema,
  itemTypeSchema,
  assertLocLanguages,
  locSchema,
  specScopeSchema,
  logicLocSchema,
  nodeStatusSchema,
  proseFieldSchema,
  shortFieldSchema,
  versionReasonSchema,
} from './write-schemas';

// Every write tool re-reads the node/section it targets INSIDE its core's locked
// transaction; MCP always opts into the include=true guard (curation's legitimate excluded-
// node writes are a UI-only path).
const MCP_REQUIRE_INCLUDED = true;

// Same posture, one axis over: a machine may drop an item's Figma link, but never as a side
// effect of a bbox nudge it did not mean to be one (see errors.ts's
// assertFigmaLinkNotDroppedSilently). UI callers leave this off -- there, dropping the link IS
// the gesture.
const MCP_REQUIRE_EXPLICIT_FIGMA_LINK = true;

// The idempotency rule every create/delete tool description states verbatim: a transport
// failure after a call may mean the write already committed (the response was lost, not the
// write) -- blind retry risks a duplicate. Re-reading first (get_screen_spec /
// list_node_comments) is the safe recovery, never an automatic retry.
const RETRY_RULE =
  'If the transport fails after this call, the write may have already committed -- ' +
  're-read with get_screen_spec before retrying, never retry blindly.';

// Translates a core's classified ActionResult error string (errors.ts's classifySpecWriteError)
// into a CallToolResult. 'stale_fingerprint' and 'unexpected' are stable TOKENS, not
// caller-facing text -- they get expanded into the long re-read message and the generic
// internal-error message respectively (mirrors tools.ts's own read-tool posture: never let an
// internal marker or a raw error leak verbatim). Every other string (ScreenLockedError text,
// ExcludedNodeError text, curated business messages, 'write conflict -- retry') already IS the
// exact text a client should see, so it passes through unchanged -- except the two approved-lock
// sentences, which the UI words for a person: an agent gets SCREEN_LOCKED_MCP_MESSAGE and
// NARRATIVE_LOCKED_MCP_MESSAGE instead -- and a change request member's refusal, which gains the
// tool to look at (`get_change_request`).
const SHARED_SPEC_CR_SUFFIX = ' -- or put them in one change request.';
const SHARED_SPEC_CR_SUFFIX_MCP = ' -- or put them in one change request (`create_change_request`).';
export function mapCoreError(error: string): CallToolResult {
  if (error === SCREEN_LOCKED_MESSAGE) return businessError(SCREEN_LOCKED_MCP_MESSAGE);
  if (error === NARRATIVE_LOCKED_MESSAGE) return businessError(NARRATIVE_LOCKED_MCP_MESSAGE);
  if (MEMBER_OF_CHANGE_REQUEST_PATTERN.test(error)) return businessError(`${error.slice(0, -1)} (see \`get_change_request\`).`);
  if (error.endsWith(SHARED_SPEC_CR_SUFFIX)) return businessError(error.slice(0, -SHARED_SPEC_CR_SUFFIX.length) + SHARED_SPEC_CR_SUFFIX_MCP);
  if (error === 'stale_fingerprint') return staleFingerprintBusinessError();
  if (error === 'stale_shared_spec_version') return staleSharedSpecVersionBusinessError();
  if (error === 'unexpected') return businessError('internal error');
  return businessError(error);
}

// Tham chiếu spec (2026-09-30-spec-references). A write is never refused for a broken ref --
// the human editor can produce one too, by deleting a target -- but the agent is told, so it
// can correct a typo'd id it just wrote.
export const brokenRefsSchema = z.array(z.object({ key: z.string(), label: z.string() })).optional();

// Runs after the write has committed, so it must never throw: a lookup failure would turn a
// successful write into 'internal error' and invite a blind retry.
export async function brokenRefsFor(project: string | null | (() => Promise<string | null>), logic: Record<string, string> | undefined) {
  if (!logic) return [];
  try {
    const projectId = typeof project === 'function' ? await project() : project;
    if (!projectId) return [];
    return await findBrokenRefs(projectId, logic);
  } catch (err) {
    console.error('[mcp] brokenRefs lookup failed', err);
    return [];
  }
}

const REF_SYNTAX_NOTE =
  ' Logic may reference other specs with `[@label](spec:<kind>/<id>)` (kind: node, screen, section, design, shared, flow, actor; ids from ' +
  'get_screen_spec / list_shared_specs). The label is only a fallback -- the app shows a live one. Refs to ids that do not ' +
  'exist are written anyway and reported back in `brokenRefs`.';

// ---- update_spec_item ------------------------------------------------------------------------

const specPatchSchema = z
  .object({
    required: z.boolean().optional(),
    min: shortFieldSchema.nullable().optional(),
    max: shortFieldSchema.nullable().optional(),
    default: shortFieldSchema.nullable().optional(),
    formatPlaceholder: shortFieldSchema.nullable().optional(),
    logic: logicLocSchema.optional().describe('Only the languages you are changing, keyed by language code -- the rest are left as they are. See list_projects for which languages this project writes in.'),
  })
  .describe(
    'Every field optional -- an omitted key leaves that Spec field untouched; min/max/default/' +
      'formatPlaceholder additionally accept explicit null to clear them. A node with no Spec ' +
      'row yet needs a full baseline on its first spec write: required and logic both present.',
  );

const updateSpecItemInputSchema = z.object({
  nodeId: idSchema.describe("A node id from get_screen_spec's items[].id."),
  expectedFingerprint: expectedFingerprintSchema,
  itemName: locSchema.optional().describe('Only the languages you are changing, keyed by language code -- the rest are left as they are. See list_projects for which languages this project writes in.'),
  itemType: itemTypeSchema.optional(),
  sectionId: idSchema
    .nullable()
    .optional()
    .describe('Omit to leave unchanged; null to clear; a section id from get_screen_spec\'s sections[].id to assign.'),
  status: nodeStatusSchema.optional(),
  spec: specPatchSchema.optional(),
  reason: versionReasonSchema,
});

const writeResultSchema = (idField: string) =>
  z.object({ [idField]: z.string(), newFingerprint: z.string() });

const ruleCodeWarningsSchema = z
  .array(z.object({ code: z.string(), suggestion: z.object({ id: z.string(), name: z.string() }).optional() }))
  .optional();

const updateSpecItemOutputSchema = writeResultSchema('nodeId').extend({ brokenRefs: brokenRefsSchema, warnings: ruleCodeWarningsSchema });

/** Hand-typed `BR-n` codes in written logic, as advice: reported, never rewritten (the author
 * converts them in the editor). */
function ruleCodeWarnings(hits: PlainRuleCodeHit[], primaryLanguage: string) {
  return hits.map((hit) => {
    const name = hit.match ? locTextOrAny(hit.match.name, primaryLanguage) : '';
    return { code: hit.code, ...(hit.match && name ? { suggestion: { id: hit.match.id, name } } : {}) };
  });
}

/** Refuse a write whose languages the project does not write in, before it reaches a core.
 *
 * The cores enforce the primary language and nothing else, because the UI form legitimately
 * saves partial content. MCP keeps the stricter bar on `create` -- an agent minting content
 * should not leave a half-translated row behind -- and the strictness that matters on both:
 * an unknown language code is a typo that would otherwise write a key nothing ever reads. */
export async function checkLocLanguages(
  scope: LanguageScope,
  entries: { loc: Record<string, string> | undefined; mode: 'create' | 'patch'; /** Prefixed to the error (`create[2]`). */ label?: string }[],
): Promise<string | null> {
  if (!entries.some((entry) => entry.loc)) return null;
  const config = await languageConfigFor(prisma, scope);
  for (const entry of entries) {
    if (!entry.loc) continue;
    const error = assertLocLanguages(entry.loc, config, entry.mode);
    if (error) return entry.label ? `${entry.label}: ${error}` : error;
  }
  return null;
}

function registerUpdateSpecItem(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'update_spec_item',
    {
      title: 'Update a spec item',
      description:
        'PATCH-semantics update to an existing spec item\'s Node fields and/or its Spec detail -- ' +
        'every field optional, merged against the current stored row; omitted fields are left ' +
        'untouched, never cleared. `nodeId` comes from get_screen_spec\'s items[].id. Requires ' +
        '`expectedFingerprint` (get_screen_spec\'s contentFingerprint, or a prior write\'s ' +
        'returned newFingerprint) -- a stale value means the screen changed since you read it; ' +
        're-read and retry with the fresh fingerprint.' +
        REF_SYNTAX_NOTE +
        ' ' +
        RETRY_RULE,
      inputSchema: updateSpecItemInputSchema,
      outputSchema: updateSpecItemOutputSchema,
    },
    async (input) =>
      guard('update_spec_item', input, async () => {
        const gate = await mcpAuthorize(actor, { nodeId: input.nodeId }, ['editor']);
        if (!gate.ok) return gate.result;

        // `spec.logic` is a patch on a node that already has a Spec row, but the FIRST spec
        // write on a node is a baseline (spec-detail-core requires `required` and `logic`
        // together) -- so on that path it is a create, and an agent should not be able to mint a
        // half-translated Spec row through an update-shaped call.
        const hasSpecRow = input.spec?.logic
          ? (await prisma.spec.findUnique({ where: { nodeId: input.nodeId }, select: { nodeId: true } })) !== null
          : true;
        const languageError = await checkLocLanguages({ nodeId: input.nodeId }, [
          { loc: input.itemName, mode: 'patch' },
          { loc: input.spec?.logic, mode: hasSpecRow ? 'patch' : 'create' },
        ]);
        if (languageError) return businessError(languageError);

        const result = await saveSpecDetailCore(
          actor,
          input.nodeId,
          {
            itemName: input.itemName,
            itemType: input.itemType,
            sectionId: input.sectionId,
            status: input.status,
            spec: input.spec,
          },
          { expectedFingerprint: input.expectedFingerprint, requireIncluded: MCP_REQUIRE_INCLUDED, machineWrite: true, versionReason: input.reason },
        );
        if (!result.success) return mapCoreError(result.error);
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        const brokenRefs = await brokenRefsFor(() => projectIdForRefKey(refKey('node', input.nodeId)), input.spec?.logic);
        // Advisory only: a hand-typed BR-n is reported, never rewritten (the author converts it
        // in the editor). Only when this call touched logic, so an unrelated patch stays quiet.
        const primaryLanguage = input.spec?.logic ? (await languageConfigFor(prisma, { nodeId: input.nodeId })).primaryLanguage : '';
        const warnings = input.spec?.logic ? ruleCodeWarnings(result.data.plainRuleCodes, primaryLanguage) : [];
        const structuredContent = {
          nodeId: input.nodeId,
          newFingerprint: result.data.newFingerprint,
          ...(brokenRefs.length ? { brokenRefs } : {}),
          ...(warnings.length ? { warnings } : {}),
        };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- create_spec_item ------------------------------------------------------------------------

const LANGUAGES_NOTE = 'Every language this project writes in, all non-empty -- see list_projects for which those are. Translate; never copy one language into another.';

// A new item's spec is a baseline, so required and logic come together (spec-detail-core's
// first-write rule), and logic is created content: every language.
const newSpecSchema = z
  .object({
    required: z.boolean(),
    logic: logicLocSchema.describe(LANGUAGES_NOTE),
    min: shortFieldSchema.nullable().optional(),
    max: shortFieldSchema.nullable().optional(),
    default: shortFieldSchema.nullable().optional(),
    formatPlaceholder: shortFieldSchema.nullable().optional(),
  })
  .describe("The item's spec, written with it: required and logic both present.");

const specScopeDescription =
  '"node" (default) for a spec about something drawn on the design. "screen" for a ' +
  'business rule that belongs to the whole screen and has nothing to point at -- a timezone ' +
  'rule, a cross-field constraint, a leave-page warning. A "screen" item can never be ' +
  'anchored; anchor_spec_item rejects one. Use "Other" as itemType for these.';

const createSpecItemInputSchema = z.object({
  screenDbId: idSchema.describe('A screen id from list_screens[].id.'),
  expectedFingerprint: expectedFingerprintSchema,
  itemName: locSchema.describe(LANGUAGES_NOTE),
  itemType: itemTypeSchema,
  specScope: specScopeSchema.optional().describe(specScopeDescription),
  sectionId: idSchema.optional().describe("Optional: a section id from get_screen_spec's sections[].id to put the item in."),
  spec: newSpecSchema.optional(),
  reason: versionReasonSchema,
});

const createSpecItemOutputSchema = writeResultSchema('nodeId').extend({
  ruleCode: z.string().optional(),
  brokenRefs: brokenRefsSchema,
  warnings: ruleCodeWarningsSchema,
});

// The code to cite from other specs ("see BR-3"); only a screen-scope rule has one.
function ruleCodeOf(node: { specScope: string; badgeNumber: number; ruleNumber: number | null }) {
  return node.specScope === 'screen' ? { ruleCode: itemCodeLabel({ specScope: 'screen', badge: node.badgeNumber, ruleNumber: node.ruleNumber }) } : {};
}

function registerCreateSpecItem(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'create_spec_item',
    {
      title: 'Create a new spec item',
      description:
        'Creates a new, unanchored spec item on a screen (no bbox/designId -- this tool never ' +
        'anchors; see anchor_spec_item). Optional `sectionId` puts it in a section and optional ' +
        '`spec` writes its spec in the same call. To write more than one item, use write_screen_spec. Requires ' +
        '`expectedFingerprint` (get_screen_spec\'s contentFingerprint, or a prior write\'s ' +
        'returned newFingerprint).' +
        REF_SYNTAX_NOTE +
        ' ' +
        RETRY_RULE,
      inputSchema: createSpecItemInputSchema,
      outputSchema: createSpecItemOutputSchema,
    },
    async (input) =>
      guard('create_spec_item', input, async () => {
        const gate = await mcpAuthorize(actor, { screenId: input.screenDbId }, ['editor']);
        if (!gate.ok) return gate.result;

        const languageError = await checkLocLanguages({ screenId: input.screenDbId }, [
          { loc: input.itemName, mode: 'create' },
          { loc: input.spec?.logic, mode: 'create' },
        ]);
        if (languageError) return businessError(languageError);

        if (input.sectionId === undefined && input.spec === undefined) {
          const result = await createSpecItemCore(
            actor,
            input.screenDbId,
            { itemName: input.itemName, itemType: input.itemType, specScope: input.specScope },
            { expectedFingerprint: input.expectedFingerprint, versionReason: input.reason },
          );
          if (!result.success) return mapCoreError(result.error);
          if (!result.data.newFingerprint) return businessError('internal error');

          revalidatePath('/', 'layout');
          const structuredContent = { nodeId: result.data.node.id, newFingerprint: result.data.newFingerprint, ...ruleCodeOf(result.data.node) };
          return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
        }

        // With a section or a spec it is one entry of a batch: one transaction, one fingerprint
        // check, the same rules write_screen_spec runs.
        const result = await writeScreenSpecCore(
          actor,
          input.screenDbId,
          {
            create: [
              {
                itemName: input.itemName,
                itemType: input.itemType,
                specScope: input.specScope,
                section: input.sectionId !== undefined ? { id: input.sectionId } : undefined,
                spec: input.spec,
              },
            ],
          },
          { expectedFingerprint: input.expectedFingerprint, requireIncluded: MCP_REQUIRE_INCLUDED, via: 'agent', versionReason: input.reason },
        );
        // One entry, so the batch's entry label says nothing the caller does not know.
        if (!result.success) return mapCoreError(result.error.replace(/^create\[0\]: /, ''));
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        const created = result.data.created[0];
        const brokenRefs = await brokenRefsFor(gate.access.projectId, input.spec?.logic);
        const warnings = await batchWarnings(input.screenDbId, result.data.plainRuleCodes);
        const structuredContent = {
          nodeId: created.nodeId,
          newFingerprint: result.data.newFingerprint,
          ...(created.ruleCode ? { ruleCode: created.ruleCode } : {}),
          ...(brokenRefs.length ? { brokenRefs } : {}),
          ...(warnings.length ? { warnings: warnings.map(({ code, suggestion }) => ({ code, ...(suggestion ? { suggestion } : {}) })) } : {}),
        };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- write_screen_spec -----------------------------------------------------------------------

const sectionRefSchema = z
  .union([z.object({ id: idSchema }).strict(), z.object({ code: shortFieldSchema }).strict()])
  .describe("A section by `id` (get_screen_spec's sections[].id) or by `code` -- a code in this call's `sections`, or an existing section's. One of the two, not both.");

const writeScreenSpecInputSchema = z.object({
  screenDbId: idSchema.describe('A screen id from list_screens[].id.'),
  expectedFingerprint: expectedFingerprintSchema,
  sections: z
    .array(
      z.object({
        code: shortFieldSchema.describe('A short code, unique on this screen and in this call (e.g. "S1"). A code the screen already has is refused.'),
        name: locSchema.describe(LANGUAGES_NOTE),
      }),
    )
    .max(BATCH_MAX_SECTIONS)
    .optional()
    .describe(`New sections, appended after the screen's last section in this order. At most ${BATCH_MAX_SECTIONS}.`),
  create: z
    .array(
      z.object({
        itemName: locSchema.describe(LANGUAGES_NOTE),
        itemType: itemTypeSchema,
        specScope: specScopeSchema.optional().describe(specScopeDescription),
        section: sectionRefSchema.optional(),
        spec: newSpecSchema.optional(),
      }),
    )
    .max(BATCH_MAX_ITEMS)
    .optional()
    .describe('New, unanchored items (see anchor_spec_item), each with its section and spec if given.'),
  update: z
    .array(
      z.object({
        nodeId: idSchema.describe("A node id on this screen, from get_screen_spec's items[].id. At most one entry per node."),
        itemName: locSchema.optional().describe('Only the languages you are changing -- the rest are left as they are.'),
        itemType: itemTypeSchema.optional(),
        status: nodeStatusSchema.optional(),
        section: sectionRefSchema.nullable().optional().describe('Omit to leave unchanged; null to clear; a section by id or code to assign.'),
        spec: specPatchSchema.optional(),
      }),
    )
    .max(BATCH_MAX_ITEMS)
    .optional()
    .describe(`Edits to existing items, PATCH semantics as update_spec_item. create + update together: at most ${BATCH_MAX_ITEMS}.`),
  reason: versionReasonSchema,
});

const batchWarningsSchema = z
  .array(z.object({ entry: z.string(), code: z.string(), suggestion: z.object({ id: z.string(), name: z.string() }).optional() }))
  .optional();

// As brokenRefsSchema, each tagged with the entry whose logic holds the ref (`create[2]`).
const batchBrokenRefsSchema = z.array(z.object({ entry: z.string(), key: z.string(), label: z.string() })).optional();

const writeScreenSpecOutputSchema = z.object({
  newFingerprint: z.string(),
  sections: z.array(z.object({ code: z.string(), sectionId: z.string() })),
  created: z.array(z.object({ nodeId: z.string(), ruleCode: z.string().optional() })),
  updated: z.array(z.object({ nodeId: z.string() })),
  brokenRefs: batchBrokenRefsSchema,
  warnings: batchWarningsSchema,
});

async function batchWarnings(screenId: string, plainRuleCodes: ScreenSpecBatchResult['plainRuleCodes']) {
  if (plainRuleCodes.length === 0) return [];
  const { primaryLanguage } = await languageConfigFor(prisma, { screenId });
  return plainRuleCodes.flatMap(({ entry, hits }) => ruleCodeWarnings(hits, primaryLanguage).map((warning) => ({ entry, ...warning })));
}

/** mapCoreError for a batch: an entry's error carries the entry in front (`create[3]: ...`), so the
 * `unexpected` token can arrive prefixed -- it still must not reach the agent raw. */
function mapBatchError(error: string): CallToolResult {
  const unexpected = /^((?:sections|create|update)\[\d+\]): unexpected$/.exec(error);
  return unexpected ? businessError(`${unexpected[1]}: internal error`) : mapCoreError(error);
}

/** Every language of every logic written, as one map (keys made unique per entry), for one
 * broken-ref lookup. */
function unionLogic(logics: (Record<string, string> | undefined)[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  logics.forEach((logic, i) => {
    for (const [language, text] of Object.entries(logic ?? {})) out[`${i}.${language}`] = text;
  });
  return Object.keys(out).length ? out : undefined;
}

/** Broken refs from one lookup over every logic written, then tagged with each entry that holds
 * them (a ref broken in two entries is listed for both), as `warnings` are. */
async function batchBrokenRefs(projectId: string, entries: { entry: string; logic: Record<string, string> | undefined }[]) {
  const all = await brokenRefsFor(projectId, unionLogic(entries.map((e) => e.logic)));
  if (all.length === 0) return [];
  const broken = new Set<string>(all.map((r) => r.key));
  return entries.flatMap(({ entry, logic }) => {
    const labels = new Map<string, string>();
    for (const text of Object.values(logic ?? {})) {
      if (!text) continue;
      for (const ref of extractSpecRefs(text)) {
        const key = refKey(ref.kind, ref.id);
        if (broken.has(key) && !labels.has(key)) labels.set(key, ref.label);
      }
    }
    return [...labels].map(([key, label]) => ({ entry, key, label }));
  });
}

function registerWriteScreenSpec(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'write_screen_spec',
    {
      title: "Write a screen's spec in one call",
      description:
        "Writes one screen's spec in one call: new `sections`, new items (`create`, each with its section and spec), and " +
        'edits to existing items (`update`, PATCH semantics as update_spec_item). Run in that order; a `section: { code }` ' +
        'may name a section created in the same call. It is all or nothing: if any entry fails, nothing is written and the ' +
        'error starts with the entry (`create[3]: ...`) -- fix that entry and resend the whole call. The returned ' +
        '`sections`, `created` and `updated` lists are in input order. Limits: ' +
        `${BATCH_MAX_SECTIONS} sections and ${BATCH_MAX_ITEMS} items (create + update) per call. ` +
        'One call per screen costs far less than one per item: prefer this over create_section + create_spec_item + ' +
        'update_spec_item when writing more than one item. ' +
        'Requires `expectedFingerprint` (get_screen_spec\'s contentFingerprint, or a prior write\'s returned ' +
        'newFingerprint) -- one check for the whole call.' +
        REF_SYNTAX_NOTE +
        ' ' +
        RETRY_RULE,
      inputSchema: writeScreenSpecInputSchema,
      outputSchema: writeScreenSpecOutputSchema,
    },
    async (input) =>
      guard('write_screen_spec', input, async () => {
        const screenId = input.screenDbId;
        const gate = await mcpAuthorize(actor, { screenId }, ['editor']);
        if (!gate.ok) return gate.result;

        const sections = input.sections ?? [];
        const create = input.create ?? [];
        const update = input.update ?? [];

        // A first spec write on a node is a baseline, so its logic is created content (as
        // update_spec_item). Nodes not on this screen are refused by the core.
        const logicNodeIds = update.filter((u) => u.spec?.logic).map((u) => u.nodeId);
        const withSpecRow = new Set(
          logicNodeIds.length
            ? (await prisma.spec.findMany({ where: { nodeId: { in: logicNodeIds }, node: { screenId } }, select: { nodeId: true } })).map(
                (row) => row.nodeId,
              )
            : [],
        );
        const languageError = await checkLocLanguages({ screenId }, [
          ...sections.map((s, i) => ({ loc: s.name, mode: 'create' as const, label: `sections[${i}]` })),
          ...create.flatMap((c, i) => [
            { loc: c.itemName, mode: 'create' as const, label: `create[${i}]` },
            { loc: c.spec?.logic, mode: 'create' as const, label: `create[${i}]` },
          ]),
          ...update.flatMap((u, i) => [
            { loc: u.itemName, mode: 'patch' as const, label: `update[${i}]` },
            { loc: u.spec?.logic, mode: withSpecRow.has(u.nodeId) ? ('patch' as const) : ('create' as const), label: `update[${i}]` },
          ]),
        ]);
        if (languageError) return businessError(languageError);

        const result = await writeScreenSpecCore(
          actor,
          screenId,
          { sections, create, update },
          { expectedFingerprint: input.expectedFingerprint, requireIncluded: MCP_REQUIRE_INCLUDED, via: 'agent', versionReason: input.reason },
        );
        if (!result.success) return mapBatchError(result.error);
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        const brokenRefs = await batchBrokenRefs(gate.access.projectId, [
          ...create.map((c, i) => ({ entry: `create[${i}]`, logic: c.spec?.logic })),
          ...update.map((u, i) => ({ entry: `update[${i}]`, logic: u.spec?.logic })),
        ]);
        const warnings = await batchWarnings(screenId, result.data.plainRuleCodes);
        const structuredContent = {
          newFingerprint: result.data.newFingerprint,
          sections: result.data.sections,
          created: result.data.created,
          updated: result.data.updated,
          ...(brokenRefs.length ? { brokenRefs } : {}),
          ...(warnings.length ? { warnings } : {}),
        };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- delete_spec_item ------------------------------------------------------------------------

const deleteSpecItemInputSchema = z.object({
  nodeId: idSchema.describe("A node id from get_screen_spec's items[].id."),
  expectedFingerprint: expectedFingerprintSchema,
  acknowledgeIncomingRefs: z
    .boolean()
    .optional()
    .describe('Set true to delete an item other specs reference; their references then show as deleted. Omit to be told first.'),
  reason: versionReasonSchema,
});

const deleteSpecItemOutputSchema = writeResultSchema('deletedNodeId');

function registerDeleteSpecItem(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'delete_spec_item',
    {
      title: 'Delete a spec item',
      description:
        'Permanently deletes a spec item -- cascades its Spec detail, comments, and revision ' +
        'history. Requires `expectedFingerprint` (get_screen_spec\'s contentFingerprint, or a ' +
        'prior write\'s returned newFingerprint). This is destructive and has no undo through ' +
        'MCP; if unsure, prefer leaving the item and noting the concern via add_node_comment.' +
        ' Refused while other specs reference the item, unless acknowledgeIncomingRefs is true. ' +
        RETRY_RULE,
      inputSchema: deleteSpecItemInputSchema,
      outputSchema: deleteSpecItemOutputSchema,
    },
    async (input) =>
      guard('delete_spec_item', input, async () => {
        const gate = await mcpAuthorize(actor, { nodeId: input.nodeId }, ['editor']);
        if (!gate.ok) return gate.result;

        // "Warn, then allow" for an agent: there is no dialog to ask the person, so the first call
        // refuses with the list, and a second call with acknowledgeIncomingRefs goes through.
        if (!input.acknowledgeIncomingRefs) {
          const key = refKey('node', input.nodeId);
          const projectId = await projectIdForRefKey(key);
          const incoming = projectId ? await loadIncomingRefs(projectId, [key], 'vi') : [];
          if (incoming.length > 0) {
            const list = incoming.map((b) => `${b.from.label} \`${b.from.key}\` — "${b.context}"`).join('; ');
            return businessError(
              `This item is referenced by ${incoming.length} other spec(s): ${list}. Deleting it turns those references into ` +
                'deleted references. Tell the person, then call again with acknowledgeIncomingRefs: true if they still want it gone.',
            );
          }
        }

        const result = await deleteSpecItemCore(actor, input.nodeId, {
          expectedFingerprint: input.expectedFingerprint,
          requireIncluded: MCP_REQUIRE_INCLUDED,
          versionReason: input.reason,
        });
        if (!result.success) return mapCoreError(result.error);
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        const structuredContent = { deletedNodeId: result.data.id, newFingerprint: result.data.newFingerprint };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- create_section ---------------------------------------------------------------------------

const createSectionInputSchema = z.object({
  screenDbId: idSchema.describe('A screen id from list_screens[].id.'),
  expectedFingerprint: expectedFingerprintSchema,
  code: shortFieldSchema.describe('A short, unique-per-screen code (e.g. "S1"). Rejected if a section with this code already exists on this screen.'),
  name: locSchema.describe('Every language this project writes in, all non-empty -- see list_projects for which those are. Translate; never copy one language into another.'),
  reason: versionReasonSchema,
});

const createSectionOutputSchema = writeResultSchema('sectionId');

function registerCreateSection(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'create_section',
    {
      title: 'Create a new section',
      description:
        'Creates a new section on a screen, appended after the last existing section (by ' +
        'order). Requires `expectedFingerprint` (get_screen_spec\'s contentFingerprint, or a ' +
        'prior write\'s returned newFingerprint). ' +
        RETRY_RULE,
      inputSchema: createSectionInputSchema,
      outputSchema: createSectionOutputSchema,
    },
    async (input) =>
      guard('create_section', input, async () => {
        const gate = await mcpAuthorize(actor, { screenId: input.screenDbId }, ['editor']);
        if (!gate.ok) return gate.result;

        const languageError = await checkLocLanguages({ screenId: input.screenDbId }, [{ loc: input.name, mode: 'create' }]);
        if (languageError) return businessError(languageError);

        const result = await createSectionCore(
          actor,
          input.screenDbId,
          { code: input.code, name: input.name },
          { expectedFingerprint: input.expectedFingerprint, via: 'agent', versionReason: input.reason },
        );
        if (!result.success) return mapCoreError(result.error);
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        const structuredContent = { sectionId: result.data.section.id, newFingerprint: result.data.newFingerprint };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- anchor_spec_item -------------------------------------------------------------------------
// (2026-08-27-mcp-write-tools, phase 4) -- wraps reAnchorSpecItemCore with source: 'agent',
// which the core pins to anchorStatus 'suggested' by construction (spec-items-core.ts) --
// there is no code path from this tool to 'confirmed'. An agent confirms only through
// confirm_anchors (below), after a fresh-context review; humans can also confirm in the UI's
// "Needs review" group.

const anchorSpecItemInputSchema = z.object({
  nodeId: idSchema.describe("A node id from get_screen_spec's items[].id."),
  designDbId: idSchema.describe("A design id from get_screen_spec's designs[].id (list_screens does not return design ids)."),
  bbox: bboxSchema.describe(
    'Fractions of the design\'s frame, top-left origin, nominally [0,1] but not clamped here. If this item ' +
      'already has a bbox from get_screen_spec, reuse that fraction directly -- do not re-measure. To propose ' +
      'a NEW anchor: measure pixels on the image get_design_image or get_design_image_annotated returned, ' +
      'then divide by THAT image\'s own reported dimensions (both tools state them in their response). Never ' +
      'divide by get_screen_spec designs[].width/height after measuring on a returned image -- that is the ' +
      'design\'s ORIGINAL, unscaled size, 2-5x larger than what you measured on.',
  ),
  figmaNodeId: idSchema
    .optional()
    .describe(
      'A `figmaNodeId` from list_design_candidates -- anchors this item TO that Figma layer, so a later resync ' +
        'moves the item with the layer instead of leaving it behind. Omit ONLY for a genuinely hand-drawn anchor ' +
        '(a manual-upload design, or a region Figma has no node for). Omitting it on an item that currently HAS a ' +
        'Figma link is rejected, not silently applied: dropping a link is a real decision, so say it with ' +
        'unanchor_spec_item instead.',
    ),
  poolVersion: z
    .string()
    .optional()
    .describe(
      'Required when the target design has a FigmaSnapshot -- pass the design\'s poolVersion from get_screen_spec ' +
        'when present; omit for a manual-upload design, which has none. A stale value (the pool was resynced since ' +
        'you read it) is rejected -- reload before anchoring.',
    ),
  expectedFingerprint: expectedFingerprintSchema,
});

const anchorSpecItemOutputSchema = writeResultSchema('nodeId');

function registerAnchorSpecItem(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'anchor_spec_item',
    {
      title: 'Anchor a spec item to a design region',
      description:
        'Places an existing spec item at a bbox region on a design -- ALWAYS lands anchorStatus ' +
        '"suggested" (same confidence tier as an auto-match), never "confirmed"; confirm afterwards ' +
        'with confirm_anchors (only after a fresh-context review) or a human in the UI. Existing items\' bboxes are readable via get_screen_spec -- place new anchors ' +
        'relative to that data, not guesswork. On a Figma-imported design, prefer ' +
        'list_design_candidates and pass both that candidate\'s `figmaNodeId` and its `bbox` ' +
        'verbatim: that keeps the item tracking the layer through resync AND skips measuring ' +
        'pixels on an image entirely. Requires `expectedFingerprint`. ' +
        RETRY_RULE,
      inputSchema: anchorSpecItemInputSchema,
      outputSchema: anchorSpecItemOutputSchema,
    },
    async (input) =>
      guard('anchor_spec_item', input, async () => {
        const gate = await mcpAuthorize(actor, { nodeId: input.nodeId }, ['editor']);
        if (!gate.ok) return gate.result;

        const result = await reAnchorSpecItemCore(
          actor,
          input.nodeId,
          { bbox: input.bbox, designId: input.designDbId, figmaNodeId: input.figmaNodeId, poolVersion: input.poolVersion },
          'agent',
          {
            expectedFingerprint: input.expectedFingerprint,
            requireIncluded: MCP_REQUIRE_INCLUDED,
            requireExplicitFigmaLink: MCP_REQUIRE_EXPLICIT_FIGMA_LINK,
          },
        );
        if (!result.success) return mapCoreError(result.error);
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        const structuredContent = { nodeId: input.nodeId, newFingerprint: result.data.newFingerprint };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- confirm_anchors --------------------------------------------------------------------------
// The one path by which an agent can move anchors from 'suggested' to 'confirmed'. The core
// (confirmAnchorsByAgentCore) enforces draft status, the project flag and all-or-nothing; a
// person later accepts or rejects the agent's confirmation in the UI.

const confirmAnchorsInputSchema = z.object({
  screenDbId: idSchema.describe("A screen id from list_screens' id."),
  nodeIds: z.array(idSchema).min(1).max(200).describe('Ids of items on this screen whose anchor is "suggested". All or none are confirmed.'),
  reviewNote: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe("The reviewer's account: rounds run, issues found, fixes made, and that the final round came back clean."),
  expectedFingerprint: expectedFingerprintSchema,
});

const confirmAnchorsOutputSchema = z.object({
  screenDbId: z.string(),
  confirmedNodeIds: z.array(z.string()),
  newFingerprint: z.string(),
});

function registerConfirmAnchors(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'confirm_anchors',
    {
      title: 'Confirm suggested anchors after a fresh-context review',
      description:
        'Moves "suggested" anchors to "confirmed", recorded as confirmed by an agent. Call it ONLY after a reviewer ' +
        'in a fresh context (a subagent that did not place the anchors) has read get_design_image_annotated and the ' +
        'spec and judged each box correct. `reviewNote` is that reviewer\'s account: the rounds run, the issues found, ' +
        'the fixes made, and that the final round came back clean. All-or-nothing: if any id is not a suggested anchor ' +
        'on this screen the whole batch is refused. Refused on a screen that is not in draft, and in a project whose ' +
        'setting only lets people confirm anchors (get_project_overview shows `allowAgentAnchorConfirm`). A person ' +
        'can still accept or reject the confirmation in the UI. Requires `expectedFingerprint`. ' +
        RETRY_RULE,
      inputSchema: confirmAnchorsInputSchema,
      outputSchema: confirmAnchorsOutputSchema,
    },
    async (input) =>
      guard('confirm_anchors', input, async () => {
        const gate = await mcpAuthorize(actor, { screenId: input.screenDbId }, ['editor'], 'Screen not found');
        if (!gate.ok) return gate.result;

        const result = await confirmAnchorsByAgentCore(actor, input.screenDbId, input.nodeIds, input.reviewNote, {
          expectedFingerprint: input.expectedFingerprint,
          requireIncluded: MCP_REQUIRE_INCLUDED,
        });
        if (!result.success) return mapCoreError(result.error);
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        const structuredContent = {
          screenDbId: input.screenDbId,
          confirmedNodeIds: result.data.nodes.map((n) => n.id),
          newFingerprint: result.data.newFingerprint,
        };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- unanchor_spec_item -----------------------------------------------------------------------

const unanchorSpecItemInputSchema = z.object({
  nodeId: idSchema.describe("A node id from get_screen_spec's items[].id."),
  expectedFingerprint: expectedFingerprintSchema,
});

const unanchorSpecItemOutputSchema = writeResultSchema('nodeId');

function registerUnanchorSpecItem(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'unanchor_spec_item',
    {
      title: 'Remove a spec item\'s visual anchor',
      description:
        'Detaches a spec item from its design region entirely -- nulls bbox, designId, and the ' +
        'Figma link together; anchorStatus becomes "none". The item keeps its logic/spec content, ' +
        'it just becomes unanchored -- it stays a design item; this does NOT make it business logic. ' +
        'Requires `expectedFingerprint`. ' +
        RETRY_RULE,
      inputSchema: unanchorSpecItemInputSchema,
      outputSchema: unanchorSpecItemOutputSchema,
    },
    async (input) =>
      guard('unanchor_spec_item', input, async () => {
        const gate = await mcpAuthorize(actor, { nodeId: input.nodeId }, ['editor']);
        if (!gate.ok) return gate.result;

        const result = await unanchorSpecItemCore(actor, input.nodeId, {
          expectedFingerprint: input.expectedFingerprint,
          requireIncluded: MCP_REQUIRE_INCLUDED,
        });
        if (!result.success) return mapCoreError(result.error);
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        const structuredContent = { nodeId: input.nodeId, newFingerprint: result.data.newFingerprint };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- create_project ---------------------------------------------------------------------------
// (2026-08-27-mcp-write-tools, phase 5) -- NEW-contract core (projects-core.ts): the real UI
// action takes FormData and throws, so this is a small parallel implementation, not an
// extraction. No fingerprint at all -- a brand-new project has no Screen/Node content to hash.

const createProjectInputSchema = z.object({
  name: shortFieldSchema.describe('The project name.'),
  teamId: idSchema.optional().describe('The team the project belongs to. Required when you lead several teams; admins may omit it.'),
});
const createProjectOutputSchema = z.object({ projectId: z.string() });

function registerCreateProject(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'create_project',
    {
      title: 'Create a new project',
      description:
        'Creates a new, empty project. Only admins and team leads may; a lead\'s project is shared with their team (pass teamId if you lead several). No expectedFingerprint (nothing to hash yet). ' +
        'A blind retry after a dropped response duplicates the project -- there is no natural ' +
        'key to detect that, so only retry after confirming via list_projects that the first ' +
        'call did not actually commit.',
      inputSchema: createProjectInputSchema,
      outputSchema: createProjectOutputSchema,
    },
    async (input) =>
      guard('create_project', input, async () => {
        const result = await createProjectCore(actor, { name: input.name, teamId: input.teamId ?? null });
        if (!result.success) return mapCoreError(result.error);

        revalidatePath('/', 'layout');
        const structuredContent = { projectId: result.data.projectId };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- create_screen ------------------------------------------------------------------------
// NEW-contract core (screens-core.ts), same posture as create_project. Mirrors the real
// action's fields exactly: screenCode + name + optional designUrl -- NOT `description`, which
// the action never handled. No expectedFingerprint input (a screen that doesn't exist yet has
// nothing to be stale against), but the response always carries newFingerprint (of the fresh,
// empty screen) so an agent's very next content write can chain immediately.

const createScreenInputSchema = z.object({
  projectId: idSchema.describe('A project id from list_projects[].id.'),
  screenCode: shortFieldSchema.describe('Display code, unique within the project (e.g. "Ad_CL_001") -- not a lookup key.'),
  name: shortFieldSchema,
  designUrl: z.string().trim().max(2000).optional(),
  changeRequestId: idSchema.optional().describe('Optional: a change request id (get_change_request / list_change_requests). The new screen joins it as a new member in the same call, and is reviewed and approved with it.'),
});
const createScreenOutputSchema = writeResultSchema('screenDbId');

function registerCreateScreen(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'create_screen',
    {
      title: 'Create a new screen',
      description:
        'Creates a new, empty screen in a project. Returns newFingerprint for the fresh screen ' +
        '(no content yet) so subsequent create_section/create_spec_item calls can chain from it ' +
        'without a get_screen_spec round trip. ' +
        '`changeRequestId` creates it directly inside that change request (it is then approved with the CR). ' +
        RETRY_RULE,
      inputSchema: createScreenInputSchema,
      outputSchema: createScreenOutputSchema,
    },
    async (input) =>
      guard('create_screen', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor']);
        if (!gate.ok) return gate.result;

        const result = await createScreenCore(actor, {
          projectId: input.projectId,
          screenCode: input.screenCode,
          name: input.name,
          designUrl: input.designUrl,
        }, { via: 'agent', changeRequestId: input.changeRequestId });
        if (!result.success) return mapCoreError(result.error);
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        const structuredContent = { screenDbId: result.data.screenDbId, newFingerprint: result.data.newFingerprint };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- create_shared_spec -----------------------------------------------------------------------
// (2026-08-29-shared-spec-reuse, phase 7) -- full editor-equivalent write access to SharedSpec,
// the user's own decision (plan.md's locked scope). No expectedFingerprint/expectedSharedSpecVersion:
// a brand-new SharedSpec has no prior version to be stale against, same posture as create_project.

const createSharedSpecInputSchema = z.object({
  projectId: idSchema.describe('A project id from list_projects[].id.'),
  name: shortFieldSchema.describe('A short label for authoring/discovery -- never appears in exported spec content.'),
  logic: logicLocSchema.describe('The shared rule text, in every language this project writes in, all non-empty -- see list_projects for which those are. Copied verbatim onto every node this gets linked to.'),
  changeRequestId: idSchema.optional().describe('Optional: a change request id (get_change_request / list_change_requests). The new shared spec joins it as a new member in the same call, and is reviewed and approved with it.'),
});
const createSharedSpecOutputSchema = z.object({ sharedSpecId: z.string(), code: z.string(), updatedAt: z.string(), brokenRefs: brokenRefsSchema });

function registerCreateSharedSpec(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'create_shared_spec',
    {
      title: 'Create a shared spec',
      description:
        'Creates a project-level SharedSpec: a business rule authored once and reusable across many spec items via ' +
        'link_shared_spec, instead of copy-pasting the same `logic` onto every node that needs it. `code` (e.g. "CS-01") ' +
        'is generated automatically, unique within the project. Returns `updatedAt` -- pass it as ' +
        '`expectedSharedSpecVersion` on your first update_shared_spec call for this shared spec. ' +
        'A blind retry after a dropped response duplicates the shared spec (no natural key to detect that) -- confirm ' +
        'via list_shared_specs before retrying. Call list_shared_specs FIRST in any case: a rule that already exists ' +
        'should be reused via link_shared_spec, not duplicated. ' +
        '`changeRequestId` creates it directly inside that change request (it is then approved with the CR). ' +
        REF_SYNTAX_NOTE,
      inputSchema: createSharedSpecInputSchema,
      outputSchema: createSharedSpecOutputSchema,
    },
    async (input) =>
      guard('create_shared_spec', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor']);
        if (!gate.ok) return gate.result;

        const languageError = await checkLocLanguages({ projectId: input.projectId }, [{ loc: input.logic, mode: 'create' }]);
        if (languageError) return businessError(languageError);

        const result = await createSharedSpecCore(actor, { projectId: input.projectId, name: input.name, logic: input.logic }, { via: 'agent', changeRequestId: input.changeRequestId });
        if (!result.success) return mapCoreError(result.error);

        revalidatePath('/', 'layout');
        const brokenRefs = await brokenRefsFor(input.projectId, input.logic);
        const structuredContent = {
          sharedSpecId: result.data.sharedSpec.id,
          code: result.data.sharedSpec.code,
          updatedAt: result.data.sharedSpec.updatedAt,
          ...(brokenRefs.length ? { brokenRefs } : {}),
        };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- link_shared_spec -------------------------------------------------------------------------

const linkSharedSpecInputSchema = z.object({
  nodeId: idSchema.describe("A node id from get_screen_spec's items[].id."),
  sharedSpecId: idSchema.describe(
    'A shared spec id from list_shared_specs[].id, get_screen_spec\'s items[].sharedSpecId, or create_shared_spec\'s response.',
  ),
  reason: versionReasonSchema,
});
const linkSharedSpecOutputSchema = z.object({ nodeId: z.string(), sharedSpecId: z.string() });

function registerLinkSharedSpec(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'link_shared_spec',
    {
      title: 'Link a spec item to a shared spec',
      description:
        'Points an existing spec item\'s `logic` at a SharedSpec -- copies the SharedSpec\'s current text onto the ' +
        'item immediately (the item\'s own `logic` always holds the resolved text; nothing about how it reads or ' +
        'exports changes). Works on a `specScope: "screen"` (business-logic) item too. Rejected if the shared spec ' +
        'belongs to a different project than the item\'s screen, or if the item\'s screen is approved (reopen it ' +
        'first). Re-linking an already-linked item points it at the new shared spec instead -- there is no unlink ' +
        'tool; that stays a UI-only action.',
      inputSchema: linkSharedSpecInputSchema,
      outputSchema: linkSharedSpecOutputSchema,
    },
    async (input) =>
      guard('link_shared_spec', input, async () => {
        const gate = await mcpAuthorize(actor, { nodeId: input.nodeId }, ['editor']);
        if (!gate.ok) return gate.result;
        // A shared spec of an ungranted project reads like a missing one (no existence oracle).
        const ss = await mcpAuthorize(actor, { sharedSpecId: input.sharedSpecId }, [], 'Shared spec not found');
        if (!ss.ok) return ss.result;

        const result = await linkSpecToSharedCore(actor, input.nodeId, input.sharedSpecId, {
          requireIncluded: MCP_REQUIRE_INCLUDED,
          via: 'agent',
          versionReason: input.reason,
        });
        if (!result.success) return mapCoreError(result.error);

        revalidatePath('/', 'layout');
        const structuredContent = { nodeId: input.nodeId, sharedSpecId: input.sharedSpecId };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- update_shared_spec -----------------------------------------------------------------------
// `expectedSharedSpecVersion` is REQUIRED here (unlike expectedFingerprint elsewhere, which is
// required per-tool but scoped to one screen) -- this write fans out across every screen that
// has a consumer, which no single screen's own fingerprint can protect. See write-guards.ts's
// StaleSharedSpecVersionError for why this is a separate axis from expectedFingerprint.

const updateSharedSpecInputSchema = z.object({
  sharedSpecId: idSchema.describe('A shared spec id from list_shared_specs[].id or create_shared_spec\'s response.'),
  expectedSharedSpecVersion: expectedSharedSpecVersionSchema,
  name: shortFieldSchema.optional().describe('Omit to leave unchanged.'),
  logic: logicLocSchema.optional().describe('Omit to leave unchanged. Only the languages you are changing, keyed by language code -- the rest are left as they are. See list_projects for which languages this project writes in. Fans out to every node currently linked to this shared spec. At least one of `name`/`logic` must be present.'),
  reason: versionReasonSchema,
});
const updateSharedSpecOutputSchema = z.object({
  sharedSpecId: z.string(),
  updatedAt: z.string(),
  updatedNodeIds: z.array(z.string()),
  brokenRefs: brokenRefsSchema,
});

function registerUpdateSharedSpec(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'update_shared_spec',
    {
      title: 'Update a shared spec',
      description:
        'Patches a SharedSpec\'s `name` and/or `logic`, fanning `logic` out to every spec item currently linked to it ' +
        'in one all-or-nothing operation -- if the patch includes `logic` and ANY consumer\'s screen is approved, the ' +
        'entire update is rejected and NOTHING changes, on any screen, not even `name`. A patch with only `name` is ' +
        'always allowed: the label never reaches the exported spec and no item content is written, so `updatedNodeIds` ' +
        'comes back empty. Each updated item gets its own revision-history entry, so every change is ' +
        'auditable and restorable per-item afterward. Requires `expectedSharedSpecVersion` (the `updatedAt` from ' +
        'create_shared_spec or a prior update_shared_spec call for this same shared spec) -- a stale value means ' +
        'someone else changed it since you last read it; re-read it with get_shared_spec (or list_shared_specs) and ' +
        'retry with the `updatedAt` that returns.' +
        REF_SYNTAX_NOTE +
        ' ' +
        RETRY_RULE,
      inputSchema: updateSharedSpecInputSchema,
      outputSchema: updateSharedSpecOutputSchema,
    },
    async (input) =>
      guard('update_shared_spec', input, async () => {
        const gate = await mcpAuthorize(actor, { sharedSpecId: input.sharedSpecId }, ['editor'], 'Shared spec not found');
        if (!gate.ok) return gate.result;

        const languageError = await checkLocLanguages({ sharedSpecId: input.sharedSpecId }, [{ loc: input.logic, mode: 'patch' }]);
        if (languageError) return businessError(languageError);

        const result = await updateSharedSpecCore(
          actor,
          input.sharedSpecId,
          { name: input.name, logic: input.logic },
          { expectedSharedSpecVersion: input.expectedSharedSpecVersion, via: 'agent', versionReason: input.reason },
        );
        if (!result.success) return mapCoreError(result.error);

        revalidatePath('/', 'layout');
        const brokenRefs = await brokenRefsFor(() => projectIdForRefKey(refKey('shared', input.sharedSpecId)), input.logic);
        const structuredContent = {
          sharedSpecId: result.data.sharedSpec.id,
          updatedAt: result.data.sharedSpec.updatedAt,
          updatedNodeIds: result.data.updatedNodeIds,
          ...(brokenRefs.length ? { brokenRefs } : {}),
        };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- add_node_comment -----------------------------------------------------------------------
// Deliberately no required project role -- the UI lets anyone with access to the project comment,
// including reviewers; MCP mirrors it exactly. No fingerprint either: comments are not part of contentFingerprint.

const addNodeCommentInputSchema = z.object({
  nodeId: idSchema.describe("A node id from get_screen_spec's items[].id."),
  body: proseFieldSchema,
});
const addNodeCommentOutputSchema = z.object({ commentId: z.string() });

function registerAddNodeComment(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'add_node_comment',
    {
      title: 'Add a comment to a spec item',
      description:
        'Adds a comment on a spec item, attributed to this key\'s owner. Any API key whose user can ' +
        'access the project may comment, whatever their project role -- this mirrors the UI exactly. Works even on ' +
        'an approved (locked) screen -- comments are discussion, not content, so the review lock ' +
        'never blocks them. Use list_node_comments to read existing comments (there is no other ' +
        'way to discover a commentId to resolve).',
      inputSchema: addNodeCommentInputSchema,
      outputSchema: addNodeCommentOutputSchema,
    },
    async (input) =>
      guard('add_node_comment', input, async () => {
        const gate = await mcpAuthorize(actor, { nodeId: input.nodeId }, []);
        if (!gate.ok) return gate.result;

        const result = await createCommentCore(actor, input.nodeId, input.body, 'agent');
        if (!result.success) return mapCoreError(result.error);

        revalidatePath('/', 'layout');
        const structuredContent = { commentId: result.data.id };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- resolve_node_comment ---------------------------------------------------------------------
// Same no-required-role posture as add_node_comment -- the DOMAIN check (author, or a reviewer on
// the comment's project) lives inside resolveCommentCore. Consequence, stated in the description:
// a key without the reviewer role on the project can resolve only comments it authored.

const resolveNodeCommentInputSchema = z.object({
  commentId: idSchema.describe('A comment id from list_node_comments[].id.'),
  resolved: z.boolean().describe('true to resolve, false to reopen an already-resolved comment.'),
});
const resolveNodeCommentOutputSchema = z.object({ commentId: z.string(), resolvedAt: z.string().nullable() });

function registerResolveNodeComment(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'resolve_node_comment',
    {
      title: 'Resolve or reopen a spec item comment',
      description:
        'Marks a comment resolved (or reopens a resolved one). Only the comment\'s author, or a ' +
        'reviewer on this project, may resolve it -- a key without the reviewer role on this project can ' +
        'resolve only comments it authored itself. `commentId` comes from list_node_comments.',
      inputSchema: resolveNodeCommentInputSchema,
      outputSchema: resolveNodeCommentOutputSchema,
    },
    async (input) =>
      guard('resolve_node_comment', input, async () => {
        const gate = await mcpAuthorize(actor, { commentId: input.commentId }, []);
        if (!gate.ok) return gate.result;

        const result = await resolveCommentCore(actor, input.commentId, input.resolved, 'agent');
        if (!result.success) return mapCoreError(result.error);

        revalidatePath('/', 'layout');
        const structuredContent = { commentId: result.data.id, resolvedAt: result.data.resolvedAt };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- submit_screen_for_review -----------------------------------------------------------------
// action is hard-coded 'submit', never taken from input. The other review transitions an agent
// may make (reopen_screen below, approve_screen on a local install) and the rules around them
// are in docs/archive/superpowers/specs/2026-11-18-agent-reopen-screen-design.md; reject has no MCP path.
// Requires expectedFingerprint (an agent must not hand off content it never read); the returned
// `newFingerprint` DOES change from the input one -- Screen.status is part of contentFingerprint
// (2026-09-23-eval-remediation, phase 1 task 7), so this transition itself invalidates any
// fingerprint captured before it. Callers that chain off `newFingerprint` (as returned here)
// stay valid; a caller reusing the PRE-submit fingerprint is exactly what the gate is for.

const submitScreenForReviewInputSchema = z.object({
  screenDbId: idSchema.describe('A screen id from list_screens[].id.'),
  expectedFingerprint: expectedFingerprintSchema,
  note: proseFieldSchema.optional(),
});
const submitScreenForReviewOutputSchema = z.object({ screenDbId: z.string(), status: z.string(), newFingerprint: z.string() });

function registerSubmitScreenForReview(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'submit_screen_for_review',
    {
      title: 'Submit a screen for review',
      description:
        'Transitions a screen from draft to review (draft -> review). Approve and reject are not exposed ' +
        'to agents; reopening an approved screen is reopen_screen. ' +
        'Requires the editor role on this project AND expectedFingerprint, so an agent can\'t hand off content ' +
        'it never actually read. Fails if the screen isn\'t currently in draft status. ' +
        'Refused unless every item is complete -- see list_screens\'s percentComplete/itemCounts.complete. ' +
        RETRY_RULE,
      inputSchema: submitScreenForReviewInputSchema,
      outputSchema: submitScreenForReviewOutputSchema,
    },
    async (input) =>
      guard('submit_screen_for_review', input, async () => {
        const gate = await mcpAuthorize(actor, { screenId: input.screenDbId }, ['editor'], 'Screen not found');
        if (!gate.ok) return gate.result;

        const result = await transitionScreenStatusCore(actor, input.screenDbId, 'submit', input.note, {
          expectedFingerprint: input.expectedFingerprint,
          via: 'agent',
        });
        if (!result.success && result.error === SUBMIT_BLOCKED_ERROR) {
          return businessError('Nothing on this screen is written in the primary language yet -- write items before submitting.');
        }
        if (!result.success && result.error === SUBMIT_NEEDS_ACK_ERROR) {
          return businessError(
            'Some items are not complete (content, section, or a human-confirmed anchor missing). Agents cannot submit an ' +
              'incomplete screen -- anchors stay "suggested" until confirmed (a person in the UI, or confirm_anchors after a ' +
              'fresh-context review when the project allows it), so confirm them or ask a person to submit from the UI.',
          );
        }
        if (!result.success) return mapCoreError(result.error);
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        const structuredContent = { screenDbId: input.screenDbId, status: result.data.status, newFingerprint: result.data.newFingerprint };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- reopen_screen (2026-11-18-agent-reopen-screen) ---------------------------------------------
// approved -> draft. The reopen right is `maintainer` (as in the UI); the extra `editor` check keeps
// a key from reopening a screen it can never write to. `via: 'agent'` marks the ReviewEvent. The
// status pre-read only picks a clearer message; the core's conditional update still guards races.

const reopenScreenInputSchema = z.object({
  screenDbId: idSchema.describe('A screen id from list_screens[].id.'),
  expectedFingerprint: expectedFingerprintSchema,
  note: z
    .string()
    .trim()
    .min(1, 'note is required: say why the screen is reopened')
    .max(PROSE_FIELD_MAX_LENGTH)
    .describe('Why the screen is reopened. Required; recorded on the review history.'),
});
const reopenScreenOutputSchema = z.object({
  screenDbId: z.string(),
  status: z.string(),
  newFingerprint: z.string(),
  changeRequestCode: z.string().optional().describe('The one-member change request the reopen opened.'),
});

function registerReopenScreen(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'reopen_screen',
    {
      title: 'Reopen an approved screen',
      description:
        'Transitions a screen from approved back to draft so it can be written to again. Requires the maintainer role ' +
        'AND the editor role on this project, plus expectedFingerprint and a note saying why. ' +
        'Call only after the person confirmed this exact reopen in the conversation. ' +
        'Refused unless the project allows agents to reopen (list_projects `allowAgentReopen`). ' +
        'Fails if the screen is not currently approved. The reopen is recorded in the review history as made by an agent, and opens a one-member change request (`changeRequestCode`). ' +
        RETRY_RULE,
      inputSchema: reopenScreenInputSchema,
      outputSchema: reopenScreenOutputSchema,
    },
    async (input) =>
      guard('reopen_screen', input, async () => {
        const gate = await mcpAuthorize(actor, { screenId: input.screenDbId }, ['maintainer'], 'Screen not found');
        if (!gate.ok) return gate.result;
        if (!gate.access.roles.has('editor')) {
          return businessError(
            "forbidden: this API key's user lacks the editor role on this project -- reopening is only useful to a key that can then write",
          );
        }

        const screen = await prisma.screen.findUnique({
          where: { id: input.screenDbId },
          select: { status: true, project: { select: { allowAgentReopen: true } } },
        });
        if (!screen) return businessError('Screen not found');
        // The project switch comes before the status messages: while it is off, nothing about
        // this screen's state is worth explaining to an agent that may not reopen anything here.
        if (!effectiveAllowAgentReopen(screen.project)) {
          return businessError(AGENT_REOPEN_REFUSED_MESSAGE);
        }
        if (screen.status === 'review') {
          return businessError('This screen is in review, not approved. Only a reviewer can send it back to draft (reject, in the app).');
        }
        if (screen.status === 'draft') return businessError('This screen is already a draft; write to it directly.');

        const result = await transitionScreenStatusCore(actor, input.screenDbId, 'reopen', input.note, {
          expectedFingerprint: input.expectedFingerprint,
          via: 'agent',
          requireAgentReopenAllowed: true,
        });
        if (!result.success) return mapCoreError(result.error);
        if (!result.data.newFingerprint) return businessError('internal error');

        revalidatePath('/', 'layout');
        // The reopen opens a one-member change request: read it after the transition.
        const held = await changeRequestAnnotation(prisma, { kind: 'screen', targetId: input.screenDbId });
        const structuredContent = {
          screenDbId: input.screenDbId,
          status: result.data.status,
          newFingerprint: result.data.newFingerprint,
          ...(held ? { changeRequestCode: held.code } : {}),
        };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

// ---- approve_screen (2026-11-18-agent-reopen-screen, local install only) -------------------------
// draft -> review -> approved as two agent-attributed events. Registered only where
// localModeEnabled(): on a team server approval stays a human reviewer's act in the app.

const approveScreenInputSchema = z.object({
  screenDbId: idSchema.describe('A screen id from list_screens[].id.'),
  expectedFingerprint: expectedFingerprintSchema,
  acknowledgeIncomplete: z
    .boolean()
    .optional()
    .describe('Pass true only if the person agreed to approve with incomplete items.'),
  note: proseFieldSchema.optional(),
});
const approveScreenOutputSchema = z.object({ screenDbId: z.string(), status: z.string(), newFingerprint: z.string() });

function registerApproveScreen(server: McpServer, actor: SessionUser, guard: ToolGuard) {
  server.registerTool(
    'approve_screen',
    {
      title: 'Approve a screen (local install only)',
      description:
        'Local single-user install only. Moves a draft screen to approved (draft -> review -> approved) and records both ' +
        'steps in the review history as made by an agent. Call only after the person answered yes to re-approving this ' +
        'screen, after it was reopened in this task. Requires the reviewer role AND the editor role on this project, plus expectedFingerprint. ' +
        'Refused when nothing is written; an incomplete screen needs acknowledgeIncomplete: true. ' +
        RETRY_RULE,
      inputSchema: approveScreenInputSchema,
      outputSchema: approveScreenOutputSchema,
    },
    async (input) =>
      guard('approve_screen', input, async () => {
        const gate = await mcpAuthorize(actor, { screenId: input.screenDbId }, ['reviewer'], 'Screen not found');
        if (!gate.ok) return gate.result;
        // The submit step needs editor, the approve step reviewer.
        if (!gate.access.roles.has('editor')) {
          return businessError("forbidden: this API key's user lacks the editor role on this project -- approving goes through submit, which needs it");
        }

        const result = await approveScreenByAgentCore(actor, input.screenDbId, {
          expectedFingerprint: input.expectedFingerprint,
          acknowledgeIncomplete: input.acknowledgeIncomplete,
          note: input.note,
        });
        if (!result.success && result.error === SUBMIT_BLOCKED_ERROR) {
          return businessError('Nothing on this screen is written in the primary language yet -- there is nothing to approve.');
        }
        if (!result.success && result.error === SUBMIT_NEEDS_ACK_ERROR) {
          return businessError(
            'Some items are not complete (content, section, or a human-confirmed anchor missing). Pass acknowledgeIncomplete: true ' +
              'only if the person agreed to re-approve with these gaps.',
          );
        }
        if (!result.success && result.error === APPROVE_AFTER_SUBMIT_FAILED) {
          return businessError('Submitted, but approving failed: the screen is now in review. Tell the person to approve it in the app.');
        }
        if (!result.success) return mapCoreError(result.error);

        revalidatePath('/', 'layout');
        const structuredContent = { screenDbId: input.screenDbId, status: result.data.status, newFingerprint: result.data.newFingerprint };
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }),
  );
}

export function registerWriteTools(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor, 'write');
  registerUpdateSpecItem(server, actor, guard);
  registerCreateSpecItem(server, actor, guard);
  registerDeleteSpecItem(server, actor, guard);
  registerCreateSection(server, actor, guard);
  registerWriteScreenSpec(server, actor, guard);
  registerAnchorSpecItem(server, actor, guard);
  registerConfirmAnchors(server, actor, guard);
  registerUnanchorSpecItem(server, actor, guard);
  registerCreateProject(server, actor, guard);
  registerCreateScreen(server, actor, guard);
  registerCreateSharedSpec(server, actor, guard);
  registerLinkSharedSpec(server, actor, guard);
  registerUpdateSharedSpec(server, actor, guard);
  registerAddNodeComment(server, actor, guard);
  registerResolveNodeComment(server, actor, guard);
  registerSubmitScreenForReview(server, actor, guard);
  registerReopenScreen(server, actor, guard);
  if (localModeEnabled()) registerApproveScreen(server, actor, guard);
}
