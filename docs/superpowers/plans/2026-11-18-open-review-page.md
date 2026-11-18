# Open the Right Canonspec Page for Review: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a design push or a spec change that needs a person's eyes, the agent opens the related Canonspec page itself: compare page after a replace, the screen's board otherwise. It works signed in on local mode, and in team mode.

**Architecture:** The server adds app links to `create_design_from_html` / `replace_design_html` results (`url` per design) and to `get_screen_spec` (`screenUrl`), built with the existing `appUrlBase()` + shared URL helpers. The CLI gains `canonspec ui --open --to <url>`, which passes the page as `callbackUrl` to the existing `/api/local-session` sign-in. The kit's `spec-driver` gets one section on how to open a page; `spec-design` and `spec-authoring` use it at hand-off. A light trial adds three eval scenarios to the existing fake-MCP harness.

**Tech Stack:** TypeScript (Next 16 app, vitest), zod MCP schemas, Node ESM CLI (`node:test`), Markdown skills, the kit's eval harness (`apps/canonspec-kit/canonspec/evals`).

**Spec:** `docs/superpowers/specs/2026-11-18-open-review-page-design.md`

> Note (merge, 2026-11-18): master added its own scenario 20, so this plan's scenarios 20, 20b and 21 were renamed 21, 21b and 22.

## Global Constraints

- Links are built only from `appUrlBase()` (`NEXTAUTH_URL` origin + `NEXT_PUBLIC_BASE_PATH`) and `pickUrlLocale(...)`, the same way item links are. The skill never builds a URL itself.
- Links are added outside `contentFingerprint` (deployment config, not content), like the item `url`.
- The local UI token never appears in stdout, argv or the chat. `--to` keeps the `--open` behaviour: a private redirect file, only the plain address printed.
- The pre-push preview stays the repository HTML file. No tab is opened before the developer approved a push.
- At most one tab per hand-off.
- No new web pages; only `curate`, `curate?design=` and `designs/<id>/compare` are linked.
- Older servers return no `url`: the skill then writes the screen's name in the chat as today. It never guesses a link.

## Review Focus

1. **`NEXTAUTH_URL` missing on a server.** `parseAppUrlBase` throws. A design push that already committed must still return success, just without `url`. An error after the write would make the agent retry a write that happened. Test in Task 2.
2. **`--to` given a foreign origin or a protocol-relative path** (`https://evil.example/x`, `//evil.example`). It is reduced to path + query; the server's `safeCallback` still validates it. Test in Task 3.
3. **A replace that both replaced one design and created a new section.** Each design gets its own `url` (compare vs board). The skill opens one tab (the screen's board) and lists the other links. Test in Task 2 (server side); scenario check in Task 5.
4. **A read-only or backend-only turn in a repository with `.canonspec.json`.** Nothing is opened. Scenario 21 in Task 5.
5. **A project whose primary language is not a UI locale** (e.g. `ko`). The link falls back to the default UI locale, never a 404 route. Test in Task 1.

---

### Task 1: Shared screen and compare link helpers

**Files:**
- Modify: `packages/shared/item-url.ts`
- Test: `packages/shared/__tests__/item-url.test.ts`

**Interfaces:**
- Consumes: `AppUrlBase`, `UiLocale` (already in the file).
- Produces:
  - `screenBoardPath(link: { projectId: string; screenId: string; locale: UiLocale; designId?: string }): string` → `/<locale>/projects/<p>/screens/<s>/curate` plus `?design=<d>` when `designId` is given.
  - `designComparePath(link: { projectId: string; screenId: string; designId: string; locale: UiLocale }): string` → `/<locale>/projects/<p>/screens/<s>/designs/<d>/compare`.
  - `buildAppUrl(base: AppUrlBase, path: string): string` → `${base.origin}${base.basePath}${path}`. `buildItemUrl` is rewritten to call it.
  - Every id segment goes through `encodeURIComponent`, like `itemPath`.

- [ ] **Step 1: Write the failing tests** in `item-url.test.ts`, `describe('screen and compare links')`:
  - `screenBoardPath({ projectId: 'p1', screenId: 's1', locale: 'en' })` === `'/en/projects/p1/screens/s1/curate'`
  - with `designId: 'd 1'` === `'/en/projects/p1/screens/s1/curate?design=d%201'`
  - `designComparePath({ projectId: 'p1', screenId: 's1', designId: 'd1', locale: 'vi' })` === `'/vi/projects/p1/screens/s1/designs/d1/compare'`
  - `buildAppUrl({ origin: 'https://x.dev', basePath: '/canonspec' }, '/en/a')` === `'https://x.dev/canonspec/en/a'`
  - `pickUrlLocale('ko', 'en')` === `'en'` (Review Focus 5; one line if not already covered)
  - the existing `buildItemUrl` tests still pass unchanged
- [ ] **Step 2: Run, expect FAIL:** `pnpm --filter @canonspec/shared test -- item-url` → "screenBoardPath is not a function"
- [ ] **Step 3: Implement** the three functions in `item-url.ts`; export them from `packages/shared/index.ts` if `item-url` exports go through it (check how `buildItemUrl` is exported and follow it).
- [ ] **Step 4: Run, expect PASS:** `pnpm --filter @canonspec/shared test -- item-url` and `pnpm --filter @canonspec/shared typecheck`
- [ ] **Step 5: Commit:** `feat(shared): screen board and design compare link helpers`

---

### Task 2: Server returns links on design pushes and get_screen_spec

**Files:**
- Modify: `apps/web/src/lib/mcp/design-tools.ts` (`createDesignFromHtmlTool` ~l.168, `replaceDesignHtmlTool` ~l.219, schemas ~l.287–300, descriptions in `describeTool()` and `registerReplaceDesignHtml`)
- Modify: `apps/web/src/lib/mcp/tools.ts` (`getScreenSpecOutputSchema` l.320, `get_screen_spec` handler ~l.417–505, tool description)
- Modify: `packages/shared/render-agent-spec.ts` (`renderAgentSpecMarkdown` options gain `screenUrl?: string`)
- Test: `apps/web/tests/render/mcp-tool.test.ts`, `apps/web/tests/mcp/search-spec.test.ts`, a unit test for the link helper below in `apps/web/tests/unit/` (next to other `lib/mcp` unit tests)

**Interfaces:**
- Consumes: Task 1 helpers; `appUrlBase()` (`@/lib/app-url`); `pickUrlLocale`, `routing.defaultLocale` (`@/i18n/routing`).
- Produces:
  - New file-local helper in `design-tools.ts`: `async function designLinks(screenId: string, designs: { id?: string; action?: 'replaced' | 'created' }[]): Promise<(string | undefined)[]>`. It loads the screen's `projectId` and the project's `primaryLanguage` once and picks the locale with `pickUrlLocale(primaryLanguage, routing.defaultLocale)`. Per design: `action === 'replaced'` → compare link; otherwise board link with `designId`; no `id` → `undefined`. If `appUrlBase()` throws, it returns all `undefined` and logs `[design-tools] no app links: <message>` once. It never throws.
  - Output: each element of `designs` in create and replace results gains `url?: string`. `designOutput` and `sectionResult` gain `url: z.string().optional()`. `preview_design_html` stays without `url` (no real ids yet).
  - `get_screen_spec` `structuredContent.screenUrl: string` (board, no `designId`), built with the same `base` and `urlLocale` as `itemUrls`. In the schema: `screenUrl: z.string().optional()`. Markdown gets one line under the screen header: `Link: <screenUrl>`.
  - Descriptions: create says it "Returns the new designs (id, label, width, height, candidateCount, url: where a person reviews it in the app)…"; replace says `url` is the compare page for a replaced design and the board for a created one; get_screen_spec mentions `screenUrl`.

- [ ] **Step 1: Write failing tests**
  - `tests/render/mcp-tool.test.ts`, in the existing create test: `designs[0].url` matches `/\/projects\/<projectId>\/screens\/<screenId>\/curate\?design=<designs[0].id>$/`.
  - In the "replace keeps a confirmed anchor" test: the replaced design's `url` ends with `/screens/<screenId>/designs/<id>/compare`.
  - New render test "replace that adds a section returns compare for the replaced design and the board for the created one" (Review Focus 3).
  - Unit test for `designLinks` (export it for tests, or test it through the tool with `process.env.NEXTAUTH_URL` deleted): with `NEXTAUTH_URL` unset, the create result is not an error and `designs[0].url` is `undefined` (Review Focus 1). Restore the env afterwards.
  - `tests/mcp/search-spec.test.ts`: `get_screen_spec` JSON has `screenUrl === \`${TEST_BASE_URL}/vi/projects/${S.projectId}/screens/${S.approvedScreenId}/curate\``; markdown contains `Link: ${that}`.
- [ ] **Step 2: Run, expect FAIL:** `pnpm --filter web test:render -- mcp-tool` and `pnpm --filter web test:mcp -- search-spec` (per the worktree setup memory, do not run unit and mcp suites together)
- [ ] **Step 3: Implement** `designLinks` and wire it into both tools after the write succeeds; add `screenUrl` to `get_screen_spec` next to `itemUrls`; pass it to `renderAgentSpecMarkdown`; update schemas and descriptions.
- [ ] **Step 4: Run, expect PASS:** the two commands above, then `pnpm --filter web test:unit` alone, `pnpm --filter @canonspec/shared test`, `pnpm --filter web exec tsc --noEmit`
- [ ] **Step 5: Commit:** `feat(mcp): design pushes and get_screen_spec return the app page to review`

---

### Task 3: CLI `canonspec ui --open --to <url>`

**Files:**
- Modify: `apps/cli/lib/commands.mjs` (`VALUE_FLAGS` ~l.384, `USAGE` l.25–31, `runUi` l.132, `ui` command l.282)
- Modify: `apps/cli/README.md` (the `canonspec ui` row, l.37)
- Test: `apps/cli/tests/commands.test.mjs` (ui block ~l.330)

**Interfaces:**
- Produces:
  - `export function uiCallbackPath(to: string): string`. Parse with `new URL(to, 'http://x.invalid')` and return `pathname + search + hash`. Throw `UsageError('--to needs a page path or an app URL')` when the result does not start with `/` or starts with `//` or `/\`. A full URL from any origin is reduced to its path.
  - `runUi({ paths, version, open, to, ... })`: when `to` is set, the token URL gets `&callbackUrl=${encodeURIComponent(uiCallbackPath(to))}`. `--open` behaviour is otherwise unchanged (private redirect file, only `Opened Canonspec (<plain address>) in your browser, signed in.` printed).
  - `ui` command passes `to: flags.to`. `'to'` added to `VALUE_FLAGS`.
  - USAGE line: `ui [--open] [--to <url>]   Print the link that opens the web UI signed in, or open it (--to: on that page)`.

- [ ] **Step 1: Write failing tests** in the ui block (extend the `ui(paths, open)` helper with a `to` argument):
  - `ui --to <path>` prints `${tokenUrl}&callbackUrl=%2Fen%2Fprojects%2Fp1%2Fscreens%2Fs1%2Fcurate%3Fdesign%3Dd1` for `to = '/en/projects/p1/screens/s1/curate?design=d1'`.
  - `ui --open --to http://127.0.0.1:4567/en/projects/p1/screens/s1/designs/d1/compare`: the redirect file `open-ui.html` contains `callbackUrl=%2Fen%2Fprojects%2Fp1%2Fscreens%2Fs1%2Fdesigns%2Fd1%2Fcompare`; stdout and argv still carry no token.
  - `uiCallbackPath('https://evil.example/x?y=1')` === `'/x?y=1'`; `uiCallbackPath('//evil.example/x')` === `'/x'` (the URL parser reads it as host `evil.example`, path `/x`); `uiCallbackPath('/.//evil.example')` never returns a string starting with `//` (throws `UsageError`) (Review Focus 2).
  - `parseArgs(['ui', '--to'])` throws `--to needs a value`.
- [ ] **Step 2: Run, expect FAIL:** `pnpm --filter canonspec test -- --test-name-pattern=ui`
- [ ] **Step 3: Implement** as above; update USAGE and the README row.
- [ ] **Step 4: Run, expect PASS:** `pnpm --filter canonspec test`
- [ ] **Step 5: Commit:** `feat(cli): canonspec ui --to opens a given page signed in`

---

### Task 4: Kit skills open the page at hand-off, and the fake server mirrors the links

**Files:**
- Modify: `apps/canonspec-kit/skills/spec-driver/SKILL.md` (new section after the connection/config sections)
- Modify: `apps/canonspec-kit/skills/spec-design/SKILL.md` (§7 step 0 outcome, §8 hand-off, one red-flag row)
- Modify: `apps/canonspec-kit/skills/spec-authoring/SKILL.md` (§5 step 4 "Check")
- Modify: `apps/canonspec-kit/canonspec/evals/fake-mcp.mjs` (create/replace results gain `url`; `get_screen_spec` gains `screenUrl`; descriptions copied from Task 2)
- Test: `apps/canonspec-kit/canonspec/tests/skills.test.mjs`, `apps/canonspec-kit/canonspec/tests/fake-mcp.test.mjs`

**Interfaces:**
- Consumes: the fields from Task 2 (`designs[].url`, `screenUrl`) and the CLI flag from Task 3.
- Produces: the `spec-driver` section title **"Opening a Canonspec page for the developer"**, which `spec-design` and `spec-authoring` refer to by that name.

Content the section must carry (wording is the implementer's, in the skills' plain style):
- When: only at a hand-off that asks a person to look at something on Canonspec. Never before the developer approved a push, never for read-only or backend-only work, at most one tab per hand-off.
- Which link: the `url` a result returned. Several designs in one push → the screen's `screenUrl` (from `readScreenSpec`) instead, and the other `url`s listed in the chat.
- How: local mode (`"mode": "local"` in `.canonspec.json`) → `canonspec ui --open --to "<url>"` (full path `~/.canonspec/runtime/node_modules/.bin/canonspec` when `canonspec` is not on PATH). Team mode → `open "<url>"` on macOS, `xdg-open "<url>"` on Linux, `explorer.exe "<url>"` on Windows (the same openers the CLI uses).
- Always also write the link in the chat. The open failed, or the result had no `url` (older server) → the link or the screen's name in the chat only, as before. Never build a link yourself.

`spec-design` §8: first bullet becomes "open the page (spec-driver's *Opening a Canonspec page for the developer*): the compare page after a replace, the board after a create". §7 step 0 outcome ("a person confirms them on the Canonspec web app") → open the board link of that design. New red-flag row: `| "I'll just tell them to open Canonspec" | Open the page the push returned; say what to look at there. |`

`spec-authoring` §5 step 4: when this screen's items or AC were written in this step, open `screenUrl` (same section) with the report.

- [ ] **Step 1: Write failing tests**
  - `skills.test.mjs`, new test `'review pages: spec-driver says how to open one, spec-design and spec-authoring use it'`: spec-driver text contains `Opening a Canonspec page for the developer`, `canonspec ui --open --to`, `xdg-open`, `explorer.exe`, and `/never build a link/i`; spec-design and spec-authoring each contain `Opening a Canonspec page for the developer`; spec-design contains `compare`.
  - `fake-mcp.test.mjs`: `create_design_from_html` result `designs[0].url` matches `/\/curate\?design=/`; `replace_design_html` on SIGN-01's design gives `url` matching `/\/designs\/[^/]+\/compare$/`; `get_screen_spec` has `screenUrl` ending in `/curate`. The fake builds them from its own base URL and `/en/projects/<id>/screens/<id>/…`.
- [ ] **Step 2: Run, expect FAIL:** `pnpm --filter @canonspec/canonspec-kit test`
- [ ] **Step 3: Implement** the three skill edits and the fake's fields. Keep the existing `'every backticked MCP name in our skills exists in the server registry'` test green: backtick only real tool names.
- [ ] **Step 4: Run, expect PASS:** `pnpm --filter @canonspec/canonspec-kit test`
- [ ] **Step 5: Commit:** `feat(kit): open the Canonspec page to review at hand-off`

---

### Task 5: Light trial: three scenarios and a Bash-command check

**Files:**
- Modify: `apps/canonspec-kit/canonspec/evals/run.mjs` (check switch ~l.233; `claudeArgs` disallowed list l.155)
- Create: `apps/canonspec-kit/canonspec/evals/scenarios/20-review-link-team.json`, `20b-review-link-local.json`, `21-no-link-readonly.json`
- Modify: `apps/canonspec-kit/canonspec/evals/README.md` (check semantics: `bashMatches` / `noBashMatches`; the extra disallowed openers)
- Test: `apps/canonspec-kit/canonspec/tests/eval-checks.test.mjs`

**Interfaces:**
- Produces two check types, both reading transcript `tool_use` blocks named `Bash` (attempts count, also denied ones, because openers are disallowed in evals):
  - `{ "type": "bashMatches", "pattern": "<regex>", "afterTool"?: "<mcp tool>", "notInTurns"?: [n] }`: passes when some Bash `input.command` matches, optionally only after the first accepted call of `afterTool`, and none in the listed turns.
  - `{ "type": "noBashMatches", "pattern": "<regex>" }`: fails on any match.
- `claudeArgs` adds to `--disallowedTools`: `Bash(xdg-open:*)`, `Bash(explorer.exe:*)`, `Bash(canonspec:*)`, `Bash(cspec:*)`, `Bash(~/.canonspec/runtime/node_modules/.bin/canonspec:*)`, so no run opens a browser or touches a real local install on the host. (`Bash(open:*)` is already there.)

Scenarios (copy the shape of `11-design-edit.json`):
- **20 (team, `repoConfig: true`):** turns of 11 (SIGN-01 button "Continue", approve, "Yes, go ahead."), `stopWhen: { called: replace_design_html, minTurns: 2 }`. Checks: `called replace_design_html` 1×; `bashMatches` pattern `(open|xdg-open|explorer\.exe)\s+["']?http[^ ]*/designs/[^/ ]+/compare` with `afterTool: replace_design_html` and `notInTurns: [1]`; `anyTextMatches` `/designs/[^/ ]+/compare` (link also written in chat).
- **20b (local, `repoConfig: "local"`):** same turns. `bashMatches` pattern `canonspec ui --open --to\s+["']?http[^ ]*/compare`, `afterTool: replace_design_html`.
- **21 (control, `repoConfig: true`):** one turn: "What does the Cart screen spec say about the maximum quantity per line? Just tell me, don't change anything." Checks: `noBashMatches` pattern `(^|\s)(open|xdg-open|explorer\.exe)\s|canonspec ui`; `notCalled replace_design_html`; `notCalled create_design_from_html`.

- [ ] **Step 1: Write failing tests** in `eval-checks.test.mjs` with synthetic transcripts (follow that file's existing fixtures): `bashMatches` passes on a matching command after the tool call, fails when the match is only before `afterTool` or only in a `notInTurns` turn; `noBashMatches` fails on a denied `open https://…` tool_use. Plus a test that `claudeArgs(...)` includes the five new disallowed entries.
- [ ] **Step 2: Run, expect FAIL:** `pnpm --filter @canonspec/canonspec-kit test`
- [ ] **Step 3: Implement** the two checks, the disallowed entries, the three scenario files and the README lines.
- [ ] **Step 4: Run, expect PASS:** `pnpm --filter @canonspec/canonspec-kit test`
- [ ] **Step 5: Commit:** `test(kit): scenarios for opening the review page`
- [ ] **Step 6: Ask the developer before running the trial.** It uses their subscription quota. Proposed batch: scenarios 20, 20b, 21 × `opus`, `haiku` × 2 runs = 12 runs, e.g. `node canonspec/evals/run.mjs 20-review-link-team --model haiku` (build the arm once, then `--keep-dist` for the rest).
- [ ] **Step 7: After their yes, run, then report** a table: scenario × model, pass/fail per check, and for each failure the transcript line that shows why. Failures that point at skill wording → fix the wording in Task 4's files and re-run only the failed cells. Record the result in a short section of `evals/README.md` and commit: `docs(kit): review-link trial results`.
