# UI refresh, step 1: English default + language choice at project creation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The web app falls back to English instead of Vietnamese, and new projects default to English-only while the web create-project form lets the creator pick the spec languages and the primary one.

**Architecture:** `next-intl` routing gets `defaultLocale: 'en'` (browser-language detection unchanged). New-project language defaults live in `packages/shared/spec-languages.ts` and are applied in `createProjectCore`, the single creation path for the web form, MCP `create_project` and the CLI. The Prisma column defaults are not touched. The form gets a small client component that edits an ordered language list plus a primary language and posts them as hidden inputs. Its state transitions are pure functions with unit tests.

**Tech Stack:** Next.js 16 App Router, next-intl 4, Prisma, Vitest (`test:unit` against the real unit-test Postgres), Playwright MCP suite (`test:mcp`).

**Spec:** `docs/superpowers/specs/2026-11-15-web-app-ui-refresh-design.md` (section "Bước 1"). Steps 2–4 get their own plans.

## Global Constraints

- Vietnamese and Japanese stay selectable, both as UI locales and as spec languages. Nothing is removed.
- Existing projects' `languages` / `primaryLanguage` are never changed. No migration.
- Prisma defaults `languages @default(["vi","en","ja"])` / `primaryLanguage @default("vi")` stay as they are (the spec explains why).
- MCP `create_project` and the CLI get no new inputs. They inherit the English default through `createProjectCore`.
- Language validation goes through the existing `validateProjectLanguages` (`packages/shared/spec-languages.ts`). Do not add a second rule set.
- Every user-visible string goes into all three `apps/web/messages/{en,vi,ja}.json` files.
- `test:unit` and `test:mcp` share a database. Never run them at the same time. A unit run on this machine has 12 known failures (11 in `instance-backup/roundtrip.test.ts`, 1 in `usage/registry-drift.test.ts`), and "pass" means no new failures beyond those.

## Review Focus

1. **A form post with no language fields** (an old cached form, or JS disabled before hydration) must still create a project, with `['en']` / `'en'`, not fail. Test: Task 2 "createProject with no language fields".
2. **A primary language that is not in the posted list** (a tampered form) must be rejected without creating a project. Test: Task 1 "rejects a primary outside the list".
3. **`languages` given without `primaryLanguage`** must use the first language as primary, not `'en'`, because `'en'` may not be in the list. Test: Task 1 "primary defaults to the first chosen language".
4. **Removing the primary language in the form** must be impossible: the list can never become empty and never lose its primary. Test: Task 3 `removeLanguage` cases.
5. **A browser with `Accept-Language: vi`** must still get `/vi` on a first visit, and one with `fr` must get `/en`. Test: Task 4 middleware cases.

---

### Task 1: New-project language defaults and validation in `createProjectCore`

**Files:**
- Modify: `packages/shared/spec-languages.ts`: add constants next to `DEFAULT_SPEC_LANGUAGES`.
- Modify: `packages/shared/__tests__/spec-languages.test.ts`
- Modify: `apps/web/src/lib/spec-write/projects-core.ts`
- Test: `apps/web/tests/unit/spec-write/projects-core.test.ts`

**Interfaces:**
- Produces (shared, exported through `@screen-spec/shared` index the same way `DEFAULT_SPEC_LANGUAGES` is):
  - `NEW_PROJECT_SPEC_LANGUAGES: readonly string[] = ['en']`
  - `NEW_PROJECT_PRIMARY_SPEC_LANGUAGE = 'en'`
  - A doc comment saying these are what a project created today starts with, while `DEFAULT_*` stays the legacy backfill and the DB column default.
- Produces (web):
  - `CreateProjectInput` gains `languages?: string[]` and `primaryLanguage?: string`.
  - `CREATE_PROJECT_ERROR.invalidLanguages = 'Choose at least one supported language, and make the primary language one of them.'`
- Resolution rule, in this order:
  - Neither field given → `NEW_PROJECT_*`.
  - `languages` given, `primaryLanguage` absent → primary = `languages[0]`.
  - `primaryLanguage` given, `languages` absent → languages = `[primaryLanguage]`.
  - Then `validateProjectLanguages`. On failure → `{ success: false, error: CREATE_PROJECT_ERROR.invalidLanguages }`, before any write.

- [ ] **Step 1: Write the failing shared test.** In `spec-languages.test.ts`, add `it('new projects start English-only, and that config is valid')`. It asserts `NEW_PROJECT_SPEC_LANGUAGES` equals `['en']`, `NEW_PROJECT_PRIMARY_SPEC_LANGUAGE` is `'en'`, and `validateProjectLanguages({ languages: [...NEW_PROJECT_SPEC_LANGUAGES], primaryLanguage: NEW_PROJECT_PRIMARY_SPEC_LANGUAGE })` equals `{ ok: true }`.
- [ ] **Step 2: Write the failing core tests** in `projects-core.test.ts`. Each reads the row back with `prisma.project.findUniqueOrThrow`:
  - `'defaults a new project to English only'`: no language fields → `languages` `['en']`, `primaryLanguage` `'en'`.
  - `'stores the chosen languages in order with the chosen primary'`: `{ languages: ['vi','en','ja'], primaryLanguage: 'vi' }` → exactly that.
  - `'primary defaults to the first chosen language'`: `{ languages: ['ja','en'] }` → primary `'ja'`.
  - `'rejects a primary outside the list'`: `{ languages: ['en'], primaryLanguage: 'vi' }` → `{ success: false, error: CREATE_PROJECT_ERROR.invalidLanguages }`, and `prisma.project.count()` is `0`.
  - `'rejects an unknown code'`: `{ languages: ['en','xx'] }` → the same error, with count `0`.
  - `'rejects duplicate codes'`: `{ languages: ['en','en'] }` → the same error.
  - `'rejects an empty list'`: `{ languages: [] }` → the same error.
- [ ] **Step 3: Run them and watch them fail.** Run `pnpm --filter @screen-spec/shared test -- spec-languages` and `pnpm --filter web test:unit -- tests/unit/spec-write/projects-core.test.ts`. Expected: FAIL (missing exports, and `languages` comes back as `['vi','en','ja']`).
- [ ] **Step 4: Implement.** Add the constants and export them from the shared index. In `createProjectCore`, resolve and validate after the name check and before `resolveCreationTeam`. Pass `languages` and `primaryLanguage` into `tx.project.create({ data })`.
- [ ] **Step 5: Run both commands again.** Expected: PASS. Then run `pnpm typecheck` from the repo root. Expected: no errors.
- [ ] **Step 6: Commit** with message `feat(projects): new projects default to English, creator may choose languages`.

### Task 2: Server action reads the language fields from the form

**Files:**
- Modify: `apps/web/src/lib/actions/projects.ts`
- Test: `apps/web/tests/unit/actions/projects.test.ts` (new). Copy the mock header from `tests/unit/actions/project-settings.test.ts` (mocks for `next/cache` and `@/lib/auth-guard`, plus `actorRef`).

**Interfaces:**
- Consumes: `createProjectCore` input from Task 1.
- Form contract that Task 3 produces:
  - One hidden `<input name="languages">` per chosen code, in order. Read with `formData.getAll('languages')`.
  - One hidden `<input name="primaryLanguage">`.
  - Absent or empty fields are passed as `undefined`, so the core default applies.

- [ ] **Step 1: Write the failing tests.**
  - `'createProject with no language fields gets the English default'`: a `FormData` with only `name` → the created project has `['en']` / `'en'`.
  - `'createProject passes chosen languages and primary through'`: `languages` = `vi`, `en` (appended twice) and `primaryLanguage` = `vi` → the row matches.
  - `'createProject surfaces an invalid language choice as an error'`: `languages` = `en`, `primaryLanguage` = `vi` → it rejects with `CREATE_PROJECT_ERROR.invalidLanguages`.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- tests/unit/actions/projects.test.ts`. Expected: FAIL on the second test (the languages are ignored).
- [ ] **Step 3: Implement.** Read `getAll('languages')`, map to strings, and drop empty values. If nothing is left, pass `undefined`. Read `primaryLanguage` the same way.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** with message `feat(projects): create-project action accepts spec languages`.

### Task 3: Language field in the create-project form

**Files:**
- Create: `apps/web/src/lib/new-project-languages.ts` (pure state transitions, no React)
- Create: `apps/web/src/components/new-project-languages-field.tsx` (`'use client'`)
- Modify: `apps/web/src/app/[locale]/page.tsx`: render the field inside the existing create form, between the team `<select>` and the submit button.
- Modify: `apps/web/messages/en.json`, `vi.json`, `ja.json`, all under `ProjectsPage`.
- Test: `apps/web/tests/unit/new-project-languages.test.ts`

**Interfaces:**
- Consumes: `NEW_PROJECT_*`, `SPEC_LANGUAGES`, `specLanguageLabel`, `ProjectLanguageConfig` from `@screen-spec/shared`.
- Produces, in `new-project-languages.ts`:
  - `initialNewProjectLanguages(): ProjectLanguageConfig`, which returns `{ languages: ['en'], primaryLanguage: 'en' }`.
  - `addLanguage(c: ProjectLanguageConfig, code: string): ProjectLanguageConfig`: appends. Returns `c` unchanged for a duplicate or an unknown code.
  - `removeLanguage(c, code)`: returns `c` unchanged when `code` is the primary or the only language.
  - `makePrimary(c, code)`: returns `c` unchanged when `code` is not in the list. Order is kept.
- Produces: `<NewProjectLanguagesField />` with no props. It renders the chosen languages as rows of label + "Primary" tag or a "Make primary" button + a remove button (hidden on the primary row). It uses the existing `Picker` (`@/components/ui/picker`) for "+ Add language", listing `SPEC_LANGUAGES` not yet chosen. It emits the hidden inputs from the Task 2 form contract.
- Copy keys under `ProjectsPage`. English values are fixed. vi/ja are translations of these.
  - `specLanguages`: "Spec languages"
  - `specLanguagesHint`: "Languages your specs are written in. You can change this later in project settings."
  - `addSpecLanguage`: "Add language"
  - `primaryLanguageTag`: "Primary"
  - `makePrimaryLanguage`: "Make primary"
  - `removeSpecLanguage`: "Remove {language}"

- [ ] **Step 1: Write the failing tests** in `new-project-languages.test.ts`:
  - The initial state is `['en']` / `'en'`.
  - `addLanguage` appends `'vi'` after `'en'`, and ignores `'en'` (duplicate) and `'xx'` (unknown).
  - `removeLanguage` removes a non-primary language.
  - `removeLanguage` refuses the primary.
  - `removeLanguage` refuses the last language.
  - `makePrimary('vi')` on `['en','vi']` gives primary `'vi'` with order unchanged.
  - `makePrimary('ja')` when `'ja'` is absent changes nothing.
  - Every result passes `validateProjectLanguages`: check it in a loop over all cases.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- tests/unit/new-project-languages.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the four functions.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Implement the component and wire it into the form.** Add the six keys to all three message files. The popover is `w-[min(20rem,…)]`. If the list makes it cramped, widen it to `24rem`.
- [ ] **Step 6: Typecheck and lint.** Run `pnpm typecheck && pnpm lint` from the repo root. Expected: clean.
- [ ] **Step 7: Commit** with message `feat(projects): choose spec languages when creating a project`.

### Task 4: English becomes the fallback UI locale

**Files:**
- Modify: `apps/web/src/i18n/routing.ts`: set `locales: ['en', 'vi', 'ja']` and `defaultLocale: 'en'`.
- Modify: `apps/web/src/components/language-switcher.tsx`, only if its option order should follow `routing.locales` (it already does, so no change is expected).
- Test: `apps/web/tests/unit/i18n/routing.test.ts` (new)

**Interfaces:**
- Consumes: `routing` from `@/i18n/routing`, and the default export of `@/proxy`.
- Leaves unchanged: the MCP link builders (`pickUrlLocale(…, routing.defaultLocale)` in `diff-tools.ts`, `related-tools.ts`, `search-tools.ts`) and `build-bundle.ts` chrome. They follow the new default on their own.

- [ ] **Step 1: Write the failing tests.**
  - `'falls back to English'`: `routing.defaultLocale` is `'en'`, and `routing.locales` contains `'vi'` and `'ja'`.
  - Middleware cases, using a `NextRequest` built for `http://localhost/`:
    - Header `accept-language: vi-VN,vi;q=0.9` → the redirect `location` ends with `/vi`.
    - Header `accept-language: fr-FR` → it ends with `/en`.
    - No header → it ends with `/en`.
    - A `NEXT_LOCALE=ja` cookie together with `accept-language: vi` → it ends with `/ja`.
  - If calling the proxy directly in Vitest needs Next's runtime and won't run, keep only the first test, and do the four middleware cases by hand in Task 5 with `curl -sI -H 'Accept-Language: …' http://localhost:3412/`.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- tests/unit/i18n/routing.test.ts`. Expected: FAIL (`'vi'` is not `'en'`).
- [ ] **Step 3: Change `routing.ts`.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Run the full unit suite** with `pnpm --filter web test:unit`. Expected: only the 12 known failures. For any new failure, check whether its expectation encodes the old *default* locale (a `/vi/` URL that no test input asked for). If it does, update the expectation to `/en/`. If the test passed `'vi'` explicitly, it is a real regression: stop and investigate.
- [ ] **Step 6: Run the MCP suite**, and only after the unit run has finished: `pnpm --filter web test:mcp`. Expected: pass. Handle failures with the same rule. A test that creates a project through `create_project` and then writes Vietnamese content may now see "not written": fix it in the test's setup by setting the project's languages through Prisma, never by changing the default.
- [ ] **Step 7: Commit** with message `feat(i18n): English is the fallback UI locale`.

### Task 5: Manual check and spec note

**Files:**
- Modify: `docs/design-system.md`. The "Typography" bullet says "the app is vi/en/ja". Make it "en (default)/vi/ja".

- [ ] **Step 1: Start an isolated dev server.** Run `pnpm --filter @screen-spec/viewer build`, then from `apps/web` start `ALLOW_DEV_AUTH_FALLBACK=1 DATABASE_URL=<UNIT_TEST_DATABASE_URL from tests/unit/support/db.ts> pnpm exec next dev -p 3412`. Never point it at the dev DB `screenspec`.
- [ ] **Step 2: Check it in a browser.**
  - Open `http://localhost:3412/` in a fresh profile with an English browser language. The URL should become `/en` and the UI should be English.
  - Switch to Tiếng Việt and reload. It should stay on `/vi`.
  - Open "New project". The language field should show English as primary.
  - Add Tiếng Việt, make it primary, and remove English. The project should be created with `['vi']` / `'vi'`. Confirm in its Settings → Languages page.
  - Create another project without touching the field. It should be English-only.
- [ ] **Step 3: Sweep hardcoded Vietnamese UI strings.** From `apps/web`, run `grep -rnP '[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđĐ]' src --include='*.tsx' | grep -vP ':\s*(//|\*|/\*|\{/\*)'`. Any hit that is rendered text (not a comment, and not a language's own name like `LOCALE_LABELS`) moves to a `messages` key in all three files. Commit those moves separately with message `fix(i18n): move hardcoded Vietnamese UI strings to messages`. Strings in `src/lib/mcp/**` are out of scope: per the spec, MCP output is a later round.
- [ ] **Step 4: Update `docs/design-system.md`** and commit with message `docs: English is the default UI locale`.
- [ ] **Step 5: Stop the dev server.**
