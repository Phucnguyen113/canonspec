// Prompt registrations for the MCP endpoint (2026-09-07-mcp-workflow-prompts).
//
// A prompt here is a static script: it reads nothing, writes nothing, and never touches the
// database. The client fetches one and drops it into the conversation as if the human had
// typed it; the model then does the work with the tools tools.ts / write-tools.ts registered.
//
// That is why this file has no `prisma` import, and why the registrar is called separately
// from `registerMcpTools` rather than from inside it. Resolving an identifier or pre-loading
// data here would put an authorization decision in a code path that cannot report a business
// failure: a `prompts/get` error is a protocol-level JSON-RPC error, not the `isError: true`
// tool result every tool body returns for an unknown id. The scripts resolve identifiers with
// the tools instead, where a bad id gets a readable answer.
//
// `registerMcpPrompts` does take a `SessionUser` (2026-09-08-usage-analytics), but only to
// record who asked -- see the comment on the function itself. No handler below reads it.
//
// Scripts are arrays of single-quoted lines joined with newlines, never template literals --
// they are dense with backtick-quoted tool names, which a template literal would force us to
// escape one by one.
import 'server-only';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { recordUsage } from '@/lib/usage/record';
import type { SessionUser } from '@/lib/auth-guard';

const screenArgsSchema = z.object({
  screen: z
    .string()
    .min(1)
    .describe('The screen to work on: its name, its code (e.g. SCREEN_001), or a screenDbId.'),
});

const draftAcArgsSchema = z.object({
  screen: screenArgsSchema.shape.screen,
  rules: z
    .string()
    .optional()
    .describe(
      'Optional free text naming the rules to cover: rule codes (BR-1, BR-3) or names. ' +
        'Omit it to cover every rule that has no acceptance criterion yet.',
    ),
});

const projectArgsSchema = z.object({
  project: z.string().min(1).describe('The project to search: its name, or a project id.'),
});

/** One `user` message carrying the whole script. */
function scriptMessage(text: string) {
  return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] };
}

/** Step 1 of every screen-scoped script. The arg is free text on purpose -- a person knows the
 * screen's name or code, and only the app's own URL bar ever shows them a screenDbId. */
function resolveScreenStep(screen: string): string {
  return [
    '1. Resolve "' + screen + '" to a real screen id with `list_projects` then `list_screens`.',
    '   It may be a screen name, a screen code (e.g. SCREEN_001), or a screenDbId. If more than',
    '   one screen matches, stop and ask me which one.',
  ].join('\n');
}

// Every script repeats this one, read or write. An id the model made up is the single failure
// mode that yields a confident wrong answer instead of an error a person would notice.
const NEVER_INVENT_IDS =
  '- Never invent an id. Every id you pass must have come from a previous tool response.';

// Step 2 of the import_spec and audit_spec scripts, next to the references hint. A screen is one
// step of the product's business flows; implementing or judging it without knowing where the user
// arrives from and goes next is how a screen ends up right on its own and wrong in the journey.
// Not in verify_anchors / anchor_items: placing boxes on a design does not depend on the journey.
const FLOWS_HINT = [
  '   Before implementing the screen (or judging what it should do), read the flows it belongs to:',
  '   `flows` on that response lists them; read each with `get_flow({ flowId })` for the steps around it.',
].join('\n');

// Repeated at the top of both write scripts. One constant so the two can never drift apart --
// they are the same promises about the same fingerprint protocol and the same refusals.
const WRITE_GROUND_RULES = [
  'Ground rules for every step:',
  NEVER_INVENT_IDS,
  "- Chain fingerprints: pass a write tool's returned `newFingerprint` straight into the next",
  '  write on the same screen. Do not re-read `get_screen_spec` between chained writes.',
  '- On a `stale fingerprint` error, re-read once, retry once, then stop and tell me.',
  "- Write only the languages `list_projects` reports in that project's `languages`. Translate;",
  '  never copy one language into another.',
  '- If the screen is `approved`, every write is refused. Say so and stop -- it must be reopened first:',
  '  by a person in the UI, or with `reopen_screen` once the person has confirmed, if the key holds maintainer and editor',
  '  and `list_projects` shows `allowAgentReopen: true` for the project (a maintainer turns it on in the project settings).',
  "- If my API key's role is `reviewer`, the write steps are refused by design. Report that; do",
  '  not look for a way around it.',
  '- Writing convention for rule references: a sentence must read fine with every code removed.',
  '  Câu phải tự đọc hiểu khi xoá hết mã. Mã là trích dẫn cuối câu.',
  '  ❌ `User → UI-7, BR-2`',
  '  ✅ `User không thấy nút thêm [@Không có quyền thêm ·BR-2](spec:node/<id>)`',
  '  Tham chiếu quy tắc bằng `@` (theo id), không gõ tay `BR-n`: write the rule as a ref',
  "  `[@<rule name> ·BR-n](spec:node/<id>)` with the rule's id from `get_screen_spec`.",
].join('\n');

const IMPORT_SPEC_DESCRIPTION =
  'Author spec items for a screen -- from what you describe, from a file, or read off the ' +
  'design itself. Writes sections and items (unanchored); reuses an existing shared rule ' +
  'rather than retyping it.';

const FIND_SHARED_SPEC_DESCRIPTION =
  'Find an existing shared spec in a project before writing a new business rule, so the ' +
  'project stops accumulating duplicates of the same rule. Read-only.';

export function importSpecScript(screen: string): string {
  return [
    'You are authoring the spec for screen "' + screen + '" in Canonspec, through the',
    'spec-tool MCP server.',
    '',
    WRITE_GROUND_RULES,
    '',
    'Steps:',
    resolveScreenStep(screen),
    "   Note the project's `languages` and `primaryLanguage` while you are there.",
    '2. `get_screen_spec({ screenDbId, format: "json" })`. Keep `contentFingerprint`, and read',
    '   the items that already exist -- you are extending this screen, not restarting it. Do not',
    '   create an item that duplicates one already there.',
    '   If an item you will change or answer about has `references` / `referencedBy`, call `get_related_specs` on it first',
    '   -- a change here may contradict a spec on another screen.',
    FLOWS_HINT,
    '3. Decide where the spec content comes from, in this order:',
    '   a. I gave you a file path -> read that file.',
    '   b. I described the items in chat -> use that.',
    '   c. Neither -> ask me. If I say to work from the design, call',
    '      `get_design_image({ designDbId })` and `list_design_candidates({ designDbId })`,',
    '      propose items from the layer names and text content, and show me the proposed list',
    '      before you write anything.',
    '4. Before writing any business rule text, call `list_shared_specs({ projectId })`. If the',
    '   rule already exists there, link the item to it with `link_shared_spec` instead of',
    '   retyping the text onto the item. `link_shared_spec` takes no `expectedFingerprint` and',
    '   returns no `newFingerprint` -- it still writes `spec.logic` and `sharedSpecId`, both',
    '   hashed into `contentFingerprint`, so it invalidates the one you are holding. Re-read',
    '   `get_screen_spec` after any link, before your next write.',
    '5. Write with one `write_screen_spec` call per screen: `sections` for sections that do not',
    '   exist yet, and `create` with each item\'s `section` (`{ code }` for a section made in the',
    '   same call, `{ id }` for an existing one) and `spec` (`spec.required` and',
    '   `spec.logic`, in every language the project writes). Items you will link to a shared spec',
    '   are created without `spec`, then linked with `link_shared_spec`. A rule that belongs to the whole',
    '   screen and points at nothing on the design takes `specScope: "screen"` and',
    '   `itemType: "Other"`. It is all or nothing and takes the `expectedFingerprint` you hold;',
    '   the ids come back in input order.',
    '6. Report what you created, state plainly that none of it is anchored yet, and tell me to',
    '   run the `anchor_items` prompt on this screen next.',
  ].join('\n');
}

function findSharedSpecScript(project: string): string {
  return [
    'You are looking for an existing shared spec in project "' + project + '" so we do not',
    'create a duplicate one.',
    '',
    'Ground rules:',
    '- This run is READ-ONLY: do not create or link anything.',
    NEVER_INVENT_IDS,
    '',
    'Steps:',
    '1. Resolve "' + project + '" to a project id with `list_projects`. Ambiguous -> ask me.',
    '2. `list_shared_specs({ projectId })`. Present `code`, `name`, `logicPreview` and',
    '   `updatedAt` as a table.',
    '3. If I told you what rule I am about to write, rank the candidates by closeness, then call',
    '   `get_shared_spec` on the closest two or three to read the full text in every language',
    '   and see which items already use them.',
    '4. Give a verdict, not a list: reuse CS-xx (and say how to link it), or write a new one --',
    '   and if new, say specifically why none of the existing ones covers it.',
  ].join('\n');
}

const VERIFY_ANCHORS_DESCRIPTION =
  'Check the anchors already on a screen: does each box actually sit on the thing its item ' +
  'names? Read-only -- it reports drift, it does not fix it.';

const ANCHOR_ITEMS_DESCRIPTION =
  'Anchor a screen\'s unanchored spec items to regions on its design -- exact Figma bboxes ' +
  'where a candidate layer exists, a checked hand-drawn box where none does. Writes anchors ' +
  '(always as "suggested"; a human confirms them in the UI).';

function verifyAnchorsScript(screen: string): string {
  return [
    'You are auditing the anchors that already exist on screen "' + screen + '" in Canonspec.',
    '',
    'Ground rules:',
    '- This run is READ-ONLY. Do not call any write tool, even if I ask you to fix something',
    '  mid-run -- tell me to run the `anchor_items` prompt instead.',
    NEVER_INVENT_IDS,
    '',
    'Steps:',
    resolveScreenStep(screen),
    '2. `get_screen_spec({ screenDbId, format: "json" })`. Group the anchored items by',
    '   `designId`.',
    '   If an item you will change or answer about has `references` / `referencedBy`, call `get_related_specs` on it first',
    '   -- a change here may contradict a spec on another screen.',
    '3. Per design, call `get_design_image_annotated({ designDbId, highlightNodeIds })` in',
    '   batches of AT MOST 10 items. Never draw a whole screen at once: badge numbers are',
    '   allowed to repeat, and seventy overlapping boxes are unreadable.',
    "4. For each box, compare the item's name and type against what is actually inside that",
    '   region of the image. Sort every item into: matches / wrong place / not sure. Report the',
    '   "not sure" group -- do not quietly drop it.',
    '5. Look hardest at items with no `figmaNodeId` key (hand-drawn; the markdown rendering',
    '   shows these as `Figma node: none`). Those do not follow a layer through a resync, so',
    '   drift collects there.',
    '6. Report a table -- item, verdict, and for anything wrong, the bbox you would use instead',
    '   -- then tell me to run the `anchor_items` prompt to apply the fixes.',
  ].join('\n');
}

const AUDIT_SPEC_DESCRIPTION =
  'Compare a spec that lives outside the app -- a file, or the codebase in this working ' +
  'directory -- against the spec stored on the server for one screen. Read-only.';

export function auditSpecScript(screen: string): string {
  return [
    'You are comparing a spec that lives outside Canonspec against the spec stored on the',
    'server for screen "' + screen + '".',
    '',
    'Ground rules:',
    '- This run is READ-ONLY, without exception. Do not call a single write tool, no matter what',
    '  I ask during the run. If I want the differences applied, tell me to run the `import_spec`',
    '  prompt.',
    NEVER_INVENT_IDS,
    '',
    'Steps:',
    resolveScreenStep(screen),
    '2. `get_screen_spec({ screenDbId, format: "json" })`. This is the server side of the',
    '   comparison.',
    '   If an item you will change or answer about has `references` / `referencedBy`, call `get_related_specs` on it first',
    '   -- a change here may contradict a spec on another screen.',
    FLOWS_HINT,
    '3. Ask me what to compare it against, if I have not already said: a FILE, or the CODEBASE',
    '   in this working directory.',
    "4a. FILE -- read it. An Excel file in this product's import format maps by column. A",
    '    hand-written document maps by meaning. Neither carries node ids, so every row you pair',
    '    is a judgement: label each pairing `certain`, `probable`, or `could not pair`, and never',
    '    present a probable pairing as a fact.',
    '4b. CODEBASE -- work out which routes/components implement this screen from its name and',
    '    code. State the list of files you are about to read BEFORE you compare anything, so I',
    '    can stop you if you are in the wrong module. If you find no plausible entry point, stop',
    '    and ask me.',
    '5. Pull the shared rules too: `list_shared_specs({ projectId })`, and `get_shared_spec` for',
    '   the ones this screen\'s items link to. A shared rule implemented differently in two',
    '   places is exactly what this audit exists to catch.',
    '6. Report four groups and nothing else:',
    '   - in the source, missing on the server',
    '   - on the server, missing from the source',
    '   - present in both but different -- say what differs (required-ness, limits, wording,',
    '     behaviour)',
    '   - shared rules applied inconsistently',
    '   Also flag every logic line that consists only of references or codes (`@...`, `UI-7`,',
    '   `BR-2`) with no content of its own, and any hand-typed `BR-n` that is not a reference.',
    '   Câu phải tự đọc hiểu khi xoá hết mã. Mã là trích dẫn cuối câu.',
    '   ❌ `User → UI-7, BR-2`',
    '   ✅ `User không thấy nút thêm [@Không có quyền thêm ·BR-2](spec:node/<id>)`',
    '   Tham chiếu quy tắc bằng `@` (theo id), không gõ tay `BR-n`.',
    '7. End with the confidence caveat: which pairings were probable rather than certain, and',
    '   what you could not check at all.',
  ].join('\n');
}

// Step 2 deliberately does NOT name `anchor_spec_item` when it says a screen-scoped item cannot
// be anchored. Naming it there would put the write tool's name above the dry-run step and trip
// the ordering test in prompts.test.ts -- which is the test doing its job, not a false alarm:
// the first thing this script should teach is "preview", not "anchor".
function anchorItemsScript(screen: string): string {
  return [
    'You are anchoring spec items to design regions on screen "' + screen + '" in Canonspec,',
    'through the spec-tool MCP server.',
    '',
    WRITE_GROUND_RULES,
    '- Every anchor you create lands `anchorStatus: "suggested"`. You confirm one only through',
    '  `confirm_anchors`, and only after a reviewer in a fresh context (a subagent that did not',
    '  place the anchors) has read the annotated design image and the spec; otherwise a human',
    '  confirms anchors in the UI.',
    '',
    'Steps:',
    resolveScreenStep(screen),
    '2. `get_screen_spec({ screenDbId, format: "json" })`. Keep `contentFingerprint`. Take the',
    '   items whose `anchorStatus` is `"none"`. Skip every item with `specScope: "screen"` -- it',
    '   has nothing to point at and the anchor call rejects it. Note each design\'s `id` and',
    '   `poolVersion`.',
    '   If an item you will change or answer about has `references` / `referencedBy`, call `get_related_specs` on it first',
    '   -- a change here may contradict a spec on another screen.',
    '3. `list_design_candidates({ designDbId })`. Match items to candidates by layer name and',
    '   text content. Show me the match table before you write anything.',
    "4. Matched item -> pass the candidate's `bbox` and `figmaNodeId` VERBATIM, plus the design's",
    '   `poolVersion`. Do not measure pixels, do not round, do not adjust the numbers. Figma',
    '   already gave you the exact region.',
    '5. No candidate (manual-upload design, or a region that is not a layer) -> call',
    '   `get_design_image({ designDbId })`, the UNANNOTATED one, so boxes that are already',
    '   placed do not bias you. Measure on that image and divide by the dimensions THAT response',
    '   states in `content[1]`. Never divide by `designs[].width`/`height`: that is the original,',
    '   unscaled size, 2-5x larger than the image you measured on, and dividing by it pulls every',
    '   box toward the top-left.',
    '6. MANDATORY before any hand-drawn write:',
    '   `get_design_image_annotated({ designDbId, previewBbox: {x,y,w,h}, highlightNodeIds: [] })`.',
    '   Look at where the dashed box actually landed. Wrong? Recompute and call again -- this',
    '   writes nothing, so iterate as many times as you need. Do not call `anchor_spec_item`',
    '   until the preview sits on the right thing.',
    '7. `anchor_spec_item(...)`, chaining `newFingerprint`. If the item already carries a',
    '   `figmaNodeId` you MUST pass a `figmaNodeId`; the call is refused otherwise, because',
    '   dropping a Figma link is a real decision (use `unanchor_spec_item` first if that is',
    '   genuinely what you want).',
    '8. VERIFY AFTER WRITING:',
    '   `get_design_image_annotated({ designDbId, highlightNodeIds: [the ids you just anchored] })`,',
    '   in batches of at most 10. Confirm each box sits on the thing its item names. Report every',
    '   one that does not, and offer the bbox you would use instead.',
    '9. Finish with: how many anchors you created, that all of them are `suggested`, and that I',
    '   have to confirm them in the UI before they reach an export.',
  ].join('\n');
}

const DRAFT_AC_DESCRIPTION =
  'Draft acceptance criteria (Given / When / Then) for a screen\'s business rules, boundary by ' +
  'boundary, plus a named-data fixture. Writes criteria (always as "suggested"; a human ' +
  'confirms them in the UI). Does not touch the spec itself.';

// Names the AC write tools on purpose (it is a write script) and NEVER a spec write tool: the
// spec is not this script's to change, and prompts.test.ts pins that.
export function draftAcScript(screen: string, rules?: string): string {
  const which = rules?.trim()
    ? 'Cover exactly these rules: ' +
      rules.trim() +
      ' (rule codes or names; match them against the rules in `get_screen_spec`).'
    : 'No rules were named, so cover every rule in `uncoveredRules` from `list_acceptance_criteria`.';
  return [
    'You are drafting acceptance criteria (AC) for screen "' + screen + '" in Canonspec,',
    'through the spec-tool MCP server.',
    '',
    'Ground rules for every step:',
    NEVER_INVENT_IDS,
    "- Write in the project's primary language (the first entry of `languages` from",
    '  `list_projects`). Every AC field -- `given`, `when`, `then` -- and the fixture use it.',
    '- Every AC you create lands `status: "suggested"`; editing a confirmed one sends it back to',
    '  `suggested`. There is no tool to confirm one: a human confirms AC in the UI.',
    '- You cannot delete a confirmed AC. Do not try.',
    '- If my API key\'s role is `reviewer`, the write steps are refused by design. Report that;',
    '  do not look for a way around it.',
    '- Writing convention for rule references: a sentence must read fine with every code removed.',
    '  Câu phải tự đọc hiểu khi xoá hết mã. Mã là trích dẫn cuối câu.',
    '  ❌ `User → UI-7, BR-2`',
    '  ✅ `User không thấy nút thêm [@Không có quyền thêm ·BR-2](spec:node/<id>)`',
    '  Tham chiếu quy tắc bằng `@` (theo id), không gõ tay `BR-n`: write the rule as a ref',
    "  `[@<rule name> ·BR-n](spec:node/<id>)` with the rule's id from `get_screen_spec`.",
    '',
    'Steps:',
    resolveScreenStep(screen),
    '2. Read `get_screen_spec({ screenDbId, format: "json" })` and `list_acceptance_criteria`',
    '   for that screen. Note the rules (id, code, name, limits), the existing AC and the',
    '   current fixture.',
    '3. No fixture yet? Propose one and write it with `set_screen_fixture` BEFORE any AC:',
    '   a persona / role, a fixed "today" date, and sample data with real names (not "user A").',
    '   Pass `expectedUpdatedAt`: `fixture.updatedAt` from `list_acceptance_criteria`, or',
    '   `null` when it showed no fixture (a stale stamp is refused; re-read and retry).',
    '   Show it to me as you write it. If a fixture exists, reuse its names and dates as they are.',
    '4. ' + which,
    '   For each rule, write AC by boundary: just before the threshold, exactly on it, just',
    '   after it; empty; over the limit; wrong permission. Only the boundaries that rule really',
    '   has -- do not pad a rule with cases it cannot produce.',
    '5. Each AC checks ONE behaviour. `given` uses concrete data from the fixture ("Lan, signed',
    '   in as editor, with 3 items in the cart"), never "valid data". Set `verify` to `"auto"`',
    '   when a test can check it, `"manual"` when a person must.',
    '6. Set `targetIds` to the node ids the AC is about (rule and items on this screen only; ids',
    '   from `get_screen_spec`). In the text, refer to a rule with the ref form above, never a',
    '   hand-typed `BR-n`. Set `sectionId` when a section fits.',
    '7. Do not create an AC that repeats one already in `list_acceptance_criteria` -- compare',
    '   the content, not just the code. Then send the new ones with',
    '   `create_acceptance_criteria` in batches of at most 50 (more is refused and nothing is',
    '   written). A bad item fails the whole batch: fix it and resend.',
    '8. Finish with: how many AC you created, which rules they cover, which rules you skipped',
    '   and why, and that all of them are `suggested` until I confirm them in the UI.',
    '   To correct one you wrote, use `update_acceptance_criterion`; to remove one that is still',
    '   `suggested`, use `delete_acceptance_criterion`.',
  ].join('\n');
}

// `actor` là mới (2026-09-08-usage-analytics). Comment trong route.ts từng nói prompt không
// nhận actor vì chúng là script tĩnh, không phải dữ liệu -- điều đó vẫn đúng về NỘI DUNG
// prompt (không lời gọi nào dưới đây đọc actor để quyết định trả về gì), nhưng để biết AI gọi
// thì vẫn phải truyền vào.
export function registerMcpPrompts(server: McpServer, actor: SessionUser): void {
  // Prompt là script tĩnh, không có nhánh lỗi nghiệp vụ, nên outcome luôn 'ok'. Không có
  // projectId/screenId: arg của prompt là chuỗi tự do chỉ màn ("màn login", "SCREEN_001"),
  // chưa resolve thành id, và ta không resolve nó chỉ để làm analytics.
  const recordPrompt = (name: string) =>
    recordUsage({ surface: 'mcp_prompt', name, outcome: 'ok', actorId: actor.id });

  server.registerPrompt(
    'import_spec',
    {
      title: 'Author spec items for a screen',
      description: IMPORT_SPEC_DESCRIPTION,
      argsSchema: screenArgsSchema,
    },
    async ({ screen }) => {
      await recordPrompt('import_spec');
      return scriptMessage(importSpecScript(screen));
    },
  );
  server.registerPrompt(
    'find_shared_spec',
    {
      title: 'Find a reusable shared spec',
      description: FIND_SHARED_SPEC_DESCRIPTION,
      argsSchema: projectArgsSchema,
    },
    async ({ project }) => {
      await recordPrompt('find_shared_spec');
      return scriptMessage(findSharedSpecScript(project));
    },
  );
  server.registerPrompt(
    'verify_anchors',
    {
      title: 'Verify existing anchors',
      description: VERIFY_ANCHORS_DESCRIPTION,
      argsSchema: screenArgsSchema,
    },
    async ({ screen }) => {
      await recordPrompt('verify_anchors');
      return scriptMessage(verifyAnchorsScript(screen));
    },
  );
  server.registerPrompt(
    'audit_spec',
    {
      title: 'Audit a spec against the server',
      description: AUDIT_SPEC_DESCRIPTION,
      argsSchema: screenArgsSchema,
    },
    async ({ screen }) => {
      await recordPrompt('audit_spec');
      return scriptMessage(auditSpecScript(screen));
    },
  );
  server.registerPrompt(
    'anchor_items',
    {
      title: 'Anchor unanchored spec items',
      description: ANCHOR_ITEMS_DESCRIPTION,
      argsSchema: screenArgsSchema,
    },
    async ({ screen }) => {
      await recordPrompt('anchor_items');
      return scriptMessage(anchorItemsScript(screen));
    },
  );
  server.registerPrompt(
    'draft_acceptance_criteria',
    {
      title: 'Draft acceptance criteria for a screen',
      description: DRAFT_AC_DESCRIPTION,
      argsSchema: draftAcArgsSchema,
    },
    async ({ screen, rules }) => {
      await recordPrompt('draft_acceptance_criteria');
      return scriptMessage(draftAcScript(screen, rules));
    },
  );
}
