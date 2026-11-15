# Design History — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Screen-spec keeps every version of a design, pins the versions a screen was approved on, lets PM/QA compare any two versions (side by side + slider, changes mapped to spec items), warns reviewers when a re-submitted screen's designs changed since approval, and restores one HTML design to an older version.

**Architecture:** An append-only `DesignRevision` table (pool JSON + image file per revision) written inside the transactions that already create/replace/resync designs; current `Design`/`FigmaSnapshot`/`FigmaCandidate` stay untouched. A pure `diffDesignRevisions` in `packages/shared` powers web, MCP and the review banner. Restore reuses the part-1 replace core with one section + `map`.

**Tech Stack:** Next.js + Prisma/Postgres (`apps/web`), `@screen-spec/shared` (Vitest), Vitest DB unit, Playwright MCP suite, Node test runner (agent-kit), Playwright for the browser check.

**Spec:** `docs/superpowers/specs/2026-11-15-design-history-design.md`

## Global Constraints

- Revision kinds: `'created' | 'replaced' | 'resynced' | 'reverted'`; `via`: `'ui' | 'agent' | 'plugin' | 'backfill'`.
- `DESIGN_REVISION_KEEP = 20` unpinned revisions per design; pinned and newest revisions never pruned.
- Revision image path: `uploads/<screenId>/rev/<revisionId>.png`, written tmp → rename after commit like design images; prune deletes the file after commit (unlink failure only logged).
- A revision is written only when something changed (image bytes hash, width/height or pool differ from the newest revision).
- Lazy backfill: a design with no revision gets revision 1 (`via: 'backfill'`, `kind: 'created'`, `renderWidth`/`sectionLabel` null) from its current image + pool right before its first overwrite (replace / resync / plugin sync) and at approve; pinned if the screen's latest `ReviewEvent` is `approve`.
- Pinning: on `approve`, every design's newest revision gets `pinned = true`, `pinnedAt` = approve time, `pinnedEventId` = that `ReviewEvent.id` (a later approval overwrites both). "Last approval set" = revisions with `pinnedEventId` = id of the screen's latest `approve` event.
- Deleting a design deletes its unpinned revisions (+ files); pinned ones stay with `designId = null`. Deleting a screen deletes all (cascade on `screenId`) + files.
- HTML files are still "in use" while any revision references their `sourceHash` (`removeUnusedHtml`, `deleteDesign`).
- Diff: match only stable ids (`html:node:*` and Figma ids; positional `html:<path>` → `uncomparable`); `moved` = any bbox edge differs by > 4 CSS px after converting each side with its own width/height; text compare = `contentSig` when both present else `normHtmlText(textContent)`.
- Restore: HTML designs only, revisions with non-null `renderWidth` and `sectionLabel`; sibling designs from the same file untouched.
- `note` ≤ 500 chars.
- Every new UI string in `vi`, `en`, `ja`. Viewer role reads history/compare; editor + screen not `approved` restores.
- Test setup (same as part 1): Postgres docker; `test:unit`, `test:render`, `test:mcp` never concurrent; known failure `usage/registry-drift` (link-preview page). Focused unit: `cd apps/web && pnpm exec vitest run <files>`; MCP focused: `cd apps/web && pnpm exec playwright test --config playwright.mcp.config.ts <file>`.
- Kit: only `spec-driver` table rows + `note` on replace in `spec-design`; no other behaviour change (no A/B required).

## Review Focus

- A screen approved, reopened, its design deleted and a new one created, then re-submitted → banner lists "removed" and "new", not silence (Task 5 test `changes since approval: removed and added designs`).
- Resync from Figma with no visual change → no new revision, so history is not flooded (Task 4 test `unchanged resync writes no revision`).
- Restoring revision 2 of design "Login" made from a file that also produced "Cart" → Cart's revision count and image unchanged (Task 6 test `restore leaves sibling designs untouched`).
- Compare of a legacy design whose elements all use positional ids → result says N uncomparable, zero changes is not reported as "no change" (Task 2 test `positional ids are uncomparable, never unchanged`).
- 25 replaces of one design with one approval pin in between → 20 unpinned + the pinned one remain, files of pruned ones gone (Task 3 test `prunes to 20 keeping pinned and newest, deletes files`).

---

### Task 1: Schema

**Files:**
- Create: `apps/web/prisma/migrations/20261115100000_design_revisions/migration.sql`
- Modify: `apps/web/prisma/schema.prisma` (`DesignRevision`; relations on `Design`, `Screen`, `ReviewEvent`)
- Test: `apps/web/tests/unit/design-revisions/schema.test.ts`

**Interfaces:**
- Produces: model `DesignRevision { id, designId String? (onDelete SetNull), screenId String (onDelete Cascade), label String, sectionLabel String?, renderWidth Int?, number Int, kind String, revertedFrom Int?, note String?, actorId String?, via String, width Int, height Int, sourceHash String?, imageHash String, pool Json, pinned Boolean @default(false), pinnedAt DateTime?, pinnedEventId String?, createdAt }`, `@@unique([designId, number])`, `@@index([designId, pinned, createdAt])`, `@@index([screenId, pinnedEventId])`. `imageHash` = sha256 hex of the PNG bytes (change detection). Pool JSON element: `{ figmaNodeId, figmaName, itemType, textContent: string|null, contentSig: string|null, bbox: BBoxPercent }`.

- [ ] **Step 1: Failing test** `schema.test.ts`: create a design + two revisions; `@@unique([designId, number])` rejects a duplicate number; deleting the design leaves a pinned revision with `designId` null (unpinned deletion is Task 5's job, not FK); deleting the screen removes all revisions.
- [ ] **Step 2: Run** → FAIL (model missing).
- [ ] **Step 3: Implement** schema + hand-written SQL migration; `pnpm --filter web exec prisma generate`; apply to dev DB with `prisma migrate deploy`.
- [ ] **Step 4: Run** → PASS; `tsc --noEmit` clean.
- [ ] **Step 5: Commit** `feat(design-history): DesignRevision table`.

### Task 2: `diffDesignRevisions` (pure)

**Files:**
- Create: `packages/shared/design-revision-diff.ts` (export from package index), `packages/shared/__tests__/design-revision-diff.test.ts`

**Interfaces:**
```ts
export interface RevisionPoolElement { figmaNodeId: string; figmaName: string; itemType: string; textContent: string | null; contentSig: string | null; bbox: BBoxPercent }
export interface RevisionSide { width: number; height: number; pool: RevisionPoolElement[] }
export type DesignChangeKind = 'added' | 'removed' | 'textChanged' | 'typeChanged' | 'moved';
export interface DesignChange { figmaNodeId: string; kinds: DesignChangeKind[]; name: string; before?: { text: string | null; itemType: string; bbox: BBoxPercent }; after?: { text: string | null; itemType: string; bbox: BBoxPercent } }
export interface DesignRevisionDiff { changes: DesignChange[]; counts: Record<DesignChangeKind, number>; uncomparable: { from: number; to: number } }
export function diffDesignRevisions(from: RevisionSide, to: RevisionSide): DesignRevisionDiff;
export const DESIGN_MOVE_THRESHOLD_PX = 4;
```
(Mapping to spec items is done by callers — Task 5.) Display text = first non-empty of `htmlSigDisplayText(contentSig)` / `textContent`, as part 1 does.

- [ ] **Step 1: Failing tests:** `added`, `removed`, `textChanged via contentSig`, `textChanged via normalized textContent when a sig is missing`, `typeChanged`, `moved beyond 4px` and `not moved at 3px` (different widths on each side), `text and move together`, `positional ids are uncomparable, never unchanged` (both sides positional → `changes: []`, `uncomparable: {from: n, to: m}`), `figma ids are matched`.
- [ ] **Step 2: Run** `pnpm --filter @screen-spec/shared test` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; shared typecheck clean.
- [ ] **Step 5: Commit** `feat(shared): diff two design revisions`.

### Task 3: Revision recording core + create hook + pruning

**Files:**
- Create: `apps/web/src/lib/design-history/record.ts`, `apps/web/src/lib/design-history/paths.ts` (or extend `uploads-path.ts` with `designRevisionImagePath(screenId, revisionId)`)
- Modify: `apps/web/src/lib/design-ingest/persist.ts` (`insertDesignWithPool` records `created`), callers that stage files (`create.ts`, `image.ts`, `html/create.ts`, `html/replace.ts` created designs)
- Test: `apps/web/tests/unit/design-revisions/record.test.ts`

**Interfaces:**
```ts
export interface RevisionInput { designId: string; screenId: string; label: string; kind: 'created'|'replaced'|'resynced'|'reverted'; via: 'ui'|'agent'|'plugin'|'backfill'; actorId: string | null; width: number; height: number; sourceHash: string | null; sectionLabel: string | null; renderWidth: number | null; note?: string | null; revertedFrom?: number | null; pool: RevisionPoolElement[]; png: Buffer }
// Writes the row (next number), returns the staged file to write before/rename after commit, and the files pruned (to unlink after commit). Returns null (writes nothing) when width/height/imageHash/pool equal the newest revision.
export async function recordRevisionInTx(tx: PrismaTx, input: RevisionInput): Promise<{ revisionId: string; stagedImage: StagedFile; prunedImagePaths: string[] } | null>;
export async function ensureBaselineRevisionInTx(tx: PrismaTx, designId: string): Promise<{ stagedImage: StagedFile } | null>; // lazy backfill from current Design image + FigmaCandidate pool; pinned per Global Constraints
export function poolOf(candidates: Pick<FigmaCandidate,'figmaNodeId'|'figmaName'|'itemType'|'textContent'|'contentSig'|'bbox'>[]): RevisionPoolElement[];
export const DESIGN_REVISION_KEEP = 20;
```
File handling follows `writeFilesThenTransact` / resync tmp→rename; the baseline copies the current design PNG bytes.

- [ ] **Step 1: Failing tests:** `create writes revision 1 kind created with pool and image file` (HTML create stores `sectionLabel` = the section's exact label and `renderWidth` = the width used); `image upload and figma import write revision 1`; `identical content writes no revision`; `prunes to 20 keeping pinned and newest, deletes files` (25 records, one pinned in the middle); `transaction failure leaves no revision row and no rev file`; `baseline backfill copies current image and pool, pinned when latest event is approve`; `instance backup lists rev/ images` (`listImageFiles` already walks subdirectories — assert a rev file is in the manifest).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** focused + `tests/unit/html` + `tests/unit/design-ingest*.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(design-history): record a revision when a design is created`.

### Task 4: Revisions on replace and resync; HTML cleanup knows revisions

**Files:**
- Modify: `apps/web/src/lib/design-ingest/html/replace.ts` (baseline then `replaced`; `note` input), `apps/web/src/lib/design-ingest/resync.ts` (baseline then `resynced`, `via` from actor; plugin sync route passes `'plugin'`), `apps/web/src/lib/actions/designs.ts` + `replace.ts` `removeUnusedHtml` (hash in use if any `DesignRevision.sourceHash` references it)
- Test: `apps/web/tests/unit/design-revisions/replace-resync.test.ts`

**Interfaces:**
- Consumes: Task 3.
- Produces: `ReplaceHtmlDesignsInput.note?: string` (≤ 500, trimmed, empty → null); every replaced design gets one revision; dry run writes none.

- [ ] **Step 1: Failing tests:** `replace of a legacy design writes baseline 1 then replaced 2`; `replace stores note`; `dry run writes no revision`; `unchanged resync writes no revision`; `resync writes resynced with via plugin from the plugin route`; `old html kept while a revision references it` (replace twice, delete nothing referenced; file of a hash referenced only by a pruned revision is removed).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** focused + `tests/unit/html` + resync tests → PASS.
- [ ] **Step 5: Commit** `feat(design-history): revisions on replace and resync`.

### Task 5: Pin at approve, delete behaviour, changes since approval, readiness

**Files:**
- Create: `apps/web/src/lib/design-history/since-approval.ts`
- Modify: `apps/web/src/lib/spec-write/review-core.ts` (approve branch), `apps/web/src/lib/actions/designs.ts` (`deleteDesign`), `apps/web/src/lib/spec-write/submit-readiness.ts`, `packages/shared/review-readiness.ts` (informational field only — verdict unchanged)
- Test: `apps/web/tests/unit/design-revisions/approval.test.ts`

**Interfaces:**
```ts
export interface DesignChangeSinceApproval { status: 'changed' | 'removed' | 'added'; designId: string | null; label: string; pinned?: { revisionId: string; number: number }; current?: { revisionId: string | null; number: number | null }; counts?: Record<DesignChangeKind, number>; uncomparable?: { from: number; to: number } }
export async function designChangesSinceApproval(screenId: string, client?: PrismaClientOrTx): Promise<{ approvedAt: Date; changes: DesignChangeSinceApproval[] } | null>; // null = never approved
export async function mapChangesToItems(screenId: string, designId: string, diff: DesignRevisionDiff, locale: 'vi'|'en'|'ja'): Promise<(DesignChange & { nodeId?: string; itemName?: string })[]>; // html:node:<id> → item id; figma id → Node anchored on that design with that figmaNodeId
```
`SubmitReadiness` gains `designsChangedSinceApproval: number` (shown, never blocks).

- [ ] **Step 1: Failing tests:** `approve pins newest revision of every design with pinnedEventId`; `approve backfills a design with no revision and pins it`; `re-approve moves pinnedEventId to the new event`; `deleteDesign removes unpinned revisions and files, keeps pinned with designId null`; `changes since approval: changed` (with counts); `changes since approval: removed and added designs`; `no approval → null`; `readiness reports designsChangedSinceApproval without changing the verdict`; `mapChangesToItems maps html:node and figma ids`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** focused + `tests/unit/spec-write` + review tests → PASS.
- [ ] **Step 5: Commit** `feat(design-history): pin at approval and report design changes since`.

### Task 6: Restore one HTML design

**Files:**
- Create: `apps/web/src/lib/design-history/restore.ts`
- Modify: `apps/web/src/lib/design-ingest/html/replace.ts` only if one section + `map` is refused today (it must work while other html designs on the screen do not match)
- Test: `apps/web/tests/unit/design-revisions/restore.test.ts`

**Interfaces:**
```ts
export async function restoreDesignRevision(input: { actor: ActorRef & { userId: string }; designId: string; number: number; expectedSourceHash?: string; dryRun?: boolean }, deps?: { render?: typeof renderHtmlSections }): Promise<ReplaceHtmlDesignsResult & { revertedFrom: number }>;
```
Refusals (`IngestError`): `not_html`, `revision_not_restorable` (backfill / null `renderWidth` or `sectionLabel`; copy: `This version was recorded before history kept its render settings; it can be compared but not restored.`), `revision_not_found`, `source_missing`. Writes a revision `kind: 'reverted'`, `revertedFrom`.

- [ ] **Step 1: Failing tests:** `restore re-renders only the revision's section into this design`; `restore leaves sibling designs untouched`; `restore keeps confirmed anchors per rule B`; `restore of a backfill revision is refused`; `dry run writes nothing`; `stale expectedSourceHash refuses`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** via `replaceDesignsFromHtml` with `sectionIndexes` = the index of `sectionLabel` in the old file's analysis, `width` = `renderWidth`, `map` = `{ [sectionLabel]: designId }`.
- [ ] **Step 4: Run** focused + `tests/unit/html` → PASS.
- [ ] **Step 5: Commit** `feat(design-history): restore one html design to an older version`.

### Task 7: MCP

**Files:**
- Modify: `apps/web/src/lib/mcp/design-tools.ts` (`list_design_revisions`, `diff_design_revisions`, `get_design_html` `revision?`, `replace_design_html` `note?`), `apps/web/src/lib/mcp/tools.ts` (`get_design_image` / `get_design_image_annotated` `revision?`), `apps/web/src/lib/usage/registry.ts`, `docs/agent-access.md`
- Test: `apps/web/tests/mcp/design-revisions.test.ts`

**Interfaces:** viewer role for list/diff/revision reads. `list_design_revisions({designId})` → `{ revisions: [{number, kind, revertedFrom, note, via, actorName, createdAt, pinned, pinnedAt, width, height, sourceHash}] }` (a design without revisions returns one synthetic entry `{number: null, kind: 'current'}`). `diff_design_revisions({designId, from?, to?})` → default from = last-approval pinned revision of the design (else previous revision), to = newest; output = `mapChangesToItems` result + counts + uncomparable + `{from, to}` numbers. `get_design_image_annotated({revision})` draws the boxes of items whose stable id is in that revision's pool, at that revision's bbox. Descriptions say what the default comparison is and that revisions of deleted designs are reachable only through the review banner (not by designId).

- [ ] **Step 1: Failing MCP tests:** registration + descriptions; list order newest first; diff default pair; diff with explicit numbers; unknown revision → business error; `get_design_html({revision})` returns that revision's HTML; `get_design_image({revision})` returns that revision's image size; `replace_design_html` stores `note`; reviewer key can read, cannot replace.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement**; docs counts updated from the registry.
- [ ] **Step 4: Run** the MCP file + access/usage unit tests → PASS.
- [ ] **Step 5: Commit** `feat(mcp): design revision history and diff`.

### Task 8: Web — history, compare page, review banner

**Files:**
- Create: revision image route `apps/web/src/app/api/screens/[screenId]/designs/[designId]/revisions/[number]/image/route.ts` (viewer; also by revision id for deleted designs: `.../revisions/by-id/[revisionId]/image`), compare page under `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/designs/[designId]/compare/page.tsx`, components `design-history-list.tsx`, `design-compare.tsx`
- Modify: `apps/web/src/components/design-manager.tsx` ("Lịch sử (n)"), the screen page that shows review status (banner), `apps/web/messages/{vi,en,ja}.json`
- Test: `apps/web/tests/unit/design-revisions/routes.test.ts`; manual browser check in Task 11

**Interfaces:** compare page query `?from=<n>&to=<n>&mode=side|slider`; defaults per spec §4 (last-approval pinned ↔ newest; none pinned → previous ↔ newest). Colours: added green, removed red dashed, text/type changed amber, moved blue. Banner copy per spec §4 (one line per changed / removed / added design, link to compare or to the pinned image). When `uncomparable` > 0 the compare page shows the spec's line "N element không so được theo element (design cũ chưa có data-spec-id) — xem bằng ảnh" (vi/en/ja). Image route sends `Cache-Control: private, max-age=31536000, immutable` (revisions never change) and checks screen membership.

- [ ] **Step 1: Failing route tests:** viewer gets a revision image; other screen's design → 404; deleted design's pinned revision reachable by id; no access → 404.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** routes, page, components, banner, strings (read the Next.js docs in `apps/web/node_modules/next/dist/docs/` first).
- [ ] **Step 4: Run** route tests + `tsc --noEmit` + lint → PASS.
- [ ] **Step 5: Commit** `feat(web): design history, compare two versions, review banner`.

### Task 9: Web — restore

**Files:**
- Create: `apps/web/src/app/api/screens/[screenId]/designs/[designId]/revisions/[number]/restore/route.ts` (form/JSON `dryRun`; charged to `html_render` like the replace route; refusals logged `via: 'web'`)
- Modify: `design-history-list.tsx` ("Khôi phục bản này" for restorable HTML revisions, editor, screen not approved; dry-run summary reuses the part-1 replace summary helper `src/lib/html-replace-summary.ts`), strings vi/en/ja
- Test: `apps/web/tests/unit/design-revisions/restore-route.test.ts`

- [ ] **Step 1: Failing tests:** dry run summary + writes nothing; apply writes a `reverted` revision; backfill revision → 422 with the restore copy; viewer → refused; approved screen → 409.
- [ ] **Step 2–4:** implement, run, `tsc` + lint clean.
- [ ] **Step 5: Commit** `feat(web): restore an html design from its history`.

### Task 10: Kit

**Files:**
- Modify: `apps/agent-kit/skills/spec-driver/SKILL.md` (rows `listDesignRevisions` → `list_design_revisions`, `diffDesignRevisions` → `diff_design_revisions`), `apps/agent-kit/skills/spec-design/SKILL.md` (pass a one-line `note` on `replaceDesign`), `apps/agent-kit/screen-spec/evals/fake-mcp.mjs` (two read tools + `note`), tests in `apps/agent-kit/screen-spec/tests/`

- [ ] **Step 1: Failing tests:** skills.test pins the two rows and the note sentence; fake-mcp test: replace stores note, list/diff return the fake history.
- [ ] **Step 2–4:** implement; `cd apps/agent-kit && npm test` → PASS. No model evals.
- [ ] **Step 5: Commit** `feat(agent-kit): design history operations and replace note`.

### Task 11: End-to-end verification (browser required)

- [ ] **Step 1:** Run this branch's web app on a free port (not 3000, not 3100/renderer) against the dev DB; seed (scripted, in a NEW project) a screen with an HTML design made with `data-spec-id`.
- [ ] **Step 2: Browser click-through with Playwright** (headed or headless with screenshots saved under the scratch dir): approve the screen → reopen → replace the design via the web replace panel (part 1, **first real browser check of that panel**) with a changed label → history list shows 2+ revisions with the approval badge → compare page side-by-side highlights the change on click; slider mode works → submit for review → banner shows the change with a working compare link → restore the approved revision from history (dry-run summary, apply) → history shows a `reverted` revision. Record each step's screenshot path and result.
- [ ] **Step 2b: Agent flow** in `~/php/kit-trials/iter-new` (repoint its `.screen-spec.json` to the port used): one `turn.mjs` run where the agent replaces the design with a `note`; confirm the note in history. Spend cap $5.
- [ ] **Step 3:** Write `docs/superpowers/verification/2026-11-15-design-history.md` with what passed/failed and screenshot paths; stop the server by PID. Commit `docs: design history verification`.
