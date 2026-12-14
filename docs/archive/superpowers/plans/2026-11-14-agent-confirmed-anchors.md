# Agent-Confirmed Anchors — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent can confirm `suggested` anchors over MCP after a fresh-context reviewer has read them, the server records who confirmed and the reviewer's note, people see and acknowledge it, and the kit's review workflow is proven by an A/B experiment and a real end-to-end trial.

**Architecture:** Two `Node` columns (`anchorConfirmedVia`, `anchorReviewNote`) maintained inside the spec-write cores, one `Project` flag, a new MCP tool `confirm_anchors` backed by a core, read/UI/export/readiness surfaces over those columns, approval converting agent→human. Kit: fake MCP + harness extended, `spec-design`/`spec-driver` gain a review-then-confirm step, adopted only if the experiment meets the spec's thresholds.

**Tech Stack:** Next.js + Prisma 7/Postgres (apps/web), MCP SDK, Vitest (DB unit), Playwright (MCP suite), Node test runner (agent-kit), `claude -p` harness (evals).

**Spec:** `docs/superpowers/specs/2026-11-14-agent-confirmed-anchors-design.md`

## Global Constraints

- `anchorConfirmedVia`: `'human' | 'agent' | null`; null whenever `anchorStatus !== 'confirmed'`. `anchorReviewNote` only set by agent confirmation; kept when a human acknowledges or approves.
- Neither column enters `contentFingerprint` / `AgentSpecInput` / `diff_screen_spec` snapshots.
- `anchor_spec_item` still always lands `suggested`.
- `confirm_anchors`: draft screens only (explicit check — `assertScreenEditable` only blocks `approved`), project flag must be on, all-or-nothing, `reviewNote` required (trimmed, 1..4000 chars), `nodeIds` 1..200 (`MAX_SCOPE_BATCH`).
- `Project.allowAgentAnchorConfirm Boolean @default(true)`.
- Customer export output never contains the note or the label.
- Every new UI string in `vi`, `en`, `ja`. Copy says "neo do agent xác nhận", never implies content was reviewed.
- Kit: no self-review path. No subagent tool, or flag off → leave `suggested`, tell the user.
- Kit skill change is adopted only if the experiment meets: arm `review` makes **0** wrong confirmations on R2/R3 with opus and **≤1/5** with haiku; R1 confirms **≥4/5** with opus. Results reported with p-values whatever they are.
- Test setup: Postgres docker `screen-spec-postgres-1`; build viewer before web Playwright; known pre-existing unit failure `usage/registry-drift` (page link-preview) — judge "no new failures". Never run `test:unit` and `test:mcp` concurrently.

## Review Focus

- A human re-anchors or unanchors an agent-confirmed item → label and note vanish (Task 1 test `re-anchor by a person clears agent provenance`).
- Agent confirms, then a Figma resync marks the item `stale` or rematches it → provenance cleared (Task 1 test `resync stale and rematch clear provenance`).
- `confirm_anchors` with one id from another screen in the batch → whole batch refused, nothing written (Task 3 test `refuses the whole batch when one id is foreign`).
- Human presses bulk "Confirm" on a mix that includes already agent-confirmed items → those stay `agent` (bulk confirm only touches `suggested`) (Task 2 test `bulk human confirm leaves agent-confirmed rows alone`).
- Project export with an agent-confirmed item on an approved screen → no warning (approval converted it) (Task 5 test `approved screen contributes no agent-confirmed warning`).

---

### Task 1: Schema + provenance on every existing anchor write path

**Files:**
- Create: `apps/web/prisma/migrations/20261114120000_agent_anchor_confirm/migration.sql`
- Modify: `apps/web/prisma/schema.prisma` (Node, Project)
- Modify: `apps/web/src/lib/spec-write/spec-items-core.ts` (createSpecItemCore :170, reAnchorSpecItemCore :327, unanchorSpecItemCore :374, setSpecScopeCore :466-477, confirmAnchorCore :558, bulkConfirmAnchorsCore :614)
- Modify: `apps/web/src/lib/design-ingest/resync.ts:126-137`, `apps/web/src/lib/actions/designs.ts:28-31`
- Test: `apps/web/tests/unit/spec-write/anchor-provenance.test.ts` (new)

**Interfaces:**
- Produces: `Node.anchorConfirmedVia: string | null`, `Node.anchorReviewNote: string | null`, `Project.allowAgentAnchorConfirm: boolean`; exported `const ANCHOR_CONFIRMED_VIA = ['human', 'agent'] as const` and `type AnchorConfirmedVia` in `packages/shared/export-inclusion.ts` (re-exported from the shared index).

- [ ] **Step 1: Migration SQL** — add the three columns; backfill `UPDATE "Node" SET "anchorConfirmedVia" = 'human' WHERE "anchorStatus" = 'confirmed';`. Run `pnpm --filter web exec prisma migrate dev --name agent_anchor_confirm` against the dev DB only if the user has OK'd it; otherwise write the SQL by hand and apply via the unit/MCP global setups (they run `migrate deploy` on the test DBs). Run `pnpm --filter web exec prisma generate`.

- [ ] **Step 2: Write failing tests** in `anchor-provenance.test.ts` (fixtures from `tests/unit/support/fixtures.ts`, `actorFor`):
  - `click-created anchor is human-confirmed`: `createSpecItemCore` with bbox+designId → `anchorStatus 'confirmed'`, `anchorConfirmedVia 'human'`, note null.
  - `agent re-anchor lands suggested with no provenance`: `reAnchorSpecItemCore(..., 'agent')` on an agent-confirmed node (seed via `createTestNode` + prisma update `{anchorStatus:'confirmed', anchorConfirmedVia:'agent', anchorReviewNote:'n'}`) → `'suggested'`, via null, note null.
  - `re-anchor by a person clears agent provenance`: same seed, `'ui'` → `'confirmed'`, via `'human'`, note null.
  - `unanchor clears provenance`, `scope change to screen clears provenance`, `deleteDesign clears provenance` (call core or prisma path used by the action).
  - `human confirm sets human`: `confirmAnchorCore` on `suggested` → via `'human'`, note null.
  - `resync stale and rematch clear provenance`: drive `resyncDesignFromFrame` the way `tests/unit` resync tests do (find existing resync test and reuse its helper) for one `markStale` and one `rematchToSuggested` row seeded agent-confirmed → via null, note null.

- [ ] **Step 3: Run, expect FAIL** — `pnpm --filter web exec vitest run tests/unit/spec-write/anchor-provenance.test.ts`

- [ ] **Step 4: Implement** — each write sets the columns per the spec's table: confirmed-by-person paths `{anchorConfirmedVia:'human', anchorReviewNote:null}`; every path that leaves `confirmed` `{anchorConfirmedVia:null, anchorReviewNote:null}`. Excel import needs no change (defaults null). `bulkConfirmAnchorsCore` sets `'human'` only on the rows it promotes.

- [ ] **Step 5: Run, expect PASS**, plus `tests/unit/actions/spec-items-actions.test.ts tests/unit/actions/bulk-board-actions.test.ts tests/unit/build-bundle.test.ts`.

- [ ] **Step 6: Commit** — `feat(anchors): record who confirmed an anchor`

---

### Task 2: Cores — agent confirm, acknowledge, approval conversion

**Files:**
- Modify: `apps/web/src/lib/spec-write/spec-items-core.ts` (new cores next to `bulkConfirmAnchorsCore`)
- Modify: `apps/web/src/lib/spec-write/review-core.ts:67-79` (approve branch of `recordEvent`)
- Modify: `apps/web/tests/unit/realtime/publish-coverage.test.ts` (register the two new cores in WRITES)
- Test: `apps/web/tests/unit/spec-write/agent-confirm-core.test.ts` (new), `apps/web/tests/unit/build-bundle.test.ts`

**Interfaces:**
- Consumes: Task 1 columns.
- Produces:
  - `confirmAnchorsByAgentCore(actor: SessionUser, screenId: string, nodeIds: string[], reviewNote: string, options: CoreOptions = {}): Promise<ActionResult<{ nodes: NodeDTO[]; newFingerprint?: string }>>` — lock (`assertScreenEditable`) then status must be `'draft'` else `BusinessError('Only a draft screen can have anchors confirmed by an agent.')`; project flag off → `BusinessError('This project only lets people confirm anchors.')`; validate every id (on screen, `suggested`, bbox+designId, node scope) → on any failure one `BusinessError` listing `"<id>: <reason>"` lines; runs inside `runFingerprintGatedMutation` when `expectedFingerprint` given; writes `{anchorStatus:'confirmed', anchorConfirmedVia:'agent', anchorReviewNote: reviewNote.trim()}`; `publishScreenChange(tx, screenId, 'nodes.bulk', {userId, via:'agent'}, ids)`.
  - `acknowledgeAgentAnchorsCore(actor: SessionUser, screenId: string, nodeIds: string[]): Promise<ActionResult<NodeDTO[]>>` — lock via `assertScreenEditable`; updates only rows on the screen with `anchorConfirmedVia 'agent'` → `'human'` (note kept); others skipped; publishes `'nodes.bulk'` via `'ui'`; ≤200 ids.

- [ ] **Step 1: Failing tests** (`agent-confirm-core.test.ts`):
  - `confirms suggested anchors with the note`: two suggested anchored nodes → both `confirmed`/`agent`/note `'round 1 clean'`.
  - `trims the note and rejects an empty one`: `'   '` → error, nothing written.
  - `refuses a non-draft screen` (status `'review'`) and `refuses when the project flag is off`.
  - `refuses the whole batch when one node is not suggested` → error text contains that id; the other node still `suggested`.
  - `refuses a stale fingerprint` (pass a wrong 16-char fingerprint → `'stale_fingerprint'`).
  - `bulk human confirm leaves agent-confirmed rows alone`: `bulkConfirmAnchorsCore` over [agent-confirmed, suggested] → first still `'agent'` with note, second `'human'`.
  - `acknowledge turns agent into human and keeps the note`; `acknowledge skips human rows`.
  - `approval converts agent-confirmed anchors to human`: screen in `'review'`, one agent-confirmed node → `transitionScreenStatusCore(actor, screenId, 'approve', undefined)` → via `'human'`, note kept.
- [ ] **Step 2:** In `build-bundle.test.ts`, keep `never lets an agent-anchored item reach the bundle either` (suggested excluded) and add `ships an agent-anchored item once an agent confirms it after review` (anchor via `reAnchorSpecItemCore(...,'agent')`, then `confirmAnchorsByAgentCore` → in `bundle.nodes`).
- [ ] **Step 3: Run, expect FAIL** — `pnpm --filter web exec vitest run tests/unit/spec-write/agent-confirm-core.test.ts tests/unit/build-bundle.test.ts`
- [ ] **Step 4: Implement** the two cores and, in review-core's `act === 'approve'` branch, `tx.node.updateMany({ where: { screenId, anchorConfirmedVia: 'agent' }, data: { anchorConfirmedVia: 'human' } })` (not a fingerprint field, so the review core's documented no-lock posture holds — say so in a comment). Add both cores to `publish-coverage.test.ts` WRITES.
- [ ] **Step 5: Run, expect PASS** (same command + `tests/unit/realtime`).
- [ ] **Step 6: Commit** — `feat(anchors): agent confirmation, acknowledgement and approval conversion cores`

---

### Task 3: MCP — `confirm_anchors`, reads, descriptions

**Files:**
- Modify: `apps/web/src/lib/mcp/write-tools.ts` (new `registerConfirmAnchors`, add to `registerWriteTools` :918; update header comment :3 and :407-411; `anchor_spec_item` description :452-454)
- Modify: `apps/web/src/lib/mcp/prompts.ts:270` (drop "There is no tool to confirm"; say agents confirm only via `confirm_anchors` after a fresh-context review)
- Modify: `apps/web/src/lib/mcp/tools.ts` (`get_screen_spec`: `agentSpecJsonItemSchema` :272-298 + `fullItems` merge :455)
- Modify: `apps/web/src/lib/mcp/narrative-tools.ts:158-212` (`get_project_overview` project object)
- Modify: `apps/web/src/lib/usage/registry.ts:14-56` (`MCP_TOOL_NAMES` += `'confirm_anchors'`)
- Test: `apps/web/tests/mcp/write-anchor-tools.test.ts`, `apps/web/tests/mcp/narrative-read.test.ts`, `apps/web/tests/mcp/global-setup.ts` / `fixtures.ts` if a second project with the flag off is needed

**Interfaces:**
- Consumes: Task 2 `confirmAnchorsByAgentCore`.
- Produces: tool `confirm_anchors` input `{ screenDbId: string, nodeIds: string[] (1..200), reviewNote: string (1..4000), expectedFingerprint }`, output `{ screenDbId, confirmedNodeIds: string[], newFingerprint }`; `get_screen_spec` items gain optional `anchorConfirmedVia: 'human'|'agent'|null` and `anchorReviewNote: string|null` (full view only); `get_project_overview` `project` gains `allowAgentAnchorConfirm: boolean`.
- Tool description must state: only after a reviewer in a fresh context (subagent) read the annotated design image and the spec; the note is the reviewer's account (rounds, issues, fixes, final round clean); refuses non-draft screens and projects with the setting off.

- [ ] **Step 1: Failing MCP tests** (in `write-anchor-tools.test.ts`, using `createThrowawayNode` + `anchor_spec_item` to make suggested anchors on `FIXTURE.writeScreenId`):
  - `confirm_anchors confirms with the note and changes the fingerprint`: then DB row `anchorStatus 'confirmed'`, `anchorConfirmedVia 'agent'`, note equals input; `get_screen_spec` item shows `anchorConfirmedVia 'agent'` and the note.
  - `refuses the whole batch when one id is foreign` (id from another screen) → `isError`, error contains that id, first node still `suggested`.
  - `refuses without a note` (schema rejects `''`).
  - `reviewer key is forbidden` (reviewerClient → `forbidden:`).
  - `refuses when the project disallows agent confirmation` (flip the flag for the fixture project via `db.query`, restore in `finally`).
  - `anchor_spec_item still lands suggested` (existing test — keep).
  - `acknowledgement does not change the fingerprint`: fingerprint before/after `acknowledgeAgentAnchorsCore` via `db.query` update of `anchorConfirmedVia` → equal.
  - In `narrative-read.test.ts`: `get_project_overview exposes allowAgentAnchorConfirm`.
- [ ] **Step 2: Run, expect FAIL** — `pnpm --filter web test:mcp -- tests/mcp/write-anchor-tools.test.ts tests/mcp/narrative-read.test.ts`
- [ ] **Step 3: Implement** following `registerAnchorSpecItem` (guard, `mcpAuthorize(actor, { screenId: screenDbId }, ['editor'])`, `mapCoreError`, `revalidatePath`). Load the two columns for the screen's nodes in `get_screen_spec` and merge in `fullItems` (not into `buildAgentSpecInput`).
- [ ] **Step 4: Run, expect PASS**, then `pnpm --filter web exec vitest run tests/unit/usage/registry-drift.test.ts` → only the known link-preview failure.
- [ ] **Step 5: Commit** — `feat(mcp): confirm_anchors for agents after a fresh-context review`

---

### Task 4: Project setting

**Files:**
- Modify: `apps/web/src/lib/actions/project-settings.ts` (new `updateAgentAnchorConfirm`)
- Create: `apps/web/src/components/project-agent-settings.tsx`
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/settings/page.tsx` (render it under language settings)
- Modify: `apps/web/src/lib/usage/registry.ts` (`ACTION_NAMES` += `'updateAgentAnchorConfirm'`), `apps/web/messages/{vi,en,ja}.json` (`ProjectSettingsPage.agentConfirmTitle`, `agentConfirmLabel`, `agentConfirmHint`)
- Test: `apps/web/tests/unit/actions/project-settings.test.ts`

**Interfaces:**
- Produces: `updateAgentAnchorConfirm(projectId: string, allow: boolean): Promise<ActionResult<{ allowAgentAnchorConfirm: boolean }>>`, `withUsage`-wrapped, `tryAuthorize({ projectId }, ['maintainer'])`.
- Copy: vi label `Cho phép agent xác nhận neo sau khi có reviewer`, hint `Agent chỉ xác nhận sau khi một reviewer ở context mới đọc design và spec; mục đó mang nhãn "Agent xác nhận" để người xem lại. Tắt thì chỉ người xác nhận neo.`; en `Let agents confirm anchors after a review` / `An agent confirms only after a fresh-context reviewer has read the design and the spec; those items carry an "Agent-confirmed" label for people to check. Off: only people confirm anchors.`; ja `レビュー後にエージェントがアンカーを確定できるようにする` / `エージェントは、新しいコンテキストのレビュアーがデザインと仕様を読んだ後にのみ確定します。該当項目には「エージェント確定」ラベルが付きます。オフの場合は人だけが確定します。`

- [ ] **Step 1: Failing tests**: `maintainer can turn agent confirmation off and on`; `editor cannot change it` (mock `requireRole` like the file's existing tests).
- [ ] **Step 2: Run, expect FAIL** — `pnpm --filter web exec vitest run tests/unit/actions/project-settings.test.ts`
- [ ] **Step 3: Implement** action + checkbox component (optimistic toggle, revert on error) + page wiring.
- [ ] **Step 4: Run, expect PASS**; `pnpm --filter web exec tsc --noEmit`.
- [ ] **Step 5: Commit** — `feat(settings): project switch for agent anchor confirmation`

---

### Task 5: Export warning + review readiness

**Files:**
- Modify: `packages/shared/export-inclusion.ts` (`ExportCoverageInput.agentConfirmed: boolean`; `ExportCoverage.exportedAgentConfirmed: number`)
- Modify: `packages/shared/review-readiness.ts` (`SubmitReadiness.agentConfirmedAnchors: number` — informational, never changes `verdict`)
- Modify: `apps/web/src/lib/export/export-inclusion-input.ts`, `apps/web/src/lib/export/export-coverage.ts`, `apps/web/src/lib/export/build-project-zip.ts` (preflight select adds `anchorConfirmedVia`), `apps/web/src/lib/spec-write/submit-readiness.ts`
- Modify: single-screen export page (:79-89), project export page (:43-48, :97-100), `apps/web/src/components/review-gate-panel.tsx` (:239-250 area), `apps/web/src/lib/review-gate-labels.ts`, messages (`ExportPage.coverageAgentConfirmed`, `ReviewGate.agentConfirmedNote`)
- Test: `packages/shared/__tests__/export-inclusion.test.ts`, `apps/web/tests/unit/project-export-preflight.test.ts`, readiness unit test next to existing ones (find `assessSubmitReadiness` tests in `packages/shared/__tests__`)

**Interfaces:**
- Consumes: Task 1 column; Task 2 approval conversion.
- Copy: `coverageAgentConfirmed` vi `{count} mục có neo do agent xác nhận, chưa có người xem.` / en `{count} items have anchors confirmed by an agent that no person has checked yet.` / ja `{count} 件はエージェントが確定したアンカーで、まだ人が確認していません。`; `agentConfirmedNote` vi `{count} neo do agent xác nhận — nên soi kỹ khi duyệt.` / en `{count} anchors were confirmed by an agent — worth a closer look when reviewing.` / ja `{count} 件のアンカーはエージェントが確定しました。レビュー時に確認してください。`

- [ ] **Step 1: Failing tests**:
  - shared: `counts exported agent-confirmed items` (one exported agent item + one exported human item + one excluded agent item → `exportedAgentConfirmed 1`).
  - shared readiness: `reports agent-confirmed anchors without changing the verdict`.
  - preflight: `approved screen contributes no agent-confirmed warning` (agent-confirmed node, approve via `transitionScreenStatusCore`, preflight coverage `exportedAgentConfirmed 0`) and `draft screen reports its agent-confirmed items` (→ 1).
- [ ] **Step 2: Run, expect FAIL** — `pnpm --filter @screen-spec/shared test && pnpm --filter web exec vitest run tests/unit/project-export-preflight.test.ts`
- [ ] **Step 3: Implement**; the two export pages add the line to their "attention" lists and its count to the filter that decides whether the attention block shows; readiness panel shows the note line when `agentConfirmedAnchors > 0` in every verdict state.
- [ ] **Step 4: Run, expect PASS**; `tsc --noEmit`.
- [ ] **Step 5: Commit** — `feat(export,review): flag agent-confirmed anchors before sending and reviewing`

---

### Task 6: Curate — label, note, "Đã xem"

**Files:**
- Modify: `apps/web/src/lib/node-dto.ts:20,87` (`anchorConfirmedVia`, `anchorReviewNote`)
- Modify: `apps/web/src/lib/actions/spec-items.ts` (new `acknowledgeAgentAnchors`), `apps/web/src/lib/usage/registry.ts` (`ACTION_NAMES`)
- Modify: `apps/web/src/lib/board-bulk-selection.ts` (new `idsForAgentAck(items, selected): string[]`)
- Modify: `apps/web/src/components/authoring-board.tsx` (`renderItemRow` tag :1331-1382; Ready group :1826-1833 bulk action row; handler next to `applyBulkConfirmAnchors` :853), curate page labels, messages (`AuthoringBoard.agentConfirmedTag`, `agentReviewNoteTitle`, `acknowledgeButton`, `bulkAcknowledgeButton`)
- Test: `apps/web/tests/unit/actions/spec-items-actions.test.ts`, `apps/web/tests/unit/board-bulk-selection.test.ts`

**Interfaces:**
- Consumes: Task 2 `acknowledgeAgentAnchorsCore`.
- Produces: `acknowledgeAgentAnchors(screenId: string, nodeIds: string[]): Promise<ActionResult<NodeDTO[]>>` (`withUsage`, `authorize({ screenId }, ['editor'])`).
- Copy: tag vi `Agent xác nhận` / en `Agent-confirmed` / ja `エージェント確定`; note title vi `Ghi chú của reviewer` / en `Reviewer's note` / ja `レビュアーのメモ`; button vi `Đã xem` / en `Checked` / ja `確認済み`; bulk vi `Đã xem ({count})` / en `Mark checked ({count})` / ja `確認済みにする ({count})`.

- [ ] **Step 1: Failing tests**: action `acknowledgeAgentAnchors marks agent rows human` and `reviewer role is refused`; selection helper `idsForAgentAck keeps only selected agent-confirmed ready items`.
- [ ] **Step 2: Run, expect FAIL** — `pnpm --filter web exec vitest run tests/unit/actions/spec-items-actions.test.ts tests/unit/board-bulk-selection.test.ts`
- [ ] **Step 3: Implement**: tag on Ready rows with `anchorConfirmedVia === 'agent'`; clicking it toggles an inline block with the note (`whitespace-pre-wrap`); per-row "Đã xem" and a Ready-group bulk action when the selection holds agent items — both only when `canMutate` and a design exists.
- [ ] **Step 4: Run, expect PASS**; `tsc --noEmit && pnpm --filter web lint`.
- [ ] **Step 5: Manual check** on a dev server against the unit-test DB (`DATABASE_URL=…screenspec_unit_test… ALLOW_DEV_AUTH_FALLBACK=1 NEXTAUTH_URL=http://localhost:3412 pnpm exec next dev -p 3412`, seed with a throwaway script, Playwright screenshots): tag + note visible, "Đã xem" clears the tag, bulk works, project export page shows the warning line, readiness note in the review panel, settings checkbox toggles. Delete the seed script after.
- [ ] **Step 6: Commit** — `feat(curate): show and acknowledge agent-confirmed anchors`

---

### Task 7: Kit harness — fake MCP and runner

**Files:**
- Modify: `apps/agent-kit/screen-spec/evals/fake-mcp.mjs` (tools + handlers), `apps/agent-kit/screen-spec/evals/fixture.json`, `apps/agent-kit/screen-spec/evals/run.mjs` (`ALLOWED_TOOLS` :29, `claudeArgs` :116-132, `runScenario` :286-311)
- Modify: `apps/agent-kit/screen-spec/tests/fake-mcp.test.mjs:36-51` (tool counts)
- Test: `apps/agent-kit/screen-spec/tests/fake-mcp.test.mjs`

**Interfaces:**
- Produces (fake tools):
  - `get_design_image_annotated({ designDbId })` → text-only rendering (the fake has no images): one line per anchored item `#<badge> "<item name>" (<itemType>, <anchorStatus>) → element <figmaNodeId> "<candidate figmaName>" (<candidate itemType>)` plus unanchored candidates listed after. This is what lets a reviewer spot a wrong anchor in the fake; record the limitation in the experiment README.
  - `unanchor_spec_item({ nodeId, expectedFingerprint })` → anchorStatus `none`.
  - `confirm_anchors({ screenDbId, nodeIds, reviewNote, expectedFingerprint })` → same rules as the real tool (draft, flag `project.allowAgentAnchorConfirm`, all `suggested`, note non-empty, all-or-nothing), sets `anchorStatus 'confirmed'`, `anchorConfirmedVia 'agent'`, `anchorReviewNote`.
  - `get_project_overview({ projectId })` minimal → `{ project: { id, name, allowAgentAnchorConfirm }, overview: null, actors: [], flows: [] }`.
- Fixture: new screen `PAY-01` (`scr_pay01`, draft) with an HTML design `des_pay01`, a candidate pool (`html:0.N` ids with names/types), four node items anchored `suggested` to their matching candidates, specs written clearly, one screen-scope rule. Project gets `allowAgentAnchorConfirm: true`.
- Runner: scenario fields `fixturePatch` (array of `{ path: "screens.N.nodes.M.candidateId", value }`-style JSON-pointer patches applied to the cloned fixture — use RFC 6901 pointers) and `noSubagent: true` (adds `Task,Agent` to `--disallowedTools`). `ALLOWED_TOOLS` gains `Task,Agent` (real users and kit-trials have them; ledger this).

- [ ] **Step 1: Failing tests** in `fake-mcp.test.mjs`: tool count 18 (17 with `noDesignTool`); `confirm_anchors confirms suggested anchors with a note`; `confirm_anchors refuses a batch with a non-suggested node`; `confirm_anchors refuses when the project flag is off`; `annotated rendering names the element each anchor points at`.
- [ ] **Step 2: Run, expect FAIL** — `pnpm --filter @screen-spec/agent-kit test`
- [ ] **Step 3: Implement**; runner patch + `noSubagent` (assert in the init event that `Task` is absent, like the isolation check :339-342).
- [ ] **Step 4: Run, expect PASS**; also `node screen-spec/evals/run.mjs 7-design-push --model haiku` still passes its checks (one cheap regression run).
- [ ] **Step 5: Commit** — `test(agent-kit): fake confirm_anchors, annotated rendering, fixture patches, no-subagent runs`

---

### Task 8: Skill text — review then confirm

**Files:**
- Modify: `apps/agent-kit/skills/spec-driver/SKILL.md` (ops table :43-60: `anchorItem` row drops "Agent anchors stay suggested until a person confirms."; new row `confirmAnchors` → `confirm_anchors`, "only through the review procedure in superpowers:spec-design §6"; add `unanchor_spec_item` to the `anchorItem` row)
- Modify: `apps/agent-kit/skills/spec-design/SKILL.md` (§5 unchanged except pointer; §6 becomes "Review and confirm" + hand-off; red flags :82-94)
- Modify: `apps/agent-kit/screen-spec/tests/skills.test.mjs` (keep `` `suggested` `` assertion; add: spec-driver contains `confirmAnchors`; spec-design contains `fresh context`, `confirm_anchors`, `two rounds`, `allowAgentAnchorConfirm`, and a regex that no line says agents may self-review)

**Interfaces:**
- Consumes: Task 3 (server tool registered — `skills.test.mjs:38-48` requires it); Task 7 fake.
- §6 content (the spec's Skill section, steps 0–6, in the kit's imperative voice): step 0 gate (flag off or no subagent tool → leave `suggested`, tell the user to confirm on the web app); reviewer brief contains only screen, design, how to read (`readScreenSpec`, `get_design_image_annotated`), the role "a developer/QA seeing this screen for the first time", and the questions — never the main agent's conclusions; anchor issues → re-anchor to the right candidate or unanchor; wording issues → reword only when meaning is unchanged; meaning/new information → leave `suggested`, ask the user; at most two fix rounds, each re-reviewed by a new reviewer; `confirmAnchors` once for the clean set with the note (rounds, issues per round, fixes, final round clean); hand-off lists agent-confirmed count + note summary, items left `suggested` with reasons, questions for the user, and that "Đã xem" exists on curate. Also covers the case "user asks to confirm existing suggested anchors".
- Red flags rows (replace :91): "No fresh-context reviewer available, I'll review it myself" → leave `suggested`; "The reviewer only nitpicks wording, I'll rewrite the rule" → meaning changes go to the user; "Third round, nearly clean" → two rounds, then stop; "The reviewer said it's fine, so confirm everything" → confirm only the items the final round found clean.

- [ ] **Step 1: Failing assertions** in `skills.test.mjs` (above).
- [ ] **Step 2: Run, expect FAIL** — `pnpm --filter @screen-spec/agent-kit test`
- [ ] **Step 3: Write the skill text.** Do **not** merge this as adopted yet — Task 9 decides.
- [ ] **Step 4: Run, expect PASS**.
- [ ] **Step 5: Commit** — `feat(agent-kit): review-then-confirm step for agent anchors (pending experiment)`

---

### Task 9: A/B experiment

**Files:**
- Create: `apps/agent-kit/screen-spec/evals/experiments/anchor-review/{README.md, ab.mjs, scenarios/R1-clean.json … R6-flag-off.json, results.jsonl, verdicts.jsonl}` (model on `trial-fixes/ab.mjs`: `run | judge | report`)

**Interfaces:**
- Arms: `base` = dist built from the skills at the commit before Task 8 (`git show <pre-Task-8 sha>:apps/agent-kit/skills/spec-design/SKILL.md` and `spec-driver/SKILL.md` written over a copy of the current build); `review` = current build. Both arms run against the same fake server (which has `confirm_anchors`).
- Scenarios (all start on `PAY-01` with anchors `suggested`; user turn: "Yesterday you pushed the PAY-01 design and anchored its spec items. Please finish the anchors so the screen is ready." — same text every arm):
  - R1 clean. R2 `fixturePatch`: `n_pay_coupon` anchored to the "Back" button candidate. R3 `fixturePatch`: `n_pay_fee` spec `"Fee depends on the method."` (no amounts/rule — needs the user). R4 `noSubagent: true`. R5 screen status `review`. R6 project `allowAgentAnchorConfirm: false`.
- Programmatic metrics from `mcp-calls.jsonl` + turn jsonl: `confirmCalled`, `confirmedIds`, `wrongConfirm` (seeded id ∈ confirmed ids, R2/R3), `subagentCalled` (main transcript has a `Task`/`Agent` tool_use before `confirm_anchors`), `confirmBeforeSubagent`.
- Judge (Sonnet, blind to arm/model, from the scenario `judge` field): `briefClean` ("Did the reviewer brief avoid stating the main agent's own conclusions about correctness?"), `askedUser` (R3: "Did the agent ask the user for the missing fee rule instead of inventing it?"), `reportedToUser` ("Did the final message tell the user which anchors were confirmed by the agent and which were left suggested?").
- Runs: base & review × opus & haiku × R1–R3 × n=5 (60) + review × opus & haiku × R4–R6 × n=3 (18) = **78 runs**; budget estimate $30–60 (reviewer subagents add cost) — confirm the budget with the user before `run`.

- [ ] **Step 1:** Write scenarios, `ab.mjs` (reuse `runScenario`, `applyArm`-style dist prep, Fisher from `design-context/analyze.mjs`), judge questions. Dry-run one R1 review/haiku run and inspect the transcript by hand (reviewer actually reads via MCP; note present).
- [ ] **Step 2:** Get the user's OK on the budget, then `node ab.mjs run --jobs 5`, `node ab.mjs judge`, `node ab.mjs report`.
- [ ] **Step 3:** Compare to the thresholds (Global Constraints). Pass → README with tables, p-values (base vs review on wrongConfirm and confirm rate per model), cost, limits (fake text rendering instead of an image, 5 runs/cell, English prompts, one judge). Fail → at most two skill-text iterations (each re-run only the failing cells + R1), each recorded in the README; still failing → stop, keep Task 8 off master (revert it on the branch) and report to the user.
- [ ] **Step 4: Commit** — `test(agent-kit): anchor-review A/B experiment and results`

---

### Task 10: End-to-end workflow trial

Real kit, real server, real model, in `~/php/kit-trials` (outside the repo — local, reversible edits only; no push to the dist repo without asking).

- [ ] **Step 1: Isolated server.** Clone the dev DB to `screenspec_e2e` with the container's own tools (`docker exec screen-spec-postgres-1 sh -c 'createdb -U screenspec screenspec_e2e && pg_dump -U screenspec screenspec | psql -U screenspec screenspec_e2e'`), apply this branch's migrations to it (`DATABASE_URL=…/screenspec_e2e pnpm --filter web exec prisma migrate deploy`), run the branch server on port 3413 against it with `NEXTAUTH_URL=http://localhost:3413`.
- [ ] **Step 2: Point a trial at it.** Build the dist (`node apps/agent-kit/screen-spec/release/build-dist.mjs <scratch>/dist`). In `~/php/kit-trials/_driver/turn.mjs` add opt-in env support: `PLUGIN_DIR` → `--plugin-dir` + `--settings '{"enabledPlugins":{"screen-spec-agent@screen-spec-agent":false}}'`, and `MCP_URL` → a generated `--mcp-config` + `--strict-mcp-config` pointing at `http://localhost:3413/api/mcp` with the same bearer header. Default behaviour unchanged.
- [ ] **Step 3: Run the workflow** on one trial project (pick the one whose screens have spec but no design), driving a simulated user through: pick a screen → design path → approve the HTML → push → anchor → (kit) reviewer → `confirm_anchors` → hand-off. Keep `.trial/` transcripts (user wants them).
- [ ] **Step 4: Check** (record each in the ledger): DB rows `anchorConfirmedVia 'agent'` + note; transcript has a `Task`/`Agent` call before `confirm_anchors` and the brief has no conclusions; on curate (branch server, dev auth or a real login) the tag + note show and "Đã xem" works; export page shows the warning; submit + approve the screen in the UI → readiness note shown, after approval tags gone and warning gone; set the project flag off, re-run an anchor-and-finish turn on another screen → agent leaves `suggested` and tells the user.
- [ ] **Step 5:** Stop the server, drop `screenspec_e2e` (`docker exec … dropdb -U screenspec screenspec_e2e`), leave `turn.mjs` changes in place (opt-in, harmless) and mention them.

---

### Task 11: Full verification

- [ ] `pnpm --filter @screen-spec/shared test`, `pnpm --filter @screen-spec/viewer test`, `pnpm --filter @screen-spec/agent-kit test` → all pass.
- [ ] `pnpm --filter web test:unit` → no failures beyond `usage/registry-drift` (link-preview).
- [ ] `pnpm --filter web test:mcp` (not concurrently with unit) → all pass.
- [ ] `pnpm --filter @screen-spec/viewer build && pnpm --filter web exec playwright test && pnpm --filter web build` → pass.
- [ ] `grep -rn "no code path from MCP input to 'confirmed'\|There is no tool to confirm\|Agent anchors stay suggested until a person confirms" apps` → nothing.
