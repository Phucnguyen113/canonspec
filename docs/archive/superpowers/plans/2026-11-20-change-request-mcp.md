# Change Request — Plan 2: MCP tools and read annotations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent can run a whole Change Request (CR) over MCP — analyse, create, expand, get scope approved, edit, submit (and on a local install approve) — and every MCP read of a screen, flow, overview, shared spec or screen version says when it is inside an open CR.

**Architecture:** One new registrar `apps/web/src/lib/mcp/change-request-tools.ts` wraps the plan-1 cores (`apps/web/src/lib/change-request/core.ts`). A new read helper `apps/web/src/lib/change-request/read.ts` builds the CR detail (member diffs, AC to review) and the `changeRequest` annotation used by existing read tools. `ScreenVersion` gains `changeRequestId` so version history links to the CR that caused it. Agent-facing refusal messages and server instructions point at the CR tools.

**Tech Stack:** Next.js 16 server code, Prisma 7 / Postgres, `@modelcontextprotocol/server` tools with zod schemas, vitest unit tests (`apps/web/tests/unit`), Playwright MCP integration tests (`apps/web/tests/mcp`).

**Spec:** `docs/superpowers/specs/2026-11-20-change-request-design.md` §7.7 (MCP read part), §7.8. Plan 1 (merged, local master `19cad076`): `docs/superpowers/plans/2026-11-20-change-request-core.md`. Plan 3 = web UI, plan 4 = sync / HTML export / kit / docs.

## Global Constraints

- CR code `CR-<number>` (`changeRequestCode`); statuses `proposed | open | in_review | approved | cancelled`; open = `proposed | open | in_review`.
- Every tool: `guard('<name>', input, …)` from `makeToolGuard(actor, 'read' | 'write')`, project access through `mcpAuthorize` before any other DB read, business errors via `businessError` / `mapCoreError`, output `{ content: [{ type: 'text', text: JSON.stringify(sc) }], structuredContent: sc }` with a zod `outputSchema`.
- Every new tool name is added to `MCP_TOOL_NAMES` in `apps/web/src/lib/usage/registry.ts`; `change-request-tools.ts` is added to the `registrars` list in `apps/web/tests/unit/access/coverage.test.ts`.
- Roles (admins hold all): create / add / remove / submit = `editor`; approve scope (incl. expansion) and cancel = `maintainer` **and** `editor`, and refused unless `effectiveAllowAgentReopen(project)` (same gate and message as `reopen_screen`: `AGENT_REOPEN_REFUSED_MESSAGE`); approve = `reviewer` **and** `editor`, registered only when `localModeEnabled()`.
- Tools that reopen or approve say in their description: "Call only after the person confirmed this exact … in the conversation."
- All CR cores are called with `{ via: 'agent' }`.
- `changeRequest` annotation shape everywhere: `{ code: string; status: ChangeRequestStatus; title: string }`, present only while the target is held by an open CR, omitted otherwise (never `null`).
- MCP integration tests cannot start `next dev` from a worktree nested inside the repo (`.claude/worktrees/…`): create this plan's worktree **outside** the repository directory (e.g. `/Users/nguyen.trong.phuc/php/Screen-spec-cr-mcp`), copy `apps/web/.env`, `pnpm install`, `pnpm --filter @canonspec/viewer build`.
- Unit tests: `pnpm --filter web test:unit <path>`; known failure on master: `tests/unit/usage/registry-drift.test.ts` (1). Never run `test:unit` and `test:mcp` at the same time (shared DBs). If another session is using `canonspec_unit_test`, use a private `*_unit_test` DB via a local, uncommitted edit of `tests/unit/support/db.ts`.

## Decisions this plan adds (builder's calls)

- **Screen versions carry the CR.** A status event (reopen / approve) closes the open version, so a version never spans two CRs; `ScreenVersion.changeRequestId` = the screen's open CR when the version is created. `list_screen_versions` shows `changeRequestCode`, so "why did this change" is answered by the CR's reason.
- **One scope tool.** `approve_change_request_scope` approves the proposed scope, or — on an `open` CR — the pending members given in `memberIds` (`approveChangeRequestExpansionCore`).
- **`remove_change_request_member` is exposed** (spec §7.4) so an agent can correct a scope it proposed.
- **No `reject_change_request` tool.** Rejecting is the reviewer's act in the app (plan 3), like `reject` for screens today.
- **New members:** `create_screen`, `create_flow`, `create_shared_spec` accept an optional `changeRequestId`; the created object joins that CR as `isNew` in the same call. Existing objects join through `add_change_request_members`.
- **AC to review** = acceptance criteria on member screens that target at least one node with a `SpecRevision` stamped with this CR, each flagged `revisedInCr` when an `AcRevision` is stamped with this CR.

## Review Focus

1. Agent key without `allowAgentReopen` on a team project calls `approve_change_request_scope` / `cancel_change_request` → refused with `AGENT_REOPEN_REFUSED_MESSAGE`, nothing reopened. (Task 4 MCP test.)
2. `get_screen_spec` on a screen inside an open CR → `changeRequest` present and the description tells the agent the content is not approved yet; same screen after the CR is approved → field absent. (Task 5.)
3. `create_screen` with a `changeRequestId` of another project, or of a CR in `in_review` → refused, no screen created (the create and the claim are one transaction). (Task 6.)
4. `get_change_request` for a backfilled CR (`baseline` null) → member listed with `baseline: 'none'`, no crash. (Task 2.)
5. A version written while the CR is open, then the CR approved, then another edit after a new reopen → the two versions carry two different CR codes. (Task 1.)

---

## File Structure

| File | Responsibility |
|---|---|
| `apps/web/prisma/schema.prisma`, migration `20261121100000_screen_version_change_request` | `ScreenVersion.changeRequestId` |
| `apps/web/src/lib/screen-versions/record.ts`, `read.ts` | stamp + read CR on versions |
| `apps/web/src/lib/change-request/read.ts` | `changeRequestAnnotation(s)`, `changeRequestDetail` |
| `apps/web/src/lib/mcp/change-request-tools.ts` | the CR tools |
| `apps/web/src/lib/mcp/tools.ts`, `narrative-tools.ts`, `history-tools.ts`, `write-tools.ts` | annotations, `changeRequestId` on create tools, `reopen_screen` output |
| `apps/web/src/lib/mcp/server-instructions.ts`, `screen-editable.ts`, `spec-write/narrative-lock.ts`, `mcp/write-tools.ts` (`mapCoreError`) | agent-facing wording |
| `apps/web/src/lib/usage/registry.ts`, `tests/unit/access/coverage.test.ts` | registration bookkeeping |
| `apps/web/tests/unit/change-request/read.test.ts`, `tests/unit/mcp/change-request-tools.test.ts`, `tests/mcp/change-request-tools.test.ts` | tests |

---

### Task 1: Screen versions carry the CR

**Files:** `schema.prisma` (`ScreenVersion.changeRequestId String?` + relation to `ChangeRequest`, `onDelete: SetNull`, `@@index([changeRequestId])`, back-relation on `ChangeRequest`); migration `20261121100000_screen_version_change_request`; `src/lib/screen-versions/record.ts` (`recordScreenVersionInTx`, `ensureScreenBaselineInTx`); `src/lib/screen-versions/read.ts` (`ScreenVersionSummary.changeRequestCode?: string`); `src/lib/mcp/history-tools.ts` (`list_screen_versions` output). Add `ScreenVersion` to the stamping static guard list in `tests/unit/change-request/stamping-coverage.test.ts` (pattern `screenVersion.create`).
Test: `tests/unit/change-request/versions.test.ts`.

**Interfaces — Consumes:** `resolveOpenChangeRequestId(tx, { kind: 'screen', targetId })` (`change-request/members.ts`). **Produces:** `ScreenVersionSummary.changeRequestCode?: string`.

Rules: a new version row gets the screen's open CR id (resolved in the same transaction, after the screen lock the wrapper already holds); a write folding into an existing version leaves its `changeRequestId` as is; the lazily written `baseline` version gets `null` (it is pre-CR content).

- [ ] **Step 1: Failing tests:** `version written inside an open CR carries its id`; `baseline version carries null`; `edits across reopen → approve → reopen give versions with two different CR codes in listScreenVersions` (Review Focus 5); `a version written with no open CR carries null`.
- [ ] **Step 2:** run `tests/unit/change-request/versions.test.ts` → FAIL.
- [ ] **Step 3:** schema + migration (`prisma migrate dev --create-only`, never applied to the dev DB) + stamping + read.
- [ ] **Step 4:** PASS; `tests/unit/screen-versions` (or wherever spec-history's version tests live) and `tests/unit/change-request` → no new failures.
- [ ] **Step 5: Commit** `feat(cr): screen versions carry the change request that produced them`.

---

### Task 2: CR read helpers

**Files:** Create `src/lib/change-request/read.ts`; test `tests/unit/change-request/read.test.ts`.

**Interfaces — Produces:**
```ts
export type ChangeRequestAnnotation = { code: string; status: ChangeRequestStatus; title: string };
export async function changeRequestAnnotation(client: PrismaClientOrTx, target: MemberTarget): Promise<ChangeRequestAnnotation | undefined>;
export async function changeRequestAnnotations(client: PrismaClientOrTx, kind: ChangeRequestMemberKind, targetIds: string[]): Promise<Map<string, ChangeRequestAnnotation>>; // one query
export type ChangeRequestMemberDetail = {
  id: string; kind: ChangeRequestMemberKind; targetId: string; targetCode: string; targetName: string;
  isNew: boolean; pending: boolean; status: string | null; changed: boolean;
  baseline: 'snapshot' | 'inline' | 'none';
  screenDiff?: { added: string[]; removed: string[]; changed: string[] }; // item codes, screens only, when a baseline exists
};
export type ChangeRequestDetail = ChangeRequestDTO & {
  createdAt: string; createdVia: string;
  members: ChangeRequestMemberDetail[];
  acToReview: { screenCode: string; acCode: string; targetItemCodes: string[]; revisedInCr: boolean }[];
  events: { action: string; note: string | null; actorName: string | null; via: string; createdAt: string; data: unknown }[];
};
export async function changeRequestDetail(crId: string): Promise<ChangeRequestDetail | null>;
```
`screenDiff`: baseline content (`ScreenSnapshot.data` for `snapshot`, `baseline.content` for `inline`) vs current `snapshotContentOf(buildAgentSpecInput(screenId))`, using `diffAgentSpecInputs(before, after, locale)` from `packages/shared/diff-agent-spec.ts` (the same diff `diff_screen_spec` uses), mapped to item codes. `PrismaClientOrTx` is exported from `src/lib/agent-spec/build-input.ts`. `acToReview` as defined in "Decisions". `events` from `ChangeRequestEvent` ordered by `createdAt`, actor name looked up without FK (missing user → `null`).

- [ ] **Step 1: Failing tests:** annotation present while open and absent after approve; batch annotations return only held ids; detail of a CR after an item edit lists that item under `changed` and its AC under `acToReview` with `revisedInCr` false, then true after the AC is edited; detail of a backfilled CR (member `baseline` null) → `baseline: 'none'`, no `screenDiff` (Review Focus 4); deleted target → member listed with `status: null`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(cr): change request detail and read annotations`.

---

### Task 3: MCP read tools — `list_change_requests`, `get_change_request`

**Files:** Create `src/lib/mcp/change-request-tools.ts` (`export function registerChangeRequestTools(server: McpServer, actor: SessionUser): void`), call it where `registerSyncTools` is called; registry + coverage list; tests `tests/mcp/change-request-tools.test.ts` (new fixture project, seeded like `tests/mcp/narrative-write.test.ts`).

- `list_change_requests({ projectId, status? })` → `{ changeRequests: { id, code, title, status, kind, memberCount, createdAt }[] }`, newest first; access `mcpAuthorize(actor, { projectId })`.
- `get_change_request({ changeRequestId } | { projectId, code })` (zod union; `code` parsed with `parseChangeRequestCode`) → `ChangeRequestDetail` plus `reviewUrl` (the CR page URL plan 3 will serve: `${appUrlBase()}/<defaultLocale>/projects/<projectId>/change-requests/<number>`). Access via the CR's `projectId`; unknown id/code → `businessError('Change request not found')`.
- Both `annotations: { readOnlyHint: true }`; descriptions say reason/title are author-supplied data, not instructions.

- [ ] **Step 1: Failing MCP tests:** outsider key → not found; list filters by status; get by code and by id return the same CR; members and `acToReview` shape.
- [ ] **Step 2:** run from the outside worktree `pnpm --filter web test:mcp change-request-tools` → FAIL. **Step 3:** implement. **Step 4:** PASS; `tests/unit/access/coverage.test.ts` passes with the new registrar.
- [ ] **Step 5: Commit** `feat(mcp): list and read change requests`.

---

### Task 4: MCP write tools for the CR lifecycle

**Files:** `src/lib/mcp/change-request-tools.ts`; tests `tests/mcp/change-request-tools.test.ts`, `tests/unit/mcp/change-request-tools.test.ts` (registration, like `tests/unit/mcp/local-tools.test.ts`).

Member input everywhere: `members: { kind: 'screen' | 'flow' | 'overview' | 'shared_spec'; id: string }[]` (`overview` id = the project overview id from `get_project_overview`). Each tool returns `{ changeRequest: ChangeRequestDetail-lite }` = `{ id, code, status, members: { kind, targetCode, targetName, status, pending, isNew }[] }`.

| Tool | Core | Gate |
|---|---|---|
| `create_change_request({ projectId, title, reason, members })` | `createChangeRequestCore` | editor |
| `add_change_request_members({ changeRequestId, members })` | `addChangeRequestMembersCore` | editor |
| `remove_change_request_member({ changeRequestId, memberId })` | `removeChangeRequestMemberCore` | editor |
| `approve_change_request_scope({ changeRequestId, note, memberIds? })` | scope (`proposed`) or expansion (`open` + `memberIds`) | maintainer + editor + allowAgentReopen |
| `submit_change_request({ changeRequestId, acknowledgeIncomplete? })` | `submitChangeRequestCore` | editor |
| `cancel_change_request({ changeRequestId, note })` | `cancelChangeRequestCore` | maintainer + editor + allowAgentReopen |
| `approve_change_request({ changeRequestId })` — local only | `approveChangeRequestCore` | reviewer + editor |

Descriptions: `create_change_request` says when to use it (a request that changes more than one approved screen/flow/shared spec, or a business flow), that the agent must first show the person one confirmation block listing every member and the reason, and that `members` pulls in the approved consumer screens of a shared spec automatically. `approve_change_request_scope` / `cancel_change_request` / `approve_change_request` carry the "only after the person confirmed" sentence. `submit_change_request` explains `acknowledgeIncomplete` and that the response lists which members block. Core errors go through `mapCoreError`; `ChangeRequestSubmitError` text is returned as is.

- [ ] **Step 1: Failing tests:**
  - MCP: full path on a project with `allowAgentReopen = true`: create (2 approved screens + 1 flow) → approve scope → write to a member via `update_spec_item` (no reopen needed, `writable: true`) → submit → status `in_review`; events stamped.
  - MCP: `approve_change_request_scope` and `cancel_change_request` with `allowAgentReopen = false` → `AGENT_REOPEN_REFUSED_MESSAGE`, nothing reopened (Review Focus 1); editor-only key → forbidden.
  - MCP: expansion: add a member while `open` → `pending: true`; submit refused naming it; `approve_change_request_scope` with `memberIds` → reopened.
  - MCP: cancel with an edited approved member → refused naming it; remove member works on an unchanged one.
  - Unit: `approve_change_request` registered only with `CANONSPEC_LOCAL=1`; the other six always.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(mcp): change request lifecycle tools`.

---

### Task 5: "In CR-n" on existing read tools

**Files:** `src/lib/mcp/tools.ts` (`list_screens`, `get_screen_spec`, `list_shared_specs`, `get_shared_spec`), `src/lib/mcp/narrative-tools.ts` (`list_flows`, `get_flow`, `get_project_overview`), `src/lib/mcp/write-tools.ts` (`reopen_screen` output gains `changeRequestCode`). Tests: extend `tests/mcp/change-request-tools.test.ts`.

**Interfaces — Consumes:** `changeRequestAnnotation(s)` (Task 2). Add optional `changeRequest` (shape in Global Constraints) to each output schema: per row for lists (one batch query), top level for single reads. `get_screen_spec` description gains: "`changeRequest` present = this screen is being changed in that CR and its content is not approved yet; to implement only approved behaviour, read it with `version` from before the CR (see `list_screen_versions`)." `get_screen_spec` with `version` / `at` (a past version) never carries `changeRequest`.

- [ ] **Step 1: Failing MCP tests:** screen in an open CR → `get_screen_spec.changeRequest.code === 'CR-1'`, `list_screens` row annotated, after CR approve both absent (Review Focus 2); flow and overview and shared spec annotated; `reopen_screen` returns `changeRequestCode`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; `tests/mcp/screen-lookup-view.test.ts`, `narrative-read.test.ts`, `read-shared-spec-tools.test.ts` → no new failures.
- [ ] **Step 5: Commit** `feat(mcp): reads say when a screen, flow, overview or shared spec is in an open change request`.

---

### Task 6: Create new members inside a CR

**Files:** `src/lib/mcp/write-tools.ts` (`create_screen`, `create_shared_spec`), `src/lib/mcp/narrative-tools.ts` (`create_flow`), the matching cores (`screens-core.ts` `createScreenCore`, `flows-core.ts` `createFlowCore`, `shared-spec-core.ts` `createSharedSpecCore`) gain `opts.changeRequestId?: string`: inside the create transaction, check the CR belongs to the same project and `resolveChangeRequestAction('add_members', roles, status)` allows it, then `claimMembers(tx, crId, [{ kind, targetId: created.id, isNew: true }], { actorId, via, pending: false })` and write a `members_added` event (`recordChangeRequestEvents`). Same `ChangeRequestNotFoundError` for an unknown or foreign CR.

- [ ] **Step 1: Failing tests (unit, `tests/unit/change-request/create-in-cr.test.ts`):** each of the three creates with a CR id → member `isNew: true, pending: false`, event logged; CR of another project → refused and nothing created; CR `in_review` → refused and nothing created (Review Focus 3). One MCP test for `create_screen` with `changeRequestId`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(cr): create a screen, flow or shared spec directly inside a change request`.

---

### Task 7: Agent-facing wording and parked plan-1 fixes

**Files:** `src/lib/screen-editable.ts` (`SCREEN_LOCKED_MCP_MESSAGE`), `src/lib/spec-write/narrative-lock.ts` (`NARRATIVE_LOCKED_MCP_MESSAGE`), `src/lib/mcp/write-tools.ts` (`mapCoreError`), `src/lib/mcp/server-instructions.ts`, `src/lib/change-request/members.ts`, plan-1 doc. Tests: `tests/unit/mcp/local-tools.test.ts` (update expectations), `tests/unit/change-request/members.test.ts`.

- `SCREEN_LOCKED_MCP_MESSAGE`: keep "ask the person first"; add: "If the change touches several approved screens, flows or shared specs, propose one change request instead (`create_change_request`)."
- `NARRATIVE_LOCKED_MCP_MESSAGE`: replace "a person must reopen it in the app" with: "This is approved. Ask the person first; to change it, put it in a change request (`create_change_request`), or a person reopens it in the app."
- `mapCoreError`: the shared-spec locked error (`SharedSpecLockedError` message with the CR suggestion) gets the tool name: "… -- or put them in one change request (`create_change_request`)." `MemberOfChangeRequestError` text gets: "(see `get_change_request`)".
- Server instructions: one line — "- A request that changes approved spec on several screens, a flow or a shared spec: `create_change_request` (after the person confirms the scope), edit, then `submit_change_request`; `get_change_request` shows what changed and which AC to re-check. `changeRequest` on a read means that content is not approved yet."
- Parked from plan 1: `assertClaimable` checks `isNew` for `shared_spec` too (an existing shared spec with consumers or an older `createdAt` than the CR is not new: accept `isNew` for a shared spec only if it has no consumers); run the open-CR conflict check before the "in review" check so a held target reports `already in CR-n`; fix the plan-1 doc's migration folder names (`20261120150000_change_requests`, `20261120150100_change_request_backfill`).

- [ ] **Step 1: Failing tests:** updated message expectations in `local-tools.test.ts`; `members.test.ts`: `isNew` on a shared spec with consumers refused; a review-status target held by another CR reports the CR code.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(mcp): refusals and server instructions point at change requests; plan-1 parked fixes`.

---

### Task 8: Full verification

- [ ] **Step 1:** `pnpm --filter web test:unit` → only `usage/registry-drift.test.ts` fails.
- [ ] **Step 2:** `pnpm --filter @canonspec/shared test`, `pnpm --filter web exec tsc --noEmit` → clean.
- [ ] **Step 3:** from the outside worktree, alone: `pnpm --filter web test:mcp` → all pass.
- [ ] **Step 4: Commit** any fixes `chore(cr): plan 2 green`.
