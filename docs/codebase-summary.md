# Codebase Summary

A file-level map of the repo: what each part is for, and where to start reading for a given
task. Architecture and rationale live in [system-architecture.md](./system-architecture.md);
conventions live in [code-standards.md](./code-standards.md).

## What this application does

Figma frame → curated spec items anchored to regions of a design image → multilingual
(vi/en/ja) spec content in Postgres → an interactive Preact viewer (click a region, see its
spec, rest of the image dims) → a single self-contained HTML file handed to a client. Plus the
workflow around that: role-based access, a review gate, per-item comments, and version history.

## Layout at a glance

| Path | Role | Size |
|------|------|------|
| `apps/web/` | The Next.js 16 App Router application — pages, Server Actions, Prisma schema | ~7.8k LOC |
| `packages/shared/` | Frozen `SpecBundle` contract + all pure decision logic, Vitest-covered | 1.8k LOC + 1.6k test LOC |
| `packages/viewer/` | Preact SpecViewer engine, built by Vite for both the app and exports | 1.1k LOC + 261 test LOC |
| `spike/` | Throwaway de-risk scripts and Figma fixtures. **Not built, not tested, not imported** | ~650 LOC |
| `plans/` | Nine plan directories: phases, decisions, implementation logs | — |
| `docs/` | This documentation set + `journals/` session notes | — |

## `apps/web` — the application

### Routes (`src/app/`, 14 entry points)

| Route | Purpose |
|-------|---------|
| `[locale]/page.tsx` | Project list / home. `force-dynamic` so new projects appear immediately |
| `[locale]/projects/[projectId]/page.tsx` | Screens in a project + completeness dashboard |
| `[locale]/projects/[projectId]/screens/new/page.tsx` | Create a screen |
| `.../screens/[screenId]/curate/page.tsx` | **The main authoring surface** — the board where spec items are created, anchored, and written |
| `.../screens/[screenId]/import/page.tsx` | Designs manager: Figma import, drift check, re-sync |
| `.../screens/[screenId]/import-excel/page.tsx` | Bulk spec-item import from an `.xlsx` sheet |
| `.../screens/[screenId]/view/page.tsx` | The viewer, as the app renders it |
| `.../screens/[screenId]/export/page.tsx` | Export page (warns if the screen is not approved) |
| `.../screens/[screenId]/export/download/route.ts` | Streams the self-contained HTML artifact |
| `[locale]/settings/figma-token/page.tsx` | Save/clear the signed-in user's own Figma PAT |
| `[locale]/admin/users/page.tsx` | Role management (admin only) |
| `[locale]/admin/usage/page.tsx` | Product analytics: used-vs-unused per surface (MCP tools/prompts, actions, pages), admin only (2026-09-08) |
| `api/screens/[screenId]/designs/[designId]/background/route.ts` | Authenticated design-image serving — the reason images are not in `public/` |
| `api/auth/[...nextauth]/route.ts` | NextAuth handler |

### Server Actions (`src/lib/actions/`, 15 modules)

- **Authoring:** `projects.ts`, `screens.ts`, `sections.ts` (create-only), `spec-items.ts`
  (create/delete/confirm/re-anchor/unanchor), `spec-detail.ts` (`saveSpecDetail` — the main
  write path for spec content)
- **Figma:** `figma-token.ts` (PAT, encrypted at rest), `figma-import.ts`, `designs.ts`,
  `design-drift.ts` (detect changes), `design-resync.ts` (apply + reconcile anchors)
- **Excel:** `excel-import.ts` (thin action over `lib/excel/import.ts`)
- **Collaboration:** `review.ts` (`transitionScreenStatus`), `comments.ts`,
  `spec-revisions.ts` (list/restore), `admin-users.ts` (`updateUserRole`)

### Supporting `src/lib/`

`auth.ts` + `auth-guard.ts` (the single authorization door) · `prisma.ts` (client singleton) ·
`screen-editable.ts` (approved-screen lock) · `build-bundle.ts` (DB → `SpecBundle`) ·
`export/{build-html,render-html}.ts` (artifact assembly) · `figma/{client,token}.ts` ·
`excel/import.ts` (DB layer for idempotent import) · `canvas-transform.ts` (zoom/pan math) ·
`{node,candidate,review,spec-revision}-dto.ts` (the client boundary) · `review-gate-labels.ts`

### Components (`src/components/`, 14 files, ~3.5k LOC)

`authoring-board.tsx` (~the largest surface) and `design-manager.tsx` carry most of the
interaction weight; `spec-form-modal.tsx` hosts `comment-thread.tsx` and `spec-history.tsx`;
`review-gate-panel.tsx` appears in both the curate and view headers; `viewer-mount.tsx` is the
React↔Preact boundary.

### Data (`prisma/`)

19 models, 20 migrations. Core chain: `Project → Screen → Design → Node → Spec`, with
`Project` also owning `SharedSpec` for reuse (2026-08-29). `Section` groups nodes, `FigmaSnapshot`/`FigmaCandidate` hold the importable candidate pool, and `SpecRevision`/`ReviewEvent`/`NodeComment` cover history and collaboration.
`User`/`Account`/`Session`/`VerificationToken` are NextAuth's, plus `FigmaCredential` for
per-user PATs and `ApiKey` for machine clients. `UsageEvent` (2026-09-08) is the append-only
product-analytics log, deliberately FK-less so it outlives whatever it describes.

## `packages/shared` — contract + pure logic

`specbundle.schema.ts` is the **frozen** contract shared by the app, the viewer, and every
already-exported HTML file. Everything else here is a pure function with a Vitest suite:

| Module | Decides |
|--------|---------|
| `extract.ts` | Which Figma nodes become candidates |
| `rank-candidates.ts`, `pick-targets.ts` | What a click on the design image should offer |
| `match-items.ts`, `parse.ts`, `type-mapping.ts`, `import-plan.ts` | Excel → spec items, idempotently |
| `diff-snapshot.ts` | What changed in Figma since import (detect) |
| `reconcile.ts` | What each anchored node becomes after a re-sync (apply) |
| `rbac.ts`, `auth-allowlist.ts` | Who may do what (`rbac.ts`); `auth-allowlist.ts` matches `ADMIN_GITHUB_LOGINS`, the first-admin bootstrap. Who may sign in is decided from the database (`apps/web/src/lib/org-sign-in.ts`) |
| `review-transition.ts` | Which review-gate transitions are legal for a role |
| `loc-diff.ts` | How two spec revisions differ, per language |
| `completeness.ts` | Per-screen spec completeness counts |

## `packages/viewer` — the SpecViewer engine

Preact, built by Vite into two outputs: `dist/viewer.js` (imported by `apps/web`) and
`dist/viewer.iife.js` (inlined into exported HTML) — one engine, two delivery paths, which is
why the export can be interactive with zero network requests. `App.tsx` holds the mode switch;
`modes/explore.tsx` is click-to-spotlight, `modes/table.tsx` is the spec table;
`hit-test.ts` / `scale.ts` / `spotlight.ts` are the pure geometry, all unit-tested.

## Where to start

| Task | Read first |
|------|-----------|
| Change authoring behavior | `components/authoring-board.tsx` → `lib/actions/spec-items.ts` → `lib/actions/spec-detail.ts` |
| Change what appears in the viewer or an export | `lib/build-bundle.ts` → `packages/shared/specbundle.schema.ts` → `packages/viewer/src/App.tsx` |
| Touch Figma import / drift / re-sync | `lib/figma/client.ts` → `packages/shared/{extract,diff-snapshot,reconcile}.ts` → `lib/actions/design-resync.ts` |
| Add or change a permission | `packages/shared/rbac.ts` → `lib/auth-guard.ts` → the action in question |
| Work on the review gate | `packages/shared/review-transition.ts` → `lib/actions/review.ts` → `lib/screen-editable.ts` |
| Add a database field | `prisma/schema.prisma` → the matching `lib/*-dto.ts` → `lib/build-bundle.ts` if it should reach the viewer |

## Things that surprise newcomers

- **`spike/` is dead weight on purpose.** Phase 1 de-risk scripts plus large Figma JSON
  fixtures, kept for reference; nothing imports it and it is outside the pnpm workspace build.
- **Two unrelated localization systems.** `next-intl` for UI chrome, JSONB `Loc` fields for spec
  content. They never meet.
- **`apps/web` has no unit tests** — one Playwright test, and that is by design. Logic that
  needs testing moves to `packages/shared`.
- **The viewer must be built before the app runs.** `pnpm dev` does it for you; `pnpm --filter
  web dev` does not.
- **Design images live outside `public/`** in `uploads/` (gitignored) and are served only
  through an authenticated route, because they are NDA-bound client designs.
