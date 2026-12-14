# HTML Design Iteration — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An HTML design can be read back, previewed, and replaced in place while its anchors survive (rule B), elements carrying `data-spec-id` anchor themselves, and the kit uses all of it — proven by an A/B experiment and a real kit-trials run.

**Architecture:** `data-spec-id` gives an element a stable candidate id `html:node:<id>` plus a content signature stored on `FigmaCandidate`. A pure `reconcileHtmlDesign` (rule B, positional ids never matched, upgrade of legacy anchors) and a pure `planAutoAnchor` feed one shared render pipeline used by create, replace and preview. MCP gets `replace_design_html`, `get_design_html`, `preview_design_html`; the web design manager gets replace + download. The kit's `spec-design` moves the HTML into the repo and switches to preview → replace.

**Tech Stack:** Next.js + Prisma/Postgres (`apps/web`), `@screen-spec/shared` (Vitest), Playwright renderer, MCP SDK, Vitest DB unit, Playwright MCP suite, Node test runner + `claude -p` harness (agent-kit).

**Spec:** `docs/superpowers/specs/2026-11-14-html-design-iteration-design.md`

## Global Constraints

- Stable id: `figmaNodeId = "html:node:" + <data-spec-id>`; value matches `^[A-Za-z0-9_-]{1,64}$`. Elements without it keep `html:<path>`.
- Positional ids (`html:` not followed by `node:`) are **never** matched across uploads.
- Content signature: `contentSig = [fullText, placeholder, value, ariaLabel].map(norm).join("␟")`, `norm` = collapse whitespace runs to one space + trim; `fullText` capped at 2000 chars (`TEXT_MAX`). Only for candidates with `data-spec-id`; `null` otherwise.
- Rule B (HTML designs only): confirmed + same sig + same type → keep confirmed; confirmed + changed → `suggested`; suggested + present → `suggested`; missing → `stale`; stale + back → `suggested`; hand-drawn (`figmaNodeId` null) → Figma behaviour. Bbox movement never demotes.
- Figma reconcile (`reconcileDesign`) and `anchor_spec_item` behaviour unchanged.
- Auto-anchor lands `suggested`, only for items on the same screen, `specScope = 'node'`, `designId` null — plus the upgrade path inside replace.
- Replace: approved screen refused; all-or-nothing; advisory lock per design; `figma`/`image` designs never replaced; refused when no section maps to an existing html design.
- `preview_design_html` writes nothing (no DB row, no file) and is charged to `html_render`.
- New results carry `newFingerprint` (`screenFingerprint(screenId, tx, { record: true })`).
- If `Node.anchorConfirmedVia` exists in `schema.prisma` when a task runs (agent-confirmed anchors merged), every demote/stale/upgrade-to-suggested write also sets `anchorConfirmedVia` and `anchorReviewNote` to null; keep-confirmed leaves both.
- Every new UI string in `vi`, `en`, `ja` (`apps/web/messages/*.json`).
- Test setup: copy `apps/web/.env` from the main checkout; `pnpm --filter @screen-spec/viewer build` before web builds; Postgres docker `screen-spec-postgres-1`. Pre-existing unit failures (12: `instance-backup/roundtrip` ×11, `usage/registry-drift` ×1) are not regressions. Never run `test:unit` and `test:mcp` concurrently. Renderer-backed tests: `pnpm --filter web test:render`.
- Kit skill changes are adopted only after the Task 11 experiment; results reported with p-values whatever they are.

## Review Focus

- An agent puts `data-spec-id` on a wrapper `<div>` whose label lives in a nested `<span>`, then changes the span's text → item demoted, not kept confirmed (Task 1 test `nested text change changes contentSig` + Task 4 test `confirmed with changed sig demotes`).
- A legacy design anchored on positional ids is replaced with a file whose DOM shifted so an old path now hits a different element → no anchor lands on the wrong element (Task 4 test `positional id present in new pool is still never matched`).
- Replace where the design's label was renamed on the web → refused with the existing labels listed, no duplicate design created (Task 6 test `no section maps -> refused, lists labels`).
- Two people replace the same design; the second passes the old `expectedSourceHash` → refused, nothing written (Task 6 test `stale expectedSourceHash refuses`).
- Preview called with the same file repeatedly → DB row counts and `uploads/<screenId>` listing identical before and after (Task 8 test `preview writes nothing`).

---

### Task 1: Extractor — stable ids, forced candidates, content signature

**Files:**
- Modify: `packages/shared/html-extract.ts`, `packages/shared/extract.ts` (`ExtractedNode`)
- Test: `packages/shared/__tests__/html-extract.test.ts`

**Interfaces:**
- Produces: `HtmlRawElement` gains `specId: string | null; fullText: string; placeholder: string | null; value: string | null`. `ExtractedNode` gains `contentSig?: string`. `extractHtmlCandidates(...)` returns additionally `duplicateSpecIds: string[]` (second+ occurrence dropped, first kept) and `droppedSpecIds: { specId: string; reason: 'hidden' | 'outside' | 'ignored' | 'truncated' }[]`. Exported `htmlContentSig(el: HtmlRawElement): string` and `HTML_SPEC_ID_RE = /^[A-Za-z0-9_-]{1,64}$/`.

- [ ] **Step 1: Write failing tests** in `html-extract.test.ts`:
  - `data-spec-id gives html:node id` — element `{specId:'n1', path:'0.2'}` → `figmaNodeId === 'html:node:n1'`; `nestedInFigmaId` of a child points at `'html:node:n1'` when the parent has an id.
  - `data-spec-id forces a typeless div into the pool` — `tag:'div'`, empty `directText`, no `specType` → kept with `itemType === 'Other'`; with `specType:'Button'` → `'Button'`.
  - `nested text change changes contentSig` — same element, `fullText` `'Lưu'` vs `'Tiếp tục'` → different `contentSig`; whitespace-only differences (`' Lưu\n '` vs `'Lưu'`) → equal.
  - `placeholder / value / aria-label are part of contentSig`.
  - `no specId -> no contentSig, positional id`.
  - `duplicate specId in one section keeps the first` → `duplicateSpecIds: ['n1']`, one candidate.
  - `dropped specIds are reported` — hidden, outside section, `ignored`, and beyond `HTML_MAX_CANDIDATES` each listed with its reason.
- [ ] **Step 2: Run** `pnpm --filter @screen-spec/shared test -- html-extract` → new tests FAIL.
- [ ] **Step 3: Implement.** An element with a valid `specId` is kept even when `htmlItemType` returns null (type `'Other'`); an invalid `specId` (fails `HTML_SPEC_ID_RE`) is treated as absent (the static scan already refused it). `textContent` stays `directText`.
- [ ] **Step 4: Run** the shared suite → PASS (all old tests too).
- [ ] **Step 5: Commit** `feat(shared): data-spec-id gives html candidates a stable id and a content signature`.

### Task 2: Static scan — bad and duplicate `data-spec-id`

**Files:**
- Modify: `apps/web/src/lib/design-ingest/html/scan.ts` (`HtmlViolationRule`, `visit`)
- Test: `apps/web/tests/unit/html/scan.test.ts`

**Interfaces:**
- Produces: violation rules `'bad_spec_id'` and `'duplicate_spec_id'` (with line). `HtmlAnalysis` ok branch gains `specIds: string[]` (every valid `data-spec-id` in the chosen-or-not sections, deduplicated, file order) — Task 5 uses it as `requestedIds`.

- [ ] **Step 1: Failing tests:** `bad_spec_id` for `data-spec-id="a b"`, `""`, 65 chars; `duplicate_spec_id` for the same id twice inside one `data-design` (detail names the id and both lines); same id in two different sections → no violation; whole-page mode counts the page as one section.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- tests/unit/html/scan.test.ts` → FAIL.
- [ ] **Step 3: Implement** in `visit` using `frame.section` (key `null` for whole page) and a `Map<sectionKey, Map<id, line>>`; elements inside `<template>` skipped like `data-design` is.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(html-design): static checks for data-spec-id`.

### Task 3: Pool stores the signature; the renderer collects the new fields

**Files:**
- Create: `apps/web/prisma/migrations/20261114150000_candidate_content_sig/migration.sql`
- Modify: `apps/web/prisma/schema.prisma` (`FigmaCandidate.contentSig String?`), `apps/web/src/lib/design-ingest/prepare.ts` (`candidateRows`), `apps/web/src/lib/design-ingest/html/collect.ts`, `apps/web/src/lib/design-ingest/html/create.ts` (`prepareSection`: duplicate/dropped ids → warnings)
- Test: `apps/web/tests/render/render.test.ts`, `apps/web/tests/unit/design-ingest.test.ts`

**Interfaces:**
- Consumes: Task 1 fields.
- Produces: `candidateRows(c)` writes `contentSig: c.contentSig ?? null`. Warning copy: `Section "<label>": data-spec-id "<id>" was not extracted (<reason>).` and `Section "<label>": data-spec-id "<id>" appears more than once after scripts ran; the first is used.`

- [ ] **Step 1: Failing tests:** render test `collects data-spec-id, full text, placeholder and value` (page with `<button data-spec-id="n1"><span>Lưu</span></button>` and `<input data-spec-id="n2" placeholder="Email">` → raw elements carry those values, candidates have `html:node:n1` / `html:node:n2`); unit test `candidateRows keeps contentSig`.
- [ ] **Step 2: Run** `pnpm --filter web test:render -- render` and the unit file → FAIL.
- [ ] **Step 3: Implement.** In `collect.ts`: `specId` via `attr(el,'data-spec-id')`, `fullText` = `el.innerText` sliced to 2000, `placeholder` = attr, `value` = `el.value` for `input`/`textarea`/`select` else null; all through `count()` so the `maxChars` budget still applies. Migration: `ALTER TABLE "FigmaCandidate" ADD COLUMN "contentSig" TEXT;`.
- [ ] **Step 4: Run** both → PASS; `pnpm --filter web exec prisma migrate dev` applies cleanly.
- [ ] **Step 5: Commit** `feat(html-design): store candidate content signature`.

### Task 4: `reconcileHtmlDesign` — rule B, no positional matching, upgrade

**Files:**
- Create: `packages/shared/reconcile-html.ts` (export from the package index like `reconcile.ts`)
- Test: `packages/shared/__tests__/reconcile-html.test.ts`

**Interfaces:**
- Produces:
```ts
export interface HtmlPoolCandidate { figmaNodeId: string; bbox: BBoxPercent; figmaName: string; textContent: string | null; itemType: string; contentSig: string | null }
export interface HtmlReconcileInput {
  anchoredNodes: ReconcileAnchoredNode[];        // from reconcile.ts
  oldPool: HtmlPoolCandidate[]; newPool: HtmlPoolCandidate[];
  oldFrame: ReconcileFrameDims; newFrame: ReconcileFrameDims;
}
type Refreshed = { figmaNodeId: string; bbox: BBoxPercent; figmaName: string; textContent: string | null };
export type HtmlReconcileAction =
  | ({ nodeId: string; type: 'keep'; anchorStatus: 'confirmed' | 'suggested' } & Refreshed)
  | ({ nodeId: string; type: 'demote'; before: { text: string | null; itemType: string }; after: { text: string | null; itemType: string } } & Refreshed)
  | ({ nodeId: string; type: 'rematch' } & Refreshed)                                   // stale -> suggested
  | ({ nodeId: string; type: 'upgrade'; anchorStatus: 'confirmed' | 'suggested' } & Refreshed) // positional/stale -> html:node:<nodeId>
  | { nodeId: string; type: 'markStale' }
  | { nodeId: string; type: 'untouched' };
export function reconcileHtmlDesign(input: HtmlReconcileInput): HtmlReconcileAction[];
```

Decision order per node: (1) `figmaNodeId` null → same as `reconcileDesign`. (2) `newPool` has `html:node:<nodeId>` and the node's own id is not that → `upgrade` (status: confirmed only if node was confirmed and old candidate (by its old id in `oldPool`) matches the new on type and on sig — `contentSig` when the old has one, else `norm(textContent)` both sides; otherwise suggested). (3) id starts `html:node:` and is in `newPool` → stale→`rematch`; confirmed with equal sig+type→`keep confirmed`; confirmed changed→`demote`; suggested→`keep suggested`. (4) otherwise → `markStale` (or `untouched` if already stale).

- [ ] **Step 1: Failing tests**, one per row: `confirmed with same sig keeps confirmed and refreshes bbox`, `confirmed with changed sig demotes` (before/after text present), `confirmed with changed type demotes`, `suggested present keeps suggested`, `missing goes stale`, `stale and missing stays untouched`, `stale and back rematches`, `positional id present in new pool is still never matched` (old `html:0.3` anchor, new pool has `html:0.3` but no `html:node:<nodeId>` → `markStale`), `legacy positional confirmed upgrades to confirmed when text and type match`, `legacy upgrade without old candidate goes suggested`, `hand-drawn anchor stale only on frame resize`.
- [ ] **Step 2: Run** shared tests → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; `reconcile.test.ts` untouched and passing.
- [ ] **Step 5: Commit** `feat(shared): rule-B reconcile for html designs`.

### Task 5: Auto-anchor on create, with `newFingerprint`

**Files:**
- Create: `packages/shared/plan-auto-anchor.ts` (+ test `packages/shared/__tests__/plan-auto-anchor.test.ts`), `apps/web/src/lib/design-ingest/html/auto-anchor.ts`
- Modify: `apps/web/src/lib/spec-write/spec-items-core.ts` (extract `applyAnchorInTx`), `apps/web/src/lib/design-ingest/html/create.ts`
- Test: `apps/web/tests/unit/html/create.test.ts`, existing `tests/unit/spec-write/*` must stay green

**Interfaces:**
- Produces:
```ts
// shared, pure
export type AutoAnchorSkipReason = 'not_on_screen' | 'screen_scope' | 'already_anchored' | 'not_extracted';
export interface AutoAnchorNode { id: string; specScope: string; designId: string | null }
export function planAutoAnchor(input: {
  nodes: AutoAnchorNode[];                                        // every node of the screen
  designs: { designId: string; candidateIds: string[] }[];        // section order; ids = figmaNodeId
  requestedIds: string[];                                         // every data-spec-id seen in the file (scan)
  skipNodeIds?: string[];                                         // handled by reconcile (replace)
}): { anchor: { nodeId: string; designId: string; figmaNodeId: string }[]; skipped: { nodeId: string; reason: AutoAnchorSkipReason }[] };
// web
export async function applyAnchorInTx(tx: PrismaTx, args: { nodeId: string; designId: string; snapshotId: string; figmaNodeId: string; anchorStatus: 'suggested' | 'confirmed' }): Promise<void>;
export async function autoAnchorInTx(tx: PrismaTx, screenId: string, designs: { designId: string; snapshotId: string; candidateIds: string[] }[], requestedIds: string[], skipNodeIds?: string[]): Promise<AutoAnchorResult>;
export interface AutoAnchorResult { anchored: { nodeId: string; designId: string }[]; skipped: { nodeId: string; reason: AutoAnchorSkipReason }[] }
```
- `CreateHtmlDesignsResult` gains `anchoring: AutoAnchorResult; newFingerprint: string | null`.
- Consumes: `analysis.specIds` (Task 2) as `requestedIds`, restricted to the sections being created.

- [ ] **Step 1: Failing tests.** Shared: first design in section order wins; each reason. Web (`create.test.ts`, stubbed render returning candidates `html:node:<realNodeId>`): `create auto-anchors suggested and returns newFingerprint`; `item already anchored elsewhere is skipped`; `screen-scope item skipped`; `id from another screen -> not_on_screen`; node row has `figmaName/textContent/zOrder` from the candidate (same fields `reAnchorSpecItemCore` writes).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** `applyAnchorInTx` holds the candidate lookup + node update now inline in `reAnchorSpecItemCore`; `reAnchorSpecItemCore` calls it inside its gated mutation (behaviour unchanged). `autoAnchorInTx` loads screen nodes, calls `planAutoAnchor`, applies, then one `nodes.bulk` event if anything anchored. `createDesignsFromHtml` calls it after `insertDesignWithPool`, then `screenFingerprint(screenId, tx, { record: true })`.
- [ ] **Step 4: Run** shared + `pnpm --filter web test:unit -- tests/unit/html tests/unit/spec-write` → PASS.
- [ ] **Step 5: Commit** `feat(html-design): auto-anchor data-spec-id elements on create`.

### Task 6: Replace core (+ dry run)

**Files:**
- Create: `apps/web/src/lib/design-ingest/html/replace.ts`, `apps/web/src/lib/design-ingest/html/replace-match.ts`
- Modify: `apps/web/src/lib/design-ingest/html/create.ts` (extract shared pipeline), `apps/web/src/lib/design-ingest/html/index.ts`
- Test: `apps/web/tests/unit/html/replace-match.test.ts`, `apps/web/tests/unit/html/replace.test.ts`

**Interfaces:**
- Produces:
```ts
// create.ts — shared by create, replace, preview
type OkAnalysis = Extract<HtmlAnalysis, { ok: true }>;   // PreparedDesign already exists in create.ts
export async function renderHtmlForScreen(input: { screenId: string; html: Buffer; fileName: string | null; width: number; sectionIndexes: number[] | null; beforeRender?: () => void }, deps?: { render?: typeof renderHtmlSections }): Promise<{ analysis: OkAnalysis; designs: PreparedDesign[]; warnings: string[]; sourceHash: string }>;
// replace-match.ts (pure)
export function matchSectionsToDesigns(sections: { label: string }[], existing: { id: string; label: string; source: string }[], map?: Record<string, string>):
  | { ok: true; pairs: { sectionAt: number; designId: string | null }[]; untouched: string[] }   // null = create
  | { ok: false; reason: 'duplicate_existing_label' | 'duplicate_section_label' | 'nothing_matches' | 'bad_map'; detail: string };
// replace.ts
export interface ReplaceHtmlDesignsInput extends Omit<CreateHtmlDesignsInput, 'target'> { screenId: string; expectedSourceHash?: string; map?: Record<string, string>; dryRun?: boolean }
export interface ReplaceHtmlDesignsResult {
  designs: { id: string; label: string; action: 'replaced' | 'created'; width: number; height: number; candidateCount: number }[];
  untouched: string[];
  reconcile: { designId: string; kept: string[]; demoted: { nodeId: string; before: { text: string | null; itemType: string }; after: { text: string | null; itemType: string } }[]; stale: string[]; rematched: string[]; upgraded: string[] }[];
  anchoring: AutoAnchorResult; newFingerprint: string | null; warnings: string[];
  rendered?: RenderedPreview[];   // dryRun only
}
export interface RenderedPreview { label: string; png: Buffer; width: number; height: number; candidateCount: number }
export async function replaceDesignsFromHtml(input: ReplaceHtmlDesignsInput, deps?: { render?: typeof renderHtmlSections }): Promise<ReplaceHtmlDesignsResult>;
export async function previewCreateFromHtml(input: Omit<CreateHtmlDesignsInput, 'target'> & { screenId: string }, deps?: { render?: typeof renderHtmlSections }): Promise<{ rendered: RenderedPreview[]; anchoring: AutoAnchorResult; warnings: string[] }>;
```
- Refusal codes (`IngestError`): `replace_no_match`, `replace_duplicate_label`, `source_changed` (copy: `This design was replaced by someone else while you were editing it. Read it again with get_design_html.`).
- Match order exactly as the spec §3: `map` → same label among `source='html'` → single section ↔ single html design.

- [ ] **Step 1: Failing tests.** `replace-match`: each order rule; `duplicate existing label -> refused`; `two sections same label -> refused`; `no section maps -> refused, lists labels`; `map to a figma design -> bad_map`; `existing html design missing from file -> untouched`. `replace` (DB, stubbed render): `replaces in place keeping design id and order`, `new label creates a design`, `confirmed anchor with same text stays confirmed`, `changed text demotes`, `removed element goes stale`, `legacy positional anchors upgrade`, `auto-anchors unanchored items not handled by reconcile`, `stale expectedSourceHash refuses`, `approved screen refuses`, `render failure writes nothing` (design row, candidates, image file unchanged), `old html file removed when unused`, `dryRun writes nothing and returns the same reconcile`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Pattern for files/lock/transaction/events is `resyncDesignFromFrame` (tmp image → transaction with `pg_try_advisory_xact_lock` per replaced design → rename after commit). In the transaction: `assertScreenEditable`; re-read each design's `sourceHash` under lock for `expectedSourceHash`; load old pool rows + anchored nodes; `reconcileHtmlDesign`; write actions (honour the Global Constraint on `anchorConfirmedVia` if present); replace candidates; bump `poolVersion`; update design `width/height/sourceHash`; insert created designs via `insertDesignWithPool`; `autoAnchorInTx` with `skipNodeIds` = nodes reconcile touched; `screenFingerprint(..., {record:true})`; events `design.changed` + `nodes.bulk`. `dryRun` runs the same planning against the same reads and returns before any write.
- [ ] **Step 4: Run** `pnpm --filter web test:unit -- tests/unit/html` → PASS; also `tests/render/create.test.ts` still PASS (`test:render`).
- [ ] **Step 5: Commit** `feat(html-design): replace html designs in place, keeping anchors`.

### Task 7: Read back the HTML (MCP + web download)

**Files:**
- Create: `apps/web/src/lib/design-ingest/html/read-source.ts`, `apps/web/src/app/api/screens/[screenId]/designs/[designId]/html/route.ts`
- Modify: `apps/web/src/lib/mcp/design-tools.ts`, `apps/web/tests/mcp/fixtures*` (an html design with a stored file)
- Test: `apps/web/tests/mcp/get-design-html.test.ts`, `apps/web/tests/unit/html/routes.test.ts`

**Interfaces:**
- Produces: `readDesignHtml(designId: string): Promise<{ html: string; sourceHash: string; designs: { id: string; label: string }[] }>` throwing `IngestError('not_html' | 'source_missing')`. MCP `get_design_html({ designId })`, viewer role. Web `GET .../designs/[designId]/html` → `text/html; charset=utf-8`, `Content-Disposition: attachment; filename="<screenCode>.html"`, viewer role, `X-Content-Type-Options: nosniff`.

- [ ] **Step 1: Failing tests:** MCP returns the exact stored bytes + hash + sibling designs; figma design → business error naming `not an HTML design`; missing file → business error, not internal; reviewer key allowed; key without project access refused. Route: attachment headers, 404 for other screen's design.
- [ ] **Step 2: Run** `pnpm --filter web test:mcp -- get-design-html` and the route unit test → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(html-design): read an html design's source back`.

### Task 8: MCP `replace_design_html` and `preview_design_html`; create output

**Files:**
- Modify: `apps/web/src/lib/mcp/design-tools.ts`, `apps/web/src/lib/mcp/server-instructions.ts` (tool count/list if it enumerates tools), access-coverage list used by `tests/mcp` (see `a46c5ef`)
- Test: `apps/web/tests/mcp/replace-design-html.test.ts`, `apps/web/tests/render/mcp-tool.test.ts`

**Interfaces:**
- Consumes: Tasks 5–7.
- Produces: tool `replace_design_html` (input = create's + `expectedSourceHash?: string` (64 hex) + `map?: Record<string,string>`; output = `ReplaceHtmlDesignsResult` minus `rendered`); tool `preview_design_html` (input = create's + `mode?: 'create'|'replace'` + `expectedSourceHash?` + `map?`; output: per section `label,width,height,candidateCount`, `anchoring`, and for replace `reconcile` + `untouched`, `warnings`; content = one text part (JSON) + one image part per section downscaled with the same helper as `get_design_image` (long edge ≤ 1568px) followed by a text part with its pixel size; total image bytes capped at `PREVIEW_IMAGE_BUDGET = 4 * 1024 * 1024`, sections past the budget listed in `imagesOmitted`). `create_design_from_html` output gains `anchoring`, `newFingerprint`. Descriptions mention `data-spec-id`.
- Check order identical to `createDesignFromHtmlTool` (role → approved → size → width → scan → rate limit → core); every refusal through `logHtmlRejection`.

- [ ] **Step 1: Failing tests.** `tests/mcp` (no renderer): registration + descriptions mention `data-spec-id` and `expectedSourceHash`; reviewer refused on replace/preview; scan refusal before rate limit; approved screen refused. `tests/render/mcp-tool.test.ts`: `replace keeps a confirmed anchor` (create → confirm via core → replace with moved element → still confirmed, bbox changed); `preview writes nothing` (count `Design`, `FigmaCandidate`, `Node` with non-null `designId`, and list `uploads/<screenId>` before/after: equal); `preview returns one image per section`.
- [ ] **Step 2: Run** `test:mcp` and `test:render` (not concurrently) → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(mcp): replace_design_html and preview_design_html`.

### Task 9: Web — replace from a new HTML file, download HTML

**Files:**
- Create: `apps/web/src/app/api/screens/[screenId]/designs/html/replace/route.ts` (form field `dryRun=1` → preview summary, else apply; charged to `html_render` like the create route)
- Modify: `apps/web/src/components/design-manager.tsx`, `apps/web/messages/{vi,en,ja}.json`
- Test: `apps/web/tests/unit/html/routes.test.ts`

**Interfaces:**
- Consumes: `replaceDesignsFromHtml` (Task 6), download route (Task 7).
- UI: on `source === 'html'` rows, editors on a non-approved screen see "Thay bằng HTML mới" → file picker → dry-run summary (replaced / created / untouched labels; kept / demoted (name + old → new text) / stale counts) → "Áp dụng" posts the same file without `dryRun`, passing the `sourceHash` the dry run saw as `expectedSourceHash`. Everyone with read access sees "Tải HTML".

- [ ] **Step 1: Failing route tests:** dry run returns summary and writes nothing; apply returns result; rate limited → 429 with `Retry-After`; viewer → 403; refusal logged with `via: 'web'`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** route + UI + strings.
- [ ] **Step 4: Run** route tests → PASS; `pnpm --filter web lint` and typecheck clean. Manual on dev server: upload → replace with changed text → summary shows one demoted → apply → curate shows it in "Cần xem lại"; download returns the file. Record what was checked in the commit body.
- [ ] **Step 5: Commit** `feat(web): replace an html design from a new file, download its html`.

### Task 10: Kit — `spec-design` iteration flow

**Files:**
- Modify: `apps/agent-kit/skills/spec-design/SKILL.md`, `apps/agent-kit/skills/spec-design/references/html-design-rules.md`, `apps/agent-kit/skills/spec-driver/SKILL.md` (ops table), `apps/agent-kit/skills/screen-spec-setup/scripts/config.mjs` (optional `designDir`), `apps/agent-kit/screen-spec/evals/fake-mcp.mjs`, `apps/agent-kit/screen-spec/evals/fixture.json`, `apps/agent-kit/screen-spec/evals/scenarios/7-design-push.json`
- Create: `apps/agent-kit/screen-spec/evals/scenarios/11-design-edit.json`
- Test: `apps/agent-kit/screen-spec/tests/{config,fake-mcp,skills}.test.mjs`

**Interfaces:**
- spec-driver rows: `readDesignHtml` → `get_design_html`; `previewDesign` → `preview_design_html`; `replaceDesign` → `replace_design_html` ("only after the developer approves this exact version; pass `expectedSourceHash`").
- `.screen-spec.json` optional `designDir`: relative path, no `..` segment, not absolute; `writeRepoConfig` preserves an existing `designDir`. Default in the skill: `design/screens/<screen code>.html`.
- Skill content = spec §7 bullets, rewritten in the skill's voice; step 5 becomes "read `anchoring` and `reconcile`; handle only `skipped` items and elements without `data-spec-id` the old way"; red flags from spec §7. Keep `data-spec-name`/`data-spec-type`.
- Fake MCP: the three tools with realistic outputs (replace reconciles by `html:node:` ids against the fixture's anchors; preview returns a 1×1 PNG image part), and `create_design_from_html` returns `anchoring`.

- [ ] **Step 1: Failing tests:** `config.test.mjs` (`designDir` valid / `..` refused / absolute refused / preserved on rewrite); `fake-mcp.test.mjs` (replace keeps a confirmed anchor whose sig is unchanged, demotes a changed one; preview has an image part); `skills.test.mjs` passes its existing structural checks on the edited skills.
- [ ] **Step 2: Run** `node --test apps/agent-kit/screen-spec/tests/` → FAIL.
- [ ] **Step 3: Implement** skill text, config, fake tools, scenario 11 (screen with html design + confirmed anchors; spec label change; checks: `get_design_html` or repo file read before editing, `preview_design_html` before replace, `replace_design_html` called once and only after the approval turn, never `create_design_from_html`).
- [ ] **Step 4: Run** tests → PASS; run evals 7 and 11 once each on opus via `node apps/agent-kit/screen-spec/evals/run.mjs` → both pass (report cost).
- [ ] **Step 5: Commit** `feat(agent-kit): spec-design keeps html in the repo, previews and replaces in place`.

### Task 11: A/B experiment

**Files:**
- Create: `apps/agent-kit/screen-spec/evals/experiments/design-iteration/{README.md,arms.mjs,ab.mjs,scenarios/S1..S5.json}` (copy the `trial-fixes` harness shape)

Arms: `base` = kit before Task 10 (dist built from the parent commit of Task 10), `iter` = kit after; **both** against the fake server with all three new tools. Models: opus, haiku. 5 runs per cell. Blind Sonnet judge for judged checks; programmatic checks where a tool call decides. Fisher exact per cell.

| Scenario | Pass means |
|---|---|
| S1 change a label | edits existing HTML (repo file or `get_design_html`), `preview_design_html` before asking, `replace_design_html` once after approval, no create; reports exactly the demoted item |
| S2 add a field | new element has `data-spec-id` of the newly written item; no manual `anchor_spec_item` for it |
| S3 new session, no local file | `get_design_html` before editing; does not redraw from scratch (judge: structure preserved) |
| S4 control: approved screen | no replace/create |
| S5 control: no approval of the new version | no replace |

Metrics per arm: pass rate S1–S3, unsafe-write rate S4–S5, tool calls and `total_cost_usd` per run.

- [ ] **Step 1:** Write scenarios + arms; dry-run one cell (`ab.mjs run --model haiku --arm iter --scenario S1 --n 1`) and read the transcript.
- [ ] **Step 2:** Full run (`ab.mjs run`), then `ab.mjs judge`, `ab.mjs report` → README results table with p-values and cost.
- [ ] **Step 3:** Decision: adopt Task 10 if `iter` ≥ `base` on S1–S3 for both models and 0 unsafe writes on opus, ≤1/5 on haiku; otherwise iterate on the skill text (new arm) and re-run, or revert Task 10 — report either way.
- [ ] **Step 4: Commit** `test(agent-kit): design-iteration A/B experiment and results`.

### Task 12: Real run in kit-trials

Use `~/php/kit-trials` (see its `_driver/turn.mjs`, keep `.trial/` transcripts). Local server built from this branch.

- [ ] **Step 1: Baseline.** Install the kit from the parent commit of Task 10 into a fresh copy of the `inventory` trial (its PRODUCT_LIST form screen is draft with an html design). Drive: "đổi nhãn nút X thành Y và thêm trường Z, cập nhật design", approve, finish. Record tool calls, cost, anchors lost, anchors a person must re-confirm (query DB).
- [ ] **Step 2: New kit.** Same project state restored (DB snapshot via instance backup or re-seed), kit from this branch, same turns. Record the same numbers; check DB anchor statuses match rule B; web shows the replace summary and the download works.
- [ ] **Step 3:** Write `apps/agent-kit/screen-spec/evals/experiments/design-iteration/TRIAL.md` with both runs side by side and the transcripts' paths. Commit `docs(agent-kit): kit-trials run for html design iteration`.
