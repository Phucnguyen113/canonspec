# Project Roadmap

What is shipped, what is open, and what was deliberately deferred. Source of truth for the
detail is `plans/` — this file is the index across those nine plan directories.

Last reconciled with the code: **2026-09-03**.

## Shipped

| Capability | Shipped | Where |
|-----------|---------|-------|
| De-risk spike — froze the `SpecBundle` contract, proved Figma extraction and spotlight rendering | 2026-07-11 | `spike/`, `packages/shared/specbundle.schema.ts` |
| Foundation: Next.js 16 app, Prisma data model, vi/en/ja routing | 2026-07 | `apps/web`, `prisma/schema.prisma` |
| Figma import + node curation | 2026-07 | `lib/figma/`, `packages/shared/extract.ts` |
| Table scale / node collapse handling | 2026-07-11 plan | `packages/viewer`, `packages/shared` |
| Spec authoring via the editor inline (spec-first pivot: candidate pool + click-to-create) | 2026-08-07 | `components/authoring-board.tsx`, `lib/actions/spec-detail.ts` |
| Multi-design per screen | 2026-08-07 | `Design` model, `lib/actions/designs.ts` |
| Curate UI/UX overhaul (full-width resizable board, Figma-style zoom/pan) | 2026-08-11 | `components/authoring-board.tsx`, `lib/canvas-transform.ts` |
| SpecViewer engine — explore + table modes, spotlight, i18n | shipped | `packages/viewer` |
| Export artifact — one self-contained HTML per screen, zero network requests | shipped | `lib/export/`, Playwright regression test |
| Excel import v2 — bulk spec items with auto-matching and idempotent re-import | 2026-08-12 | `packages/shared/{parse,match-items,import-plan}.ts`, `lib/excel/import.ts` |
| Figma import reachability fixes | 2026-08-12 | `lib/figma/client.ts` |
| Design drift detection (detect-only) | 2026-08-12 | `packages/shared/diff-snapshot.ts`, `lib/actions/design-drift.ts` |
| Re-sync apply + anchor reconciliation ("Update from Figma") | 2026-08-13 | `packages/shared/reconcile.ts`, `lib/actions/design-resync.ts` |
| Completeness dashboard | 2026-08-13 | `packages/shared/completeness.ts` |
| Auth: GitHub OAuth, gating every entry point (sign-in membership moved from an env allowlist to the database in phase 3) | 2026-08-14 | `lib/auth.ts`, `lib/auth-guard.ts` |
| RBAC: editor / reviewer / admin + `/admin/users` | 2026-08-14 | `packages/shared/rbac.ts`, `lib/actions/admin-users.ts` |
| Review gate (draft → review → approved) + approved-screen lock + node comments | 2026-08-14 | `packages/shared/review-transition.ts`, `lib/screen-editable.ts` |
| Spec version history: full-state revisions, pairwise diff, restore | 2026-08-17 | `packages/shared/loc-diff.ts`, `components/spec-history.tsx` |
| Project detail: collapsible duplicate-rules panel, screen search + completeness filters | 2026-09-03 | `components/screen-list.tsx`, `lib/screen-list-filter.ts` |

## Open

**Figma node-id stability measurement** — `plans/2026-08-12-figma-design-drift/` Phase 1 measured
4 of 6 designer operations before the Figma token hit its rate limit (~4.6 days of budget). The
remaining two are unmeasured. This does not block anything shipped: drift detection and re-sync
report and reconcile what changed regardless. It is input to a future reconciliation round that
would decide changes automatically.

**Diagram & scale** — `plans/2026-07-11-interactive-screen-spec/phase-08-diagram-scale.md` is a
roadmap stub only: no design, no acceptance criteria. Revisit after the v1 workflow has real
usage.

**Project detail page loads every node of every screen** — the screens page computes
completeness server-side over `project.screens[].nodes`, so a project with 50 screens of ~50
items reads ~2500 rows on each visit. The 2026-09-03 search/filter work deliberately left this
alone and filters in memory instead, because it is not slow at current sizes. Thresholds for
moving filtering and pagination server-side: a project past ~100 screens, or the page taking
over a second to first paint. `filterScreens` in `lib/screen-list-filter.ts` is a pure function
over a flat row shape, so the UI does not need rewriting when that happens — only where the
state is read from and where the filtering runs.

**Carry-forward gaps** (detail in [system-architecture.md](./system-architecture.md) → Known
Carry-forward Issues):

- No UI for merging two spec items.
- Section CRUD is create-only — no rename, no delete.

**Deployment** — nothing is deployed and no CI exists. `pnpm build` and `pnpm test` are the
checks to wire up; the on-prem constraints (internal blob storage for `uploads/`, private
hosting, NDA-bound designs) are recorded in `system-architecture.md` → Deployment Notes.

## Deliberately out of scope

These were considered and cut, not forgotten:

- **Bulk multi-screen operations** — out of v1 scope per the master plan.
- **Configurable spec columns** — out of v1 scope; the column set is fixed by the frozen bundle
  contract.
- **Automatic translation** of spec content — authors provide all three languages by hand.
- **Cloud hosting or cloud blob storage** — excluded by the NDA constraint on client designs, not
  by cost.
- **Comments in exports** — internal discussion must never reach a client artifact; enforced by
  a regression test.
- **Gating export on approval** — export stays open at any status so drafts can be shared early;
  approval gates mutations only.

## Plan directories

| Plan | Status |
|------|--------|
| `2026-07-11-interactive-screen-spec` (master) | In progress — Phases 1–6 complete, 7 expanded into its own plan, 8 a stub |
| `2026-07-11-table-scale-node-collapse` | Completed |
| `2026-08-07-multi-design-per-screen` | Completed |
| `2026-08-07-spec-first-authoring` | Mostly done — Excel phase superseded by `excel-import-v2` |
| `2026-08-11-curate-uiux-overhaul` | Done |
| `2026-08-12-excel-import-v2` | Completed |
| `2026-08-12-figma-design-drift` | In progress — P2/P3 done, P1 spike partial |
| `2026-08-12-figma-import-reachability` | Completed |
| `2026-08-13-audit-collaboration` | Completed — re-sync, completeness, auth, RBAC, review gate, version history |
