# Change Request — Plan 1: core (data, lifecycle, history stamping) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every change to approved spec happens inside a Change Request (CR) whose code is stamped on every history row it produces, with a full CR lifecycle callable from server-side cores.

**Architecture:** Two new tables (`ChangeRequest`, `ChangeRequestMember`) plus a small `ChangeRequestEvent` log; a nullable `changeRequestId` on the five history tables. Membership exclusivity is a unique `openLockKey`. The existing review state machine (`transitionReviewSubject`) gains an in-transaction runner and a `beforeTransition` hook, so single-subject transitions (UI buttons, `reopen_screen`, `approve_screen`) automatically create / mirror one-member CRs, and the multi-member CR core drives many subjects inside one transaction.

**Tech Stack:** Next.js 16 server code, Prisma 7 / Postgres, vitest (`apps/web/tests/unit`, real DB), `packages/shared` (pure TS + vitest).

**Spec:** `docs/superpowers/specs/2026-11-20-change-request-design.md` (approved 2026-11-20). This is **plan 1 of 4**: plan 2 = MCP tools + read annotations, plan 3 = web UI (list, CR page, banners, reopen note), plan 4 = sync / HTML export / kit / docs. Nothing here changes MCP tool schemas or UI.

## Global Constraints

- CR code is `CR-<number>`; `number` from `Project.nextChangeRequestNumber` (starts at 1, never reused). No delete path for CRs.
- CR statuses exactly: `proposed | open | in_review | approved | cancelled`. Open (holding locks) = `proposed | open | in_review`.
- CR kinds exactly: `explicit | reopen`. Member kinds exactly: `screen | flow | overview | shared_spec`.
- `openLockKey` = `"<kind>:<targetId>"` while the CR is open, `null` once `approved`/`cancelled`.
- Roles (admin passes all): create / add members / remove member / edit text / submit = `editor`; approve scope / approve expansion / cancel = `maintainer`; approve / reject = `reviewer`.
- Actor columns on the new tables are plain strings, no FK to `User` (precedent: `UsageEvent`, `DesignRevision.actorId`).
- `changeRequestId` on history tables: FK → `ChangeRequest`, `onDelete: SetNull`, indexed.
- "Ever approved" = at least one `approve` row in `ReviewEvent` (screen) / `NarrativeReviewEvent` (flow, overview).
- Multi-row screen locks are always taken in sorted id order (existing convention in `shared-spec-core.ts`).
- Run unit tests with `pnpm --filter web test:unit <path>`; never concurrently with `test:mcp` (shared DB). Pre-existing failures to ignore: `instance-backup/roundtrip.test.ts`, `usage/registry-drift.test.ts`, `access/coverage.test.ts` (sync-tools).
- New error classes extend `BusinessError` (`spec-write/errors.ts`) so `classifySpecWriteError` passes the message through.

## Decisions this plan adds to the spec (builder's calls)

- `ChangeRequestEvent` table (action, note, actorId, via, createdAt) for CR-level events (created, scope approved, rejected with overall note, cancelled…). The spec's timeline needs a place for these; member `ReviewEvent`s alone lose the overall reject note.
- `ChangeRequestMember.pending Boolean` marks a member added while the CR is `open`, awaiting maintainer approval.
- `ChangeRequest.reason` defaults to `''`; an empty reason is rendered by the UI (plan 3) as a localized "Reopened <code>". The team-mode "note required" rule is enforced in plan 3 together with the UI note field — enforcing it here would break the current reopen button.
- Editing a shared spec whose consumers sit in an open CR auto-joins the shared spec to that CR as an **active** (not pending) member: those consumers' reopening was already approved.
- One-member mirroring applies only when the CR has exactly one member row (pending included).
- "Changed since baseline" is a content key comparison, not "has stamped history": flows / overview / shared specs have no history table. Screen content key excludes `screen.status` (status is part of the MCP fingerprint).

## Review Focus

1. Two CRs racing to claim the same screen → exactly one wins; the other gets `ChangeRequestConflictError` naming the winner. (Task 4 test `claimMembers concurrent claims`.)
2. A screen that was approved, then reopened **before this feature**, then submitted → after the backfill it is inside a `reopen` CR and the submit mirrors that CR; with no backfill row it is refused, never approved outside a CR. (Tasks 6, 9.)
3. CR approve with several screens where one screen's design baseline staging fails mid-way → whole transaction rolls back, no member approved, staged images removed. (Task 7 test `approve rolls back all members`.)
4. Shared spec edit when consumers are split across two open CRs → refused naming both codes; no `SpecRevision` written. (Task 8.)
5. AC edited on an **approved** screen outside any CR (allowed by ADR 0005) → `AcRevision.changeRequestId` is `null`, not the code of some unrelated open CR. (Task 5.)

---

## File Structure

| File | Responsibility |
|---|---|
| `apps/web/prisma/schema.prisma` | new models + columns |
| `apps/web/prisma/migrations/20261120100000_change_requests/migration.sql` | schema DDL |
| `apps/web/prisma/migrations/20261120100100_change_request_backfill/migration.sql` | wrap already-reopened subjects |
| `packages/shared/change-request.ts` | pure: constants, code formatting, lock key, role table |
| `apps/web/src/lib/change-request/errors.ts` | CR error classes |
| `apps/web/src/lib/change-request/baseline.ts` | content keys + baseline capture per member kind |
| `apps/web/src/lib/change-request/members.ts` | resolve open CR for a target, claim/release members |
| `apps/web/src/lib/change-request/subject-hook.ts` | `beforeTransition` logic for single-subject transitions |
| `apps/web/src/lib/change-request/core.ts` | CR lifecycle cores |
| `apps/web/src/lib/spec-write/review-subject-core.ts` | in-tx runner + hook |
| `apps/web/src/lib/spec-write/review-core.ts`, `narrative-review-core.ts` | subject factories exported, hook wired |
| history write sites (Task 5) | stamp `changeRequestId` |
| `apps/web/src/lib/spec-write/shared-spec-core.ts` | CR rule for shared spec edits |
| `apps/web/tests/unit/change-request/*.test.ts` | tests |
| `apps/web/tests/unit/support/reset-db.ts`, `tests/mcp/global-setup.ts` | truncate new tables |

---

### Task 1: Schema, migration, test-harness tables

**Files:**
- Modify: `apps/web/prisma/schema.prisma`
- Create: `apps/web/prisma/migrations/20261120100000_change_requests/migration.sql`
- Modify: `apps/web/tests/unit/support/reset-db.ts`, `apps/web/tests/mcp/global-setup.ts` (add `"ChangeRequestEvent", "ChangeRequestMember", "ChangeRequest"` at the front of both TRUNCATE lists)
- Test: `apps/web/tests/unit/change-request/schema.test.ts`

**Interfaces — Produces (Prisma models):**
```prisma
model ChangeRequest {
  id          String   @id @default(cuid())
  projectId   String
  number      Int
  title       String
  reason      String   @default("")
  status      String   // proposed | open | in_review | approved | cancelled
  kind        String   // explicit | reopen
  createdById String
  createdVia  String   @default("ui") // ui | agent
  scopeApprovedById String?
  scopeApprovedAt   DateTime?
  closedById  String?
  closedAt    DateTime?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  project     Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)
  members     ChangeRequestMember[]
  events      ChangeRequestEvent[]
  // back-relations from the five history tables
  @@unique([projectId, number])
  @@index([projectId, status])
}
model ChangeRequestMember {
  id              String   @id @default(cuid())
  changeRequestId String
  kind            String   // screen | flow | overview | shared_spec
  targetId        String
  targetCode      String
  targetName      String
  isNew           Boolean  @default(false)
  pending         Boolean  @default(false)
  baseline        Json?    // see Task 3 MemberBaseline
  openLockKey     String?  @unique
  addedById       String
  addedVia        String   @default("ui")
  addedAt         DateTime @default(now())
  changeRequest   ChangeRequest @relation(fields: [changeRequestId], references: [id], onDelete: Cascade)
  @@unique([changeRequestId, kind, targetId])
  @@index([kind, targetId])
}
model ChangeRequestEvent {
  id              String   @id @default(cuid())
  changeRequestId String
  action          String   // created | members_added | scope_approved | expansion_approved | member_removed | submitted | approved | rejected | cancelled
  note            String?
  data            Json?    // e.g. { memberIds: [...] } or per-member reject notes
  actorId         String
  via             String   @default("ui")
  createdAt       DateTime @default(now())
  changeRequest   ChangeRequest @relation(fields: [changeRequestId], references: [id], onDelete: Cascade)
  @@index([changeRequestId, createdAt])
}
```
Plus `Project.nextChangeRequestNumber Int @default(1)` and `changeRequestId String?` + relation (`onDelete: SetNull`) + `@@index([changeRequestId])` on `SpecRevision`, `AcRevision`, `DesignRevision`, `ReviewEvent`, `NarrativeReviewEvent`.

- [ ] **Step 1: Write the failing test** — `schema.test.ts`:
  - `it('rejects a second open member row with the same openLockKey')`: create project, two CRs, insert member `{kind:'screen', targetId:'s1', openLockKey:'screen:s1'}` in each → second `prisma.changeRequestMember.create` rejects with Prisma code `P2002`.
  - `it('allows the same target in a closed CR and an open one')`: first member with `openLockKey: null`, second with `'screen:s1'` → both succeed.
- [ ] **Step 2: Run** `pnpm --filter web test:unit tests/unit/change-request/schema.test.ts` → FAIL (`changeRequest` undefined on client).
- [ ] **Step 3: Edit schema, then** `cd apps/web && pnpm exec prisma migrate dev --create-only --name change_requests`; rename the folder to `20261120100000_change_requests`; check the SQL only contains the new tables/columns/indexes; `pnpm exec prisma generate`.
- [ ] **Step 4: Run** the test → PASS. Also run `tests/unit/spec-write/review-core.test.ts` → PASS (no behaviour change yet).
- [ ] **Step 5: Commit** `feat(cr): ChangeRequest schema and migration`.

---

### Task 2: Pure rules in `packages/shared`

**Files:**
- Create: `packages/shared/change-request.ts`; export from `packages/shared/index.ts`
- Test: `packages/shared/__tests__/change-request.test.ts`

**Interfaces — Produces:**
```ts
export const CHANGE_REQUEST_STATUSES = ['proposed','open','in_review','approved','cancelled'] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];
export const OPEN_CHANGE_REQUEST_STATUSES: readonly ChangeRequestStatus[]; // proposed, open, in_review
export type ChangeRequestMemberKind = 'screen' | 'flow' | 'overview' | 'shared_spec';
export type ChangeRequestAction = 'create'|'add_members'|'remove_member'|'edit_text'|'approve_scope'|'approve_expansion'|'submit'|'approve'|'reject'|'cancel';
export function changeRequestCode(number: number): string;            // 12 -> 'CR-12'
export function parseChangeRequestCode(code: string): number | null;    // 'cr-12' -> 12, 'CR-x' -> null
export function memberLockKey(kind: ChangeRequestMemberKind, targetId: string): string;
export function resolveChangeRequestAction(action: ChangeRequestAction, roles: Iterable<string>,
  status: ChangeRequestStatus): { allowed: true; to?: ChangeRequestStatus } | { allowed: false; reason: 'role' | 'status' };
```
Role table = Global Constraints. Status table: `add_members` from proposed|open; `remove_member` from proposed|open; `edit_text` from any open status; `approve_scope` proposed→open; `approve_expansion` from open; `submit` open→in_review; `approve` in_review→approved; `reject` in_review→open; `cancel` proposed|open→cancelled. `create` ignores status.

- [ ] **Step 1: Failing tests:** code round-trip (`changeRequestCode(12) === 'CR-12'`, `parseChangeRequestCode('cr-12') === 12`, `parseChangeRequestCode('CR-0') === null`); `resolveChangeRequestAction('approve', ['editor'], 'in_review')` → `{allowed:false, reason:'role'}`; `('approve', ['reviewer'], 'open')` → `reason:'status'`; `('approve', ['reviewer'], 'in_review')` → `{allowed:true, to:'approved'}`; `('cancel', ['maintainer'], 'in_review')` → `reason:'status'`. Admins need no special case: `getProjectAccess` already gives them every project role (same as `resolveReviewTransition`).
- [ ] **Step 2:** `pnpm --filter @canonspec/shared test change-request` → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** tests PASS; `pnpm --filter @canonspec/shared typecheck` clean.
- [ ] **Step 5: Commit** `feat(cr): shared change request rules`.

---

### Task 3: Errors and baselines

**Files:**
- Create: `apps/web/src/lib/change-request/errors.ts`, `apps/web/src/lib/change-request/baseline.ts`
- Test: `apps/web/tests/unit/change-request/baseline.test.ts`

**Interfaces — Produces:**
```ts
// errors.ts (all extend BusinessError)
export class ChangeRequestConflictError   { constructor(conflicts: { targetName: string; code: string }[]) } // "… already in CR-3: Order Detail"
export class MemberOfChangeRequestError   { constructor(code: string) }  // "This is part of CR-12 -- change its status from the change request."
export class NeedsChangeRequestError      { constructor() }              // "This was approved before -- reopen it (or add it to a change request) to change it."
export class ChangeRequestHasChangesError { constructor(targetNames: string[]) } // "Cannot cancel: changed since the change request started: …"
export class ChangeRequestNotFoundError   { constructor() }

// baseline.ts
export type MemberBaseline =
  | { kind: 'screen'; contentKey: string; snapshotId: string }
  | { kind: 'flow' | 'overview' | 'shared_spec'; contentKey: string; content: unknown };
export async function contentKeyFor(tx: PrismaTx, kind: ChangeRequestMemberKind, targetId: string): Promise<string>;
export async function captureBaseline(tx: PrismaTx, kind: ChangeRequestMemberKind, targetId: string): Promise<MemberBaseline>;
export async function changedSinceBaseline(tx: PrismaTx, member: { kind: string; targetId: string; baseline: unknown }): Promise<boolean>;
```
- Screen content key: sha256 of stable JSON of `snapshotContentOf(input)` with `screen.status` removed (`buildAgentSpecInput` from `agent-spec/build-input.ts`). Screen baseline also records a pinned snapshot (`recordScreenSnapshot(tx, input, { pinned: true })`) and stores its id (look it up by `(screenId, input.contentFingerprint)`).
- Flow content: `{ name, purpose, steps: [{ order, screenId, designId, title, note, actorIds(sorted) }] }` ordered by `(order, id)`. Overview: `{ body, actors: [{ name, order }] }`. Shared spec: `{ name, logic }`. Key = sha256 of stable JSON (reuse the canonical/stable stringify used by `canonicalizeAgentSpecInput` if exported; otherwise a sorted-keys `JSON.stringify` in `baseline.ts`).

- [ ] **Step 1: Failing tests:** `contentKeyFor` screen is equal before and after flipping `Screen.status` approved→draft; differs after editing an item's logic; flow key differs after reordering steps; `changedSinceBaseline` false right after `captureBaseline`, true after a shared spec `logic` update; screen baseline's `snapshotId` row has `pinned = true`.
- [ ] **Step 2:** run `tests/unit/change-request/baseline.test.ts` → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(cr): member baselines and errors`.

---

### Task 4: Membership — resolve, claim, release

**Files:**
- Create: `apps/web/src/lib/change-request/members.ts`
- Test: `apps/web/tests/unit/change-request/members.test.ts`

**Interfaces — Consumes:** Task 2 `memberLockKey`, Task 3 `captureBaseline`, errors. **Produces:**
```ts
export type MemberTarget = { kind: ChangeRequestMemberKind; targetId: string };
export async function resolveOpenChangeRequestId(tx: PrismaTx, target: MemberTarget): Promise<string | null>;
export async function resolveOpenChangeRequestIds(tx: PrismaTx, kind: ChangeRequestMemberKind, targetIds: string[]): Promise<Map<string, string | null>>;
export async function openMembershipFor(tx: PrismaTx, target: MemberTarget): Promise<{ changeRequestId: string; code: string; status: ChangeRequestStatus; memberCount: number } | null>;
/** Inserts member rows (with baseline + openLockKey). A shared_spec target also claims every
 *  consumer screen whose status is 'approved'. Returns every row inserted (incl. expansions). */
export async function claimMembers(tx: PrismaTx, changeRequestId: string, targets: (MemberTarget & { isNew?: boolean })[],
  opts: { actorId: string; via: 'ui' | 'agent'; pending: boolean }): Promise<{ id: string; kind: string; targetId: string }[]>;
export async function releaseMembers(tx: PrismaTx, changeRequestId: string): Promise<void>; // openLockKey = null for all rows
export async function everApproved(tx: PrismaTx, target: MemberTarget): Promise<boolean>;  // screen/flow/overview; shared_spec -> false
```
`claimMembers`: dedupe targets; skip targets already a member of **this** CR; load `targetCode`/`targetName` (screen `screenId`/`name`, flow `code`/primary-language name, overview `'OVERVIEW'`/project name, shared spec `code`/`name`); catch `P2002` on `openLockKey` → look up holders and throw `ChangeRequestConflictError` listing every conflicting target (check all targets first with one query so the error names all of them, then insert; keep the P2002 catch for the race).

- [ ] **Step 1: Failing tests:**
  - `claimMembers expands a shared spec to its approved consumer screens only` (one approved, one draft consumer → 2 rows: shared_spec + approved screen).
  - `claimMembers refuses targets held by another open CR and names them` → `ChangeRequestConflictError` message contains `CR-1` and the screen name.
  - `claimMembers concurrent claims` — two `prisma.$transaction` calls claiming the same screen via `Promise.allSettled` → exactly one fulfilled.
  - `releaseMembers frees the lock so another CR can claim`.
  - `resolveOpenChangeRequestIds` returns null for unclaimed ids.
  - `everApproved` true only when an `approve` event exists.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(cr): membership claim and release`.

---

### Task 5: Stamp `changeRequestId` on history rows

**Files (modify each `create`/`createMany` of a history row):**
- `src/lib/spec-write/spec-items-core.ts` (≈188, 523, 779), `spec-detail-core.ts` (≈268), `shared-spec-core.ts` (≈224, 490, 825), `src/lib/excel/import.ts` (≈246) — `SpecRevision`
- `src/lib/ac/ac-write-core.ts` (≈121) — `AcRevision`
- `src/lib/design-history/record.ts` (≈138, 197) — `DesignRevision`
- Test: `apps/web/tests/unit/change-request/stamping.test.ts`; static guard `apps/web/tests/unit/change-request/stamping-coverage.test.ts`

**Interfaces — Consumes:** `resolveOpenChangeRequestId` / `resolveOpenChangeRequestIds` (Task 4). Each site resolves by the **screen** the row belongs to (`{ kind: 'screen', targetId: screenId }`), inside the existing transaction, after the existing screen lock. `createMany` sites build a per-screen map once.

- [ ] **Step 1: Failing tests** (`stamping.test.ts`; set up a CR row + member row directly with prisma for the screen):
  - item create, item logic edit (`saveSpecDetailCore`), item delete-adjacent revision, shared-spec fan-out, Excel import, AC edit, design revision → each new row has `changeRequestId === cr.id`.
  - same writes on a screen with no open membership → `null`.
  - **AC on an approved screen outside any CR while another CR is open in the same project → `null`** (Review Focus 5).
  - Static guard: scan `src/**/*.ts` (strip comments like `access/coverage.test.ts`) for `specRevision.create`, `specRevision.createMany`, `acRevision.create`, `designRevision.create`; every hit's file must also contain `changeRequestId`. Fails listing offenders.
- [ ] **Step 2:** run both → FAIL. **Step 3:** implement. **Step 4:** PASS; re-run `tests/unit/spec-write`, `tests/unit/ac`, `tests/unit/design-revisions`, `tests/unit/excel-import-shared-spec.test.ts` → no new failures.
- [ ] **Step 5: Commit** `feat(cr): stamp change request id on spec, AC and design history`.

---

### Task 6: Review state machine — in-tx runner, hook, one-member CRs

**Files:**
- Modify: `src/lib/spec-write/review-subject-core.ts`, `review-core.ts`, `narrative-review-core.ts`
- Create: `src/lib/change-request/subject-hook.ts`
- Test: `apps/web/tests/unit/change-request/single-subject.test.ts`

**Interfaces — Produces:**
```ts
// review-subject-core.ts
export interface ReviewSubject {
  ...existing,
  memberTarget?: MemberTarget;   // set for screen / flow / overview subjects
  recordEvent(tx, actorId, action, note, changeRequestId: string | null): Promise<ReviewEventDTO>; // new 5th param
}
export type ChangeRequestContext = { changeRequestId: string }; // set only by the CR core (Task 7)
/** Body of transitionReviewSubject, inside a caller's transaction. Throws on refusal (StaleTransitionError,
 *  SubmitGateError, BusinessError); the caller's transaction rolls back. */
export async function runReviewTransitionInTx(tx: PrismaTx, actor: SessionUser, roles: string[], subject: ReviewSubject,
  action: ReviewAction, note: string | null, options: { acknowledgeIncomplete?: boolean; via?: 'ui' | 'agent'; changeRequest?: ChangeRequestContext }): Promise<{ status: string; event: ReviewEventDTO }>;
export { StaleTransitionError, SubmitGateError }; // now exported

// review-core.ts / narrative-review-core.ts — factories extracted from the existing cores
// ScreenSubjectOptions = the existing options type of transitionScreenStatusCore (expectedFingerprint, via, requireAgentReopenAllowed);
// RevisionImage / RecordedRevision come from design-history/record.ts.
export function screenReviewSubject(screenId: string, projectId: string, options: ScreenSubjectOptions,
  baselines: Map<string, RevisionImage>): { subject: ReviewSubject; backfilled(): RecordedRevision[] };
export function flowReviewSubject(flowId: string, projectId: string): ReviewSubject;
export function overviewReviewSubject(overviewId: string, projectId: string): ReviewSubject;

// subject-hook.ts — called by runReviewTransitionInTx BEFORE setStatus when subject.memberTarget is set
export async function beforeSubjectTransition(tx: PrismaTx, actor: SessionUser, target: MemberTarget, action: ReviewAction,
  note: string | null, via: 'ui' | 'agent', ctx?: ChangeRequestContext): Promise<string | null>; // CR id to stamp
```
`beforeSubjectTransition` rules (ctx set → return `ctx.changeRequestId`, nothing else):
- `reopen`: if `openMembershipFor` → throw `MemberOfChangeRequestError`. Else create CR (`kind:'reopen'`, `status:'open'`, `title` = target name, `reason` = note ?? `''`, number from `Project.nextChangeRequestNumber` via `UPDATE … RETURNING`, `scopeApprovedById/At` = actor/now), `claimMembers` the target (baseline captured while still approved), log `ChangeRequestEvent` `created` + `scope_approved`; return its id.
- `submit` / `approve` / `reject` with membership: CR `memberCount > 1` → throw `MemberOfChangeRequestError(code)`; CR status `proposed` → same error. One member → mirror: submit `open→in_review` (`submitted` event), reject `in_review→open` (`rejected`), approve `in_review→approved` + `closedById/At` + `releaseMembers` (`approved`); return CR id.
- `submit` without membership on an `everApproved` target → throw `NeedsChangeRequestError`. Otherwise return `null`.

- [ ] **Step 1: Failing tests** (`single-subject.test.ts`, via the public cores `transitionScreenStatusCore`, `transitionFlowStatusCore`, `transitionOverviewStatusCore`, `approveScreenByAgentCore`):
  - reopen of an approved screen creates `CR-1` (`kind:'reopen'`, `status:'open'`, reason = note), one member with pinned-snapshot baseline, and the `reopen` `ReviewEvent.changeRequestId` = CR id; a second project's first reopen is also `CR-1`.
  - reopen → submit → approve mirrors CR `in_review` then `approved`, `openLockKey` null, all three events stamped; numbers keep increasing (`CR-2` next).
  - reopen → submit → reject → CR back to `open`.
  - same three for a flow and for the overview (`NarrativeReviewEvent.changeRequestId`).
  - `approveScreenByAgentCore` on a reopened screen approves the CR too (agent approve path).
  - screen in a 2-member CR: `submit` via `transitionScreenStatusCore` → error message contains `CR-` and status unchanged.
  - ever-approved screen forced to `draft` with no membership (raw update, simulates pre-feature data) → submit refused with `NeedsChangeRequestError` message (Review Focus 2).
  - never-approved draft screen: submit/approve unchanged, no CR created.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement (transitionReviewSubject becomes: access lookup → `prisma.$transaction(tx => runReviewTransitionInTx(...))`). **Step 4:** PASS, plus `tests/unit/spec-write/review-core.test.ts`, `review-subject-core.test.ts`, `agent-approve-core.test.ts`, `tests/unit/flows` → no new failures.
- [ ] **Step 5: Commit** `feat(cr): reopen opens a one-member change request; mirrored transitions`.

---

### Task 7: Change Request lifecycle core

**Files:**
- Create: `src/lib/change-request/core.ts`
- Test: `apps/web/tests/unit/change-request/core.test.ts`

**Interfaces — Consumes:** Tasks 2–6. **Produces** (all return `ActionResult<…>`, check roles with `getProjectAccess` + `resolveChangeRequestAction`, write a `ChangeRequestEvent`, take `via: 'ui' | 'agent'` in `opts`):
```ts
export type ChangeRequestDTO = { id: string; code: string; projectId: string; title: string; reason: string; status: ChangeRequestStatus; kind: string;
  members: { id: string; kind: ChangeRequestMemberKind; targetId: string; targetCode: string; targetName: string; isNew: boolean; pending: boolean; status: string | null; changed: boolean }[] };
export async function createChangeRequestCore(actor, input: { projectId: string; title: string; reason: string; members: MemberTarget[] }, opts): Promise<ActionResult<ChangeRequestDTO>>; // status 'proposed'
export async function addChangeRequestMembersCore(actor, crId: string, members: (MemberTarget & { isNew?: boolean })[], opts): Promise<ActionResult<ChangeRequestDTO>>; // pending = status==='open'
export async function approveChangeRequestScopeCore(actor, crId: string, note: string | undefined, opts): Promise<ActionResult<ChangeRequestDTO>>;
export async function approveChangeRequestExpansionCore(actor, crId: string, memberIds: string[], opts): Promise<ActionResult<ChangeRequestDTO>>;
export async function removeChangeRequestMemberCore(actor, crId: string, memberId: string, opts): Promise<ActionResult<ChangeRequestDTO>>;
export async function updateChangeRequestTextCore(actor, crId: string, patch: { title?: string; reason?: string }, opts): Promise<ActionResult<ChangeRequestDTO>>;
export async function submitChangeRequestCore(actor, crId: string, opts & { acknowledgeIncomplete?: boolean }): Promise<ActionResult<ChangeRequestDTO>>;
export async function approveChangeRequestCore(actor, crId: string, opts): Promise<ActionResult<ChangeRequestDTO>>;
export async function rejectChangeRequestCore(actor, crId: string, input: { note: string; memberNotes?: Record<string, string> }, opts): Promise<ActionResult<ChangeRequestDTO>>;
export async function cancelChangeRequestCore(actor, crId: string, note: string | undefined, opts): Promise<ActionResult<ChangeRequestDTO>>;
export async function getChangeRequestCore(crId: string): Promise<ActionResult<ChangeRequestDTO>>;
export async function listChangeRequestsCore(projectId: string, status?: ChangeRequestStatus): Promise<ActionResult<ChangeRequestDTO[]>>;
```
Behaviour (spec §7.2–7.6):
- Authorization is the CR action's (`resolveChangeRequestAction`). Member transitions the core runs on its own behalf pass every project role (`['editor','reviewer','maintainer']`) to `runReviewTransitionInTx`, so a maintainer cancelling can re-approve members. System re-approvals (cancel, remove member) pass `acknowledgeIncomplete: true`: unchanged content was approved before.
- Multi-member transitions run in **one** `prisma.$transaction`, members sorted by `(kind, targetId)`, each through `runReviewTransitionInTx(..., { changeRequest: { changeRequestId } })` with the factories from Task 6. Before the transaction, `stageApprovalBaselines(screenId)` for every screen member (approve and scope-approve/expansion, which reopen); after it, `settleRevisionImages(all staged, success ? backfilled : [])`. Timeout `min(120_000, 20_000 * max(1, screenMemberCount))`.
- Scope approve / expansion approve: `reopen` each member whose status is `approved`; a member in `review` → refuse naming it; `draft` untouched; expansion flips `pending=false`.
- Submit: first evaluate every non-pending member's readiness inside the tx; collect all `blocked` / unacknowledged `needs-ack` and throw one error naming each member (`SUBMIT_BLOCKED_ERROR` / `SUBMIT_NEEDS_ACK_ERROR` text + names); pending members block submit ("approve or remove pending members first"). Then `submit` every `draft` member.
- Approve: `approve` every member (all must be `review`), CR `approved`, `closedById/At`, `releaseMembers`.
- Reject: note required; every member `review → draft` with its own note `memberNotes[memberId] ?? note`; event `data.memberNotes`.
- Remove member: refuse if `changedSinceBaseline`; if the member's status is `draft` and it is `everApproved`, re-approve it in the same tx (`submit`+`approve` with ctx) then delete the row; otherwise delete the row.
- Cancel: from `proposed` → release. From `open` → if any non-`isNew` member `changedSinceBaseline` → `ChangeRequestHasChangesError(names)`; else re-approve every reopened (`draft` + `everApproved`) member with ctx, release. Status `cancelled`.

- [ ] **Step 1: Failing tests** (`core.test.ts`):
  - create with a shared spec → members include its approved consumers; status `proposed`; roles: viewer-only user refused.
  - approve scope reopens 3 approved screens + 1 approved flow in one go; each `reopen` event stamped; editor (no maintainer) refused.
  - submit with one incomplete screen → error names that screen, nothing moved.
  - full path create → scope → edit an item → submit → approve: all members `approved`, pinned snapshots recorded, locks released, events `created, scope_approved, submitted, approved` in order.
  - **`approve rolls back all members`**: make the second screen's approve throw (stub `stageApprovalBaselines`/`pinApprovalInTx` for that screen via `vi.spyOn`) → every member still `review`, CR still `in_review`, staged files removed (Review Focus 3).
  - reject with memberNotes → members back to `draft`, per-member notes on their `ReviewEvent`.
  - add members while `open` → `pending: true`; submit refused until `approveChangeRequestExpansionCore`, which reopens them.
  - remove an unchanged reopened member → it is `approved` again and lock freed; remove a changed member → refused.
  - cancel with an edited member → `ChangeRequestHasChangesError` naming it; revert the edit → cancel succeeds and the reopened members are `approved` again; `isNew` draft members don't block.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(cr): change request lifecycle core`.

---

### Task 8: Shared spec edits follow the consumers' CR

**Files:**
- Modify: `src/lib/spec-write/shared-spec-core.ts` (`updateSharedSpecCore`, after the consumer-screen lock loop, before the fan-out)
- Test: `apps/web/tests/unit/change-request/shared-spec.test.ts`

**Interfaces — Consumes:** `resolveOpenChangeRequestIds`, `openMembershipFor`, `claimMembers` (Task 4), `ChangeRequestConflictError`.

Rule (logic patches only; name-only patches untouched): collect the open CR ids of the consumer screens. More than one distinct id → throw `ChangeRequestConflictError` listing the codes. Exactly one: shared spec already its member → continue; member of a different open CR → conflict error; not a member → `claimMembers(tx, crId, [{ kind:'shared_spec', targetId }], { pending: false, … })` then continue. Zero → unchanged behaviour. Also append to `SharedSpecLockedError`'s message: ` -- or put them in one change request.` (the MCP wording changes in plan 2).

- [ ] **Step 1: Failing tests:** consumers in one open CR → edit succeeds, shared spec becomes an active member, fan-out `SpecRevision`s carry the CR id; consumers split across CR-1 and CR-2 → refused, message contains both codes, zero new `SpecRevision` rows (Review Focus 4); shared spec held by CR-3 while consumers are in CR-1 → refused; name-only patch in any of these states → succeeds.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; `tests/unit/spec-write/shared-spec-core.test.ts`, `tests/unit/shared-spec-invariant.test.ts` → no new failures.
- [ ] **Step 5: Commit** `feat(cr): shared spec edits join the consumers' change request`.

---

### Task 9: Backfill — wrap already-reopened subjects

**Files:**
- Create: `apps/web/prisma/migrations/20261120100100_change_request_backfill/migration.sql`
- Test: `apps/web/tests/unit/change-request/backfill.test.ts` (pattern: `tests/unit/access/migration-backfill.test.ts` — read the SQL from the migration file and execute it)

SQL (one statement per subject kind, each idempotent: skip targets that already have an open `openLockKey`):
- Targets: screens with `status IN ('draft','review')` and an `approve` `ReviewEvent`; flows / overviews likewise via `NarrativeReviewEvent`.
- Per target: `ChangeRequest` with `kind 'reopen'`, `status` = `'in_review'` if the target is `review` else `'open'`, `title` = target name (flow/overview: primary-language text of `name` / project name), `reason` = `''` and `ChangeRequestEvent.data = { backfill: true }` (plan 3 renders the localized "Reopened before change requests existed"; nothing language-specific is stored), `createdById` = actor of the latest `reopen` event (fallback: latest `approve` event's actor), `number` = `nextChangeRequestNumber + ROW_NUMBER() OVER (PARTITION BY projectId ORDER BY target id) - 1`; then bump `Project.nextChangeRequestNumber`.
- Member row with `openLockKey`, `baseline = NULL` (no pre-reopen content survives; plan 3 shows "no baseline" for these), `targetCode`/`targetName` copied.
- One `ChangeRequestEvent` `created` per CR.
- Use `gen_random_uuid()::text` for ids (cuid not available in SQL; ids are opaque strings).

- [ ] **Step 1: Failing tests:** seed project with screen A approved→reopened (draft), screen B approved→reopened→submitted (review), screen C never approved (draft), flow F approved→reopened; run the SQL → CRs `CR-1..CR-3` for A, B, F (statuses `open`, `in_review`, `open`), none for C; `nextChangeRequestNumber` = 4; run the SQL again → no new rows; afterwards `transitionScreenStatusCore` submit on A succeeds and mirrors its CR (ties to Review Focus 2).
- [ ] **Step 2:** FAIL. **Step 3:** write the SQL; `pnpm exec prisma migrate deploy` on the unit DB via the test run. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(cr): backfill change requests for subjects reopened before this feature`.

---

### Task 10: Full unit run and branch check

- [ ] **Step 1:** `pnpm --filter web test:unit` → only the pre-existing failures listed in Global Constraints.
- [ ] **Step 2:** `pnpm --filter @canonspec/shared test` and `pnpm --filter web exec tsc --noEmit` → clean.
- [ ] **Step 3:** `pnpm --filter web test:mcp` (alone) → no new failures (MCP surface untouched; reopen/approve tools still pass because one-member CRs are transparent).
- [ ] **Step 4: Commit** any fixes `chore(cr): plan 1 green`.
