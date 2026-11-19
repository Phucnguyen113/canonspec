# One-call Spec Writes per Screen — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an agent write a whole screen's sections and items (with section and spec text) in one MCP call, give `create_spec_item` `sectionId`/`spec`, and let `preview_design_html` skip images, then measure the kit on one benchmark scenario.

**Architecture:** The in-transaction bodies of `createSectionCore`, `createSpecItemCore` and `saveSpecDetailCore` are extracted so a new `writeScreenSpecCore` runs many of them in one transaction behind one fingerprint check. A new MCP tool `write_screen_spec` wraps it; `create_spec_item` routes through it when given `sectionId`/`spec`. Kit skills, the MCP prompt, the kit's fake MCP and eval checker learn the new tool.

**Tech Stack:** Next.js 16 app router, Prisma (Postgres), zod, `@modelcontextprotocol/server`; vitest (unit/render), Playwright (MCP integration); Node `node --test` for the kit.

**Spec:** `docs/superpowers/specs/2026-11-19-mcp-batch-write-design.md`

## Global Constraints

- No change to the default behaviour of any existing tool; existing tests for the three cores and the write tools pass unchanged.
- All-or-nothing: a failed `write_screen_spec` leaves the screen and its `contentFingerprint` exactly as before.
- Keep every existing write rule: fingerprint check under the screen lock (`runFingerprintGatedMutation` after `assertScreenEditable`), approved-screen lock, `requireIncluded: true` for MCP, language rules (`checkLocLanguages`, create vs patch mode), shared-spec items' logic never edited, revisions, `publishScreenChange` events.
- Limits: `sections` ≤ 20, `create.length + update.length` ≤ 100, at least one of the three lists non-empty.
- Errors for a bad entry are prefixed with its position: `sections[i]: `, `create[i]: `, `update[i]: `.
- Outputs are in input order.
- `preview_design_html.maxImages`: integer 0–20; omitted = today's behaviour.
- Ask the user before starting the benchmark run (Task 7). No extra runs without asking.
- Fresh worktree setup first (memory "worktree test setup"): copy `apps/web/.env` from the main checkout, `pnpm install`, `pnpm --filter @canonspec/viewer build`; never run `test:unit` and `test:mcp` at the same time; known pre-existing unit failures are not regressions.

## Review Focus

1. **Item created with a section but no `spec`** — must still get its baseline revision and land in the section; no half Spec row. Test in Task 2.
2. **`update` entry whose `nodeId` is on another screen** — refused with `update[i]:` and nothing written, even though authorization for the screen passed. Test in Task 2 (core) and Task 3 (tool authorizes the screen, not each node).
3. **`create` entry with `section: { code }` naming a section created earlier in the same call AND an existing section's code** — existing code in `sections` is refused (`sections[i]: a section with this code already exists on this screen`); a `code` reference resolves new-first-then-existing. Test in Task 2.
4. **Batch after `link_shared_spec`** — an `update` touching `spec.logic` of a linked item is refused; an update of only `required` or `sectionId` on that item is allowed (same as today's `update_spec_item`). Test in Task 2.
5. **Kit eval checks that name `create_spec_item`/`update_spec_item`/`create_section`** (e.g. "no item writes before the read-back turn") must not pass trivially when the agent uses `write_screen_spec`. Test in Task 6.

---

### Task 1: Extract in-transaction bodies (no behaviour change)

**Files:**
- Modify: `apps/web/src/lib/spec-write/sections-core.ts`, `spec-items-core.ts`, `spec-detail-core.ts`
- Modify: `apps/web/tests/unit/realtime/publish-coverage.test.ts` (classify the new exports)

**Interfaces:**
- Produces (exported, each runs inside a caller's transaction that already holds the screen lock and the fingerprint gate; each publishes its own `publishScreenChange`):
  - `createSectionInTx(tx: PrismaTx, actor: SessionUser, screenId: string, input: { code: string; name: Loc }, via: 'ui' | 'agent'): Promise<SectionDTO>` — duplicate-code check, append order, create, publish `section.changed`.
  - `createSpecItemInTx(tx: PrismaTx, actor: SessionUser, screenId: string, input: PreparedSpecItemCreate, via): Promise<NodeDTO>` — badge, rule number, node create, baseline revision, publish `node.created`. `PreparedSpecItemCreate` = what `createSpecItemCore` computes before its transaction today (name, type, scope, optional anchor/figma fields).
  - `applySpecDetailPatchInTx(tx: PrismaTx, actor: SessionUser, nodeId: string, patch: SaveSpecDetailPatch, options: { requireIncluded?: boolean; machineWrite?: boolean; unlinkSharedSpec?: boolean; via }): Promise<SaveSpecDetailTxData>` — the body of `saveSpecDetailCore`'s transaction from `currentNode` read through revision + publish. `SaveSpecDetailTxData` = what that transaction returns today.
- The three cores keep their signatures and call these.

- [ ] **Step 1:** Run the current suites as a baseline: `pnpm --filter web exec vitest run tests/unit/spec-write tests/unit/realtime` — note pass/fail counts.
- [ ] **Step 2:** Extract the three functions and make the cores call them. `createSectionCore` moves its `publishScreenChange` into `createSectionInTx`.
- [ ] **Step 3:** Add the three names to `WRITES` in `publish-coverage.test.ts`.
- [ ] **Step 4:** Re-run Step 1's command. Expected: same counts, no new failures. Then `pnpm --filter web exec tsc --noEmit`.
- [ ] **Step 5:** Commit `refactor(spec-write): extract in-transaction bodies of section/item/detail cores`.

### Task 2: `writeScreenSpecCore`

**Files:**
- Create: `apps/web/src/lib/spec-write/screen-spec-batch-core.ts`
- Create: `apps/web/tests/unit/spec-write/screen-spec-batch-core.test.ts`
- Modify: `apps/web/tests/unit/realtime/publish-coverage.test.ts` (`writeScreenSpecCore` → `NOT_SCREEN_WRITES`, "delegates to the *InTx bodies")

**Interfaces:**
- Consumes: Task 1's three `*InTx` functions.
- Produces:

```ts
export type BatchSectionRef = { id: string } | { code: string };
export interface ScreenSpecBatch {
  sections?: { code: string; name: Loc }[];
  create?: { itemName: Loc; itemType: ItemType; specScope?: SpecScope; section?: BatchSectionRef;
             spec?: { required: boolean; logic: Loc; min?: string | null; max?: string | null; default?: string | null; formatPlaceholder?: string | null } }[];
  update?: { nodeId: string; itemName?: Loc; itemType?: ItemType; status?: NodeStatus; section?: BatchSectionRef | null;
             spec?: SaveSpecDetailPatch['spec'] }[];
}
export interface ScreenSpecBatchResult {
  newFingerprint?: string;
  sections: { code: string; sectionId: string }[];
  created: { nodeId: string; ruleCode?: string }[];
  updated: { nodeId: string }[];
  plainRuleCodes: { entry: string; hits: PlainRuleCodeHit[] }[];   // entry = 'create[0]' / 'update[2]', only entries that wrote logic
}
export async function writeScreenSpecCore(actor: SessionUser, screenId: string, batch: ScreenSpecBatch,
  options: { expectedFingerprint?: string; requireIncluded?: boolean; via: 'ui' | 'agent' }): Promise<ActionResult<ScreenSpecBatchResult>>;
export const BATCH_MAX_SECTIONS = 20;
export const BATCH_MAX_ITEMS = 100;
```

Order inside the one transaction: `assertScreenEditable` → `runFingerprintGatedMutation` → sections → creates (each: `createSpecItemInTx`, then `applySpecDetailPatchInTx` with `{ sectionId, spec }` when either is given, `machineWrite: true`) → updates (`applySpecDetailPatchInTx`, no `unlinkSharedSpec`). Pre-transaction validation: limits, non-empty, item types/scopes, primary-language names (same messages as the single cores), same `nodeId` twice in `update`, duplicate `code` within `sections`. An error thrown by an entry is re-thrown as `BusinessError` with the entry prefix; `StaleFingerprintError` passes through unprefixed. `plainRuleCodes` scanned after commit with `scanPlainRuleCodes(nodeId)` for entries that wrote logic.

- [ ] **Step 1: Write failing tests** (`setup()` as in `spec-items-core.test.ts`, `expectedFingerprint` from `screenFingerprint(screen.id)`):
  - `writes sections, items with section and spec, and edits in one fingerprint step` — 1 section `{code:'S1'}`, 2 creates (one `section:{code:'S1'}` + spec, one `specScope:'screen'`), 1 update of an existing node's `required`; expect `sections[0].code==='S1'`, `created.length===2`, `created[1].ruleCode` matches `/^BR-/`, nodes have `sectionId`, Spec rows exist, `newFingerprint === await screenFingerprint(screen.id)`.
  - `a bad entry in the middle writes nothing` — 3 creates, the 2nd has `section:{code:'NOPE'}`; expect `{success:false, error: 'create[1]: …'}`, node count and fingerprint unchanged, no section created.
  - `stale fingerprint refuses the whole batch` — error `'stale_fingerprint'`.
  - `existing section code in sections is refused` — error starts `sections[0]: `.
  - `code reference resolves a section created in the same call before an existing one` — (Review Focus 3).
  - `item created with a section but no spec gets its baseline revision only` — (Review Focus 1): 1 revision, no Spec row, `sectionId` set.
  - `update of a node on another screen is refused` — (Review Focus 2).
  - `same node twice in update is refused` — before any DB write.
  - `logic edit on a shared-spec-linked item is refused; required-only edit is allowed` — (Review Focus 4), uses `createTestSharedSpec` + `createTestSpec`.
  - `approved screen is refused` — `screenStatus:'approved'`, error equals `SCREEN_LOCKED_MESSAGE`.
  - `writes the same revisions as create-then-update` — created item with spec has 2 revisions (baseline + spec).
  - `limits` — 101 items / 21 sections / all-empty refused.
- [ ] **Step 2:** `pnpm --filter web exec vitest run tests/unit/spec-write/screen-spec-batch-core.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement `screen-spec-batch-core.ts`.
- [ ] **Step 4:** Re-run → PASS; also `tests/unit/realtime/publish-coverage.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(spec-write): writeScreenSpecCore — sections, items and edits in one transaction`.

### Task 3: MCP `write_screen_spec`, and `create_spec_item` with `sectionId`/`spec`

**Files:**
- Modify: `apps/web/src/lib/mcp/write-tools.ts` (new `registerWriteScreenSpec`, extend `createSpecItemInputSchema` + handler + description)
- Modify: `apps/web/src/lib/usage/registry.ts` (`MCP_TOOL_NAMES` += `'write_screen_spec'`)
- Create: `apps/web/tests/mcp/write-screen-spec.test.ts` (sorts after `mcp-endpoint.test.ts`; writes only to the `FIXTURE.writeScreenId` graph)

**Interfaces:**
- Consumes: `writeScreenSpecCore`, `BATCH_MAX_*` (Task 2).
- Input schema: as the spec's §2, with `section` as `z.union([z.object({ id: idSchema }), z.object({ code: shortFieldSchema })])`; `create[].spec` = `{ required: z.boolean(), logic: logicLocSchema, min/max/default/formatPlaceholder: shortFieldSchema.nullable().optional() }`; `update[].spec` = existing `specPatchSchema`.
- Output schema: `{ newFingerprint, sections, created, updated, brokenRefs?: brokenRefsSchema, warnings?: [{ entry, code, suggestion? }] }`.
- Handler: `mcpAuthorize(actor, { screenId }, ['editor'])`; `checkLocLanguages({ screenId }, entries)` with `mode:'create'` for section names, created item names and created logic, `mode:'patch'` for update names, and for update logic `'create'` when that node has no Spec row (one `prisma.spec.findMany({ where: { nodeId: { in } } })`); core with `{ expectedFingerprint, requireIncluded: true, via: 'agent' }`; `mapCoreError`; `revalidatePath('/', 'layout')`; `brokenRefsFor` over the union of written logic; warnings as `update_spec_item` builds them, plus `entry`.
- Description must contain: `expectedFingerprint`, "all or nothing", "in input order", "prefer this over create_section + create_spec_item + update_spec_item when writing more than one item", `REF_SYNTAX_NOTE`, `RETRY_RULE`.
- `create_spec_item`: optional `sectionId: idSchema` and `spec` (same shape as `create[].spec`); when either is present call `writeScreenSpecCore` with one `create` entry and return `{ nodeId, newFingerprint, ruleCode? }` (+ `brokenRefs`). Description drops "assign one afterward via update_spec_item".

- [ ] **Step 1: Write failing tests** in `write-screen-spec.test.ts` (pattern: `write-content-tools.test.ts`'s clients, `currentFingerprint`, `errorText`, `localeText`):
  - `listed with input/output schema; description names expectedFingerprint and re-read`.
  - `reviewer key is forbidden`.
  - `happy path: section by code + 2 items with spec + 1 update → ids in input order, fingerprint chains, rows in DB`.
  - `bad entry → isError, text starts with create[1]:, fingerprint unchanged`.
  - `language rule: missing a configured language on a created item is refused; on an update patch it is allowed`.
  - `approved screen → SCREEN_LOCKED_MCP_TEXT`.
  - `create_spec_item with sectionId + spec writes both in one call`; `create_spec_item without them behaves as before` (existing tests cover).
  - `brokenRefs reported for a ref to a missing node`.
- [ ] **Step 2:** `pnpm --filter web test:mcp -- write-screen-spec` → FAIL.
- [ ] **Step 3:** Implement; add to registry.
- [ ] **Step 4:** `pnpm --filter web test:mcp` (whole suite, alone) → no new failures; `pnpm --filter web exec vitest run tests/unit/usage` → PASS.
- [ ] **Step 5:** Commit `feat(mcp): write_screen_spec, and create_spec_item takes sectionId and spec`.

### Task 4: `preview_design_html` `maxImages`

**Files:**
- Modify: `apps/web/src/lib/mcp/design-tools.ts` (`PreviewDesignHtmlInput.maxImages?: number`, schema `z.number().int().min(0).max(20).optional()`, image loop stops adding images after `maxImages`, the rest go to `imagesOmitted`; description)
- Test: `apps/web/tests/render/mcp-tool.test.ts`

Description adds: "`maxImages: 0` returns only the JSON part (render errors, candidates, anchoring, warnings); to look at the rendered design, prefer a subagent so the images do not stay in your main conversation."

- [ ] **Step 1: Failing tests** in the `preview_design_html (real renderer)` describe: two-section HTML; `maxImages: 0` → `content.length === 1`, `imagesOmitted` lists both labels, `anchoring` present; `maxImages: 1` → one image part, second label omitted; omitted → both images (existing behaviour).
- [ ] **Step 2:** `pnpm --filter web test:render -- mcp-tool` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Re-run → PASS.
- [ ] **Step 5:** Commit `feat(mcp): preview_design_html maxImages`.

### Task 5: Agent-facing text (server, prompt, kit skills)

**Files:**
- Modify: `apps/web/src/lib/mcp/server-instructions.ts` — add: `'- To write a screen\'s spec, use \`write_screen_spec\`: one call creates its sections and items (with section and spec text) and edits existing items.'`
- Modify: `apps/web/src/lib/mcp/prompts.ts` step 5 → `write_screen_spec` (sections, items with `section` and `spec`, screen rules with `specScope: "screen"`, `itemType: "Other"`), one call per screen.
- Modify: `apps/web/tests/unit/mcp/prompts.test.ts`, `apps/web/tests/mcp/prompts.test.ts` where they assert the old step text / tool list (keep `create_spec_item` in the tool list; add `write_screen_spec`).
- Modify: `apps/canonspec-kit/skills/spec-driver/SKILL.md` — `writeSpecItem` row: `write_screen_spec`, `create_section`, `create_spec_item`, `update_spec_item`, `create_screen`; note "`write_screen_spec` first: one call per screen for new sections, new items with their section and spec, and edits; all or nothing; ids come back in input order. Single tools only for a one-off change." `previewDesign` row: "In the main conversation pass `maxImages: 0` (errors, anchoring); look at images in a subagent."
- Modify: `apps/canonspec-kit/skills/spec-design/SKILL.md` (the `previewDesign` paragraph near line 70) and `references/html-design-rules.md` (the `preview_design_html` bullet) — same preview guidance.

- [ ] **Step 1:** Edit the files.
- [ ] **Step 2:** `pnpm --filter web exec vitest run tests/unit/mcp` → PASS; `pnpm --filter web test:mcp -- prompts` → PASS; `pnpm --filter @canonspec/canonspec-kit test` → no new failures (skill text tests).
- [ ] **Step 3:** Commit `docs(mcp,kit): point agents at write_screen_spec and image-free previews`.

### Task 6: Kit fake MCP and eval checker understand the new tool

**Files:**
- Modify: `apps/canonspec-kit/canonspec/evals/fake-mcp.mjs` — tool entry + handler `write_screen_spec` (all-or-nothing: validate every entry against a `structuredClone` of the screen, commit the clone only on success; reuse the existing handlers' rules), `create_spec_item` schema/handler accept `sectionId`/`spec`, `preview_design_html` accepts `maxImages`.
- Modify: `apps/canonspec-kit/canonspec/evals/run.mjs` — `judge()` sees each `write_screen_spec` call as its parts: `sections[i]` → `create_section` `{ screenDbId, code, name }`, `create[i]` → `create_spec_item` `{ screenDbId, ...entry }`, `update[i]` → `update_spec_item` `{ ...entry }` (with `section.id` → `sectionId`), for both the fake-MCP log (`callsWithResults`) and transcript `tool_use` blocks (same `id`, so `toolResults` still maps). One helper `expandBatchCalls`.
- Modify: `apps/canonspec-kit/canonspec/evals/lifecycle/checks.mjs` — `SCREEN_WRITES` += `'write_screen_spec'`.
- Test: `apps/canonspec-kit/canonspec/tests/eval-checks.test.mjs`

- [ ] **Step 1: Failing tests:** `notInTurns create_spec_item fails when write_screen_spec with a create entry ran in that turn` (Review Focus 5); `called create_section counts write_screen_spec sections`; `textBeforeCall create_spec_item with argPattern matches a write_screen_spec create entry`; fake MCP: `write_screen_spec all-or-nothing` and `ids in input order`.
- [ ] **Step 2:** `pnpm --filter @canonspec/canonspec-kit test` → new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Re-run → PASS, no other failures.
- [ ] **Step 5:** Commit `feat(evals): fake MCP and eval checks understand write_screen_spec`.

### Task 7: One benchmark run (S2, sonnet, kit) and the report

**Files:**
- Merge: `phucrr/feat.workflow-benchmark` into `phucrr/feat.mcp-batch-write` (harness + evals; its untracked result files stay in that worktree).
- Modify: `apps/canonspec-kit/canonspec/evals/workflow/token-breakdown.mjs` — `SPEC_WRITES` += `'write_screen_spec'`.
- Create: `apps/canonspec-kit/canonspec/evals/workflow/RESULTS-mcp-batch.md`

- [ ] **Step 1:** Merge; resolve conflicts if any; `pnpm --filter @canonspec/canonspec-kit test` → PASS. Commit the `token-breakdown.mjs` change.
- [ ] **Step 2:** Check `~/.canonspec`: read its harness marker (`lifecycle-harness.json`). If harness-owned with the old tarball, move it to `~/php/kit-trials/canonspec-home-harness-main-2026-11-19`; if it is the user's own data, back it up and move it aside as `~/php/kit-trials/workflow/BUILD.md` describes. Record what was done in `BUILD.md`.
- [ ] **Step 3: Ask the user** to start the run (S2 sonnet kit, 1 run, ~$10–25).
- [ ] **Step 4:** From `apps/canonspec-kit`: `node canonspec/evals/workflow/run-until-done.mjs --stage run -- --label mcp-batch --arms kit --scenarios S2 --models sonnet --n S2=1` (a fresh CLI tarball is packed from this branch since `~/.canonspec` is absent).
- [ ] **Step 5:** `node canonspec/evals/workflow/run.mjs examine --label mcp-batch && node canonspec/evals/workflow/run.mjs judge --label mcp-batch && node canonspec/evals/workflow/run.mjs report --label mcp-batch`; then `node canonspec/evals/workflow/token-breakdown.mjs ~/php/kit-trials/workflow/mcp-batch/S2-mvp_sonnet_kit_1` and the same for `main/S2-mvp_sonnet_kit_1` and `_2`.
- [ ] **Step 6:** Write `RESULTS-mcp-batch.md`: a table of main-agent calls, spec-write calls (`write_screen_spec` counted separately), previews and their image count, peak context, re-read, cost, minutes, user turns, and the quality columns, for the new run vs. the two `main` runs; whether the agent still previewed the design, reviewed anchors and kept spec and design in sync. If a quality column is worse, read that run and say whether the new tools caused it. Commit.
- [ ] **Step 7:** Restore the user's `~/.canonspec` if Step 2 moved it.
