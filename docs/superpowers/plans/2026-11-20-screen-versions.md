# Screen versions — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every change to a screen's spec content leaves a numbered whole-screen version (grouped so the list reads as a change log), and agents can list versions, read a screen as it was, and diff two versions over MCP.

**Architecture:** A new `ScreenVersion` table holds a full copy of the screen's agent-view content per version. One helper module (`src/lib/screen-versions/`) does the baseline, the merge-or-create rule and status events; every spec-content write core calls it inside its own transaction, at the start (baseline) and at the end (record). There is no shared SpecRevision helper to hook (that write is copied inline at 8 sites), so the calls go into each core. MCP gets `list_screen_versions` and new optional params on `get_screen_spec` and `diff_screen_spec`.

**Tech Stack:** Next.js (apps/web), Prisma + Postgres, zod v4 MCP schemas, vitest (unit, `canonspec_unit_test`), Playwright MCP suite (`canonspec_test`).

**Spec:** `docs/superpowers/specs/2026-11-20-spec-history-and-agent-guidance-design.md` §4 (Part A).

## Global Constraints

- One Prisma migration, SQL only (`prisma/migrations/20261120100000_screen_versions/`). No data backfill in SQL: baselines are created lazily by code.
- Existing MCP tools stay backward compatible: every new param is optional; old callers get the same results.
- Merge window: **10 minutes** (`VERSION_MERGE_MS = 10 * 60 * 1000`). `reason` ≤ **500** characters. `list_screen_versions` default `limit` **20**, newest first.
- A version is written in the same transaction as the change; a change never commits without its version.
- Actor is stored as `actorId` + `actorName` strings, not a foreign key (deleting a user never touches history), like `DesignRevision`.
- What counts as spec content: screen name and description; sections (code, name, order); items (badge, rule number, type, name, section, status, scope, shared-spec link, spec fields). Not: screen status, anchors (`designId`, `bbox`, `anchorStatus`, `figmaNodeId`), designs.
- Sources: `web`, `mcp`, `excel`, `shared` (shared-spec fan-out to consumer screens), `baseline`.
- Works the same in local mode and on a team server. Read permission for the new reads = `get_screen_spec`'s (any project access).
- Do not run the unit and MCP suites at the same time (`apps/web/AGENTS.md`). Both need `docker compose up -d`.
- Open source: nothing client-specific.

## Review Focus

1. **Two writes racing on a screen with no versions** (two agents, or an agent and the web editor): exactly one baseline, numbers stay unique and gapless. The helper locks the screen row first.
2. **An approved screen read through `list_screen_versions` for the first time** (no writes allowed on it): the baseline is still created — it is history, not a spec write — and `assertScreenEditable` is not called on that path.
3. **`get_screen_spec` with `at` before the first version** (asking about a time before history started): a clear `isError` result naming the earliest version's time, not the current spec passed off as old.
4. **A shared-spec edit that fans out to 5 screens**: each consumer screen gets its own version with source `shared`, the edited shared spec's reason, and the fan-out still fits in the existing 20 s transaction.
5. **A screen deleted** (cascade): its versions go with it; nothing else references them. A deleted user: versions keep `actorName`.

---

## File structure

- `apps/web/prisma/schema.prisma` — model `ScreenVersion`, relation on `Screen`.
- `apps/web/prisma/migrations/20261120100000_screen_versions/migration.sql`.
- `apps/web/src/lib/agent-spec/content-fingerprint.ts` — `specContentFingerprint` (spec content only).
- `apps/web/src/lib/screen-versions/record.ts` — baseline, record (merge/create), status event.
- `apps/web/src/lib/screen-versions/read.ts` — list, get by number/time, change counts.
- Calls added in `apps/web/src/lib/spec-write/*-core.ts`, `src/lib/excel/import.ts`, `src/lib/actions/screens.ts` (UI `createScreen`), `src/lib/spec-write/review-subject-core.ts`.
- `apps/web/src/lib/mcp/write-tools.ts` — `reason` params; `src/lib/mcp/history-tools.ts` (new) — `list_screen_versions`; `src/lib/mcp/tools.ts` — `get_screen_spec` `version`/`at`; `src/lib/mcp/diff-tools.ts` — `fromVersion`/`toVersion`.
- Tests: `apps/web/tests/unit/screen-versions/*.test.ts`, `apps/web/tests/mcp/screen-versions.test.ts`; table added to `tests/unit/support/reset-db.ts` and `tests/mcp/global-setup.ts:51` TRUNCATE lists.
- Docs: `README.md:192-197` and `README.vi.md:196` History row, `docs/agent-access.md` (tool reference near :367, permissions table near :716).
- Kit fake server: `apps/canonspec-kit/canonspec/evals/fake-mcp.mjs` + `fixture.json` (so kit evals and the Part D measurement can use the new tools).

---

### Task 1: Table, migration, content fingerprint

**Files:**
- Modify: `apps/web/prisma/schema.prisma` (after `ScreenSnapshot`, :757)
- Create: `apps/web/prisma/migrations/20261120100000_screen_versions/migration.sql`, `apps/web/src/lib/agent-spec/content-fingerprint.ts`
- Modify: `apps/web/src/lib/agent-spec/build-input.ts` (export `stableStringify`), `tests/unit/support/reset-db.ts`, `tests/mcp/global-setup.ts`
- Test: `apps/web/tests/unit/agent-spec/content-fingerprint.test.ts`

**Interfaces:**
- Produces:

```prisma
model ScreenVersion {
  id                     String    @id @default(cuid())
  screenId               String
  number                 Int
  data                   Json      // AgentSpecContent (snapshotContentOf) at the end of the version
  fingerprint            String    // specContentFingerprint of data
  startedFromFingerprint String?   // fingerprint of the previous version when this one began; null for the first
  actorId                String?
  actorName              String?
  source                 String    // web | mcp | excel | shared | baseline
  reason                 String?
  events                 Json      @default("[]") // [{ kind: 'submitted'|'approved'|'reopened'|'rejected', at, actorId, actorName, note? }]
  closedAt               DateTime?
  createdAt              DateTime  @default(now())
  updatedAt              DateTime  @default(now())
  screen                 Screen    @relation(fields: [screenId], references: [id], onDelete: Cascade)

  @@unique([screenId, number])
  @@index([screenId, createdAt])
}
```
  and `screenVersions ScreenVersion[]` on `Screen`.
- `export function specContentFingerprint(content: AgentSpecContent): string` — sha256 (first 16 hex) of `stableStringify` over `{ screen: { screenCode, name, description }, sections: [{ id, code, name, order }], items: [{ id, badge, ruleNumber, itemType, name, sectionId, status, specScope, sharedSpecId, sharedSpecCode, spec }] }` of the canonicalized content. Accepts `AgentSpecContent` (`packages/shared/diff-agent-spec.ts:14`), so it works on stored `data` and on `snapshotContentOf(buildAgentSpecInput(...))`.

- [ ] **Step 1: Write the failing tests** (`content-fingerprint.test.ts`, pure, no DB): build an `AgentSpecContent` fixture with two sections and three items. Assert: same content → same 16-hex string; changing an item's `spec.logic`, `name`, `sectionId`, `status`, `sharedSpecId`, a section `name`, or the screen `description` → different; changing `screen.status`, an item's `bbox`, `anchorStatus`, `designId`, `figmaNodeId`, or the `designs` list → same; item order in the array does not matter.
- [ ] **Step 2: Run** `pnpm --filter web exec vitest run tests/unit/agent-spec/content-fingerprint.test.ts` → FAIL.
- [ ] **Step 3: Implement** the model, the migration (`prisma migrate diff` output for the new table, index, unique and FK, written by hand into the folder), `content-fingerprint.ts`, and export `stableStringify`. Add `"ScreenVersion"` before `"ScreenSnapshot"` in both TRUNCATE lists. Run `pnpm --filter web exec prisma generate`.
- [ ] **Step 4: Run** the test → PASS; `pnpm --filter web exec tsc --noEmit` → clean.
- [ ] **Step 5: Commit** `feat(web): ScreenVersion table and a spec-content fingerprint`.

### Task 2: The record helper

**Files:**
- Create: `apps/web/src/lib/screen-versions/record.ts`
- Test: `apps/web/tests/unit/screen-versions/record.test.ts`

**Interfaces:**
- Consumes: `buildAgentSpecInput(screenId, tx)`, `snapshotContentOf(input)`, `specContentFingerprint` (Task 1), `PrismaTx`.
- Produces:
  - `export const VERSION_MERGE_MS = 600_000`
  - `export type VersionSource = 'web' | 'mcp' | 'excel' | 'shared'`
  - `export interface VersionContext { actorId: string | null; source: VersionSource; reason?: string | null; now?: Date }`
  - `export async function ensureScreenBaselineInTx(tx: PrismaTx, screenId: string): Promise<void>` — locks the screen row (`SELECT id FROM "Screen" WHERE id = $1 FOR UPDATE`); no screen → return; versions exist → return; else create version 1 from the current state: `source 'baseline'`, `reason 'baseline'`, `actorId/actorName null`, `startedFromFingerprint null`.
  - `export async function recordScreenVersionInTx(tx: PrismaTx, screenId: string, ctx: VersionContext): Promise<{ number: number; merged: boolean } | null>` — locks the row; builds current content; latest version none → create number 1 (a screen created in this transaction); fingerprint equals latest's → `null`; **merge** when `latest.source === ctx.source && latest.actorId === ctx.actorId && (ctx.reason == null || ctx.reason === latest.reason) && now - latest.updatedAt < VERSION_MERGE_MS && latest.closedAt === null` → update `data`, `fingerprint`, `updatedAt` (keep `reason`, `startedFromFingerprint`); else create `latest.number + 1` with `startedFromFingerprint = latest.fingerprint`. `actorName` = the user's `name ?? githubLogin` read in the same tx.
  - `export async function recordScreenStatusEventInTx(tx: PrismaTx, screenId: string, event: { kind: 'submitted' | 'approved' | 'reopened' | 'rejected'; actorId: string | null; note?: string | null; now?: Date }): Promise<void>` — `ensureScreenBaselineInTx`, then append to the latest version's `events` and set its `closedAt` (if not already set).
  - `export async function withScreenVersions<T>(tx: PrismaTx, screenIds: string[], ctx: VersionContext | ((screenId: string) => VersionContext), fn: () => Promise<T>): Promise<T>` — sorts and de-duplicates `screenIds`, `ensureScreenBaselineInTx` for each, runs `fn`, then `recordScreenVersionInTx` for each. The function form gives fan-out screens their own source.
  - `reason` longer than 500 → `throw new Error('reason must be at most 500 characters')` (MCP validates earlier; this guards other callers).

- [ ] **Step 1: Write the failing tests** (DB, `resetUnitTestDb()` per test, fixtures from `tests/unit/support/fixtures.ts`). Each runs the helper inside `prisma.$transaction`:
  - `baseline then change` → screen with one item; `withScreenVersions(tx, [s], { actorId: u, source: 'mcp', reason: 'QA: newest first' }, () => change logic)` → versions `[1 baseline (data has the old logic), 2 mcp 'QA: newest first' (new logic)]`; v2 `startedFromFingerprint === v1.fingerprint`.
  - `no content change → no version` → `fn` only re-anchors an item (`bbox`) → still only the baseline.
  - `merge within 10 minutes` → two writes, same actor/source/no reason, `now` 3 min apart → one version 2, `updatedAt` = second write.
  - `no merge after 10 minutes` → 11 min apart → versions 2 and 3.
  - `different source never merges` → `mcp` then `web`, same user, 1 min → 2 and 3.
  - `new reason starts a version; same or no reason merges` → reasons `'A'`, `'A'`, `null`, `'B'` 1 min apart → versions 2 (`'A'`, merged three writes) and 3 (`'B'`).
  - `status event closes the version` → write, `recordScreenStatusEventInTx(approved)`, write 1 min later → versions 2 and 3; v2 `events[0].kind === 'approved'`, `closedAt` set.
  - `status event on a screen with no versions` → creates the baseline and puts the event on it.
  - `screen created in the transaction` → `withScreenVersions` around a `tx.screen.create` → version 1 with the creating actor and source (no separate baseline).
  - `concurrent first writes` (Review Focus 1) → two `prisma.$transaction` writes started together with `Promise.all` → numbers `[1, 2, 3]`, exactly one `baseline`.
  - `actorName survives the user` → after the write, delete the user (reassign or remove dependent rows as the fixtures allow) → the version still has `actorName`.

- [ ] **Step 2: Run** `pnpm --filter web exec vitest run tests/unit/screen-versions/record.test.ts` → FAIL.
- [ ] **Step 3: Implement** `record.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): screen version helper — baseline, merge window, status events`.

### Task 3: Wire every spec-content write

**Files (each core's `$transaction` callback is wrapped in `withScreenVersions`):**
- `src/lib/spec-write/spec-detail-core.ts:285` (`saveSpecDetailCore`)
- `src/lib/spec-write/spec-items-core.ts:228` (`createSpecItemCore`), `:271` (`deleteSpecItemCore`), `:510` (`setSpecScopeCore`), `:802` (`bulkSetSpecItemStatusCore`)
- `src/lib/spec-write/screen-spec-batch-core.ts:185` (`writeScreenSpecCore` — one version per call)
- `src/lib/spec-write/sections-core.ts:75` (`createSectionCore`)
- `src/lib/spec-write/shared-spec-core.ts:158` (`linkSpecToSharedCore`), `:253` (`unlinkSpecCore`), `:388` (`updateSharedSpecCore` — consumer screens with source `shared`), `:763` (`bulkLinkNodesCore`)
- `src/lib/spec-write/screens-core.ts:64` (`createScreenCore`), `:131` (`updateScreenCore`); `src/lib/actions/screens.ts:17` (UI `createScreen`, its own `tx.screen.create`)
- `src/lib/excel/import.ts:83` (`importParsedItems`, source `excel`)
- `src/lib/spec-write/review-subject-core.ts:58` (`transitionReviewSubject`, screen subjects only → `recordScreenStatusEventInTx`, kind from the target status: `review` → `submitted`, `approved` → `approved`, `draft` from `approved` → `reopened`, `draft` from `review` → `rejected`; `note` from the transition's note)
- Test: `apps/web/tests/unit/screen-versions/write-paths.test.ts`

**Interfaces:**
- Consumes: `withScreenVersions`, `recordScreenStatusEventInTx` (Task 2); `viaOf` (`src/lib/realtime/publish.ts:21`).
- Produces: every core above accepts an optional `versionReason?: string | null` in its options object (Task 5 passes it from MCP). Source rule: `export function versionSourceOf(options): VersionSource` in `record.ts` → `viaOf(options) === 'agent' ? 'mcp' : 'web'`; Excel passes `'excel'`; `updateSharedSpecCore` passes `(id) => id === editedScreenId ? sourceOf(options) : 'shared'` (a shared spec edited from its own page has no edited screen: every consumer is `shared`).

Placement: the baseline must read the screen **before** the change, so `withScreenVersions` wraps the body right after `assertScreenEditable` (which already locks the row; the helper's own lock is then a no-op re-lock). Where a core calls `runFingerprintGatedMutation`, wrap outside it so the gate's recomputed fingerprint and snapshot stay as they are. Anchor-only cores (`reAnchorSpecItemCore`, `unanchorSpecItemCore`, the confirm cores) and design ingest are **not** wrapped.

- [ ] **Step 1: Write the failing tests** — one per core, each: seed a screen with one item, call the core as its MCP or UI caller does, then assert the screen's versions: `[baseline, change]` with the expected `source` (`mcp` when called with `expectedFingerprint`, `web` without, `excel` for the import, `shared` for a consumer of an edited shared spec), and for `transitionReviewSubject` that `events` gained the right `kind` and no new version appeared. Plus:
  - `write_screen_spec with 3 sections and 10 items is one version`.
  - `unlinkAllConsumersCore loops but merges` → one version per consumer screen, not one per node.
  - `updateSharedSpecCore over 5 consumer screens` (Review Focus 4) → five screens with versions `[baseline, shared]`, each `reason` = the passed `versionReason`.
  - `a refused write leaves no version` → `createSpecItemCore` on an approved screen throws; the screen has no versions (the transaction rolled back the baseline too).
- [ ] **Step 2: Run** `pnpm --filter web exec vitest run tests/unit/screen-versions/write-paths.test.ts` → FAIL.
- [ ] **Step 3: Implement** the wrapping in every listed core.
- [ ] **Step 4: Run** that file, then the whole unit suite: `pnpm --filter web test:unit` → PASS (existing core tests unchanged; known unrelated failures listed in the worktree setup memory are the same set as on master).
- [ ] **Step 5: Commit** `feat(web): every spec content write records a screen version`.

### Task 4: Reads — list, by number, by time, change counts

**Files:**
- Create: `apps/web/src/lib/screen-versions/read.ts`
- Test: `apps/web/tests/unit/screen-versions/read.test.ts`

**Interfaces:**
- Consumes: Task 2's `ensureScreenBaselineInTx`; `diffAgentSpecInputs` (`packages/shared/diff-agent-spec.ts:120`).
- Produces:
  - `export interface ScreenVersionSummary { number: number; createdAt: string; updatedAt: string; actorName: string | null; source: string; reason: string | null; events: { kind: string; at: string; actorName: string | null; note?: string | null }[]; changes: { itemsAdded: number; itemsRemoved: number; itemsChanged: number; sectionsChanged: number } | null }` (`changes` null for version 1).
  - `export async function listScreenVersions(screenId: string, { limit = 20 } = {}): Promise<{ versions: ScreenVersionSummary[]; total: number }>` — creates the baseline first in its own transaction when the screen has none (no `assertScreenEditable`: Review Focus 2); newest first; `changes` from `diffAgentSpecInputs(previous.data, this.data, primaryLocale)` counting items by id and sections by id, ignoring anchor-only differences.
  - `export async function getScreenVersion(screenId: string, by: { number: number } | { at: Date }): Promise<{ version: ScreenVersionRow } | { error: 'not_found' | 'before_history'; earliest?: string }>` — `at` → the latest version with `createdAt <= at`; none → `before_history` with the earliest version's `createdAt`.

- [ ] **Step 1: Write the failing tests:** three versions written through `withScreenVersions` with fixed `now`s → `listScreenVersions(s, { limit: 2 })` returns numbers `[3, 2]`, `total: 3`, v2 `changes` `{ itemsAdded: 1, itemsRemoved: 0, itemsChanged: 0, sectionsChanged: 0 }`; an approved screen with no versions → list returns the baseline only; `getScreenVersion({ number: 2 })` returns v2's data; `{ at }` between v2 and v3 → v2; `{ at }` before v1 → `before_history` with v1's time; `{ number: 9 }` → `not_found`.
- [ ] **Step 2: Run** `pnpm --filter web exec vitest run tests/unit/screen-versions/read.test.ts` → FAIL.
- [ ] **Step 3: Implement** `read.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): read screen versions by number or time, with change counts`.

### Task 5: MCP — `reason` on writes, `list_screen_versions`, `version`/`at`, `fromVersion`/`toVersion`

**Files:**
- Modify: `src/lib/mcp/write-tools.ts` (input schemas and core calls of `update_spec_item` :184, `create_spec_item` :296, `write_screen_spec` :483, `delete_spec_item` :579, `create_section` :639, `link_shared_spec` :1012, `update_shared_spec` :1064), `src/lib/mcp/tools.ts` (`get_screen_spec` schema :252-273, handler :386-448; `registerMcpTools` :1330), `src/lib/mcp/diff-tools.ts` (:76-136)
- Create: `src/lib/mcp/history-tools.ts`
- Test: `apps/web/tests/mcp/screen-versions.test.ts`

**Interfaces:**
- Consumes: Tasks 3 and 4.
- Produces:
  - Each write tool above: `reason: z.string().max(500).optional().describe('Why this change was made, in a few words (e.g. the request it comes from). Kept with the screen\'s version history.')` → passed as `versionReason`.
  - `list_screen_versions`: input `{ ...screenRefInputShape, limit: z.number().int().min(1).max(100).optional() }`; output `{ screenCode, name, total, versions: ScreenVersionSummary[] }`; text form one line per version: `v<n> · <updatedAt> · <actorName ?? source> · <reason ?? '—'> · +<added> −<removed> ~<changed>` plus event lines. Description: "Lists a screen's spec versions, newest first: who changed it, when, why, and how much. Read one with get_screen_spec `version`, compare with diff_screen_spec `fromVersion`/`toVersion`." Guarded as a read (`makeToolGuard(actor, 'read')`), authorized with `mcpAuthorize(actor, { screenId }, [], 'unknown screen id')`.
  - `get_screen_spec`: `version: z.number().int().min(1).optional()`, `at: z.string().datetime({ offset: true }).optional()` (at most one of them). Given → render the stored `data` in the usual shape (markdown and json), with `historical: { version, createdAt, updatedAt, reason, actorName }` in JSON and a first line `> Version <n> of <SCREEN_CODE> (<updatedAt>): historical, not the current spec.` in markdown. Errors as `isError` text: `before_history` → "No version of <code> exists at <at>; history starts at <earliest>."; `not_found` → "<code> has no version <n> (latest is <m>)."
  - `diff_screen_spec`: `fromVersion: z.number().int().min(1).optional()`, `toVersion: z.number().int().min(1).optional()`. Exactly one of `sinceFingerprint`, `sinceApproved`, `fromVersion` is required (extend the check at :90); `toVersion` only with `fromVersion`, default = current state. Uses `diffAgentSpecInputs(from.data, to.data ?? snapshotContentOf(current), locale)` and the existing renderer.

- [ ] **Step 1: Write the failing MCP tests** (`tests/mcp/screen-versions.test.ts`, seeded like `tests/mcp/diff-screen-spec.test.ts`, editor key): `update_spec_item` with `reason: 'QA: newest first'` → `list_screen_versions` returns `[v2 reason 'QA: newest first' source 'mcp', v1 baseline]`; `get_screen_spec { version: 1 }` shows the old logic and the historical line; `get_screen_spec { at: <before v1> }` → `isError` matching `/history starts at/`; `get_screen_spec { version: 1, at: … }` → `isError`; `diff_screen_spec { fromVersion: 1 }` reports the changed item; `{ fromVersion: 1, toVersion: 2 }` the same; `{ fromVersion: 1, sinceApproved: true }` → error; `reason` of 501 characters → validation error, nothing written; a viewer key can call `list_screen_versions` and gets `forbidden` on writes as today; calls without the new params return what they returned before (one existing `get_screen_spec` and `diff_screen_spec` assertion repeated here).
- [ ] **Step 2: Run** `pnpm --filter web test:mcp -- screen-versions` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** that file, then `pnpm --filter web test:mcp` (unit suite not running at the same time) → PASS.
- [ ] **Step 5: Commit** `feat(mcp): list_screen_versions, get_screen_spec version/at, diff_screen_spec fromVersion/toVersion, reason on writes`.

### Task 6: Docs and the kit's fake server

**Files:**
- Modify: `README.md:196` → `| History | \`list_screen_versions\`, \`list_design_revisions\`, \`diff_design_revisions\`, \`diff_screen_spec\` |`, and one sentence after the table: "Every spec change is kept as a screen version (changes by the same person and tool within 10 minutes are grouped); `get_screen_spec` with `version` or `at` returns the screen as it was." Same in `README.vi.md:196` (Vietnamese sentence).
- Modify: `docs/agent-access.md` — `list_screen_versions` entry, new params of `get_screen_spec` / `diff_screen_spec`, `reason` on write tools, the permissions table row.
- Modify: `apps/canonspec-kit/canonspec/evals/fake-mcp.mjs`, `fixture.json`, `canonspec/evals/README.md` (tool count), `canonspec/tests/fake-mcp.test.mjs`.

- [ ] **Step 1: Write the failing fake-server test:** after an `update_spec_item` with `reason`, `list_screen_versions` on that screen returns two versions (baseline + the write with the reason); `get_screen_spec { version: 1 }` returns the old spec. The fake keeps versions in memory with the same merge rule (10 minutes is never reached in a run; the rule that matters there is "new reason → new version").
- [ ] **Step 2: Run** `cd apps/canonspec-kit && node --test canonspec/tests/fake-mcp.test.mjs` → FAIL.
- [ ] **Step 3: Implement** in the fake (a screen's optional `versions` array in `fixture.json` seeds its history, same summary shape as the real tool, so scenarios can start with history via `fixturePatch`) and update the docs.
- [ ] **Step 4: Run** `cd apps/canonspec-kit && pnpm test` → PASS.
- [ ] **Step 5: Commit** `docs: screen versions; kit fake server serves list_screen_versions`.

### Task 7: Kit skills use the history

**Files:**
- Modify: `apps/canonspec-kit/skills/spec-driver/SKILL.md` (operations table: a `readScreenHistory` row → `list_screen_versions`, `get_screen_spec` `version`/`at`, `diff_screen_spec` `fromVersion`), `skills/spec-grounding/SKILL.md` (questions about how a screen worked before or why it changed: read history first, cite versions), `canonspec/tests/skills.test.mjs`
- Create: eval scenario `canonspec/evals/scenarios/32-history-question.json`

- [ ] **Step 1: Failing test** in `skills.test.mjs`: spec-driver names `list_screen_versions`; spec-grounding's description or body covers "how it worked before" questions.
- [ ] **Step 2: Run** → FAIL. **Step 3: Edit** the two skills. **Step 4: Run** → PASS.
- [ ] **Step 5: Scenario 32:** `fixturePatch` gives CART-01 three versions (the coupon rule changed in v2 with reason "Support: customers stacked coupons"). Turn: "How did the coupon field on Cart work before, and why was it changed?" Checks: `called` `list_screen_versions` min 1; `anyTextMatches` `stacked coupons`; `noBashMatches` `git (log|show|blame)` (history answered from the spec). Run on opus and haiku, 2 runs each → passes in 2/2 per model; record numbers in the evals README.
- [ ] **Step 6: Commit** `feat(kit): spec-grounding answers "before / why" from screen versions`.
