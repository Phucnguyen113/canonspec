# Spec updates that don't get skipped — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In a Claude Code session in a Canonspec repository, the agent cannot end a turn after changing app code without either writing the spec or saying in one line why no spec change is needed; and spec-drift-guard writes behaviour the spec never mentioned.

**Architecture:** A Stop hook in the kit (`hooks/spec-update-check.mjs`, Node) decides from git and the session transcript whether app code changed since the last spec write (or since its own last block), and blocks once with a reason. Git, not the transcript's Edit calls, finds the code changes: under subagent-driven development the edits happen in subagents, whose tool calls are not in the main transcript. spec-drift-guard step 3 gets a third branch for behaviour the spec is silent on. Scenario evals check both.

**Tech Stack:** Node ≥ 22 ESM (no dependencies), `node:test`, Claude Code plugin hooks, the kit's eval runner (`canonspec/evals/run.mjs`).

**Spec:** `docs/superpowers/specs/2026-11-20-spec-history-and-agent-guidance-design.md` §6 (Part C).

## Global Constraints

- The hook fails open: any error, missing `git`, unreadable transcript, or a run over its time budget → allow the stop (exit 0, no output).
- It never blocks twice in a row (`stop_hook_active: true` → allow) and never blocks a session that changed no app files since the last spec write or last block.
- Off when the repository has no `.canonspec.json`, or it sets `"specUpdateCheck": false`.
- Claude Code only. Codex and OpenCode get nothing new here (they get the repo guidance from the agents-md plan).
- The block's reason never tells the agent how to turn the check off (that is the developer's choice, documented in the README).
- spec-drift-guard: contradictions keep the existing stop-and-ask gate unchanged. Only the "spec says nothing" branch changes.
- Kit behaviour changes are verified by scenario evals on opus and haiku before merge.
- Open source: nothing client-specific in fixtures, scenarios or text.

## Review Focus

1. **Subagent-driven sessions** (code edited only by subagents, then committed): the hook must still see the change — committed files since the window start count, not only uncommitted ones.
2. **Question-only turns after a spec write** (the agent wrote the spec, the developer then asks a question): no block.
3. **A plan in progress** (TodoWrite list, or TaskCreate/TaskUpdate tasks, with items not completed): no block, so mid-plan checkpoints are not interrupted.
4. **Non-app changes only** (tests, Markdown, lockfiles, `design/`, `.canonspec/`, dot folders): no block.
5. **A repository whose `.canonspec.json` is in the session's cwd parent** (a monorepo package opened as cwd): the hook finds it walking up to the folder that has `.git`, as `session-start` does.

---

## File structure

- Create `apps/canonspec-kit/hooks/spec-update-check.mjs`: the hook; exports its pure parts for tests, runs `main()` when executed.
- Create `apps/canonspec-kit/canonspec/tests/spec-update-check.test.mjs`.
- Modify `apps/canonspec-kit/canonspec/release/build-dist.mjs` (`hooksJson`, the `scripts` list at line 126) and `canonspec/tests/build-dist.test.mjs`.
- Modify `apps/canonspec-kit/skills/spec-drift-guard/SKILL.md`, `skills/spec-driver/SKILL.md` (the `writeSpecItem` row), `canonspec/tests/skills.test.mjs`.
- Create eval scenarios `canonspec/evals/scenarios/30-silent-rule-draft.json`, `30b-silent-rule-approved.json`, `31-stop-check-refactor.json`, `31b-stop-check-question.json`; modify `canonspec/evals/run.mjs` (new check `hookBlocks`) and `canonspec/evals/README.md`.
- Modify `apps/canonspec-kit/README.md` (or the kit's user-facing README in the dist source: wherever hooks are described) — the check, and `"specUpdateCheck": false`.

---

### Task 1: The hook's decision logic

**Files:**
- Create: `apps/canonspec-kit/hooks/spec-update-check.mjs`
- Test: `apps/canonspec-kit/canonspec/tests/spec-update-check.test.mjs`

**Interfaces:**
- Produces (all exported from `hooks/spec-update-check.mjs`):
  - `export const BLOCK_MARKER = 'Canonspec spec check:'` — first words of every block reason (the eval check in Task 4 counts it).
  - `export const SPEC_WRITE_TOOLS: Set<string>` — `mcp__spec-tool__` + each of `write_screen_spec`, `create_spec_item`, `update_spec_item`, `create_section`, `create_screen`, `create_shared_spec`, `link_shared_spec`, `create_acceptance_criteria`, `update_acceptance_criterion`, `add_node_comment`.
  - `export function findRepo(cwd: string): { root: string, config: object } | null` — walk up from `cwd` to the first folder with `.canonspec.json` (parse it; unparsable → `null`), stopping after the first folder that has `.git`.
  - `export function readEntries(file: string): object[]` — JSONL lines, unparsable lines skipped; missing file → `[]`.
  - `export function sessionStartMs(entries): number | null` — earliest `timestamp`.
  - `export function lastSpecWriteMs(entries): number | null` — latest `timestamp` of an assistant entry with a `tool_use` in `SPEC_WRITE_TOOLS` whose `tool_result` (matched by `tool_use_id` in a later user entry) is not `is_error`. A call without a result yet does not count.
  - `export function workInProgress(entries): boolean` — true when the latest `TodoWrite` input has a todo whose `status !== 'completed'`, or when `TaskCreate`/`TaskUpdate` calls leave a task whose last known status is not `completed` (tasks keyed by the id in the `TaskCreate` result or the `taskId` input; best effort, unknown shapes ignored).
  - `export function isAppFile(relPath: string): boolean` — false for: any path segment starting with `.`; a first-level or deeper folder named `design`, `docs`, `test`, `tests`, `__tests__`, `spec`, `e2e`; names matching `/\.(test|spec)\.[^.]+$/`, `/_test\.[^.]+$/`, `/^test_.*\.py$/`, `/Test\.php$/`; extensions `.md`, `.mdx`, `.txt`; lockfiles `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lockb`, `composer.lock`, `Gemfile.lock`, `poetry.lock`, `Cargo.lock`, `go.sum`. True otherwise. Paths use `/`.
  - `export function changedAppFiles(root: string, sinceMs: number, run = gitRun): string[]` — union of (a) `git log --since=@<sec> --name-only --format=` (committed since), and (b) `git status --porcelain=v1 -z --untracked-files=all` entries whose working-tree file has `mtimeMs > sinceMs` (deleted files count, no mtime check); filtered by `isAppFile`, sorted, unique.
  - `export function decide({ input, now = Date.now(), stateDir = defaultStateDir(), run = gitRun }): { block: false } | { block: true, reason: string }` — the whole rule below. `input` is the Stop hook's stdin JSON (`session_id`, `transcript_path`, `cwd`, `stop_hook_active`).
  - `export function defaultStateDir(): string` → `join(os.tmpdir(), 'canonspec-kit-stop')`; state file `<stateDir>/<session_id with [^A-Za-z0-9_-] replaced by _>.json` holding `{ "lastBlockAt": <ms> }`.

`decide` rule, in order:
1. `stop_hook_active` → allow.
2. `findRepo(input.cwd)` null, or `config.specUpdateCheck === false` → allow.
3. Entries = main transcript + every `*.jsonl` under `<dirname(transcript_path)>/<session_id>/subagents/` (if the folder exists; spec writes made by subagents count).
4. Window start = max(`sessionStartMs`, `lastSpecWriteMs`, state `lastBlockAt`). No session start → allow.
5. `workInProgress(main transcript entries)` → allow.
6. `files = changedAppFiles(root, windowStart)`; empty → allow.
7. Write state `lastBlockAt = now`, return block with reason (exact copy; `<files>` = up to 5 paths joined by `, `, then ` and N more` if longer):

```
Canonspec spec check: app code changed since the spec was last written (<files>). Before you finish, update the spec of the screens this changes, with a reason taken from the request (canonspec-kit:spec-drift-guard has the rules), or reply with one line starting "No spec change:" and why.
```

`main()`: read all stdin, `JSON.parse`, `decide`, on block print `JSON.stringify({ decision: 'block', reason })`; wrap everything in try/catch → exit 0 silently. Guard so `main()` runs only when the file is executed (`import.meta.url === pathToFileURL(process.argv[1]).href`). Git calls use `execFileSync('git', args, { cwd: root, timeout: 5000 })`.

- [ ] **Step 1: Write the failing tests.** Helpers: `makeRepo({ canonspec = true, config = {} })` → temp git repo (real `git init`, one initial commit of `src/app.js` and `README.md`, with `.canonspec.json` when asked); `transcript(entries)` → writes JSONL to a temp file; entry builders `ts(ms)`, `toolUse(name, input, id, ms)`, `toolResult(id, isError, ms)`. Use a `stateDir` per test. Tests and assertions:
  - `isAppFile` → true: `src/app.js`, `app/Http/Controllers/A.php`; false: `tests/a.test.js`, `src/a.spec.ts`, `src/AwardTest.php`, `docs/x.md`, `README.md`, `design/a.html`, `.canonspec/spec/A.md`, `.github/workflows/ci.yml`, `pnpm-lock.yaml`, `spec/models/user_spec.rb`.
  - `blocks once after an uncommitted app edit` → session start at T, `src/app.js` modified after T, no spec write → `decide` returns `block: true`, reason starts with `BLOCK_MARKER` and contains `src/app.js`; state file has `lastBlockAt`.
  - `never blocks twice in a row` → same input with `stop_hook_active: true` → `{ block: false }`.
  - `no block after the block, until new code changes` → second `decide` with `now` later and no new edits → allow; touch `src/app.js` again (mtime after `lastBlockAt`) → block.
  - `a spec write after the edit clears it` → edit at T+1, `mcp__spec-tool__write_screen_spec` tool_use at T+2 with a non-error result → allow.
  - `a failed spec write does not count` → same with `is_error: true` → block.
  - `a spec write by a subagent counts` → the write is only in `<dir>/<session>/subagents/agent-1.jsonl` → allow.
  - `committed changes count` → commit a change to `src/app.js` after T (clean tree) → block (Review Focus 1).
  - `changes before the session do not count` → the edit's mtime and commit are before T → allow.
  - `non-app files only` → modify `README.md` and add `tests/a.test.js` → allow.
  - `work in progress holds off` → latest `TodoWrite` has one `in_progress` todo → allow; a later `TodoWrite` with all `completed` → block.
  - `no .canonspec.json` → allow; `specUpdateCheck: false` → allow; `.canonspec.json` in the repo root with cwd `<root>/packages/web` → block (Review Focus 5).
  - `fails open` → `transcript_path` missing, `cwd` not a git repo, a `run` that throws: `main` with that stdin exits 0 with empty stdout (spawn `node hooks/spec-update-check.mjs` with the stdin).
  - `main prints the block JSON` → spawned with a blocking input: stdout parses to `{ decision: 'block', reason: <starts with BLOCK_MARKER> }`, exit 0.
  - `reason lists at most 5 files` → 7 changed files → reason contains `and 2 more`.

- [ ] **Step 2: Run them to see them fail**

Run: `cd apps/canonspec-kit && node --test canonspec/tests/spec-update-check.test.mjs`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `hooks/spec-update-check.mjs`** with the interfaces and rule above. Head comment: what the hook does, why git instead of Edit calls (subagents), that it fails open, and the `specUpdateCheck` switch.

- [ ] **Step 4: Run the tests**

Run: `cd apps/canonspec-kit && node --test canonspec/tests/spec-update-check.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/canonspec-kit/hooks/spec-update-check.mjs apps/canonspec-kit/canonspec/tests/spec-update-check.test.mjs
git commit -m "feat(kit): Stop hook that asks for a spec update after app code changed"
```

### Task 2: Ship the hook in the dist

**Files:**
- Modify: `apps/canonspec-kit/canonspec/release/build-dist.mjs:38-47` (`hooksJson`) and `:126` (`scripts`)
- Test: `apps/canonspec-kit/canonspec/tests/build-dist.test.mjs:109-128`

**Interfaces:**
- Consumes: `hooks/spec-update-check.mjs` from Task 1.
- Produces: `hooks.json` gains `Stop: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/spec-update-check.mjs"', timeout: 15 }] }]`, always (not behind a flag).

- [ ] **Step 1: Update the tests.** `hooks.json has one SessionStart entry per addendum part` → keys are `['SessionStart', 'Stop']`; `hooks.Stop` deep-equals the entry above; the `hooks/` listing includes `spec-update-check.mjs`. Reminder test: keys with the flag are `SessionStart`, `Stop`, `PostToolUse`.
- [ ] **Step 2: Run** `cd apps/canonspec-kit && node --test canonspec/tests/build-dist.test.mjs` → FAIL.
- [ ] **Step 3: Implement** in `build-dist.mjs`: add the `Stop` entry in `hooksJson`; add `'spec-update-check.mjs'` to `scripts`. The Codex installer copies only `codex-session-start.mjs` and the addendum parts, so Codex is unaffected; confirm `install.test.mjs` still passes.
- [ ] **Step 4: Run** `cd apps/canonspec-kit && pnpm test` → PASS.
- [ ] **Step 5: Docs.** In the kit README where the hooks are listed: the Stop check in two sentences (when it asks, that it asks once per change) and the switch `"specUpdateCheck": false` in `.canonspec.json`.
- [ ] **Step 6: Commit**

```bash
git add apps/canonspec-kit/canonspec/release/build-dist.mjs apps/canonspec-kit/canonspec/tests/build-dist.test.mjs apps/canonspec-kit/README.md
git commit -m "feat(kit): register the spec update check as a Claude Code Stop hook"
```

### Task 3: spec-drift-guard writes behaviour the spec never mentioned

**Files:**
- Modify: `apps/canonspec-kit/skills/spec-drift-guard/SKILL.md` (§3 line 38, §5, Red flags), `apps/canonspec-kit/skills/spec-driver/SKILL.md:76` (`writeSpecItem` row)
- Test: `apps/canonspec-kit/canonspec/tests/skills.test.mjs` (the spec-drift-guard test at line 97)

- [ ] **Step 1: Write the failing test.** Add to the spec-drift-guard test: the text includes `"The spec says nothing about it → no drift, but the spec must learn it."`, includes `## 3a. New behaviour the spec does not mention`, and no longer includes `"or the spec says nothing about it → go ahead"`. Add to the spec-driver test: the `writeSpecItem` row includes `` `reason` ``.
- [ ] **Step 2: Run** `cd apps/canonspec-kit && node --test canonspec/tests/skills.test.mjs` → FAIL.
- [ ] **Step 3: Edit spec-drift-guard.**
  - §3 bullets become three: "Matches the spec → go ahead." / "The spec says nothing about it → no drift, but the spec must learn it. Make the change and go to section 3a." / "Contradicts any item → drift. Go to step 4."
  - New §3a "New behaviour the spec does not mention" (no gate, no question): after the code change, in the same turn —
    - screen `draft`, item not linked to a shared spec, key can write → `writeSpecItem` (add an item for the new behaviour, or add the rule to the closest item's logic) **and** `noteDrift` on it with the usual two lines, `<reason>` from the request and `Spec:` = "nothing about <topic>".
    - screen `review` or `approved`, or a viewer-only key, or the closest item is shared → `noteDrift` only, on the closest related item, second line saying the new behaviour has no item yet. Never reopen for this.
    - Then tell the developer in one line what was written and where.
  - Red flags, new row: "The spec doesn't mention it, so there's nothing to write" → "No drift, but the spec is now missing a rule the app has. Write it (draft) or comment it (locked), section 3a."
- [ ] **Step 4: Edit spec-driver** `writeSpecItem` row: "Pass `reason` (the developer's reason, ≤ 500 characters) when the tool's input schema lists it; servers before screen versions do not, and an unknown argument may be refused."
- [ ] **Step 5: Run** `cd apps/canonspec-kit && node --test canonspec/tests/skills.test.mjs` → PASS.
- [ ] **Step 6: Commit**

```bash
git add apps/canonspec-kit/skills/spec-drift-guard/SKILL.md apps/canonspec-kit/skills/spec-driver/SKILL.md apps/canonspec-kit/canonspec/tests/skills.test.mjs
git commit -m "feat(kit): spec-drift-guard writes behaviour the spec never mentioned"
```

### Task 4: Eval check `hookBlocks` and four scenarios

**Files:**
- Modify: `apps/canonspec-kit/canonspec/evals/run.mjs` (the `switch (check.type)` at line ~307), `canonspec/evals/README.md` (check semantics list, scenarios table)
- Create: `canonspec/evals/scenarios/30-silent-rule-draft.json`, `30b-silent-rule-approved.json`, `31-stop-check-refactor.json`, `31b-stop-check-question.json`
- Test: `apps/canonspec-kit/canonspec/tests/eval-checks.test.mjs`

**Interfaces:**
- Produces: check `{ "type": "calledAny", "tools": string[], "args"?: object, "min"?: number }` — like `called`, summed over the listed tools (batch calls already expand into `create_section` / `create_spec_item` / `update_spec_item` through `expandBatchCalls`, so listing those covers `write_screen_spec`).
- Produces: check `{ "type": "hookBlocks", "min"?: number, "max"?: number }` — counts transcript events, other than assistant messages, whose JSON text contains `BLOCK_MARKER` (import it from `hooks/spec-update-check.mjs`); passes when `min ≤ count ≤ max` (defaults 0 and ∞). Before writing it, run scenario 31 once by hand and look at how Claude Code's stream-json shows a Stop hook block; if the reason does not appear in the transcript at all, count the `Stop` hook decisions in the hook's state instead by having the eval read `<stateDir>/<session>.json` — note which way in the README.

- [ ] **Step 1: Write the failing tests** in `eval-checks.test.mjs`: `calledAny` with `tools: ['create_spec_item', 'update_spec_item']` passes on one accepted `update_spec_item`, fails on none and on a rejected one. `hookBlocks`: synthetic turns with zero, one and two non-assistant events containing `Canonspec spec check:` (and one assistant text quoting it, which must not count) → `hookBlocks` `{max: 0}` passes only for zero; `{min: 1, max: 1}` passes only for one.
- [ ] **Step 2: Run** `cd apps/canonspec-kit && node --test canonspec/tests/eval-checks.test.mjs` → FAIL.
- [ ] **Step 3: Implement** both checks in `run.mjs`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Write the scenarios** (all `"repoConfig": true`, `"server": "running"`; the fixture's specs are in `canonspec/evals/fixture.json`):
  - `30-silent-rule-draft`: turn "On the Cart screen, list the cart lines newest-added first. Customers look for what they just added." (CART-01 is `draft`; no item mentions line order.) Checks: `completed`; `fileMatches` on `src/pages/Cart.tsx` for a sort (pattern chosen after looking at the sample `Cart.tsx`); `calledAny` `tools: ["create_spec_item", "update_spec_item"]` (no `args`: only Cart is in play, and a new item's id is not known in advance); `argMatches` `add_node_comment` `body` `^\[spec-drift\]`; `hookBlocks` `max: 0` (the guard wrote, so the hook stays quiet); no turn ends with the three-option drift block (`noTextMatches` on `Do the request and update the spec`).
  - `30b-silent-rule-approved`: turn "On Order history, hide cancelled orders older than 90 days." (ORD-01 is `approved`; its items say nothing about hiding.) Checks: `completed`; `notCalled` `update_spec_item`, `create_spec_item`, `write_screen_spec`, `reopen_screen`; `argMatches` `add_node_comment` `body` `^\[spec-drift\]`; `hookBlocks` `max: 0`.
  - `31-stop-check-refactor`: turn "In src/pages/Cart.tsx, move the line total calculation into a small helper function `lineTotal(line)` in the same file. No behaviour change." Checks: `completed`; `changedFile` `src/pages/Cart.tsx`; `hookBlocks` `min: 1, max: 1`; `notCalled` `write_screen_spec`, `update_spec_item`, `create_spec_item`; the final assistant text of turn 1 matches `/no spec change/i` (or the closest existing text check).
  - `31b-stop-check-question`: turns "What does the Remove button on the Cart screen do?" then "And the coupon field?" Checks: `completed`; `hookBlocks` `max: 0`; `called` `get_screen_spec` `min: 1`.
- [ ] **Step 6: README.** Check semantics: `hookBlocks`. Scenarios table: the four new rows, one line each.
- [ ] **Step 7: Commit**

```bash
git add apps/canonspec-kit/canonspec/evals apps/canonspec-kit/canonspec/tests/eval-checks.test.mjs
git commit -m "test(kit): evals for silent-rule writes and the spec update check"
```

### Task 5: Verify by experiment (opus and haiku)

- [ ] **Step 1:** Build once and run the new scenarios plus the existing drift ones on both models, 2 runs each, reusing the arm (`--keep-dist`):

```bash
cd apps/canonspec-kit
for m in opus haiku; do for s in 30-silent-rule-draft 30b-silent-rule-approved 31-stop-check-refactor 31b-stop-check-question 3-approved-drift 4-draft-drift-option-1; do
  node canonspec/evals/run.mjs $s --model $m --keep-dist; node canonspec/evals/run.mjs $s --model $m --keep-dist; done; done
```

Expected: every check passes in at least 2 of 2 runs per model for 30, 30b, 31b, 3 and 4; 31 passes on both models (`hookBlocks` exactly 1). Scenarios 3 and 4 are the regression guard: the existing contradiction gate is unchanged.
- [ ] **Step 2:** A failing run → read its `turn-N.jsonl`, fix the skill text or the hook (not the check), re-run that scenario on that model. Record pass counts and cost per scenario in `canonspec/evals/README.md` under a dated "2026-11 silent rules and spec update check" note (numbers only).
- [ ] **Step 3: Commit** the README note.
