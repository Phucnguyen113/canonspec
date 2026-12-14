# System Architecture

## Overview

**Canonspec** is a Next.js 16 web application for authoring, viewing, and exporting interactive specifications of UI screens. It bridges **Figma** (design source-of-truth) → **curated spec data** (Postgres) → **multi-language, interactive Viewer** (Preact engine) → **self-contained HTML exports** (for distribution to clients/stakeholders).

**Hosting:** nội bộ/on-prem only (GitHub OAuth sign-in limited to org members an admin added, NDA-aware design storage). See Phase deployment notes for security constraints.

## Monorepo Structure

```
.
├── apps/
│   └── web/                    # Next.js 16 App Router application
│       ├── src/
│       │   ├── app/            # App Router pages (layout + routes)
│       │   ├── components/      # React components (14 files)
│       │   │   ├── authoring-board.tsx       # Main authoring UI (spec-first pivot): full-width + resizable split + click-to-create picker. Items grouped into 3 sections by anchorStatus: Ready (confirmed), Needs review (suggested from Excel + stale after re-sync), Unanchored (none). Forms open in spec-form-modal. Supports Figma-style zoom/pan. (Phase 1-6)
│       │   │   ├── spec-form-modal.tsx       # Animated modal for create/edit spec forms + new-section form; hosts the Comments/History toggle (Phase 2, extended Phase 5-6)
│       │   │   ├── design-manager.tsx        # Per-screen designs list: import, delete, "Check for updates" (drift) and "Update from Figma" (re-sync) with results modal
│       │   │   ├── figma-import-form.tsx     # Paste a Figma frame URL → import a design into the screen
│       │   │   ├── figma-token-form.tsx      # Save/clear the signed-in user's own Figma PAT (encrypted at rest)
│       │   │   ├── excel-import-form.tsx     # Excel import UI: file upload → sheet picker → design picker → preview → import
│       │   │   ├── review-gate-panel.tsx     # Screen-level status badge + transition buttons + ReviewEvent timeline; shown in curate and view headers
│       │   │   ├── comment-thread.tsx        # Per-node comment thread (post/resolve); permissions mirrored from lib/actions/comments.ts
│       │   │   ├── spec-history.tsx          # Per-node revision list + pairwise diff + restore; fetches revisions on demand when the tab opens
│       │   │   ├── admin-users-table.tsx     # /admin/users role management table (admin only)
│       │   │   ├── usage-table.tsx           # /admin/usage's shared table: used-vs-unused split per surface (2026-09-08 usage analytics)
│       │   │   ├── auth-provider.tsx         # NextAuth SessionProvider wrapper for client components
│       │   │   ├── auth-status.tsx           # Sign-in/sign-out control + current user display
│       │   │   ├── language-switcher.tsx     # vi/en/ja locale dropdown (next-intl navigation)
│       │   │   └── viewer-mount.tsx          # Thin bridge mounting the Preact viewer engine into an owned div React never inspects
│       │   ├── lib/
│       │   │   ├── auth.ts      # NextAuth config (GitHub OAuth; membership via lib/org-sign-in.ts)
│       │   │   ├── auth-guard.ts # session helpers (requireSession / requirePageSession / getOptionalSession); project authorization lives in project-access.ts
│       │   │   ├── prisma.ts    # Prisma client singleton + adapter
│       │   │   ├── build-bundle.ts  # Builds SpecBundle from DB (maps schema → frozen contract)
│       │   │   ├── canvas-transform.ts  # Pure transform logic for Figma-style zoom/pan on canvas (Phase 3)
│       │   │   ├── excel/import.ts  # DB layer for idempotent Excel import: upserts nodes + sections based on matchResult + import plan (Phase 4)
│       │   │   ├── node-dto.ts  # Node DTO with figmaNodeId field for nested-node picker dedupe (Phase 4)
│       │   │   ├── figma/       # Figma REST client + AES-256-GCM token encryption (Phase 3)
│       │   │   │   ├── client.ts  # parseFigmaUrl, resolveScreenFrame, getImage
│       │   │   │   └── token.ts   # encryptFigmaToken, decryptFigmaToken
│       │   │   ├── screen-editable.ts # assertScreenEditable -- SELECT ... FOR UPDATE on Screen, the first statement in every mutate transaction; enforces the approved-screen lock (Phase 5)
│       │   │   ├── review-dto.ts   # ReviewEvent + NodeComment DTOs for the client (Phase 5)
│       │   │   ├── review-gate-labels.ts # Status/action labels shared by the review panel (Phase 5)
│       │   │   ├── spec-revision-dto.ts # SpecRevision DTO + snapshot shape for the history tab (Phase 6)
│       │   │   ├── candidate-dto.ts # FigmaCandidate DTO for the click-to-create picker
│       │   │   ├── export/          # self-contained HTML artifact assembly: build-html/render-html (one screen),
│       │   │   │                    #   build-project-zip/render-index-html/screen-slug/zip-stream (whole project)
│       │   │   ├── mcp/tool-guard.ts # Chokepoint for all 23 MCP tools -- wraps every tool body, records outcome (ok/business/internal) via recordUsage (2026-09-08 usage analytics)
│       │   │   ├── usage/       # Product analytics: registry.ts (hand-written surface list + its own drift test), record.ts (the one DB write chokepoint, never throws), with-usage.ts (Server Action wrapper), queries.ts (admin-page aggregations) (2026-09-08)
│       │   │   └── actions/     # Server Actions, 15 modules: projects, screens, spec-items, spec-detail, sections, figma-import, figma-token, designs, design-drift, design-resync, excel-import, review, comments, spec-revisions, admin-users
│       │   ├── i18n/            # next-intl config: routing.ts, navigation.ts, request.ts
│       │   ├── generated/       # Prisma generated client (output from schema)
│       │   └── types/           # TypeScript type augmentations (NextAuth session)
│       ├── src/proxy.ts         # next-intl locale routing (Next.js 16 renamed middleware.ts -> proxy.ts)
│       ├── messages/            # UI chrome translations: vi.json, en.json, ja.json
│       ├── prisma/
│       │   ├── schema.prisma    # Data model: Project, Screen, Design, Section, Node, Spec, SpecRevision, ReviewEvent, NodeComment, FigmaSnapshot, FigmaCandidate, FigmaCredential, UsageEvent, User + NextAuth's Account/Session/VerificationToken
│       │   └── migrations/      # Database migrations
│       ├── public/              # Static assets
│       ├── uploads/             # **Gitignored** local blob storage for imported background images (Phase 3)
│       └── .env.example         # Template for `.env` (never commit real .env)
├── packages/
│   ├── shared/                  # Shared type definitions (frozen SpecBundle contract) + pure logic modules (TDD'd)
│       ├── specbundle.schema.ts # SpecBundle TypeScript interface (from Phase 1)
│       ├── extract.ts           # Figma node extraction logic (moved from spike, Phase 3) — writes to the candidate pool, not Node, since the spec-first pivot
│       ├── resolve-screen-root.ts # Which Figma node can root a design import (FRAME, or top-level INSTANCE/COMPONENT) + enclosing-root pick from an ancestor chain — pure half of client.ts's resolveScreenFrame
│       ├── rank-candidates.ts   # Click-to-create ranking heuristic (spec-first pivot, Phase 2) -- pure function, hit-tested client-side
│       ├── pick-targets.ts      # Unified picker for saved items + candidates to fix nested-node-selection bug (Phase 4) -- pure function, builds ranked/deduped target list
│       ├── reconcile.ts         # Re-sync apply reconciliation — for each anchored node after a frame re-fetch, determines whether to update bbox, mark stale, or rematch to suggested (Phase 1 of re-sync plan)
│       ├── parse.ts             # Excel sheet parsing + header detection (Phase 1 salvage, Excel import v2) — detects column headers, classifies/parses rows
│       ├── type-mapping.ts      # Bilingual type classification for Excel columns (Phase 1 salvage, Excel import v2)
│       ├── match-items.ts       # Excel item ↔ Figma candidate heuristic matching (Phase 2, Excel import v2) — token overlap + 1-1 greedy assignment, produces `suggested` anchors
│       ├── import-plan.ts       # Idempotent import planning (Phase 4, Excel import v2) — decides which nodes to create/update/skip, respects anchoring invariants
│       ├── diff-snapshot.ts     # Design drift detection — compares saved Figma candidate pool against fresh extraction, projects changes onto anchored nodes (diffSnapshot, MOVE_THRESHOLD constant)
│       ├── auth-allowlist.ts    # isGithubLoginAllowed — comma-list, case-insensitive, fail-closed matching for ADMIN_GITHUB_LOGINS
│       ├── rbac.ts              # ROLES + hasRole — the GLOBAL role, admin | member (admin bypasses every project check; creating a project needs admin or a team lead)
│       ├── project-access.ts    # PROJECT_ROLES + resolveProjectRoles — additive per-project roles
│       ├── review-transition.ts # review-gate matrix keyed on PROJECT roles: submit=editor, approve/reject=reviewer, reopen=maintainer
│       ├── loc-diff.ts          # diffSpecRevisions — field-by-field revision diff, per-language for Loc fields (Phase 6)
│       ├── completeness.ts      # Per-screen spec completeness counts for the project dashboard
│       ├── __tests__/           # Vitest suites for every pure module here (apps/web has no unit-test runner by design)
│       └── index.ts             # Re-exports SpecBundle types + the pure modules consumed by apps/web and the viewer
│   └── viewer/                  # Preact SpecViewer engine (Phase 5) — Vite build to dist/viewer.js (app) + dist/viewer.iife.js (export)
│       ├── src/App.tsx          # Engine root: mode switch, stage interaction, i18n
│       ├── src/modes/           # explore.tsx (click node → spotlight + spec) and table.tsx (spec table)
│       ├── src/{hit-test,scale,spotlight}.ts # Pure geometry: hit testing, image scaling, spotlight reveal
│       └── src/__tests__/       # Vitest suites for the pure geometry modules
├── docker-compose.yml           # Local dev stack: Postgres 17 + pgadmin 4 (browser DB console on :5050)
├── pnpm-workspace.yaml          # Monorepo root config
└── plans/                       # Implementation plans + phase documentation
```

**Why monorepo?**
- **`packages/shared`** exports the frozen `SpecBundle` type (from Phase 1 spike) used by:
  - `apps/web/src/lib/build-bundle.ts` — builds bundles from DB
  - **`packages/viewer`** (Phase 5 shipped) — Preact engine rendering bundles in app + exported HTML
  - Any export/static-gen tooling
- Keeps the contract in one place; types stay in sync across app and viewer.

**Background image storage (`uploads/`):**
- Imported Figma PNG files are stored locally outside `public/` (Phase 3+) so they are served through the app's authenticated route (`api/screens/[screenId]/designs/[designId]/background`) rather than exposed as unauthenticated static assets. NDA-sensitive design files must never be openly accessible. On-prem deployments will use internal blob storage; dev uses local disk. One file per **design**, not per screen — see the multi-design pivot below.

## Spec-First Authoring (Candidate Pool + Click-to-Create)

**As of 2026-08-07** (plan `plans/2026-08-07-spec-first-authoring/`), Figma import no longer writes directly to `Node`. The mental model inverted:

```
Figma  = background image + a hidden candidate pool (hit-test / ranking / auto-match)
Node   = spec item — created only when the author clicks the image, imports Excel, or adds one by hand
Anchor = bbox (nullable) on Node, sourced from a candidate (figma) or drawn manually (manual)
```

- **Import** (`packages/shared/extract.ts`, unchanged extraction logic) now writes one `FigmaSnapshot` + many `FigmaCandidate` rows per screen — a hidden pool, never rendered as a raw tree in the main authoring UI.
- **Authoring board** (`components/authoring-board.tsx`, the main view at `.../curate`) is where authors work: click a spot on the image → `rankCandidates` (`packages/shared/rank-candidates.ts`) hit-tests the pool client-side and proposes a ranked candidate → accept/cycle/expand or draw a bbox by hand → `createSpecItem` (`lib/actions/spec-items.ts`) creates a `Node` (the spec item), copying `figmaName`/`textContent`/`figmaComponentId` from the chosen candidate as search aids only. Items can also be created with no anchor at all ("add without a visual anchor") for logic that has no visual (e.g. permissions, empty states).
- **`Node.bbox` is nullable** and `Node.anchorStatus` (`none | suggested | confirmed`) tracks how it was anchored — `none` for items with no visual home yet, `suggested` for Excel auto-match (unconfirmed, shown in "Needs review" group), `confirmed` for click-created or user-confirmed anchors (shown in "Ready" group).
- **`buildBundle`** (`lib/build-bundle.ts`) filters items to only those with `include=true`, `anchorStatus==='confirmed'`, and valid anchors (`bbox != null && designId != null`) before mapping to the frozen `SpecBundle.nodes` shape. This ensures auto-matched items from Excel import must be explicitly confirmed by a human before reaching the viewer/export. Unanchored items (`none`) and unconfirmed suggestions (`suggested`) never appear in shipped artifacts.
- **Excel import as a bulk spec-item creator** (completed 2026-08-12) — from `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/import-excel/` route. Entry point is a button in the curate board header. Flow: upload `.xlsx` → parse sheet client-side → pick design (required; user can choose "No design" for unanchored import) → preview parsed items with auto-match suggestions → import via server action. Creates nodes with `anchorStatus='suggested'` (if matched to a candidate) or `'none'` (if unanchored), which the author then confirms in the board's "Needs review" group before they reach the viewer. Implementation: `packages/shared/{parse.ts, type-mapping.ts, match-items.ts, import-plan.ts}` (pure logic, TDD'd) + `apps/web/src/lib/excel/import.ts` (DB layer) + `apps/web/src/lib/actions/excel-import.ts` (server action) + `apps/web/src/components/excel-import-form.tsx` (UI). See `plans/2026-08-12-excel-import-v2/` for full details.
- **Figma design drift detection** (detect-only; completed 2026-08-12) — "Check for updates" button per design in the designs manager (`.../screens/{screenId}/import`). Re-extracts Figma candidates and compares against the saved pool, reporting changes grouped by type (willGoStale, textChanged, moved, unchanged, manualNeedsReview, frameResized). Updates `FigmaSnapshot.{lastCheckedAt, driftSummary}` metadata only — Node/Design/FigmaCandidate unchanged (detect-only; delete+reimport remains the only way to actually update a design). Implementation: `packages/shared/diff-snapshot.ts` (diffSnapshot function, MOVE_THRESHOLD constant) + `apps/web/src/lib/actions/design-drift.ts` (server action) + unified `IMAGE_SCALE` in `lib/figma/client.ts`. See `plans/2026-08-12-figma-design-drift/` for full details.
- **Figma re-sync apply** (apply + reconcile; completed 2026-08-13) — "Update from Figma" button per design in the designs manager, next to "Check for updates". Confirms via the drift report, then re-fetches the Figma frame and REPLACES the design's candidate pool + background image + `Design.{width, height}`. For each anchored Node: a matching `figmaNodeId` in the new pool updates `bbox`/`figmaName`/`textContent` unconditionally (anchorStatus preserved); a missing one sets `anchorStatus='stale'` while keeping the old `bbox`/`designId`/`figmaNodeId` as a "ghost anchor"; a previously-`stale` node whose `figmaNodeId` reappears gets `anchorStatus='suggested'` with fresh bbox. Hand-drawn anchors go `stale` only if frame dimensions changed. Implementation: `apps/web/src/lib/actions/design-resync.ts` (server action `resyncDesign`, atomically fetch→tmp file→transaction with `pg_advisory_xact_lock`→rename) + `packages/shared/reconcile.ts` (pure reconciliation logic) + `apps/web/src/components/design-manager.tsx` (UI button/modal/results) + `apps/web/src/lib/actions/spec-items.ts` (new `unanchorSpecItem` action, `poolVersion` optimistic check on anchor actions) + `apps/web/src/components/authoring-board.tsx` (render `stale` items in "Needs review" group with ghost overlay). See `plans/2026-08-13-audit-collaboration/phase-01-re-sync-apply-reconcile.md` for full details.
- **Completeness dashboard** (aggregation; completed 2026-08-13) — Per-screen and per-project progress on project page (no separate `/dashboard` route — YAGNI): progress bar + % complete per screen, chips for missing dimensions (spec, locale-specific gaps in itemName/logic, unassigned section, unconfirmed anchors). Curate board header shows live "X/Y items complete (Z%)" line. An item is complete when: has spec + itemName in all 3 locales (vi/en/ja) + logic in all 3 locales + assigned section + `anchorStatus==='confirmed'`. Items with `include=false` are excluded entirely from both numerator and denominator. Single source of truth: pure module `packages/shared/completeness.ts` exports `itemCompleteness(node, spec)` (breakdown: missingSpec, missingLangsInName, missingLangsInLogic, unassignedSection, anchorStatus) and `screenCompleteness(items[])` (aggregates to per-screen counts + percentComplete). Authoring board's per-item completeness badge refactored from local `missingLangs()` helper to call same function — behavior-neutral (itemName guaranteed complete at every node-creation path; badge now folds itemName + logic into single indicator). Implementation: `packages/shared/{completeness.ts, __tests__/completeness.test.ts}` (pure, TDD'd) + `authoring-board.tsx` (badge refactor) + `apps/web/src/app/[locale]/projects/[projectId]/page.tsx` (per-screen table + rollup) + i18n messages. See `plans/2026-08-13-audit-collaboration/phase-02-completeness-dashboard-project-status.md` for full details.
- The old "curate raw Figma tree" board (`curate-board.tsx`, bulk include/exclude across hundreds of raw nodes, repeat-group promote) is **removed** — it was already unreachable after the authoring board shipped, and its shape (browse hundreds of raw items) doesn't fit the new model (few, hand-created spec items). It provided the only UI for renaming a spec item and assigning it to a `Section` — these are now rebuilt in Phase 4 (editor inline); merging two items is still not implemented. See "Known Carry-forward Issues" below.

## Multi-Design per Screen (2026-08-07 pivot)

**As of `plans/2026-08-07-multi-design-per-screen/`**, a screen can carry more than one design (sub-screen, popup/modal, tooltip, error/toast case) — not just one Figma frame. A `Design` entity sits between `Screen` and everything that used to hang directly off it:

```
Screen 1─n Design ── backgroundImage, width, height, label, order, figmaFileKey?, figmaNodeId?
                └─ 0..1 FigmaSnapshot ── FigmaCandidate[]   (candidate pool per design)
Node.anchor = (designId?, bbox?)    ← invariant: bbox != null ⟺ designId != null
```

- Each design is its own Figma import (or future manual upload), with its own background image (`uploads/{screenId}/{designId}.png`, served at `/api/screens/{screenId}/designs/{designId}/background`) and its own hidden `FigmaCandidate` pool. `order` 0 is the primary design — what the curate page and `buildBundle` default to. The imported root is usually a FRAME, but a top-level component INSTANCE also works — real files host whole modal designs as instances directly inside SECTIONs with no frame above them (`resolveScreenFrame` in `lib/figma/client.ts` + `packages/shared/resolve-screen-root.ts` handle the walk-up/fallback).
- The spec item list is still **one list per screen** — an item anchored into a modal/error design still belongs to that screen's `Node` set, just with `designId` pointing at the design it's anchored on. An item can anchor to at most one design at a time (or none — `bbox`/`designId` are both null together).
- The authoring board (`.../curate`) shows tabs when a screen has more than one design (`?design=<id>` searchParam, server round-trip); switching tabs loads that design's own candidate pool and filters the overlay to items anchored on it. Items anchored on a different design still show in the shared list with a chip linking back to their design.
- Deleting a design unanchors any items pointing at it (`bbox`/`designId` reset to null, `anchorStatus` reset to `none`) rather than deleting them — the design's candidate pool and snapshot cascade-delete, and its image file is best-effort cleaned up. Deleting the last remaining design is allowed; the screen just reverts to "not imported yet".
- `SpecBundle.design` (singular) became `SpecBundle.designs[]` (ordered) and `SpecNode.designId` became required — see "The SpecBundle Contract" below.
- **Designs page** (`.../screens/{screenId}/import`) is the repeatable per-screen designs manager, not a one-time setup step: it lists every design (rename / reorder / delete) and holds the "add a design from Figma" form. It stays reachable from the screen list, the curate header, and the view header regardless of how far authoring has progressed; the screen list gates its links on the screen's `designs` count (does a background image exist), never on `nodes` (has anything been anchored). Gating navigation on `nodes` is what previously made this page unreachable once an item was anchored — see `plans/2026-08-12-figma-import-reachability/`. `Screen.designUrl` only prefills the URL field for the very first design, since reusing it for a second design collides with the already-imported-frame unique guard.

## Tech Stack

| Layer | Technology | Purpose | Notes |
|-------|-----------|---------|-------|
| **Frontend** | Next.js 16 (App Router) | Web framework | See `/apps/web/AGENTS.md`: docs in `node_modules/next/dist/docs/` |
| — | React 19 | UI library | Server components + client components both used |
| — | TypeScript 5 | Type safety | Strict mode |
| — | Tailwind v4 | Styling | CSS-first utility framework |
| **i18n** | next-intl 4 | Locale routing + UI translation | Routes: `/[locale]/...` (vi/en/ja). **Content** (spec text) uses JSONB `{vi,en,ja}` — separate layer. |
| **Backend** | Next.js Server Actions | Mutations | 15 modules in `lib/actions/` — no REST API. The only Route Handlers are NextAuth, the authenticated background-image route, and the export download. |
| **Database** | Postgres 17 | Data persistence | Via `docker-compose.yml`, alongside a pgadmin 4 console on `:5050` for local inspection |
| **ORM** | Prisma 7 | DB access | Schema in `prisma/schema.prisma`; driver adapter `@prisma/adapter-pg`, client generated to `src/generated/prisma` |
| **Auth** | NextAuth v4 | Identity & session | GitHub OAuth; only active `User` rows (added on `/admin/users`) sign in (fail-closed). Active: gates every page, Server Action, and the image/export routes. Database sessions — never JWT (see Authentication & Authorization). |
| **Viewer engine** | Preact + Vite | Interactive spec rendering | `packages/viewer`, built to `dist/viewer.js` (imported by the app) and `dist/viewer.iife.js` (inlined into exports) |
| **Excel** | SheetJS (`xlsx`) | Bulk spec-item import | Parsing happens in `packages/shared/parse.ts`; the DB layer is `lib/excel/import.ts` |
| **Tests** | Vitest + Playwright | Verification | Vitest for the pure modules in `packages/{shared,viewer}`; a single Playwright test in `apps/web` proves the export makes zero network requests |

## Data Model

All models live in `apps/web/prisma/schema.prisma`. Multilingual content uses JSONB `{vi: "...", en: "...", ja: "..."}` (rendered client-side per user's locale).

### Project
Container for screens and reusable shared specs. Minimal fields:
- `id` (CUID primary key)
- `name` (project title, e.g. "Sample App")
- `isoCerts` (ISO/compliance notes, optional)
- `screens` (1:many relation)
- `sharedSpecs` (1:many relation — reusable spec content, 2026-08-29)

### Screen
A single UI mockup/page to specify. Can carry more than one `Design` (see below) — the primary Figma frame plus any modal/popup/tooltip/error-state frames.
- `id`, `projectId`, `screenId` (e.g. "Ad_L_001" — user-assigned ID)
- `name`, `description` (required + optional text)
- `designUrl` (default URL prefilled for the first design import)
- `status` (draft/review/approved/... — enum planned for Phase 4+)
- `sections`, `nodes`, `designs` (1:many relations)

### Design (multi-design pivot, 2026-08-07)
One Figma import (a FRAME or a top-level component INSTANCE; or future manual upload) belonging to a Screen — the background image + candidate pool that used to hang directly off `Screen` before this pivot.
- `id`, `screenId`, `label` (free text, defaults to the Figma frame name), `order` (int — 0 is primary, the curate/viewer default)
- `figmaFileKey`, `figmaNodeId` (links to Figma source; nullable — a manual-upload design would have neither)
- `backgroundImage` (path to the rendered background; **non-null** — a `Design` row only exists once it has an image), served at `/api/screens/{screenId}/designs/{id}/background`
- **`width`, `height`** (pixel dimensions of `backgroundImage`, **non-null** — required to calculate `bbox%` → pixels; see `build-bundle.ts`)
- `figmaSnapshot` (0:1 relation), `nodes` (1:many — items anchored to this design)
- **Uniqueness constraint:** `@@unique([screenId, figmaFileKey, figmaNodeId])` — the double-import guard, scoped per-frame rather than per-screen (Postgres treats `NULL` as distinct, so this never blocks a future manual-upload design)

**Critical:** `width`/`height` are **required** to build a valid `SpecBundle` (see `build-bundle.ts`). Missing = build error.

### Section
Logical grouping of nodes (e.g. "Form fields", "Buttons", "Errors"). Belongs to one Screen.
- `id`, `screenId`, `code` (e.g. "SEC_001")
- `name` (JSONB `Loc`: {vi, en, ja})
- `order` (visual grouping order)
- `nodes` (1:many relation)

### FigmaSnapshot / FigmaCandidate (spec-first pivot, 2026-08-07; re-scoped per-design in the multi-design pivot, 2026-08-07)
The hidden pool of everything Figma import extracted for one design — separate from `Node`. One `FigmaSnapshot` per `Design` (`designId @unique` — the double-import guard, now scoped per-design instead of per-screen); it owns many `FigmaCandidate` rows, one per Figma node the extractor kept (same extraction/collapse logic as before, `packages/shared/extract.ts`, unchanged). Candidates are never browsed as a raw tree in the main UI — they're hit-tested/ranked by the click-to-create picker (`rank-candidates.ts`) and (once Phase 3 of the spec-first pivot resumes) auto-matched against Excel rows. Candidates reference each other by raw Figma id (`nestedInFigmaId`, `collapsedIntoFigmaId`) within the same snapshot, not by generated row id.

Columns supporting design-drift-detection: `lastCheckedAt` (DateTime of most recent drift check) and `driftSummary` (JSON counts: {frameResized, willGoStale, textChanged, moved, manualNeedsReview, unchanged, newArea}) — nullable, updated only by drift-check action, not by re-sync.

**`poolVersion`** (DateTime `@default(now())`, bumped only by `resyncDesign` — not by drift-check) — optimistic concurrency token for anchoring. `createSpecItem` and `reAnchorSpecItem` require a `poolVersion` param when anchoring to a Figma-imported design; server rejects the write if it doesn't match the current `FigmaSnapshot.poolVersion`, preventing a re-anchor started before a concurrent re-sync from landing after it and clobbering reconciled bboxes.

### Node — the spec item
A single interactive element the author has decided to spec (icon, text, button, etc.) — **not** a mirror of the Figma tree. Belongs to one Screen and optionally one Section. Created via click-to-create (anchored to a candidate on a specific design), Excel import (Phase 3 of the spec-first pivot, deferred), or by hand with no visual anchor at all.
- `id`, `screenId`, `sectionId` (optional — app-layer validation in `saveSpecDetail` (Phase 4) ensures sectionId belongs to same screen; DB FK doesn't enforce this)
- **`designId`** (which `Design` this item's `bbox` is anchored on; nullable — see the anchor invariant below)
- **`figmaNodeId`** (link back to the `FigmaCandidate` it was anchored from; null if hand-authored or created without anchor. **Exposed on NodeDTO for Phase 4 nested-node-selection dedupe logic** — see `pick-targets.ts`)
- `figmaName`, `textContent`, `figmaComponentId` (copied from the source candidate at creation time — search/reference aids for the authoring board only; never surfaced through `buildBundle`/`SpecBundle`)
- `nestedInId` (self-relation: nearest enclosing candidate with ≥85% overlap at import time — legacy field from the pre-pivot curate flow, still present on data imported before the pivot)
- `collapsedIntoId` (self-relation: the representative a repeated sibling — table row / list item 2..N — folds into; null for representatives/normal nodes. See `packages/shared/extract.ts` and `plans/2026-07-11-table-scale-node-collapse/`.)
- **`bbox`** (JSONB `BBoxPercent`: `{x, y, w, h}` ∈ [0,1], **nullable** — `null` means "not anchored to a visual area yet", a valid, permanent state for logic with no visual home)
- **Anchor invariant:** `bbox != null ⟺ designId != null` — an item is either anchored to a visual area on one specific design, or unanchored on neither. Enforced server-side in `createSpecItem` (`lib/actions/spec-items.ts`); deleting a `Design` explicitly resets both fields together (not left to FK `SetNull`, which would only null `designId` and leave a dangling `bbox`). The new `unanchorSpecItem` action (`lib/actions/spec-items.ts`, Phase 1 of re-sync plan) nulls `bbox` + `designId` + `figmaNodeId` together and sets `anchorStatus='none'` — distinct from the bulk-unanchor-on-delete path; nulling `figmaNodeId` prevents a live Figma candidate at that id from being incorrectly dedupe-blocked.
- **`anchorStatus`** (`none | suggested | confirmed | stale` — app-layer string, not a DB enum) — `none` = no anchor; `suggested` = Excel auto-match unconfirmed or a previously-`stale` node whose `figmaNodeId` reappeared in the pool after a re-sync; `confirmed` = click-created or user-confirmed; `stale` = anchored node whose `figmaNodeId` disappeared from the pool during a re-sync (e.g., layer deleted on Figma), or a hand-drawn anchor whose frame dimensions changed. `stale` nodes retain their old `bbox`/`designId`/`figmaNodeId` ("ghost anchor", never nulled) — data is preserved but the anchor is marked unreliable. Grouping in authoring board: `confirmed` → "Ready", `suggested` + `stale` → "Needs review" (stale shown with ghost overlay, dashed), `none` → "Unanchored". `buildBundle` whitelists `confirmed` only, so `stale` items automatically exclude from exports.
- `zOrder` (int — hit-test tiebreaker for overlapping nodes)
- `badgeNumber` (int — presentation order, `max+1` when created; **not** an identity/matching key)
- `itemName` (JSONB `Loc`: {vi, en, ja} — e.g. "Username Field")
- `itemType` (string — Icon|Text|Dropdown|Textbox|Button|...; server-side validated against known types; enum planned for Phase 4+)
- `include` (boolean — whether to show in Viewer; always `true` for items created via the authoring board today — there's no UI to set it `false` since `curate-board.tsx` was removed)
- `status` (string: `draft | review | approved`; app-layer only, not part of frozen `SpecBundle` contract. Phase 4 adds editor UI to toggle via `saveSpecDetail`)
- `spec` (0:1 relation to Spec)
- **Uniqueness constraint:** `@@unique([designId, figmaNodeId])` — no longer the double-import guard (that's `FigmaSnapshot.designId @unique` now); kept as a natural constraint so a given Figma candidate anchors at most one spec item, scoped per-design (two designs can legitimately contain the same Figma node id if their frames overlap in the source file). Postgres treats multiple `NULL`s as distinct, so hand-authored/unanchored nodes are never constrained by this.

### Spec
Detailed specification for one Node. Optional (not every node needs a spec yet). Stores business logic, constraints, edge cases.
- `id`, `nodeId` (@unique — one spec per node)
- `required` (boolean — is this field mandatory?)
- `min`, `max`, `default`, `formatPlaceholder` (string validation rules)
- `logic` (JSONB `Loc`: {vi, en, ja} — markdown/rich text describing behavior, rules, edge cases — **always the resolved value, even when linked to a `SharedSpec`**)
- `sharedSpecId` (optional FK to `SharedSpec` — reuse marker, 2026-08-29)

**Design:** `logic` stays the non-nullable source of truth every reader (viewer, export, MCP) already trusts. `updateSharedSpec` copies `logic` out to every linked `Spec` row atomically (fan-out on write, never resolve-on-read). Central invariant: `sharedSpecId != null ⟹ Spec.logic == sharedSpec.logic`.

**Note:** Phase 4 (Spec Authoring) adds inline editing UI via `saveSpecDetail` Server Action — fields update atomically in one transaction alongside Node.{itemName,itemType,sectionId,status}.

### SharedSpec (2026-08-29 reuse pattern)
Project-level reusable spec content. Multiple `Node`s can link their `Spec.logic` to one `SharedSpec`, fanning out updates to all linked consumers in one transaction.
- `id`, `projectId`
- `code` (e.g. "CS-01" — auto-generated, unique per project)
- `name` (plain string — author-facing label for picker UI, never reaches SpecBundle)
- `logic` (JSONB `Loc`: {vi, en, ja} — the canonical text)
- `createdAt`, `updatedAt` (for optimistic locking)

**Deletion guard:** `deleteSharedSpecCore` requires zero linked `Spec` rows before allowing delete (orphaning is prevented). Deleting the Project cascades and nulls all `Spec.sharedSpecId` fields.

### SpecRevision
Audit trail of changes to a Node's spec content. One row per save via `saveSpecDetail`, `createSpecItem`, or Excel import (`importParsedItems`).
- `id` (CUID primary key)
- `nodeId` (FK to Node, cascade delete)
- `actorId` (FK to User — identity of who performed the save)
- `createdAt` (DateTime, timestamp of the save)
- `data` (JSONB snapshot — complete state of Node + Spec fields: `{itemName, itemType, sectionId, status, spec: {required,min,max,default,formatPlaceholder,logic}}`)
- `@@index([nodeId, createdAt])` — efficient "list revisions for this node" queries

**Design notes:** Snapshots are **full** (not deltas) — reading a single revision requires no replays. Restoring a revision re-calls `saveSpecDetail` with the snapshot's content, creating a **new** revision (history never branches or loses records). If a restored revision's `sectionId` points to a deleted Section, the restore gracefully degrades to `sectionId=null` and displays a notice to the author.

### UsageEvent (2026-09-08 usage analytics)
Append-only log of every call to one of the four measured surfaces: MCP tool, MCP prompt, Server Action, page view. Fields: `id`, `surface`, `name`, `outcome` (ok/business/internal), `actorId`, `projectId`, `screenId` (all three nullable, ids only — never names or content), `createdAt`. No FK to `User`/`Project`/`Screen` (same precedent as `User.roleSetBy`) so usage history survives deletion of whatever it describes. Rendered on `/admin/usage`, diffed against a hand-written registry (`lib/usage/registry.ts`) so a surface with zero calls still shows up as "never used" instead of silently vanishing from a `GROUP BY`. See the model's own comment block in `schema.prisma` for known blind spots (page counts include Server-Action-triggered re-renders; `outcome` only distinguishes all three values for `mcp_tool`).

## Phase 4: Spec Authoring (Editor Inline) + Nested Node Selection

**Status:** Shipped 2026-08-11. Completes the spec-item editing workflow and fixes the nested-node-selection bug:

**Spec Authoring:**
- **`createSection(screenId, {code, name})`** (`lib/actions/sections.ts`): Create Sections for grouping spec items. Create-only for now (rename/delete not yet needed).
- **`saveSpecDetail(nodeId, input)`** (`lib/actions/spec-detail.ts`): Atomic transaction that updates `Node.{itemName,itemType,sectionId,status}` and upserts `Spec.{required,min,max,default,formatPlaceholder,logic}`. Includes cross-screen `sectionId` guard.
- **`NODE_STATUSES` / `NodeStatus`** (`lib/node-dto.ts`): App-layer enum for `draft | review | approved` — not part of the frozen `SpecBundle` contract.
- **Editor form** (`components/spec-form-modal.tsx`, opened from `components/authoring-board.tsx`): Selecting an already-created item opens an edit form (separate from create-form) in an animated modal, with fields for Node properties + Spec fields + logic in 3 languages. Data-entry fields (required/min/max/default/formatPlaceholder) only show for Textbox/Dropdown/Checkbox/Radio item types. Completeness badges warn of missing spec or missing language in logic.
- **Curate page** refactored to fetch `sections` and each node's `spec`, passing them to `AuthoringBoard` for render.

**Nested Node Selection (Bug Fix):**
- **Problem:** Once a large node was saved, clicks inside its bbox always re-selected it, making inner candidates unreachable.
- **Solution:** New pure module `packages/shared/pick-targets.ts` replaces the short-circuit with a unified picker that offers both saved items and Figma candidates at the click point, ranked by specificity (smallest/most-specific first). Fast path preserved: clicking a small saved item with no unclaimed candidates underneath still selects instantly without showing the picker.
- **Dedupe logic:** Candidates whose `figmaNodeId` is already claimed by a saved item surface as that saved item (dedupe), never as a duplicate create.
- **NodeDTO addition:** `Node.figmaNodeId` field now exposed on `NodeDTO` to support client-side dedupe (additive, non-breaking change).

### FigmaCredential
Per-user Figma Personal Access Token (PAT), encrypted at rest (Phase 3+).
- `userId` (primary key, foreign key to User)
- `encryptedToken` (AES-256-GCM ciphertext, base64 encoded; never plaintext)
- `updatedAt` (timestamp of last token update)

**Design:** One row per user. The token is decrypted only server-side, immediately before calling the Figma API, and never exposed to the client or logs. Phase 7 will replace this with managed OAuth credentials.

## Phase 5: SpecViewer Engine (Preact Interactive Viewer)

**Status:** Shipped 2026-08-11. The interactive viewer that renders bundles in two modes (Explore, Table).

**Package:** `packages/viewer` (Preact + Vite lib build, producing ESM `dist/viewer.js` + IIFE `dist/viewer.iife.js`)

**Entry point:** `mountSpecViewer(el: HTMLElement, bundle: SpecBundle): { update(bundle): void; unmount(): void }`

**Modes:**
- **Explore:** Click a hotspot → spotlight + floating callout card with spec details (read-only browsing). A **Show hotspots** toolbar toggle reveals every hotspot on the active design at once (session-only state, defaults off). The callout card carries a tour footer — `n / total` for the active design, a progress bar, and Previous/Next buttons — so a reader can walk the design's items in badge order instead of hunting for each one.
- **Table:** Full spec sheet (rows × columns) displayed alongside the design image, with rows grouped by `Section`. Both modes support keyboard navigation and multi-language UI chrome (vi/en/ja via `i18n.ts` — deliberate self-contained dictionary, not next-intl, to enable standalone HTML export in Phase 6). No pan/zoom on the design image (that's a separate feature of the curate board's canvas, not this viewer).

**Key architectural decision — Table mode shows all designs at once:**
- Table rows include nodes from **every design on the screen** (not filtered to the currently-shown design tab), grouped by `Section`
- Rationale: `Node.badgeNumber` and `Section` are screen-scoped (not per-design) in the Prisma schema; filtering to one design's tab would fragment a Section whose rows span multiple designs
- **Two-way binding:** Clicking a table row belonging to a different design switches the image panel to that design's tab, then spotlights the node
- Because the table is screen-wide, a summary line above it reports the active design's item count against the screen total, and rows belonging to the design currently on the stage carry a left accent marker

**Item counts:** Per-design counts come from `countByDesign` (`packages/viewer/src/counts.ts`), a group-by over `bundle.nodes`. `buildBundle` has already dropped excluded, unanchored and not-yet-confirmed items, so everything in the bundle counts. This is deliberately not `packages/shared/completeness.ts`, which answers an authoring question from fields (`anchorStatus`, per-locale gaps, section assignment) the viewer never receives. Designs with no items are absent from the map, so callers read through `?? 0` — that zero renders as a dimmed tab, kept visible rather than hidden so "this design exists and nothing is specced on it" stays legible.

**Internal correctness-critical modules:**
- `hit-test.ts` — Topmost-smallest hit target selection + zOrder tiebreak + click-same-spot-to-cycle logic (tested)
- `scale.ts` — Pure functions: `BBoxPercent` → CSS rect/clip-path for bounding-box rendering on arbitrary-size images
- `spotlight.ts` — Blur-under/sharp-clip-over layering + callout card/line layout math to avoid going off-canvas
- `tour.ts` — Pure prev/next over one design's badge-ordered nodes (tested). No wrap and no crossing into another design, so reaching the end of a design is visible rather than silently looping. Returns `null` when a step is impossible, which is also what disables the buttons — so "can I step?" and "where does it land?" cannot disagree
- `use-stage-interaction.ts` — Shared interaction hook (hit-test, click-cycle, keyboard) used by both Explore and Table modes to avoid duplication. Arrow keys walk the tour; `Enter`/`Space` activate; `Esc` closes. Selecting a node moves focus to its hotspot (`preventScroll`), which is what makes the arrow keys reliable: clicks are resolved by hit-test on the stage element, so the button that receives DOM focus from a click is not necessarily the node that gets selected (and Safari/macOS does not focus buttons on click at all). Keeping arrows on the focused hotspot rather than on `document` is also what stops them hijacking page scrolling. Any selection made outside the stage-click path resets the click-cycle
- `hotspot-tip.tsx` — Hover tooltip (badge + name), positioned from the bbox alone with no DOM measurement
- `styles.ts` — CSS injected via `<style>` tag at runtime (not bundler-extracted stylesheet), for self-contained standalone export support

**Integration with app:**
- New route `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/view/page.tsx` (Server Component: fetches screen + builds bundle, catches "no design" throw into empty state)
- React↔Preact bridge `apps/web/src/components/viewer-mount.tsx` mounts once via `[]` deps; later bundle changes go through `update()`, not unmount/remount, so the viewer's internal mode/lang/active-node state persists across parent re-renders
- Build dependency: `packages/viewer` must be built (`vite build`) before `apps/web` imports the dist output — root `package.json` scripts updated (`dev`/`build` run `pnpm --filter @canonspec/viewer build` first)

## Phase 6: Export Artifact (Self-Contained HTML)

**Status:** Shipped 2026-08-13. Generates production-ready, offline-capable HTML exports of interactive specs.

**Modules:**
- **`render-html.ts`** — Pure function `renderExportHtml(bundle: SpecBundle, viewerScript: string): string` that assembles the self-contained HTML document. Inlines the viewer IIFE in a `<script>` tag, the bundle JSON as `window.__BUNDLE__`, and calls `SpecViewer.mountSpecViewer(...)`. Zero imports of database/Prisma code — enables test isolation without a live DB instance.
- **`build-html.ts`** — Orchestrates the export pipeline: calls existing `buildBundle` to assemble spec data, reads design PNG files from disk (`uploads/{screenId}/{designId}.png`), converts them to base64 `data:image/png;base64,...` URIs (v1 design: images always inlined; no separate zip-alongside mode), reads the pre-built `packages/viewer/dist/viewer.iife.js`, invokes `renderExportHtml`, and computes size-budget warnings when output approaches ~5MB.

**Routes:**
- `/[locale]/projects/[projectId]/screens/[screenId]/export/page.tsx` (Server Component: displays projected file size, any size warning, and download button)
- `/[locale]/projects/[projectId]/screens/[screenId]/export/download/route.ts` (Route Handler: generates and returns HTML as `Content-Disposition: attachment` download named `<screenId>.html`)

**Critical architectural detail — Route Handler locale validation:**
Route Handlers under `[locale]/...` do NOT inherit the layout tree's `hasLocale` guard (Next.js 16 App Router behavior). The download route therefore explicitly validates locale via `next-intl`'s `hasLocale(routing.locales, locale)` before using it, rather than relying on the proxy-level guard (though `apps/web/src/proxy.ts` already redirects invalid locales upstream). Follows the same explicit-validation pattern as other exported logic. Additionally, `render-html.ts` HTML-attribute-escapes `bundle.lang` before interpolating into `<html lang="...">` as defense-in-depth.

**Testing:**
- **`apps/web/src/lib/export/__tests__/self-contained.test.ts`** — Playwright Test suite; the phase's correctness-critical self-containment guarantee. Uses real headless Chromium to open the generated HTML from `file://` URLs and asserts zero network requests start with `http://` or `https://` (static string scans would false-positive on benign XML-namespace URIs baked into Preact's compiled output). Exercises Explore→Table mode switching and multilingual UI (vi/en/ja language toggle) to prove the interactive surface works fully offline.
- **`apps/web/playwright.config.ts`** — Test configuration with testDir scoped to the export test folder
- **`apps/web/package.json`** gains `@playwright/test`, `pretest: "playwright install chromium"` script, and `test: "playwright test"`
- **Root `package.json`** build script now builds `@canonspec/viewer` before running `apps/web`'s tests (the export code reads the built dist at runtime)

**UI integration:**
View page (`.../screens/[screenId]/view/page.tsx`) now has an "Export" link next to "Manage designs" and "Edit in Curate". New i18n keys: `ViewPage.exportAction` and `ExportPage.*` translation block across en/vi/ja.

## Project-Wide Export (ZIP Bundle)

**Status:** Shipped 2026-08-28. Exports every screen of a project as one ZIP: `index.html` (table of contents) plus `screens/<slug>.html` per screen. Each screen file is the same self-contained artifact the single-screen download produces, so one file can still be forwarded on its own.

**Modules** — the pure/impure split of the single-screen export is repeated here, so everything except the Prisma layer is testable without a live database:
- **`screen-slug.ts`** — `toScreenSlug` / `assignScreenSlugs`. Turns `Screen.screenId` into a filename. Author-typed input on a path: non-`[A-Za-z0-9._-]` runs become `_`, dot runs collapse (so `..` cannot survive mid-name), leading separators and trailing dots are trimmed, length is capped at 120 so the name plus a `-2` suffix and `.html` stays under the 255-byte filesystem limit. Collisions are compared case-insensitively — extracting on macOS or Windows lands every file in one case-insensitive directory.
- **`render-index-html.ts`** — Pure `renderIndexHtml(model)`. Static table of contents with its own inlined CSS (never the app's Tailwind build, which would tie the bundle's appearance to the app's last compile). Lists exported screens and, separately, the screens that could not be exported and why.
- **`zip-stream.ts`** — Pure `createZipStream(entries)`, an async entry sequence to a `ReadableStream<Uint8Array>`. Uses fflate's synchronous `ZipDeflate`, never `AsyncZipDeflate` (the async variant compresses in a worker built from a stringified function — the kind of construct a bundler rewrites badly, failing only in a production build). Content is pushed in 256KB slices with a turn of the event loop between them, and the producer holds at entry boundaries until the consumer drains, so memory tracks one screen rather than the whole archive.
- **`build-project-zip.ts`** — The Prisma/disk half. `preflightProjectExport` answers "does this project exist" and "is there anything to export" in one query before the response commits to a 200; `buildProjectZipStream` yields each screen then the index.

**Nav in bundled screen files:** `renderExportHtml` takes an optional third `nav` argument (back-to-index, previous/next, position). Omitted for the single-screen export, whose output is byte-identical to before and locked by a snapshot test. The nav is a normal-flow block above `#root`, not a fixed overlay: the viewer measures its own stage element and expresses hotspots as CSS percentages of it (no viewport-unit math anywhere in `packages/viewer`), while `.sv-toolbar` — whose right end holds the language switch — runs along the top of `.sv-root`, where an overlay would cover it.

**Failure model:** foreseeable problems are settled in pre-flight (no such project → 404, nothing exportable → 400). A screen with no design is a known skip. A screen that fails mid-stream (a design PNG missing from disk while the row still exists in Postgres) is logged server-side and reported in the index as a failed export, without costing the reader the other screens. `index.html` is written **last** so it can name the runtime failures alongside the pre-flight ones — entry order does not affect how a zip reader opens the archive. Once streaming starts the 200 is already sent, so a catastrophic failure can only reach the client as a truncated archive; that is the accepted cost of not buffering the whole bundle.

**Routes:**
- `/[locale]/projects/[projectId]/export/page.tsx` (Server Component: exportable count, the screens being skipped and why, download button. Deliberately does not pre-build to show a size the way the single-screen page does — on a large project that builds everything twice.)
- `/[locale]/projects/[projectId]/export/download/route.ts` (Route Handler: same 401/404 guards and explicit `hasLocale` validation as the single-screen route; the project name is slugged before it reaches `Content-Disposition`.)

**i18n:** `ProjectExportPage.*` (page UI), `ExportIndex.*` and `ExportNav.*` (strings baked into the generated files — the pure renderers cannot reach next-intl, so the route reads them and passes them down), and `ScreensPage.exportAllAction` for the entry link on the project page.

## The SpecBundle Contract

`packages/shared/specbundle.schema.ts` defines a **frozen interface** — the output format that the **SpecViewer engine** (Preact) expects. It's the contract between:
- **Phase 2–4 (app backend):** builds bundles from Postgres data
- **Phase 5 (SpecViewer engine, shipped):** consumes bundles to render interactive modes
- **Phase 6 (export, shipped):** embeds bundles in self-contained HTML

```typescript
interface SpecDesign {
  id: string;
  label: string;
  imageUrl: string;
  width: number;             // pixel width of image
  height: number;            // pixel height of image
  order: number;             // 0 = primary, viewer opens this by default
}

interface SpecBundle {
  lang: 'vi' | 'en' | 'ja';
  mode: 'explore' | 'table';
  screen: {
    id: string;
    name: string;
    meta: Record<string, unknown>;  // e.g. { screenId } -- figmaFileKey dropped entirely (was per-screen; now per-design, not yet surfaced on SpecDesign -- YAGNI until a real traceability need shows up)
  };
  designs: SpecDesign[];      // every design on the screen, ordered
  sections: SpecSection[];    // grouped nodes
  nodes: SpecNode[];          // all interactive elements -- each has a required `designId`
  specs: Record<nodeId, SpecDetail>;  // spec content by node
}
```

**As of the multi-design pivot (2026-08-07):** `design` (singular) became `designs[]`, and `SpecNode.designId` is now required — every node in a bundle has already been filtered to `include && bbox != null`, and the anchor invariant (`bbox != null ⟺ designId != null`, see Node above) means it always has a design to point at. `buildBundle` (`lib/build-bundle.ts`) refuses to build if the screen has no designs at all, instead of the old "no background image" check.

**Don't break the contract.** If you add fields to the DB model, ensure `build-bundle.ts` maps them correctly, and add tests for the shape. Phases 5–6 will fail silently on missing fields.

**`spike/` reflects the old (pre-multi-design) contract.** `spike/filter.ts`, `spike/viewer.html`, and `spike/bundle.sample.json` are the throwaway Phase 1 artifact that locked in `SpecBundle` v1 (singular `design`, no `SpecNode.designId`) — they're outside the pnpm workspace (their own `package.json`/`tsconfig.json`) and intentionally not updated for the multi-design pivot. Don't use them as a reference for the current shape; read `specbundle.schema.ts` instead.

## Authentication & Authorization

**Current state:** Active — every page, Server Action, and sensitive Route Handler is gated (2026-08-14).

- **Provider:** GitHub OAuth (NextAuth v4 `GithubProvider`). Switched from Google, which was unreachable in practice: Google Cloud requires every project to sit under an organization the team has no rights in, and a personal account is asked for a payment method. A GitHub OAuth App under a personal account is self-service. See `plans/2026-08-13-audit-collaboration/` Key Decision #11.
- **Who may sign in:** only people in the organization, which is the set of `User` rows with `deactivatedAt = null` (`mayUserSignIn` in `lib/org-sign-in.ts`, case-insensitive on the GitHub login). Three steps, first match wins: (1) a login already linked to an `Account` signs in if its row is active; (2) an active row an admin pre-added on `/admin/users` that has no `Account` yet is claimed on first sign-in (`withPreAddedClaim` links the GitHub account to that row, and refuses to link a second GitHub account to a row that already has one); (3) a login with no row at all gets in only through the `ADMIN_GITHUB_LOGINS` bootstrap. **Fail-closed:** no active row and no bootstrap match denies. Removing someone is *deactivation*, not deletion (`deactivateUserCore` in `lib/org-users-core.ts`): it sets `deactivatedAt`, deletes their sessions, project grants and team memberships, revokes their API keys, and demotes an admin to member; reactivating starts them with no grants and no teams. A deactivated user's session resolves as signed out (`lib/auth-guard.ts`), and `requireApiKey` rejects both their keys and keys owned by the dev-fallback user outside development. `ALLOWED_GITHUB_LOGINS` was retired in phase 3; `apps/web/scripts/import-allowed-logins.ts` imports it into the database once at upgrade (and reports `ADMIN_GITHUB_LOGINS` entries that the old list kept out but the bootstrap now admits); while the variable is still set, `lib/auth.ts` logs one warning per process. Deliberately *not* an email-domain check like the old Google setup: next-auth's GitHub provider reads the primary address from `/user/emails` and discards GitHub's `verified` flag, so a domain check would admit anyone merely claiming a company address.
- **Identity key:** `User.githubLogin` (not email). Captured by the provider's `profile()` override; email is display-only, since GitHub's may be null or personal. The admin bootstrap below matches on this column, which is why it is persisted rather than read from the profile on demand.
- **Session:** database sessions (PrismaAdapter). `session.user` carries `id`, `role`, `githubLogin` — role is read fresh from the DB every request, so **never switch to `strategy: 'jwt'`**; that would introduce a stale-role window that does not exist today.
- **Guards:** `lib/auth-guard.ts` resolves the session — `requireSession()` (Server Actions, throws `UnauthorizedError`), `requireRole(allowed)` (global role check, now only for admin-only gates such as the admin pages/actions and `createTeam` — see `packages/shared/rbac.ts`'s `hasRole`; project and team access go through `lib/project-access.ts` and `lib/team-access.ts`), `requirePageSession()` (page Server Components, redirects to sign-in), `getOptionalSession()` (Route Handlers, so they can answer 401 rather than 500).
- **Where guards live:** in each page's own body at the data source, **not** in `[locale]/layout.tsx`. A layout does not re-render on client-side navigation, so a session revoked mid-visit would keep streaming data through the RSC payload; that layout also runs `generateStaticParams` for next-intl, and reading cookies there would break static rendering. `proxy.ts` cannot stand in either — it does not run for Server Actions.
- **Dev without credentials:** `ALLOW_DEV_AUTH_FALLBACK=1` **and** `NODE_ENV=development` are both required before requests fall back to a local admin user; either one alone denies. The second factor exists so a `next dev` accidentally pointed at a production database cannot serve unauthenticated admin access. A warning is logged once when the fallback engages.

### Roles (RBAC)

**Global role** (`User.role`): `admin` or `member` (migration `20261002231520_collapse_global_roles` turned every `editor`/`reviewer` into `member`; the default is `member`). It decides only that `admin` holds every project role on every project and may create teams; creating a project needs `admin` or being a team lead (below).

**Project roles** (`ProjectMemberGrant.roles`, resolved by `packages/shared/project-access.ts`): `viewer` (implied by any grant: read and comment), `editor` (write specs, import, submit), `reviewer` (approve/reject, resolve anyone's comment), `maintainer` (project settings, the Access section, reopen). Additive, never ranked: a person's roles are the union of their grants, and `maintainer` implies neither `editor` nor `reviewer`. A project's creator gets `editor` + `maintainer`.

**Teams** (phase 2): `Team`, `TeamMember` (`isLead`) and `ProjectTeamGrant`. A team granted onto a project gives every member that grant's roles there, unioned with their direct grant. A team grant carries only `editor`/`reviewer` (empty = viewer), never `maintainer`: access control stays with named people, and the resolver ignores a stored `maintainer` on a team grant. Admins create teams and set leads; a lead adds and removes their team's plain members (`lib/actions/teams.ts`, guarded by `lib/team-access.ts`, the team-side twin of `lib/project-access.ts`: `authorizeTeamFor` / `authorizeTeam` / `tryAuthorizeTeam` / `requireTeamPage` / `teamsForProjectCreation`, with `TEAM_ERROR` and `TEAM_NOT_FOUND_ERROR`, which live in `lib/team-errors.ts`). A non-member gets *not found* for a team, like an unknown id. Only admins and team leads create projects (`createProjectCore`); a lead's project is granted to their team as viewer, and the creator gets `editor` + `maintainer`. The `/teams` and `/teams/[teamId]` pages manage teams. The project Access section has a Teams table (maintainers grant teams) and a read-only Effective access table built by `lib/effective-access.ts`, whose sources are admin, direct, or the team name.

**Enforcement:** every Server Action, page, route handler, MCP tool and plugin route calls `lib/project-access.ts` as its first statement (`authorize` / `tryAuthorize` / `authorizeFor` / `requireProjectPage` / `mcpAuthorize`; list surfaces use `accessibleProjectIds`). `mcpAuthorize` is the MCP adapter in `lib/mcp/authorize.ts`; the access-section error codes (`ACCESS_ERROR`) live in `lib/project-access-errors.ts` (outside the `'use server'` file). No access answers *not found*, exactly like an unknown id; access without the role answers *forbidden*. `tests/unit/access/coverage.test.ts` scans the source and fails on any entry point that does not authorize before its first database read.

- **Bootstrap:** `ADMIN_GITHUB_LOGINS` env var (comma-list, case-insensitive, fail-closed matching via `isGithubLoginAllowed`). Two effects: (a) a listed login with no `User` row at all may sign in (the fresh-DB bootstrap); once a row exists, membership is whatever the database says, so a deactivated bootstrap admin stays out. (b) On that person's **first** sign-in, a listed login's row is promoted to `admin` if `roleSetBy` is null (no admin has set its role) — and that includes a row an admin pre-added on `/admin/users` or the phase-3 import created, because `withPreAddedClaim` returns the claimed row from `adapter.createUser` and next-auth then fires `events.createUser` with it. Promotion happens in NextAuth's `events.createUser` — not `signIn`, which runs *before* the adapter creates the `User` row, so a fresh DB's first admin would have no row yet to promote. `createUser` fires exactly once per account, and the `roleSetBy: null` condition skips any row whose role an admin already chose, so this can never silently re-promote someone an admin later demoted.
- **`User.roleSetBy`:** nullable, no FK. `null` = still at the schema default or the bootstrap above; a user id = that admin explicitly set this row's role via `/admin/users`. The bootstrap's `updateMany({ where: { roleSetBy: null }, ... })` is a conditional write, not read-then-act.
- **Last-admin protection:** `lib/actions/admin-users.ts`'s `updateUserRole` blocks every admin→non-admin transition that would leave zero admins, including two admins demoting each other concurrently. The naive fix (a `WHERE` clause counting other admins on just the target row) does **not** close that race under READ COMMITTED, since the two transactions touch different rows and never block each other. The actual fix: `SELECT id FROM "User" WHERE role = 'admin' FOR UPDATE` inside the transaction locks the whole admin set first — a concurrent demotion of a different admin then blocks until this transaction commits, and Postgres's EvalPlanQual re-check means the waiting transaction sees the now-current (demoted) row state before it decides.

## Agent access surface (MCP)

**Status:** Read tools shipped 2026-08-27 (`plans/2026-08-27-spec-mcp-agent-access/`); write tools shipped 2026-08-27 (`plans/2026-08-27-mcp-write-tools/`). A Streamable HTTP MCP endpoint at `/api/mcp` gives coding agents read AND write access to project/screen/spec data and design images, authenticated separately from the human GitHub-OAuth session. Full setup guide: [`docs/agent-access.md`](./agent-access.md).

### API Keys & Authentication

- **`ApiKey` model** (`schema.prisma`): a per-user opaque bearer key for machine clients (`xfs_` + 43 base64url chars). Only a SHA-256 hash of the plaintext is ever persisted (`lib/api-key.ts`) — the plaintext exists only for the instant it's generated and is shown to the user exactly once. Users manage keys at `/settings/api-keys` (create, revoke).
- **`requireApiKey()`** (`lib/auth-guard.ts`): resolves a request's `Authorization: Bearer <key>` header to a `SessionUser`, re-checking that the user is not deactivated on every request (not just at key creation). Rejecting a revoked or unknown key — all three failure modes collapse to the same 401, so a client can never probe which case it hit (no oracle).

### Transport & Security

- **Endpoint:** plain Next.js Route Handler at `/api/mcp` (outside `[locale]`, mirroring the background-image route). Built on `mcp-handler` v2.
- **Request validation order** (happens before tool dispatch):
  1. Host header validation (`@modelcontextprotocol/server`'s `hostHeaderValidationResponse`, plus extra hostnames from `MCP_ALLOWED_HOSTS` env var)
  2. Origin header validation (`@modelcontextprotocol/server`'s `originValidationResponse`)
  3. HTTPS requirement check: non-loopback hosts must use HTTPS (checked via `request.url` scheme OR `x-forwarded-proto` header if `MCP_TRUST_PROXY_HTTPS_HEADER=1`). Loopback (`localhost`/`127.0.0.1`) allows plain HTTP.
  4. API key check (`requireApiKey`)
- **Actor threading:** `route.ts` captures the `SessionUser` from `requireApiKey` and builds `createMcpHandler` per-request, closing over that actor — every tool call (read or write) inside that request sees the actual authenticated user, never a shared/global session.
- **Deployment configuration:**
  - `MCP_ALLOWED_HOSTS` (empty by default = loopback-only, fail-closed): comma-separated extra hostnames the endpoint accepts (e.g., `"spec.example.com"`).
  - `MCP_TRUST_PROXY_HTTPS_HEADER` (empty by default): set to `"1"` only after confirming a TLS-terminating reverse proxy in front of the app **overwrites** (not merges) the `x-forwarded-proto` header. Trusting that header without a confirmed proxy would let plaintext connections claim to be HTTPS.

### Read Tools

6 read tools, dispatched after transport & auth validation:

- **`list_projects()`** → `{ projects: [{id, name, screenCount}] }` — all projects accessible to the authenticated user.
- **`list_screens({ projectId })`** → `{ screens: [{id, screenCode, name, status, percentComplete, itemCounts: {total, complete}}] }` — all screens in a project, with completeness tallies.
- **`get_screen_spec({ screenDbId, locale?, format? })`** → full spec document (markdown or JSON) with designs, sections, items, and item-level anchor status. **Deliberately uses the agent-facing renderer** (`packages/shared/render-agent-spec.ts`), not `SpecBundle`, because agents need **every `include=true` item regardless of anchor state** — including unanchored (`anchorStatus: 'none'`) and unconfirmed (`'suggested'`, `'stale'`) items with confidence caveats. `buildBundle` (for viewer/export) filters to `confirmed` anchors only; the two surfaces diverge by design. Items with a `designId` also carry `bbox` (`{x,y,w,h}` fractions of the design's original width/height, nominally `[0,1]` but unclamped) so agents can locate items on the design image without guessing; `bbox` participates in `contentFingerprint` (shipped 2026-08-27, `plans/2026-08-27-mcp-bbox-read/`).
- **`get_design_image({ designDbId })`** → `[image, text]` (2026-08-28, `plans/2026-08-28-mcp-image-dimensions/`). The image is base64-encoded PNG, downscaled to ≤1568px on the long edge and ≤~1.5MB encoded. The text states that image's exact pixel dimensions, the source's dimensions (read from `sharp(raw).metadata()`, not `Design.width`/`height` — see below), and the divisor rule, since the returned size varies per call (the byte-size cap can shrink an image past the 1568px cap alone) and can't be looked up any other way. Business failure returns `unknown design id` or `image unavailable` — never a file path or ENOENT.
- **`get_design_image_annotated({ designDbId })`** → the same PNG with every spec item anchored *to that design* stroked as a rectangle and labelled with its `get_screen_spec` badge number (2026-08-28, `plans/2026-08-28-mcp-annotated-design-image/`). Returns `[image, text, text]` (2026-08-28, `plans/2026-08-28-mcp-image-dimensions/`): the same dimension-reporting text `get_design_image` returns, as its own content part, followed by a summary reporting how many items were drawn and how many were omitted for not being anchored to this design — so an agent never reads the overlay as the complete picture. The dimension text is kept separate from the summary deliberately: the summary interpolates `design.label`, an uncapped, importer/Figma-author-controlled string, and merging the two would let a crafted label impersonate a correction to the divisor instruction. Zero drawable items is a success (plain image, `0 … drawn` summary), not an error; same two failure strings as `get_design_image` (`unknown design id`, `image unavailable`). **The overlay is composited *after* the downscale, not before** — badge chips are sized in final-image pixels, and a Figma frame imported at 2x shrinks by ~0.4 here, which would render source-drawn badges unreadable; this works because `bbox` is stored as scale-invariant fractions. Geometry lives in `packages/shared/render-design-overlay.ts` (pure, unit-tested); only numbers are ever interpolated into the SVG, so author-supplied layer names cannot reach the rasterizer.
- **Why the reported dimensions come from the PNG bytes, not `Design.width`/`height`:** the DB column is `Math.round(frameBBox.width * IMAGE_SCALE)`, while Figma ceils the scaled render it actually produces — a documented ≤1px disagreement with the bytes on disk. Reading `sharp().metadata()` on the same buffer the tool returns makes the reported pair verifiable against the exact source, not merely plausible, and avoids widening the internal `DesignImageLookup` type to pull unrelated `Design` columns (`backgroundImage`, `figmaFileKey`, `figmaNodeId`) into the handlers that build agent-facing text.
- **`list_node_comments({ screenDbId? | nodeId? })`** → `{ comments: [{id, nodeId, body, authorName, createdAt, resolvedAt}] }`. Added alongside the write tools (2026-08-27): no other read tool returns comments/commentIds, so without this, `resolve_node_comment` could only ever resolve a comment the agent itself created. `screenDbId` scope filters to `include=true` nodes, mirroring `get_screen_spec`; `nodeId` scope does not filter (direct-by-id lookup). Comments are not part of `contentFingerprint`.

**Identifier contract:** Every tool id parameter is an opaque string (never assume `.cuid()` or `.uuid()` format — `Design.id` specifically is a UUID, others are cuids, but clients must never construct or guess them). IDs always come from prior tool outputs:
- Project ids: `list_projects().projects[].id`
- Screen ids: `list_screens({projectId}).screens[].id`
- Design ids: `get_screen_spec({screenDbId}).designs[].id`
- `screenCode` (e.g., `"SCREEN_001"`) is a display/filename value, not an id. `get_screen_spec` and `diff_screen_spec` accept it (with `projectId`) as a convenience lookup; every other tool still takes opaque ids.

**Error handling:** All business failures (unknown id, missing image) return a tool result with `isError: true` and a short clean message — never a stack trace, database error, or file path.

### Write Tools & the `lib/spec-write/` Core Layer

**Status:** Shipped 2026-08-27 (`plans/2026-08-27-mcp-write-tools/`); shared-spec tools shipped 2026-08-29. 17 write tools in `write-tools.ts` (16 on a team server) — item/section/comment authoring (`update_spec_item`, `create_spec_item`, `delete_spec_item`, `create_section`, `anchor_spec_item`, `confirm_anchors`, `unanchor_spec_item`, `add_node_comment`, `resolve_node_comment`), review transitions (`submit_screen_for_review`, `reopen_screen`, local-only `approve_screen`), project/screen/shared-spec authoring (`create_project`, `create_screen`, `create_shared_spec`, `link_shared_spec`, `update_shared_spec`) — let an authenticated agent author spec content with the same invariants the UI enforces. For a single screen, reject is never exposed and `approve_screen` exists only on a local single-user install (`localModeEnabled()`), where `agent-approve-core.ts` chains submit and approve as two agent-attributed review events. Change requests (`change-request-tools.ts`) are the exception: `approve_change_request` and `reject_change_request` exist on every server. Full tool reference, safety model, and worked examples: [`docs/agent-access.md`](./agent-access.md#write-tools).

**The core-extraction pattern.** Write logic that both the UI's Server Actions and the MCP write tools need lives in `apps/web/src/lib/spec-write/*.ts` — plain functions shaped `(actor: SessionUser, ...params) → Promise<ActionResult<T>>`, taking the actor as an explicit parameter instead of resolving it from a session internally. Server Actions (`lib/actions/*.ts`) became thin wrappers: authorize per project via `lib/project-access.ts` (`tryAuthorize`), call the core, `revalidatePath` on success. This is **extraction, not new behavior** for 5 of 7 files — the uniform "tx + screen lock + role-agnostic core" shape is only true for 3 of them; the real per-core contract varies:

| Core file | Tx + screen lock | Authorization | Notes |
|---|---|---|---|
| `spec-detail-core.ts` | yes | none (caller gates) | PATCH semantics: every field optional, merged against the current row inside the tx. The UI wrapper always supplies every field, so its behavior is unchanged — this is what makes `update_spec_item`'s partial-patch semantics possible without touching the UI's save behavior. |
| `spec-items-core.ts` | yes | none | `reAnchorSpecItemCore` takes a `source: 'ui' \| 'agent'` param — `'ui'` produces `anchorStatus: 'confirmed'` (unchanged), `'agent'` always produces `'suggested'`. `createSpecItemCore` and `unanchorSpecItemCore` also set `anchorStatus` (to `'confirmed'`/`'none'` and `'none'` respectively) but neither is MCP-reachable with an anchor-setting input (`create_spec_item`'s schema never accepts `bbox`/`designId`) — `reAnchorSpecItemCore` is the only code path an MCP write tool can ever reach that sets an anchor's status, and MCP always passes `'agent'`. |
| `sections-core.ts` | yes | none | Create-only, same as the action it's extracted from. Adds an in-tx duplicate-code-per-screen rejection (Section has no DB unique constraint on `(screenId, code)`) — an idempotency guard for an agent's blind retry after a dropped response. |
| `review-core.ts` | **no `assertScreenEditable`** | **yes — the role-transition matrix lives in the core** | Reopen must be allowed to start FROM an approved screen, so this core can't use the shared lock helper. Concurrency-safe via a conditional `updateMany({where:{status: rule.from}})` + affected-rows check (not a lock) — unchanged from the pre-extraction action. When a caller supplies `expectedFingerprint` (only MCP's `submit_screen_for_review`, `reopen_screen` and local-only `approve_screen` ever do), it takes a raw `SELECT ... FOR UPDATE` row lock first. |
| `comments-core.ts` | **no tx, no lock — deliberate** | **yes — resolve's author-or-reviewer/admin check lives in the core** | Comments must stay discussable on an approved (locked) screen. |
| `screens-core.ts` | n/a (plain create) | none | **New contract, not an extraction** — the real UI action (`lib/actions/screens.ts`) takes FormData, throws on validation, and "succeeds" via a `redirect()` throw; none of that adapts into a shared core. The UI action is untouched; this is a small parallel implementation for `create_screen`. |
| `projects-core.ts` | n/a (plain create) | none | Same new-contract posture as `screens-core.ts`; `lib/actions/projects.ts` is untouched. |

**Cross-cutting mechanisms every content-mutating core shares** (`lib/spec-write/fingerprint-gate.ts`, `errors.ts`):
- **Fingerprint gate**: when a caller supplies `expectedFingerprint`, the core checks it against the screen's current content hash *inside the transaction, after the lock is held* — never before, never after commit. A post-commit recompute would silently reopen the last-write-wins race the gate exists to close (a concurrent writer could commit between "your write" and "the recompute", making the returned fingerprint describe content the caller never actually validated). UI callers never pass `expectedFingerprint`, so this entire mechanism costs the UI's own saves nothing.
- **`include=true` write guard**: `contentFingerprint` only ever hashes `include=true` nodes (same filter `get_screen_spec` and the project dashboard use). A node-targeted core accepts an optional `requireIncluded` flag — MCP always sets it, the UI never does (curation legitimately writes `include=false` nodes) — so a write against an excluded node, which would otherwise be invisible to the staleness gate, is rejected outright.
- **Classified errors**: every core's outer catch converts a thrown error into one of: a curated message's exact text (safe to show verbatim), the stable token `'stale_fingerprint'` (write-tools.ts expands it into the long re-read message), the stable token `'unexpected'` (expanded into the generic `"internal error"`), or `'write conflict -- retry'` (Prisma's P2028 tx-timeout code). A raw Prisma error's `.message` — which can contain table/column/host details — is never returned to a caller; it's logged server-side only. This is a deliberate improvement over the pre-extraction actions, which did leak `err.message` to the UI.

### Prompts

**Status:** Removed 2026-11-25 (agent-first rework: workflow lives in the Canonspec skills, `docs/archive/superpowers/specs/2026-11-25-agent-first-design.md`); kept below as history. Shipped 2026-09-07 (`plans/2026-09-07-mcp-workflow-prompts/`). The same `/api/mcp` endpoint also serves 5 static prompts -- `import_spec`, `anchor_items`, `verify_anchors`, `audit_spec`, `find_shared_spec` -- over the MCP `prompts/list`/`prompts/get` methods, registered from `apps/web/src/lib/mcp/prompts.ts` via a separate `registerMcpPrompts(server)` call alongside `registerMcpTools`. Each prompt takes one free-text arg (`screen` or `project`) and returns a single scripted `user` message that walks the model through a whole workflow -- resolve an id, read the spec, decide what to write, chain fingerprints -- using the read/write tools above. A prompt has no actor: it never touches Prisma, resolves no `SessionUser`, and reads or writes nothing itself, so it cannot itself fail with a business error the way a tool call can; only a bad id the script later hands to a tool can.

### Design Rationale: Separate Renderer

The agent-facing `render-agent-spec.ts` renderer exists separately from `buildBundle` because agents and end-users need different spec views:

- **Agents** (MCP tools): need unanchored items (`anchorStatus: 'none'`) and unconfirmed matches (`'suggested'`, `'stale'`) with confidence labels, so they can implement incomplete work and explore what-ifs. Anchor status is included as a field.
- **End-users** (SpecViewer + exports): need only the locked-down, author-approved spec (`buildBundle`'s `confirmed` items only), ready to share with stakeholders. No unanchored/suggested/stale items.

If these ever merged, future editors might "simplify" the agent-facing output by filtering to confirmed only, accidentally breaking agent workflows. Keeping them separate makes the divergence explicit and intentional.

### Snapshot Convention

Agents should fetch a spec once and store the markdown output in version control at the `suggestedSnapshotPath` from the response header (e.g., `specs/project-slug/screen-code-slug.md`). Detect staleness by comparing `contentFingerprint` (not `generatedAt`); when the fingerprint changes, re-fetch and update the snapshot.

---

For detailed setup instructions, examples for Claude Code / Codex CLI / OpenCode, and the full tool reference, see [`docs/agent-access.md`](./agent-access.md).

## Phase 5: Review Gate & Node Comments

**Status:** Shipped 2026-08-14. Adds a screen-level review workflow (draft → review → approved) with per-node comment threads and a race-safe approved-screen lock that gates all spec-content mutations.

**Review Gate State Machine:**

`Screen.status` transitions through three states:
- `draft` — initial state; editors can submit for review
- `review` — awaiting reviewer decision; only reviewers/admins can approve or reject
- `approved` — locked; no mutations except admin `reopen` (back to draft)

Allowed transitions (enforced by `lib/actions/review.ts:transitionScreenStatus`):
- `submit` (editor/admin): draft → review
- `approve` (reviewer/admin): review → approved
- `reject` (reviewer/admin): review → draft (with optional note)
- `reopen` (admin only): approved → draft

Each transition is implemented as a **conditional write** (`updateMany({ where: { id, status: expectedFrom } })` + affected-rows check), not read-then-write. This ensures a race between two reviewers both approving the same screen results in exactly one `ReviewEvent` and one success; the second transaction sees `count === 0` and rejects with "status already changed". This is enforced server-side; invalid transitions (e.g., editor attempting `approve`) are blocked by the role matrix in `packages/shared/review-transition.ts`.

**Approved-Screen Lock:**

Once a screen reaches `approved` status, **all spec-content mutations are blocked**. This includes: spec items (create/update/delete), sections, designs, spec detail/logic, Excel import, Figma import, and design re-sync. Every mutate action calls `assertScreenEditable(screenId)` as the **first statement inside its own write transaction** (via `SELECT ... FOR UPDATE` on the Screen row in `lib/screen-editable.ts`). This is not a UI-only `canMutate` flag — the lock is enforced at the database transaction level, race-safe against concurrent approvals. Approved screens return error "This screen is approved — reopen it to make changes." No admin bypass; `reopen` is the only door off `approved`.

**Node Comments & Review History:**

Two new tables track discussion and approvals:
- **`NodeComment`**: Per-node comment thread (discussion/feedback). Fields: `id`, `nodeId`, `authorId`, `body`, `createdAt`, `resolvedAt` (nullable). Any role can comment; resolve is author-authored or reviewer/admin. Comments are **not** included in `SpecBundle`/`build-bundle.ts` and never appear in exports — enforced by regression test `packages/shared/__tests__/specbundle-no-comments.test.ts`.
- **`ReviewEvent`**: Screen-level audit log of approvals/rejections/reopens. Fields: `id`, `screenId`, `actorId`, `action` (submit|approve|reject|reopen), `note` (optional, for reject rationale), `createdAt`. Rendered on the screen's curate page as a timeline showing who did what and when.

**Export behavior:** Exporting is **not gated** on review status — only a warning banner on the export page shows if the screen is still draft/review. Team can share draft specs with stakeholders early; approval gates only *mutations*, not reading/sharing.

**Implementation files:** `lib/actions/review.ts` (transitionScreenStatus), `lib/actions/comments.ts` (createComment, resolveComment), `lib/screen-editable.ts` (assertScreenEditable), `packages/shared/review-transition.ts` (role/transition matrix).

## Version History & Diff

**Status:** Shipped 2026-08-17. Audits and enables restoration of prior spec-item versions.

**Spec content tracking:** Every mutation to a Node's spec content (via `saveSpecDetail`, `createSpecItem`, or Excel import's `importParsedItems`) writes a `SpecRevision` row capturing the **full state** at that moment — actor, timestamp, and a JSON snapshot of all Node and Spec fields. Three write paths ensure history completeness across all mutation surfaces.

**UI:** In the spec item editor modal (opened from the authoring board), a new "History" tab appears alongside "Comments". Authors can:
- **List revisions**: Display timeline of all saves to this node (actor, timestamp), newest first.
- **Diff two revisions**: Select any pair (checkbox-based). Highlights changed fields with before/after values. Handles language-specific `Loc` fields (itemName, logic) by diffing per language.
- **Restore**: Click a prior revision to restore it. Internally re-invokes `saveSpecDetail`, so restoration is "just another save" — creates a new revision, never branches or loses history.

**Graceful degradation:** If a restored revision's `sectionId` points to a Section subsequently deleted (e.g., after a screen reorganization), the restore succeeds: sets `sectionId=null` and displays "Restored — the original section no longer exists. This item has been unassigned."

**Implementation modules:**
- `packages/shared/loc-diff.ts` — Pure function `diffSpecRevisions(a, b)` comparing two snapshot objects, field-by-field with language-aware diffs for `Loc` fields.
- `apps/web/src/lib/actions/spec-revisions.ts` — Server Actions `listSpecRevisions` (any signed-in role) and `restoreSpecRevision` (editor/admin).
- `apps/web/src/components/spec-history.tsx` — Revision list, diff table, restore button.
- `spec-form-modal.tsx` — Wired History tab via a simple Comments/History toggle.

**Retention:** Unlimited. Snapshots are lightweight (few KB each), so storage scales linearly with authoring activity. Future retention policies can be added without schema changes.

## Internationalization (i18n)

Handled by `next-intl` — **two separate systems:**

1. **UI localization** (`next-intl`): Chrome, buttons, labels
   - Configured in `apps/web/src/i18n/routing.ts` and `navigation.ts`
   - Locale routing: `/[locale]/projects`, `/[locale]/projects/[projectId]`, etc.
   - Messages: `apps/web/messages/{vi,en,ja}.json` (programmatically parity-checked in code review)
   - Routing: `apps/web/src/proxy.ts` rewrites requests to locale-aware routes (Next.js 16 renamed the `middleware.ts` convention to `proxy.ts`)

2. **Spec content localization** (JSONB): Names, descriptions, logic
   - Stored as `{ vi: "...", en: "...", ja: "..." }` in Node.itemName, Spec.logic, etc.
   - Rendered client-side based on user's `next-intl` locale (via `useTranslations()` hook or direct key lookup)
   - **Not** translated automatically; authors must provide all 3 languages manually (Phase 4)

## Known Carry-forward Issues

These don't block sign-off but must be addressed going forward:

1. **No UI for merging two spec items** (see "Spec-First Authoring" above — the old `curate-board.tsx` provided this, removed 2026-08-07 as dead code). Renaming a spec item and assigning it to a Section are resolved via the editor inline (`saveSpecDetail`); merging two items remains unimplemented.
2. **Section CRUD is create-only.** `lib/actions/sections.ts` exports `createSection` and nothing else — renaming and deleting Sections are not built. Note the interaction with version history: restoring a revision whose `sectionId` no longer exists degrades to `sectionId=null` rather than failing, so adding delete later does not corrupt history.
3. **Figma node-id stability is only partially measured.** `plans/2026-08-12-figma-design-drift/` Phase 1 measured 4 of 6 designer operations before hitting the Figma token rate limit; the remaining two are unmeasured. This is an input to a future reconciliation round, not to the shipped detect + apply behavior.

**Previously listed here, now resolved:**

- **Server Actions lacking auth/authorization** (the "scaffold now, wire up later" posture from Phase 2) — closed 2026-08-14. Every Server Action, page, Route Handler and MCP tool now authorizes per project through `lib/project-access.ts` before its first database read (session resolution stays in `lib/auth-guard.ts`). See Authentication & Authorization above.
- **`Node.sectionId` cross-screen validation** (Phase 2 carry-forward) — re-implemented in `lib/actions/spec-detail.ts:saveSpecDetail()`, which confirms a selected section belongs to the same screen before updating.

Earlier Phase 2 findings (implicit `revalidatePath`-only freshness on `/[locale]`, and missing `Node`/`Section` indexes) were fixed in Phase 2 before that doc was written: `/[locale]/page.tsx` has `export const dynamic = 'force-dynamic'`, and `schema.prisma` has `@@index([screenId])` on `Section`/`Node` and `@@index([sectionId])` on `Node`. Not carry-forward items.

## Code Organization Conventions

- **Server-only code:** `lib/{prisma,auth,build-bundle}.ts` — imported only from Server Actions/pages
- **Client components:** `'use client'` at top; import shared types from `@canonspec/shared`
- **Server Actions:** `lib/actions/*.ts` — named exports, called from form `action="..."` or direct invocation
- **Types:** Share via `@canonspec/shared` (re-exports SpecBundle) or app-local `src/types/`
- **Prisma client:** Always use the singleton from `lib/prisma.ts` (not `new PrismaClient()` directly) to avoid connection leaks
- **Pure logic lives in `packages/shared`:** decision logic that can be expressed as a pure function (role checks, transition matrices, matching heuristics, diffing) belongs there with a Vitest suite, because `apps/web` has no unit-test runner. Enforcement that needs the database stays in the action.
- **Every mutate action opens with a guard pair:** per-project `authorize`/`tryAuthorize` first (lib/project-access.ts), then `assertScreenEditable(screenId)` as the first statement *inside* the write transaction.

The full set of conventions, including the DTO boundary and concurrency patterns, is in [code-standards.md](./code-standards.md).

## Deployment Notes

No deployment pipeline exists yet — the app runs locally against the docker-compose stack. The target shape, and the constraints that fix it:

- **Hosting:** on-prem / private datacenter. GitHub OAuth sign-in works from a private network because the browser, not the server, talks to GitHub; the callback URL must resolve on the internal host.
- **Database:** Postgres 17, same major version as dev. The pgadmin container in `docker-compose.yml` is a local convenience only and must not be part of a deployed stack.
- **Image storage:** design PNGs are written to `uploads/<screenId>/<designId>.png` under `process.cwd()`, outside `public/`, and served only through the authenticated route `api/screens/[screenId]/designs/[designId]/background`. On-prem this becomes internal blob storage / private NFS — never S3 or any cloud bucket, since design files are NDA-bound.
- **Deployment must preserve `uploads/`** as durable state alongside the database. A container rebuild that drops it leaves every `Design` row pointing at a missing background, and re-import is the only recovery.
- **Secrets to provision:** `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, `ADMIN_GITHUB_LOGINS`, `FIGMA_TOKEN_ENCRYPTION_KEY`, `DATABASE_URL`. `ALLOW_DEV_AUTH_FALLBACK` must be unset in production (it is inert outside `NODE_ENV=development`, but leaving it set is a trap for the next reader). Rotating `FIGMA_TOKEN_ENCRYPTION_KEY` invalidates every stored Figma PAT — users must re-enter them.
- **Build/CI:** none configured. `pnpm build` (which builds the viewer package first) and `pnpm test` are the checks to wire up when a pipeline is added.
