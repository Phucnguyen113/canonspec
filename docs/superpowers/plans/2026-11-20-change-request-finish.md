# Change Request — Plans 3+4: review over MCP, view-only web, sync, export, docs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish Change Requests (CRs). A reviewer's agent can approve or reject a CR on a team server. People can look at CRs on the web: a list, a CR page with diffs, AC to review and a timeline, and banners on held screens, flows, the overview and shared specs. `canonspec sync` and the HTML export show CRs. The docs describe all of it.

**Architecture:** The plan-1 cores (`apps/web/src/lib/change-request/core.ts`) already implement every transition.
- MCP gets the missing review tools: a team-server `approve_change_request`, `reject_change_request` and `update_change_request`.
- The web adds two read-only pages fed by `changeRequestDetail` / `listChangeRequestsCore`, plus a shared banner component.
- Sync and export read the same helpers. Sync writes CR files inside the existing spec folder, so the CLI does not change.

**Tech Stack:**
- Next.js 16 App Router (server components, next-intl `en`/`vi`/`ja`).
- Prisma 7 / Postgres.
- `@modelcontextprotocol/server` tools with zod.
- vitest unit tests (`apps/web/tests/unit`, real DB) and Playwright MCP tests (`apps/web/tests/mcp`).
- `packages/shared` (`render-repo-spec.ts`, vitest).

**Spec:** `docs/superpowers/specs/2026-11-20-change-request-design.md`: §7.7, §7.8, §7.10, and **§9 (the amendment; it overrides §7.7–7.8 where they differ)**. Earlier plans, both merged: `2026-11-20-change-request-core.md` and `2026-11-20-change-request-mcp.md`. The kit skill (§7.9) is out of scope; it waits for the plugin split.

## Global Constraints

- CR code is `CR-<number>` (`changeRequestCode` from `@canonspec/shared`). Statuses: `proposed | open | in_review | approved | cancelled`. A CR is open while it is `proposed | open | in_review` (`OPEN_CHANGE_REQUEST_STATUSES`).
- **The web is view-only for CRs.** No CR page renders a button that changes a CR. The CR page says, in each locale: "Changes to a change request are made by your agent: ask it to approve, reject, submit or cancel CR-n." The existing review buttons on the screen, flow and overview pages stay.
- CR title and reason are user/agent text. Render them as text everywhere:
  - React: no `dangerouslySetInnerHTML`.
  - Export: `escapeText`.
  - Sync: one-line escaping for the title; the reason goes in a fenced-safe block (see Task 7).
- The CR page URL is `/<locale>/projects/<projectId>/change-requests/<number>`, with the bare number. MCP `reviewUrl` already emits it (`apps/web/src/lib/mcp/change-request-tools.ts:150`).
- Every new `page.tsx` under `projects/[projectId]` calls `requireProjectPage(projectId)` before any DB read, and calls `recordPageView('<name>', { projectId })`. Its name is added to `PAGE_ROUTES` in `apps/web/src/lib/usage/registry.ts`. Enforced by `tests/unit/access/coverage.test.ts` and `tests/unit/usage/registry-drift.test.ts`.
- New MCP tool names go into `MCP_TOOL_NAMES` (same registry). New server actions go into `ACTION_NAMES`, wrapped in `withUsage`.
- i18n: every new key goes into `messages/en.json`, `vi.json` and `ja.json` (parity is a convention; keep it). New namespace: `ChangeRequests`. Nav key: `Nav.changeRequests`.
- Tool gates:

  | Tool | Roles | Other |
  |---|---|---|
  | `approve_change_request` | `reviewer` | all modes |
  | `reject_change_request` | `reviewer` | |
  | `update_change_request` | `editor` | |

  Approve and reject descriptions carry `CONFIRMED_NOTE` ("Call only after the person confirmed this exact … in the conversation."). All cores are called with `{ via: 'agent' }`.
- Worktree: `/Users/nguyen.trong.phuc/orca/workspaces/Screen-spec/feat.change-request-finish` (outside the repo, so `test:mcp` can run). Setup: copy `apps/web/.env` from the main checkout, run `pnpm install` and `pnpm --filter @canonspec/viewer build`.
- Tests:
  - Unit: `pnpm --filter web test:unit <path>`. Shared: `pnpm --filter @canonspec/shared test <path>`. Typecheck: `pnpm --filter web exec tsc --noEmit`.
  - Known unit failure on master: `tests/unit/usage/registry-drift.test.ts` (1).
  - Never run `test:unit` and `test:mcp` at the same time.
  - If another session uses `canonspec_unit_test`, use a private DB through a local, uncommitted edit of `tests/unit/support/db.ts`.

## Decisions this plan adds (builder's calls, from spec §9)

- Approve no longer needs `editor` as well as `reviewer`. A local admin holds every role, so local behaviour does not change. On a team server, a reviewer who never writes can approve.
- **`AGENT_REOPEN_CR_REFUSAL`** becomes: `AGENT_REOPEN_REFUSED_MESSAGE` plus " A maintainer can turn it on in the project settings (list_projects `settingsUrl`)." Nothing points people at the CR page to act.
- **Closed CR summaries come from screen versions.**
  - "After" is the last `ScreenVersion` stamped with the CR. "Before" is the member baseline snapshot.
  - With no stamped version the summary is empty.
  - Flow, overview and shared-spec members of a closed CR show membership only, with no diff (they have no history table).
- **Sync path** is `changes/CR-<n>.md` inside each project's spec export, which is `.canonspec/spec/[<project>/]changes/`. Every CR is included, in any status, ordered by number.
- **"History" on the web** is a "Change requests" list (code, title, status, link) on the screen view page and on the flow view page. It lists every CR the object was ever a member of. A member row survives CR close; only `openLockKey` is cleared.

## Review Focus

1. CR number from another project, or a non-number like `CR-3` or `abc`, in the URL → 404, no leak (Task 4 loader test).
2. A title or reason with `<script>`, Markdown headings, `|` or backticks shows as literal text on the CR page, the sync file and the export banner (Tasks 4, 7, 8).
3. CR-1 approved, then the same screen edited inside CR-2 → CR-1's page and its sync file still list only CR-1's item changes (Task 2).
4. `canonspec sync` run twice with no change gives identical bytes. The CR file does not contain the time it was rendered (Task 7).
5. `approve_change_request` on an `open` CR (not `in_review`), or `reject_change_request` with a blank note → refused, nothing moves (Task 1).

---

## File Structure

| File | Responsibility |
|---|---|
| `apps/web/src/lib/mcp/change-request-tools.ts` | team approve, reject, update, refusal wording |
| `apps/web/src/lib/mcp/server-instructions.ts`, `apps/web/src/lib/usage/registry.ts` | agent guidance, tool names |
| `apps/web/src/lib/change-request/read.ts` | stable closed-CR screen diff; `changeRequestsForTarget` |
| `apps/web/src/lib/change-request/page-data.ts` (new) | loaders for the two web pages |
| `apps/web/src/app/[locale]/projects/[projectId]/change-requests/page.tsx`, `[number]/page.tsx` (new) | list and CR pages |
| `apps/web/src/components/change-request-banner.tsx`, `change-request-history.tsx` (new) | banner and per-object CR list |
| `apps/web/src/components/app-sidebar.tsx`, `review-gate-panel.tsx`, `flows/flow-review.tsx`, `flows/overview-review.tsx` | nav tab, CR error link, reopen note |
| `apps/web/src/lib/reopen-note.ts` (new), `lib/actions/review.ts`, `lib/actions/flows.ts`, `lib/actions/project-overview.ts` | reopen note rule |
| `packages/shared/change-request.ts` | `MEMBER_OF_CHANGE_REQUEST_PATTERN` moves here (client-safe) |
| `packages/shared/render-repo-spec.ts`, `apps/web/src/lib/spec-sync/load-repo-spec-input.ts` | CR files and "in CR" lines in sync |
| `apps/web/src/lib/export/render-html.ts`, `render-index-html.ts`, `build-html.ts`, `build-project-zip.ts` | CR banner, index mark, AC section |
| `docs/adr/0007-*.md`, `docs/agent-access.md`, `README.md` | docs |

---

### Task 1: Review tools over MCP (team approve, reject, update)

**Files:**
- Modify: `apps/web/src/lib/mcp/change-request-tools.ts`, `apps/web/src/lib/mcp/server-instructions.ts`, `apps/web/src/lib/usage/registry.ts`
- Test: `apps/web/tests/unit/mcp/change-request-tools.test.ts`, `apps/web/tests/mcp/change-request-tools.test.ts`

**Interfaces:**
- Consumes: `approveChangeRequestCore(actor, crId, opts)`, `rejectChangeRequestCore(actor, crId, { note, memberNotes? }, opts)` and `updateChangeRequestTextCore(actor, crId, { title?, reason? }, opts)` from `core.ts`.
- Produces: the tools below, each returning the existing `liteSchema`.
  - `approve_change_request({ changeRequestId })`
  - `reject_change_request({ changeRequestId, note, memberNotes?: Record<memberId, string> })`
  - `update_change_request({ changeRequestId, title?, reason? })`

- [ ] **Step 1: Write failing tests.**
  - Unit registration: replace the two `it`s in `describe('change request tool registration')` with one: `registers approve_change_request, reject_change_request and update_change_request with and without CANONSPEC_LOCAL`.
  - MCP tests (team server):
    - `approve_change_request on a team server: reviewer-only key approves an in_review CR; members approved, CR approved, events via agent`
    - `approve_change_request refuses a CR that is not in review; nothing moves`
    - `reject_change_request: blank note refused; with a note and a memberNotes entry every member goes back to draft, CR open, the member's own note on its review event`
    - `reject and approve need the reviewer role: an editor-only key is forbidden`
    - `update_change_request: editor changes title and reason; a text_edited event records from/to; blank title refused`
    - `approve scope refused while the switch is off says a maintainer can turn it on in the project settings and does not mention reviewUrl`
  - Change the existing test at line 202 so that `approve_change_request` is listed on a team server.
- [ ] **Step 2: Run them and see them fail.** Run `pnpm --filter web test:unit tests/unit/mcp/change-request-tools.test.ts`, then `pnpm --filter web test:mcp tests/mcp/change-request-tools.test.ts`.
- [ ] **Step 3: Implement.**
  - Register `approve_change_request` outside the `localModeEnabled()` branch. Drop the editor check and remove "local install only" from its title and description.
  - Add the two new tools next to it. `reject_change_request` note: `confirmedNoteSchema('why it is rejected')`. `memberNotes` values use the `PROSE_FIELD_MAX_LENGTH` cap.
  - Change `AGENT_REOPEN_CR_REFUSAL` as described in Decisions.
  - Update the header comment.
  - Add both names to `MCP_TOOL_NAMES`.
  - In `server-instructions.ts`, change the CR paragraph:
    - A reviewer approves or rejects with these tools after confirming in the conversation.
    - `reviewUrl` is for the person to look at the CR.
    - Remove any wording that sends the person to the web to act.
- [ ] **Step 4: Run the Step 2 commands and `tests/unit/access/coverage.test.ts`. All pass.**
- [ ] **Step 5: Commit** `feat(mcp): approve and reject change requests on a team server; update_change_request`.

### Task 2: Stable summaries for closed CRs; CRs per object

**Files:**
- Modify: `apps/web/src/lib/change-request/read.ts`
- Test: `apps/web/tests/unit/change-request/read.test.ts`

**Interfaces:**
- Produces:
  - `changeRequestDetail(crId)`: unchanged signature. For a closed CR (`approved | cancelled`), `members[].screenDiff` is computed from the member's baseline content to the `data` of the last `ScreenVersion` where `{ screenId, changeRequestId: crId }`. With no such version, it is `{ added: [], removed: [], changed: [] }`. Open CRs keep the baseline → current behaviour. `acToReview` keeps its current logic.
  - `changeRequestsForTarget(kind: ChangeRequestMemberKind, targetId: string): Promise<{ number: number; code: string; title: string; status: ChangeRequestStatus }[]>`: every CR with a member row for the target, newest number first.

- [ ] **Step 1: Write failing tests.**
  - `closed CR keeps its own screen diff after a later CR edits the same screen`: CR-1 adds an item, then is approved; CR-2 changes another item. `changeRequestDetail(cr1).members[0].screenDiff` equals the CR-1-only lists.
  - `closed CR with no stamped version has an empty screen diff`.
  - `changeRequestsForTarget lists every CR the screen was in, newest first, including closed ones; nothing for an untouched screen`.
- [ ] **Step 2: Run** `pnpm --filter web test:unit tests/unit/change-request/read.test.ts`. They fail.
- [ ] **Step 3: Implement.** Branch `screenDiffFor` on the CR status. Diff with `diffAgentSpecInputs(before, versionData, primaryLanguage)` and the same code labelling. Check that `ScreenVersion.data` is snapshot content shaped like `AgentSpecContent` by reading `screen-versions/record.ts` (`currentContent`).
- [ ] **Step 4: Run Step 2 again. Pass.**
- [ ] **Step 5: Commit** `feat(cr): closed change requests keep their own diff; list CRs per object`.

### Task 3: Change request list page and nav tab

**Files:**
- Create:
  - `apps/web/src/lib/change-request/page-data.ts`
  - `apps/web/src/app/[locale]/projects/[projectId]/change-requests/page.tsx`
  - `apps/web/src/components/change-request-status-tag.tsx`
- Modify: `apps/web/src/components/app-sidebar.tsx` (one `NavItem` after shared specs), `apps/web/src/lib/usage/registry.ts` (`PAGE_ROUTES`: `change-requests`), and `messages/{en,vi,ja}.json`
- Test: `apps/web/tests/unit/change-request/page-data.test.ts`

**Interfaces:**
- Produces:
  - `loadChangeRequestList(projectId: string, status?: ChangeRequestStatus): Promise<ChangeRequestListRow[]>`, where `ChangeRequestListRow = { number; code; title; status; kind; memberCount; createdByName: string | null; createdAt: string }`, ordered newest first.
  - `ChangeRequestStatusTag({ status })`, a server-safe component that maps each of the 5 statuses to a `.tag-*` class and a `ChangeRequests.status.<status>` label (proposed: neutral, open: accent, in_review: warning, approved: positive, cancelled: danger).

- [ ] **Step 1: Write a failing test.** `loadChangeRequestList: newest first, status filter, member count and creator name, other project's CRs absent`.
- [ ] **Step 2: Run** `pnpm --filter web test:unit tests/unit/change-request/page-data.test.ts`. It fails.
- [ ] **Step 3: Implement the loader** with `listChangeRequestsCore` plus one `user.findMany` for the creator names.
  - The page follows the `shared-specs/page.tsx` pattern: `requireProjectPage`, `recordPageView('change-requests')` and `ProjectBreadcrumbs`.
  - It has a status filter as `?status=` links (All plus the 5 statuses) and a table: code linked to `./change-requests/<number>`, title, status tag, members, created by, date (`format-date.ts`).
  - Empty state (`.empty-state`): "No change requests yet. Your agent creates one when a request changes approved screens."
- [ ] **Step 4: Run** the Step 2 test, `tests/unit/access/coverage.test.ts`, `tests/unit/usage/registry-drift.test.ts` (only the known failure may remain) and `tsc`. Pass.
- [ ] **Step 5: Commit** `feat(web): change request list page and nav tab`.

### Task 4: Change request page (view-only)

**Files:**
- Create: `apps/web/src/app/[locale]/projects/[projectId]/change-requests/[number]/page.tsx`
- Modify: `apps/web/src/lib/change-request/page-data.ts`, `registry.ts` (`PAGE_ROUTES`: `change-request`), `messages/*`
- Test: `apps/web/tests/unit/change-request/page-data.test.ts`

**Interfaces:**
- Consumes: `changeRequestDetail` (Task 2).
- Produces: `loadChangeRequestPage(projectId: string, numberParam: string): Promise<(ChangeRequestDetail & { memberHrefs: Record<memberId, string | null>; displayReason: string; isBackfill: boolean }) | null>`.
  - Returns `null` unless `numberParam` matches `/^[1-9]\d*$/` and the CR belongs to `projectId`.
  - `memberHrefs` for each member kind:

    | Kind | Link |
    |---|---|
    | screen | `/<locale-less>/projects/<p>/screens/<id>/view` |
    | flow | `…/flows/<id>` |
    | overview | `…/flows` |
    | shared_spec | `…/shared-specs` |

    The link is `null` when the target no longer exists. The page adds the locale prefix.
  - `displayReason` is the reason, or `Reopened <code>` when the reason is empty.
  - `isBackfill` is true when the `created` event has `data.backfill === true`.

- [ ] **Step 1: Write failing tests.**
  - `loadChangeRequestPage: null for another project's number, for "CR-3", "0", "abc"`
  - `loadChangeRequestPage: empty reason reads "Reopened CR-n"; backfilled CR flagged; deleted member has no href`
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement the page.** Call `notFound()` on `null`. Sections, top to bottom:
  1. Header: code, title, status tag, kind, created by/via/date.
  2. Reason, as text with preserved line breaks (`whitespace-pre-wrap`).
  3. The view-only notice from Global Constraints.
  4. When `isBackfill`, a note that this CR wraps a reopen made before change requests existed, so it can only be finished, not cancelled.
  5. Members table: kind, code + name linked, review status (`StatusBadge` when not null), and markers for changed, new and waiting for scope approval (`pending`). Under a screen member, its `screenDiff` as three lists (added / changed / removed item codes). Under a non-screen member of an open CR: "changed since it joined: yes/no" (`changed`).
  6. "Acceptance criteria to review": `screenCode` / `acCode`, the target item codes, and a tag for "revised in this CR" or "target removed".
  7. Timeline of `events`: action label, actor, "(via agent)" when `via === 'agent'`, date, and the note.
- [ ] **Step 4: Run** the tests, the coverage and drift tests, and `tsc`. Pass. Open the page by hand in `pnpm --filter web dev` for a seeded CR, and check that a title like `<b>x</b>` shows literally.
- [ ] **Step 5: Commit** `feat(web): view-only change request page`.

### Task 5: Banners, per-object CR history, CR errors on review buttons

**Files:**
- Create: `apps/web/src/components/change-request-banner.tsx`, `apps/web/src/components/change-request-history.tsx`
- Modify:
  - `packages/shared/change-request.ts`: move `MEMBER_OF_CHANGE_REQUEST_PATTERN` here, export it, and re-export it from `apps/web/src/lib/change-request/errors.ts` so existing imports keep working.
  - Pages: `screens/[screenId]/view/page.tsx`, `screens/[screenId]/curate/page.tsx`, `flows/[flowId]/page.tsx`, `flows/[flowId]/edit/page.tsx`, `flows/page.tsx` (overview), `shared-specs/page.tsx` + `components/shared-spec-list.tsx`.
  - Components: `components/review-gate-panel.tsx`, `components/flows/flow-review.tsx`, `components/flows/overview-review.tsx`.
  - `messages/*`.
- Test: `packages/shared/__tests__/change-request.test.ts` (or the existing shared test file for `change-request.ts`), `apps/web/tests/unit/change-request/read.test.ts`

**Interfaces:**
- Consumes: `changeRequestAnnotation(prisma, { kind, targetId })`, `changeRequestAnnotations`, and `changeRequestsForTarget` (Task 2).
- Produces:
  - `ChangeRequestBanner({ annotation: ChangeRequestAnnotation; href: string })`, a server component with `role="status"` and `bg-warning-soft`.
    - Text: "In CR-n "title" (status): being changed, not approved yet." With `planned`: "…: a change is planned; the content is still the approved one."
    - Links to the CR page.
  - `ChangeRequestHistory({ rows, projectId, locale })` renders nothing when `rows` is empty.
  - `ReviewGatePanel` gains the optional prop `changeRequestHref?: string`. When an error matches `MEMBER_OF_CHANGE_REQUEST_PATTERN`, it shows `ReviewGate.memberOfChangeRequest` ("This is part of {code}. Ask your agent to move the change request forward.") with a link to `changeRequestHref`, in place of the raw text.

- [ ] **Step 1: Write a failing test.** In shared, `MEMBER_OF_CHANGE_REQUEST_PATTERN matches the MemberOfChangeRequestError text and captures the code`. Make the pattern capture `(CR-\d+)`, and keep it matching the error text built in `errors.ts`.
- [ ] **Step 2: Run** `pnpm --filter @canonspec/shared test change-request`. It fails.
- [ ] **Step 3: Implement.**
  - Each page loads the annotation next to its existing data and renders the banner under the title.
  - The screen view page and the flow view page render `ChangeRequestHistory` at the bottom.
  - The shared spec list shows a `tag-warning` "CR-n" chip per held spec, using `changeRequestAnnotations(prisma, 'shared_spec', ids)`.
  - The review panels receive `changeRequestHref` when the subject is held.
- [ ] **Step 4: Run** the shared test, `tests/unit/change-request`, `tsc` and lint. Pass. Check by hand that a held screen shows the banner and that approving it from the screen page shows the localized message with a link.
- [ ] **Step 5: Commit** `feat(web): change request banners, per-object history, CR-aware review errors`.

### Task 6: Reopen note on the web (required on a team server)

**Files:**
- Create: `apps/web/src/lib/reopen-note.ts`
- Modify:
  - Actions: `apps/web/src/lib/actions/review.ts`, `actions/flows.ts`, `actions/project-overview.ts`.
  - Components: `components/review-gate-panel.tsx`, `components/flows/flow-review.tsx`, `components/flows/overview-review.tsx`.
  - The pages that mount the panels: view, curate, flow edit, flows.
  - `messages/*`.
- Test: `apps/web/tests/unit/reopen-note.test.ts`

**Interfaces:**
- Produces:
  - `REOPEN_NOTE_REQUIRED_ERROR = 'A note is required to reopen: it becomes the change request\'s reason.'`
  - `reopenNoteError(action: string, note: string | undefined, env = process.env): string | null` returns the error only for `action === 'reopen'`, a blank note and `!localModeEnabled(env)`.
  - `ReviewGatePanel` prop `reopenNote?: 'required' | 'optional'` (default `'optional'`).

- [ ] **Step 1: Write a failing test.** `reopenNoteError: team + blank → error; team + note → null; local + blank → null; other actions → null`.
- [ ] **Step 2: Run** `pnpm --filter web test:unit tests/unit/reopen-note.test.ts`. It fails.
- [ ] **Step 3: Implement.**
  - The three server actions return `{ success: false, error }` from `reopenNoteError` before calling the core.
  - The panel's reopen button opens a note box like reject does. The confirm button is disabled while the note is empty only when `reopenNote === 'required'`. The placeholder says the note becomes the reason of the change request.
  - Pages pass `reopenNote={localModeEnabled() ? 'optional' : 'required'}`.
- [ ] **Step 4: Run** the test, `tsc` and lint. Pass.
- [ ] **Step 5: Commit** `feat(web): reopening asks for a note, required on a team server`.

### Task 7: CRs in `canonspec sync`

**Files:**
- Modify: `packages/shared/render-repo-spec.ts`, `apps/web/src/lib/spec-sync/load-repo-spec-input.ts`
- Test: `packages/shared/__tests__/render-repo-spec.test.ts` (existing file, or the one that covers `renderRepoSpecFiles`), `apps/web/tests/unit/spec-sync/load-repo-spec-input.test.ts`

**Interfaces:**
- Consumes: `changeRequestDetail` (Task 2) and `changeRequestAnnotations`.
- Produces:
  - `RepoSpecInput` gains:
    - `changeRequests: RepoChangeRequest[]`
    - `changeRequest?: { code: string; status: string; planned?: true }` on `screens[]`, `flows[]`, `overview` and `sharedSpecs[]`.
  - `RepoChangeRequest = { number; code; title; reason; status; kind; createdByName: string | null; createdAt: string; scopeApprovedByName: string | null; scopeApprovedAt: string | null; closedByName: string | null; closedAt: string | null; members: { kind; code; name; isNew: boolean; diff?: { added: string[]; changed: string[]; removed: string[] } }[]; events: { action; actorName: string | null; via: string; at: string; note: string | null }[] }`. Times are ISO strings from the DB, never the render time.

- [ ] **Step 1: Write failing tests (shared).**
  - `renders changes/CR-<n>.md per change request, sorted, with status, reason, members, diff and events`
  - `a screen held by an open CR starts with "> In CR-n (status): being changed, not approved yet." after the notice; planned says the content is still approved`
  - `title and reason with |, #, backticks and <script> stay literal`: the title goes through `oneLine`. The reason is written as a blockquote, each line prefixed `> `, with Markdown-active leading characters escaped the way `listValue` does.
  - `same input twice gives identical files`.
  - Loader test: `loadRepoSpecInput includes every CR of the project with members and an open CR's annotation on its screen`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
  - `renderChangeRequestFile(ctx, cr)`, through `finish('changes/CR-<n>.md', …)`.
  - The "in CR" line on screen files, on flow sections and the overview in `README.md`, and on shared specs in `_shared.md`.
  - The README gets a "Change requests" section listing every CR (code linked to `changes/CR-n.md`, title, status) when there are any.
  - The loader reads the CRs inside its existing RepeatableRead transaction (`changeRequestDetail` uses the global client; it is acceptable that this read sits outside the snapshot, so say so in a comment).
- [ ] **Step 4: Run** the shared and loader tests and `pnpm --filter cli test` (the CLI must pass unchanged with nested `changes/` paths). Pass.
- [ ] **Step 5: Commit** `feat(sync): change requests in the repository copy`.

### Task 8: CR banner and index mark in the HTML export

**Files:**
- Modify: `apps/web/src/lib/export/render-html.ts`, `render-index-html.ts`, `build-html.ts`, `build-project-zip.ts`, the single-screen export route/page that calls `buildExportHtml` (`screens/[screenId]/export`), and `messages/*` (labels are passed in, not read in renderers)
- Test: `apps/web/src/lib/export/__tests__/nav-renderer.test.ts`, `index-renderer.test.ts`

**Interfaces:**
- Produces:
  - `renderExportHtml(bundle, viewerScript, nav?, extras?: ExportExtras)` with `ExportExtras = { changeRequestBanner?: string; acceptanceCriteria?: ExportAcSection }`. The banner text is pre-formatted and escaped here.
  - `IndexScreenRow.changeRequest?: string` (the code), rendered as a warning tag after the status.
  - Without `extras`, the output is byte-identical to today (the existing lock test stays green).

- [ ] **Step 1: Write failing tests.**
  - `banner renders escaped above the viewer when given`
  - `no extras → byte-identical to the pre-change output`
  - `index row shows the CR code tag and escapes it`
- [ ] **Step 2: Run** `pnpm --filter web exec vitest run src/lib/export/__tests__/nav-renderer.test.ts src/lib/export/__tests__/index-renderer.test.ts`, or use the config those tests use (check `vitest.config.ts` includes). They fail.
- [ ] **Step 3: Implement.** The project zip and the single-screen export look up the screen's annotation and pass the banner, in the export language: "This screen is being changed in CR-n "title" and is not approved yet."
- [ ] **Step 4: Run Step 2 again. Pass.**
- [ ] **Step 5: Commit** `feat(export): mark screens held by a change request`.

### Task 9: Acceptance criteria in the HTML export

**Files:**
- Modify: `apps/web/src/lib/export/render-html.ts` (`ExportAcSection` rendering), `build-html.ts` / `build-project-zip.ts` and the single-screen export (load ACs), `messages/*`
- Test: `apps/web/src/lib/export/__tests__/nav-renderer.test.ts`, `apps/web/tests/unit/project-export-preflight.test.ts` or a new `tests/unit/export-ac.test.ts`

**Interfaces:**
- Produces: `ExportAcSection = { heading: string; labels: { given; when; then; verify; targets }; rows: { code: string; givenHtml: string; whenHtml: string; thenHtml: string; verify: string; targets: string[] }[] }`. The `*Html` fields are already rendered through the same customer-audience Markdown and ref rendering the overview uses (`specMarkdownToHtml` with the customer refs, so shared-spec codes are scrubbed). `verify` and `targets` (item codes) are escaped here.

- [ ] **Step 1: Write failing tests.**
  - `AC section renders after the viewer with code, given/when/then, verify and target codes`
  - `an AC whose text links a shared spec does not show the shared spec code in the customer export`
  - `a screen with no AC renders no section`
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** Load ACs ordered `[order, number]`, as sync does. Render them as a plain HTML section styled with the index palette.
- [ ] **Step 4: Run** the tests and `pnpm --filter web test` (the Playwright export self-containment test). Pass.
- [ ] **Step 5: Commit** `feat(export): acceptance criteria in the HTML export`.

### Task 10: Docs

**Files:**
- Create: `docs/adr/0007-moi-thay-doi-spec-da-duyet-di-qua-change-request.md` (Vietnamese, like 0005; format of `docs/adr/0005-*.md`)
- Modify: `docs/agent-access.md`, `README.md`

- [ ] **Step 1:** ADR 0007 covers:
  - **Context:** reopen per screen, and no record of why something changed.
  - **Decision:** every change to an approved spec goes through a CR; a reopen is a one-member CR; history rows carry the CR; the web is view-only and CR actions go through agents (spec §9).
  - **Consequences:** CRs on the same object run one after another; there is no automatic revert on cancel; the backfill.
- [ ] **Step 2: `docs/agent-access.md`.**
  - Update the tool counts (line ~240) by counting `registerTool(` per registrar.
  - Add rows for every CR tool to the write and read tables, with roles and confirmation, and to the role matrix (~875).
  - Rewrite the "no reject tool" and Safety-model lines (~734, ~832, ~879): reject and approve exist for change requests (reviewer, confirmed in the conversation); single screens are still reviewed in the app.
  - Add the `changeRequest` annotation on reads and `changeRequestId` on the create tools.
  - Add the sync `changes/` folder.
- [ ] **Step 3: `README.md`.**
  - One paragraph in the MCP section (near line 199) on change requests: a group of changes reviewed as one, the reason kept, history tagged, a page to look at, and a sync copy.
  - One row or line where the README lists what Canonspec keeps.
- [ ] **Step 4:** Run `pnpm --filter web test:unit tests/unit/mcp` (some tests assert doc and tool-count consistency, if present). Grep the docs for `approve_screen` / "no reject tool" statements left inconsistent.
- [ ] **Step 5: Commit** `docs(cr): ADR 0007, agent access, README`.
