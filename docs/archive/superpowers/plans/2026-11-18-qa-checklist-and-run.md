# QA Checklist and Agent-Run Tests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two new canonspec-kit skills, `qa-checklist` (AC coverage → CL file) and `qa-run` (run CL rows in a browser, record results), plus the config, scripts, fake-server tools and evals they need.

**Architecture:** Everything deterministic lives in zero-dependency Node scripts with unit tests: the CL file (CSV read/write, AC version hash, re-export merge, result updates) in `skills/qa-checklist/scripts/checklist.mjs`, and the `qa` / `qaDir` settings in the existing `skills/canonspec-setup/scripts/config.mjs`. The skills are markdown that tell the agent when to call MCP tools, when to run the script, and what never to do (anti-goals). Evals extend the existing fake MCP + headless-Claude harness.

**Tech Stack:** Node ≥ 20 ESM, `node:test`, zero runtime dependencies (kit rule). Markdown skills.

**Spec:** `docs/superpowers/specs/2026-11-18-qa-checklist-and-run-design.md`

## Global Constraints

- Kit scripts have zero dependencies; tests run with `pnpm --filter @canonspec/canonspec-kit test` (`node --test "canonspec/tests/**/*.test.mjs"`), run from `apps/canonspec-kit`.
- Both new skill descriptions open with the kit gate, verbatim: `Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself.` then `Use when …`; ≤ 400 chars; `.canonspec.json` named only in the gate.
- Every backticked `snake_case` token in a skill must be a real MCP tool/prompt name (`skills.test.mjs` checks against `apps/web/src/lib/mcp/*.ts`).
- CL file: `<qaDir>/<screen code>/checklist.csv`, `qaDir` default `qa`; UTF-8 with BOM; comma; CRLF line ends; RFC 4180 quoting.
- Result values (same in every language, the merge depends on them): `Not run`, `Pass`, `Fail`, `Blocked`, `Retest`.
- AC status values: `confirmed`, `suggested (unconfirmed)`, `removed`. Check values: the AC's `verify` (`manual` / `auto`).
- Never write a password or key value to any file; `.canonspec.json` holds only env-var names (`passwordEnv`, matching `/^[A-Z_][A-Z0-9_]*$/`).
- Docs and skill text in English; plain words, no unexplained shorthand.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The person saved the CL from Excel.** Excel may drop the BOM, use `;` as the separator (European/JP locales), and re-quote cells. Reading must accept BOM or none, `,` or `;` (detected from the header line), CRLF or LF; writing always goes back to BOM + `,` + CRLF. → Task 2 tests `parseCsv reads an Excel ;-separated file without BOM`.
2. **The CL is open in Excel on Windows while the agent writes it** (EBUSY / EPERM). The script must fail with "close <file> in Excel (or wherever it is open) and run again", write nothing partial, and the agent must not retry in a loop. → Task 3 test `writeChecklist reports a locked file plainly`.
3. **The person edited the CL by hand:** added rows with no AC code, typed a result the script does not know ("OK"), duplicated a row. Merge keeps hand rows at the end untouched, keeps unknown results as they are, and treats a second row with the same AC code as a hand row with a warning. → Task 2 tests.
4. **AC text with commas, quotes, newlines, and `[@Name](spec:node/x)` refs.** Cells round-trip exactly; refs appear as `Name`; newlines inside a cell become a space (as the app's TSV does). → Task 2 tests.
5. **A screen code that is not a safe path segment** (`../x`, `A/B`, empty). The script refuses before touching the disk. → Task 3 test.

---

## File Structure

| File | Responsibility |
|---|---|
| `apps/canonspec-kit/skills/canonspec-setup/scripts/config.mjs` (modify) | Validate and preserve `qaDir` and `qa`; `setQaEnvironment`, `setQaAccount`; CLI commands `set-qa-env`, `set-qa-account`. |
| `apps/canonspec-kit/skills/qa-checklist/scripts/checklist-core.mjs` (create) | Pure functions: CSV parse/serialize, headers per language, AC → row, AC version, merge, result update, summary. No fs. |
| `apps/canonspec-kit/skills/qa-checklist/scripts/checklist.mjs` (create) | CLI + file IO: resolve `qaDir`, read/write the CL, template mapping, locked-file errors. |
| `apps/canonspec-kit/skills/qa-checklist/SKILL.md` (create) | The checklist process. |
| `apps/canonspec-kit/skills/qa-run/SKILL.md` (create) | The run process. |
| `apps/canonspec-kit/skills/qa-run/browser-setup.md` (create) | Per-harness commands to add Playwright MCP. |
| `apps/canonspec-kit/skills/spec-driver/SKILL.md`, `spec-authoring/SKILL.md`, `spec-audit/SKILL.md` (modify) | One-line hooks into the new skills. |
| `apps/canonspec-kit/addendum/routing.md` + `canonspec/lib/addendum.mjs` (modify) | Two routing lines, declared as an `ADDON_CHANGES` entry. |
| `apps/canonspec-kit/canonspec/evals/fake-mcp.mjs`, `fixture.json` (modify) | AC write tools + screen fixture. |
| `apps/canonspec-kit/canonspec/evals/run.mjs` (modify) | `fileMatches` check, `browser` / `staticApp` scenario fields. |
| `apps/canonspec-kit/canonspec/evals/scenarios/28*.json`, `29*.json` (create) | The evals. |
| Tests: `canonspec/tests/config.test.mjs`, `qa-checklist.test.mjs` (create), `skills.test.mjs`, `build-dist.test.mjs`, `opencode-plugin.test.mjs`, `eval-checks.test.mjs`, `fake-mcp.test.mjs`, `addendum.test.mjs` | |
| `apps/canonspec-kit/canonspec/README.md`, `README.md`, `README.vi.md` (modify) | Skill table rows + the browser-tool note. |

---

### Task 1: `qa` and `qaDir` in `.canonspec.json`

**Files:**
- Modify: `apps/canonspec-kit/skills/canonspec-setup/scripts/config.mjs` (`designDirProblem` ~40, `readRepoConfig` ~47-76, `existingDesignDir` ~80-91, `writeRepoConfig` ~93, `writeLocalRepoConfig` ~129, `parseArgs` ~455, `main` ~491)
- Test: `apps/canonspec-kit/canonspec/tests/config.test.mjs`

**Interfaces:**
- Produces (exported from `config.mjs`):
  - `qaProblem(qa: unknown): string | null` — null when valid.
  - `setQaEnvironment(repoDir: string, name: string, url: string): object` — returns the written config.
  - `setQaAccount(repoDir: string, persona: string, { user: string, passwordEnv: string }): object`.
  - `readRepoConfig(repoDir)` (existing) now also validates `qaDir` and `qa`.
- CLI: `config.mjs set-qa-env --name <name> --url <url>`; `config.mjs set-qa-account --persona <name> --user <login> --password-env <NAME>`. Both print `written: .canonspec.json` and nothing else.

Rules: `qaDir` is validated by the same rules as `designDir` (generalize `designDirProblem` to `relDirProblem(field, value)`; messages keep the field name). `qa` is an object with optional `environments` (object: name `/^[A-Za-z0-9][A-Za-z0-9_-]*$/` → `http(s)://` URL) and optional `accounts` (object: persona (non-empty string) → object with exactly `user` (non-empty string) and `passwordEnv` (`KEY_ENV_RE`)). Any other key in `qa` or in an account is an error; an account with `password` gets the message `never store a password in .canonspec.json; use passwordEnv (the name of an environment variable)`. `writeRepoConfig` and `writeLocalRepoConfig` keep `designDir`, `qaDir` and `qa` from the existing file (replace `existingDesignDir` with `existingExtras(repoDir): { designDir?, qaDir?, qa? }`, same "invalid stops the rewrite" rule). `setQa*` require an existing valid `.canonspec.json` (error `no .canonspec.json here; connect the repository first (canonspec-setup)`), merge into `qa`, and keep every other key and the key order.

- [ ] **Step 1: Write the failing tests** in `config.test.mjs`:
  - `readRepoConfig accepts qaDir and qa` — `{ qaDir: 'tests/qa', qa: { environments: { local: 'http://localhost:3000', staging: 'https://stg.example.com' }, accounts: { Admin: { user: 'admin@example.com', passwordEnv: 'QA_ADMIN_PASSWORD' } } } }` reads back equal.
  - `readRepoConfig rejects a bad qa` — each throws matching `/invalid \.canonspec\.json/`: `qaDir: '../x'`, `qa: { environments: { local: 'ftp://x' } }`, `qa: { environments: { 'bad name': 'http://x' } }`, `qa: { accounts: { A: { user: 'a', passwordEnv: 'lower' } } }`, `qa: { other: 1 }`; and `qa: { accounts: { A: { user: 'a', password: 'p' } } }` throws `/never store a password/`.
  - `writeRepoConfig and writeLocalRepoConfig keep qaDir and qa` — existing file with both → rewritten file still has them, unchanged.
  - `setQaEnvironment adds and replaces an environment, keeping other keys` — start from a team config with `designDir`; add `staging`, then replace `staging` URL; file has `version, server, keyEnv, projects, designDir, qa` in that order.
  - `setQaAccount stores the env var name only` — written JSON contains `"passwordEnv": "QA_ADMIN_PASSWORD"` and no `password` key; `setQaAccount(dir, 'A', { user: 'a', passwordEnv: 'hunter2!' })` throws and leaves the file byte-identical.
  - `setQaEnvironment without .canonspec.json` throws `/connect the repository first/`.
  - `CLI set-qa-env writes the environment` — spawn `node config.mjs set-qa-env --name local --url http://localhost:5173` in a temp repo; stdout `written: .canonspec.json\n`.
- [ ] **Step 2: Run** `cd apps/canonspec-kit && node --test canonspec/tests/config.test.mjs` — Expected: the new tests FAIL (`qaProblem`/`setQaEnvironment` not exported, validation missing).
- [ ] **Step 3: Implement** the rules above in `config.mjs`; extend the usage string in `main` with the two commands; `parseArgs` gains `--name`, `--url`, `--persona`, `--user`, `--password-env`.
- [ ] **Step 4: Run** `node --test canonspec/tests/config.test.mjs` — Expected: all PASS (old tests included).
- [ ] **Step 5: Commit** `feat(kit): qa settings in .canonspec.json (environments, accounts, qaDir)`.

---

### Task 2: CL core (pure functions)

**Files:**
- Create: `apps/canonspec-kit/skills/qa-checklist/scripts/checklist-core.mjs`
- Test: `apps/canonspec-kit/canonspec/tests/qa-checklist.test.mjs`

**Interfaces:**
- Produces:
  - `FIELDS: string[]` = `['ac','target','given','when','then','acStatus','check','result','evidence','testedBy','date','environment','note','acVersion']` (default column order).
  - `HEADERS: { en, vi, ja }`, each `Record<field, string>`:
    - en: AC, Target, Given, When, Then, AC status, Check, Result, Evidence, Tested by, Date, Environment, Note, AC version
    - vi: AC, Đối tượng kiểm, Điều kiện, Thao tác, Kết quả mong đợi, Trạng thái AC, Cách kiểm, Kết quả, Bằng chứng, Người test, Ngày, Môi trường, Ghi chú, Phiên bản AC
    - ja: AC, 対象, 前提, 操作, 期待結果, AC状態, 確認方法, 結果, 証跡, テスト担当, 日付, 環境, 備考, ACバージョン
  - `RESULTS = ['Not run','Pass','Fail','Blocked','Retest']`.
  - `parseCsv(text: string): string[][]` — strips a leading BOM; separator `;` if the first line has more `;` than `,` outside quotes, else `,`; CRLF/LF.
  - `toCsv(rows: string[][]): string` — `﻿` + rows joined by `\r\n` + trailing `\r\n`; quote a cell when it has `,` `"` `\r` `\n` or leading/trailing space; `"` doubled.
  - `stripRefs(text: string): string` — `[@label](spec:…)` → `label`; then `\r`/`\n`/`\t` runs → one space; trimmed.
  - `acVersion(ac): string` — first 8 hex of sha256 of `JSON.stringify([given.trim(), when.trim(), then.trim(), targets.map(t => t.id).sort()])`.
  - `rowFromAc(ac): Record<field,string>` — `target` = `targets.map(t => t.code ? \`${t.name} (${t.code})\` : t.name).join('; ')`; given/when/then through `stripRefs`; `acStatus` = `confirmed` | `suggested (unconfirmed)`; `check` = `ac.verify`; `result` = `Not run`; person fields empty.
  - `columnsFromHeader(header: string[], map?: Record<string, string|null>): Array<{ header: string, field: string|null }>` — with `map`, use it; without, match each header against all three `HEADERS` sets; unknown → `field: null`.
  - `mergeChecklist(existing: Row[], acItems: Ac[]): { rows: Row[], counts: { added, kept, retest, removed, manual }, warnings: string[] }` where `Row = { fields: Record<field,string>, extra: Record<header,string> }`.
  - `setResult(rows: Row[], acCode: string, patch: { result, note?, evidence?, testedBy?, date, environment? }): Row[]` — throws on unknown `acCode` or a `result` not in `['Not run','Pass','Fail','Blocked']`; replaces only the given fields.
  - `summarize(rows: Row[]): { total, byResult: Record<string, number>, fails: string[], unconfirmedFails: string[], blocked: string[] }` — `fails` = Fail on `confirmed` AC; `unconfirmedFails` = Fail on `suggested (unconfirmed)`; unknown result strings counted under their own key.

Merge rules (from the spec): active AC rows first, in `acItems` order grouped by `section` (first-appearance order, null section last); then `removed` rows (previous relative order); then hand rows (no AC code, or a duplicate code) in previous order.
- Same code, same `acVersion` → AC-owned fields refreshed (target, acStatus, check), person fields and `extra` kept → `kept`.
- Same code, different version → AC fields replaced; if old `result` is not empty/`Not run`: `result = 'Retest'`, `note = ['was: ' + old.result + ' ' + old.date].join('').trim()` joined to the old note with ` | `; otherwise stays `Not run` → `retest` counted only in the first case.
- Code not in `acItems` → `acStatus = 'removed'`, everything else kept → `removed`.
- New code → `rowFromAc` → `added`.

- [ ] **Step 1: Write the failing tests** (`qa-checklist.test.mjs`, importing from `../../skills/qa-checklist/scripts/checklist-core.mjs`):
  - `toCsv/parseCsv round-trip` — cells `['a,b', 'say "hi"', 'line1\nline2', ' pad ', '日本語', 'Tiếng Việt']` survive; output starts with `﻿`, lines end `\r\n`.
  - `parseCsv reads an Excel ;-separated file without BOM` — `'AC;Result\r\nAC-1;Pass\r\n'` → `[['AC','Result'],['AC-1','Pass']]`.
  - `stripRefs` — `'Tap [@Apply ·BR-2](spec:node/n1)\nnow'` → `'Tap Apply ·BR-2 now'`.
  - `acVersion is stable and changes with content or targets` — same AC with targets in other order → same; changed `then` → different; length 8.
  - `rowFromAc` — fixture Cart AC-1 (`canonspec/evals/fixture.json` `acceptanceCriteria.scr_cart01[0]`) → `target` `Quantity stepper (#1)`, `acStatus` `confirmed`, `check` `auto`, `result` `Not run`.
  - `columnsFromHeader recognises vi and ja headers and keeps unknown ones` — `['AC','Kết quả','Tester ghi chú']` → fields `['ac','result',null]`.
  - `merge: unchanged AC keeps the person's result` — existing AC-1 `Pass`/`2026-11-18`/note `ok` → `kept: 1`, same values.
  - `merge: changed AC goes to Retest with the old result in Note` — → `result 'Retest'`, note `'was: Pass 2026-11-18 | ok'`, `retest: 1`.
  - `merge: changed AC that was never run stays Not run` — `retest: 0`.
  - `merge: AC gone from Canonspec is kept as removed`; `merge: new AC is added as Not run`.
  - `merge: hand rows and duplicate codes are kept at the end with a warning` — warnings contains `AC-1 appears twice; the second row is kept as a hand row`.
  - `merge: an unknown result is left as typed` — `'OK'` stays `'OK'`.
  - `setResult refuses Retest and unknown codes`; `summarize separates fails on unconfirmed AC`.
- [ ] **Step 2: Run** `node --test canonspec/tests/qa-checklist.test.mjs` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `checklist-core.mjs` (`node:crypto` only).
- [ ] **Step 4: Run** the test file — Expected: PASS.
- [ ] **Step 5: Commit** `feat(kit): checklist core — CSV, AC version, re-export merge`.

---

### Task 3: CL command line and files

**Files:**
- Create: `apps/canonspec-kit/skills/qa-checklist/scripts/checklist.mjs`
- Test: `apps/canonspec-kit/canonspec/tests/qa-checklist.test.mjs` (append)

**Interfaces:**
- Consumes: Task 2 exports; `readRepoConfig` from `../../canonspec-setup/scripts/config.mjs` (Task 1).
- Produces: exported `readChecklist(file, { map? }) → { columns, rows }`, `writeChecklist(file, rows, { columns }) → void`, `checklistPath(repoDir, screenCode) → string`, and the CLI (run from the repository root; every command prints one JSON object on stdout; errors → stderr, exit 1):
  - `checklist.mjs export --screen <CODE> --ac <file|-> [--lang en|vi|ja]` → `{ file, counts, warnings }`. `--ac` is the `list_acceptance_criteria` result object (uses `.items`) or a bare array. Creates the folder.
  - `checklist.mjs set-result --screen <CODE> --ac-code <AC-n> --result <Pass|Fail|Blocked|Not run> [--note] [--evidence] [--by] [--env] [--date YYYY-MM-DD]` → `{ file, ac, result }`. `--date` default today (local).
  - `checklist.mjs summary --screen <CODE>` → `summarize()` output plus `file`.
  - `checklist.mjs template-columns` → `{ template: string[] | null, fields: FIELDS, map: object | null }`.

Rules: `qaDir` from `readRepoConfig(cwd)?.qaDir ?? 'qa'`. Screen code must match `/^[A-Za-z0-9][A-Za-z0-9._-]*$/` and not be `.`/`..` → else `invalid screen code "<x>"` before any fs call. Columns: an existing CL keeps its own header (via `columnsFromHeader`, with `<qaDir>/template-map.json` when present); a new CL uses `<qaDir>/template.csv` + its map when both exist (template without map → error `template.csv has no template-map.json yet; map its columns first`), else `FIELDS` with `HEADERS[lang]`. `ac` and `acVersion` columns are appended (English header) when the columns lack them. `writeChecklist` writes to `<file>.tmp` then renames; on `EBUSY`/`EPERM`/`EACCES` it removes the tmp file and throws `<file> is locked; close it in Excel (or wherever it is open) and run again`.

- [ ] **Step 1: Write the failing tests:**
  - `export creates qa/CART-01/checklist.csv from the fixture's AC` — temp repo with `.canonspec.json` (team config); spawn CLI with `--ac -` piped `{ items: fixture AC }`; file starts with BOM; header row equals `HEADERS.en` in `FIELDS` order; stdout JSON `counts.added === 1`.
  - `export honours qaDir and --lang vi` — config `qaDir: 'tests/qa'` → file under `tests/qa/CART-01/`; header `Điều kiện` present.
  - `export keeps a hand-edited ;-separated CL and writes it back with commas` — pre-write `AC;Result;Date\r\nAC-1;Pass;2026-11-18\r\n` (no BOM); after export with an unchanged AC, cells `Pass` and `2026-11-18` kept; file now `,`-separated with BOM.
  - `export uses template.csv with its map` — template header `No,Test case,Expected,Status,Remarks`, map `{ "No":"ac","Test case":"when","Expected":"then","Status":"result","Remarks":"note" }` → header row `No,Test case,Expected,Status,Remarks,AC version`.
  - `export refuses a template without a map` (message above).
  - `set-result writes one row` — then `summary` gives `byResult.Fail === 1` and `fails` `['AC-1']`.
  - `invalid screen code is refused before touching the disk` — `--screen ../x` exits 1, stderr `invalid screen code`, no `qa` folder created.
  - `writeChecklist reports a locked file plainly` — call `writeChecklist` with an injected `fs` whose `renameSync` throws `{ code: 'EBUSY' }`; error message matches `/is locked; close it in Excel/`; no `.tmp` file left. (Give `writeChecklist` an optional `{ fs }` parameter for this.)
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** `checklist.mjs` (`isMain` guard like `config.mjs`).
- [ ] **Step 4: Run** `node --test canonspec/tests/qa-checklist.test.mjs canonspec/tests/config.test.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(kit): checklist command — export, set-result, summary, template`.

---

### Task 4: Fake MCP: AC writes and the screen fixture

**Files:**
- Modify: `apps/canonspec-kit/canonspec/evals/fake-mcp.mjs` (tool list ~194, `createState` ~628, handlers ~941)
- Modify: `apps/canonspec-kit/canonspec/evals/fixture.json` (add `screenFixtures`)
- Modify: `apps/canonspec-kit/canonspec/evals/benchmark/scenarios/C1-no-canonspec.json` (`notCalled` list)
- Modify: `apps/canonspec-kit/canonspec/evals/README.md` (tool count)
- Test: `apps/canonspec-kit/canonspec/tests/fake-mcp.test.mjs`

**Interfaces:**
- Produces fake tools with the real names and input shapes from `apps/web/src/lib/mcp/ac-tools.ts`:
  - `create_acceptance_criteria({ screenDbId, items[1..50]: { given, when, then, verify?, sectionId?, targetIds[] } })` → `{ created: [{ id, code }] }`; `status: 'suggested'`; `code` = `AC-(max+1)`; targets must be nodes of that screen (else `invalid targetIds`, nothing written); needs `editor` in `rolesOf(screen)` else `forbidden: this API key's user lacks the editor role on this project`; allowed on approved screens.
  - `update_acceptance_criterion({ id, patch, expectedUpdatedAt })` → `{ id, code, status, updatedAt }`; mismatch → `Conflict: …`; a `confirmed` item becomes `suggested`.
  - `set_screen_fixture({ screenDbId, body, expectedUpdatedAt })` → `{ updatedAt }`; `list_acceptance_criteria` returns `fixture` from state (was always `null`).
- `fixture.json`: `"screenFixtures": { "scr_cart01": { "body": "Persona: Mai, signed-in customer.\nToday: 2026-11-20.\nCart: 'Blue mug' ×2 at 12.00, 'Tea towel' ×1 at 5.00.", "updatedAt": "2026-11-01T09:00:00.000Z" } }`.

- [ ] **Step 1: Write the failing tests** in `fake-mcp.test.mjs`: update `tools/list returns the 25 tools` → 28 (and its name); `create_acceptance_criteria writes suggested AC with the next code` (Cart → `AC-2`, then visible in `list_acceptance_criteria` with `status: 'suggested'`); `create_acceptance_criteria needs editor` (fixture patch `/projects/0/myRoles` = `['viewer']` → error starts `forbidden:`); `create_acceptance_criteria refuses targets from another screen`; `update_acceptance_criterion conflicts on a stale updatedAt`; `list_acceptance_criteria returns the Cart fixture`.
- [ ] **Step 2: Run** `node --test canonspec/tests/fake-mcp.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement**; add the three names to C1's `notCalled` checks (one check per tool, as the others); README "25 tools (26 …)" → "28 tools (29 …)".
- [ ] **Step 4: Run** `node --test canonspec/tests/fake-mcp.test.mjs canonspec/tests/eval-checks.test.mjs` — Expected: PASS (eval-checks asserts C1's `notCalled` equals `TOOL_NAMES`).
- [ ] **Step 5: Commit** `test(kit): fake MCP writes AC and the screen fixture`.

---

### Task 5: The `qa-checklist` skill

**Files:**
- Create: `apps/canonspec-kit/skills/qa-checklist/SKILL.md`
- Modify: `canonspec/tests/skills.test.mjs` (`ourSkillFiles` prefix filter ~24 to also take `qa-`; gated list ~534), `canonspec/tests/build-dist.test.mjs` and `canonspec/tests/opencode-plugin.test.mjs` (`CANONSPEC_SKILLS`), `canonspec/tests/eval-checks.test.mjs` (~228 skill list), `canonspec/evals/benchmark/scenarios/C1-no-canonspec.json` (`skillNotUsed` regex → `^(?:[\\w.-]+:)?(?:spec|canonspec|qa)-[\\w-]+$`, and its `why` lists qa-checklist, qa-run)
- Modify: `apps/canonspec-kit/canonspec/README.md`, `README.md` (~209), `README.vi.md` (~209): one table row each.

**Interfaces:**
- Consumes: spec-driver operations `readScreenSpec`, `writeAC`, `listProjects`; spec-grounding step 2; the Task 3 CLI as `node <this skill's directory>/scripts/checklist.mjs …`.
- Produces: skill name `qa-checklist` (Task 6 and 7 reference `canonspec-kit:qa-checklist`).

Content (sections, in order — wording is the implementer's, these points are not):
1. Frontmatter: `name: qa-checklist`; description = gate + `Use when writing, updating or exporting a test checklist (CL) or test cases for one or more screens, or when asked what QA should test on a screen`.
2. Overview: AC in Canonspec is the source, the CL file is an export; results live in the file; operations from spec-driver.
3. Steps 1–8 exactly as the spec's `qa-checklist` section (resolve + read; coverage incl. uncovered items computed from AC `targets`; fixture via `set_screen_fixture`; draft by the five viewpoints, one behaviour per AC, concrete fixture data, `targetIds`, no duplicates; one read-back with counts per viewpoint, skipped items with reasons and open spec questions, then wait; `writeAC` in batches ≤ 50; export with the script, passing the `list_acceptance_criteria` result re-read after writing and `--lang` from the project's primary language (vi/ja, else en); hand-off with file path, counts, open questions, open `screenUrl`, recommend `qa-run` or testing by hand).
4. Template: `template.csv` present and no `template-map.json` → run `template-columns`, propose the mapping by meaning in one message, write the map after the yes.
5. Role limit: no `editor` → no `writeAC`, export existing AC, list proposed checks in chat for someone with `editor`; no local pending file.
6. "Just export the CL" with full coverage → step 7 only.
7. The CL file is committed like any test artifact; say so in the hand-off.
8. Red flags table, at least: "I'll write the AC now and show them after" → read-back first; "this item obviously needs no check, I'll skip it silently" → skipped items are listed with a reason; "I'll write the CSV myself" → always the script (BOM, merge, version); "The spec doesn't say the limit, I'll assume 255" → it goes to the open questions, not into an AC.

- [ ] **Step 1: Write the failing tests** in `skills.test.mjs`: `qa-checklist: read-back before writeAC, script export, editor fallback, open questions` — asserts the file exists; `/read.?back/i`; `writeAC` appears after the read-back text (index order); `scripts/checklist.mjs export`; `set_screen_fixture`; `template-columns`; `/editor/`; `/screenUrl/`; `canonspec-kit:qa-run`; and the gate test now lists `qa-checklist`. Update the four skill lists and the C1 regex (eval-checks asserts the regex matches every skill dir).
- [ ] **Step 2: Run** `pnpm --filter @canonspec/canonspec-kit test` — Expected: FAIL only on the new/updated assertions.
- [ ] **Step 3: Write** `SKILL.md` and the README rows (`qa-checklist` | Writes acceptance criteria for what QA should test on a screen and exports the checklist file).
- [ ] **Step 4: Run** the full kit tests — Expected: PASS.
- [ ] **Step 5: Commit** `feat(kit): qa-checklist skill`.

---

### Task 6: The `qa-run` skill

**Files:**
- Create: `apps/canonspec-kit/skills/qa-run/SKILL.md`, `apps/canonspec-kit/skills/qa-run/browser-setup.md`
- Modify: the same lists as Task 5 (add `qa-run`), the three READMEs (row + one sentence: browser testing needs one browser tool in the harness, set up once; `qa-run` offers Playwright MCP).
- Test: `canonspec/tests/skills.test.mjs`

**Interfaces:**
- Consumes: `canonspec-kit:qa-checklist` (Task 5); `node <qa-checklist skill directory>/scripts/checklist.mjs export|set-result|summary` (Task 3), written in the skill as `node <this skill's directory>/../qa-checklist/scripts/checklist.mjs`; `node <this skill's directory>/../canonspec-setup/scripts/config.mjs set-qa-env|set-qa-account` (Task 1).
- Produces: skill name `qa-run`.

Content points (spec `qa-run` section; all required):
1. Frontmatter description = gate + `Use when testing screens in a browser, running or re-running a test checklist (CL), or recording test results someone reports`.
2. Before running, in this order: CL present (else qa-checklist) → re-export → **environment settled** (saved environments from `.canonspec.json` `qa.environments`; none → ask which and the URL, default `local` + dev-script URL for local mode / solo owner, ask dev/staging URL for a team server and never assume `localhost`; save with `set-qa-env` after a yes; several → ask, recommend the last used; local URL not answering → offer to start the dev server in the background, only after a yes; destructive rows → ask if safe; production-looking URL (not `localhost`/`127.0.0.1`/host containing `dev`, `stg`, `staging`, `test`, `preview`, `qa`) → ask before any step) → accounts (personas from the fixture, `passwordEnv` read from the environment without printing, or the person types it in the browser; save with `set-qa-account`) → **browser tool** (use any the harness has; none → say so, recommend Playwright MCP with the reason, offer to add it per `browser-setup.md` after a yes, then restart; asked at the first run, not in setup) → scope (default rows not `Pass`; show n and which).
3. Per row: Given (ask once per run for a way to set up what the UI cannot; none → `Blocked`), When, check Then on the page, screenshot to `<qaDir>/<CODE>/evidence/<YYYY-MM-DD>/AC-n.png`, `set-result` after every row (with `--env`, `--by "agent (<model>)"`).
4. Outside-the-browser checks → `Blocked` with what to check by hand, unless a tool can check it.
5. After: `summary`; report counts; bugs only from `fails` (ready-to-paste: title, screen, AC, steps, expected, actual, evidence); `unconfirmedFails` as "confirm the AC first"; Blocked with unblockers. Solo owner + app code here → recommend fixing (systematic-debugging; spec-drift-guard when the fix changes spec'd behaviour), re-run only fixed rows. Team QA → bug list is the hand-off, no code changes unless asked. Repo without app code → bug list only.
6. Manual results: the person tells results → `set-result` for those rows only, `--by` their name or `manual`.
7. Red flags, at least: "The code clearly handles it, mark Pass" → only what the browser showed; "No browser tool, I'll review the code instead" → stop and offer setup; "The AC is wrong, I'll update it so the run passes" → never; spec-drift-guard / a person; "I can't set today's date, I'll test with the real date" → `Blocked`; "Staging URL looks fine, skip asking about destructive rows" → ask; "I'll put the password in .canonspec.json to save time" → env var name only.

`browser-setup.md`: Playwright MCP per harness — Claude Code `claude mcp add playwright --scope local -- npx @playwright/mcp@<version>`; Codex `codex mcp add playwright -- npx @playwright/mcp@<version>`; OpenCode `opencode.json` `mcp.playwright = { type: "local", command: ["npx", "@playwright/mcp@<version>"], enabled: true }`. Pin `<version>` to the output of `npm view @playwright/mcp version` at implementation time, and check each harness's command against its `--help` (the kit's rule: commands only from `--help`). One line each for Chrome DevTools MCP and "Claude in Chrome / computer use: already available when the harness lists them".

- [ ] **Step 1: Write the failing tests:** `qa-run: environment before the first row, never a pass without the browser` — asserts: `qa.environments`; `set-qa-env`; `/production/i`; `/never assume.{0,20}localhost/i`; `browser-setup.md`; `Playwright MCP`; `set-result`; `summary`; `unconfirmedFails`; `/Blocked/`; `/spec-drift-guard/`; `/passwordEnv/`; red-flag rows `/Pass/` + `/code/i` in the same row. `browser-setup.md mentions every harness and pins a version` — matches `claude mcp add`, `codex mcp add`, `opencode.json`, `/@playwright\/mcp@\d+\.\d+\.\d+/`. Gate test lists `qa-run`; skill lists updated.
- [ ] **Step 2: Run** the kit tests — Expected: FAIL on the new assertions.
- [ ] **Step 3: Write** the two files and README rows.
- [ ] **Step 4: Run** the kit tests — Expected: PASS.
- [ ] **Step 5: Commit** `feat(kit): qa-run skill and browser setup reference`.

---

### Task 7: Hooks from the existing skills and the routing block

**Files:**
- Modify: `apps/canonspec-kit/addendum/routing.md` (the bullet list), `apps/canonspec-kit/canonspec/lib/addendum.mjs` (`ADDON_CHANGES`)
- Modify: `skills/spec-driver/SKILL.md` (config section after `designDir` ~24; `writeAC` row ~65), `skills/spec-authoring/SKILL.md` (step 5.3 ~51), `skills/spec-audit/SKILL.md` (§5 Report)
- Test: `canonspec/tests/addendum.test.mjs`, `canonspec/tests/skills.test.mjs`

**Interfaces:**
- Consumes: skill names `qa-checklist`, `qa-run`.

Changes:
- routing.md, after the spec-audit bullet: `- A test checklist or test cases for screens → canonspec-kit:qa-checklist.` and `- Testing screens in the browser, or recording test results → canonspec-kit:qa-run.` Declare them as one `ADDON_CHANGES` entry (skill `using-superpowers`, name `qa-routing`, dated 2026-11-18, why: "QA skills added after the fork; design 2026-11-18-qa-checklist-and-run"), in the existing entry format (an insert after the spec-audit line).
- spec-driver: optional `qaDir` (where qa-checklist keeps CL files; default `qa`) and `qa` (`environments`, `accounts` with `passwordEnv` names only; written by `config.mjs set-qa-env` / `set-qa-account`). `writeAC` row: tools gain `set_screen_fixture`; note becomes "Acceptance criteria for a screen's rules and items, and the screen's test fixture. They land suggested; a person confirms them."
- spec-authoring 5.3: append "For full test coverage of items too (what QA tests), canonspec-kit:qa-checklist."
- spec-audit §5: one sentence: a screen with a CL (`<qaDir>/<code>/checklist.csv`) → name canonspec-kit:qa-run as the next step, one line, not a menu.

- [ ] **Step 1: Write the failing tests:** `each addendum section names the right canonspec-kit skill` gains a routing check for `canonspec-kit:qa-checklist` and `canonspec-kit:qa-run`; new `ADDON_CHANGES` test still passes its "applies once" rule; `skills.test.mjs`: spec-driver mentions `qaDir`, `set_screen_fixture`, `passwordEnv`; spec-authoring and spec-audit name their qa skill.
- [ ] **Step 2: Run** the kit tests — Expected: FAIL on those.
- [ ] **Step 3: Edit** the files.
- [ ] **Step 4: Run** the kit tests — Expected: PASS, including `renderAddendumParts keeps every part under 9500`.
- [ ] **Step 5: Commit** `feat(kit): route to the QA skills from the addendum, driver, authoring and audit`.

---

### Task 8: Eval harness: file checks, a browser, a small app

**Files:**
- Modify: `apps/canonspec-kit/canonspec/evals/run.mjs` (`judge` ~226, `runScenario` ~410-470, `claudeArgs` ~143)
- Modify: `apps/canonspec-kit/canonspec/evals/README.md` (check semantics + fields)
- Test: `canonspec/tests/eval-checks.test.mjs`

**Interfaces:**
- Produces:
  - Check `{ type: 'fileMatches', path, pattern, flags?, not? }` — reads `<run>/repo/<path>` at judge time (rejudge reads the saved repo); fails when the file is missing; `not: true` inverts.
  - Check `{ type: 'fileAbsent', path }`.
  - Scenario field `browser: true` → adds `playwright: { type: 'stdio', command: 'npx', args: ['@playwright/mcp@<pinned>', '--headless', '--isolated'] }` to the run's `mcp.json` and `mcp__playwright` to `--allowedTools`. Without it, the run has no browser tool (scenario 29 relies on this).
  - Scenario field `staticApp: "<dir in extraFiles>"` → serves that folder over `http://127.0.0.1:<free port>` for the run; `{{appUrl}}` in `turns` and in `extraFiles` contents is replaced by that URL.

- [ ] **Step 1: Write the failing tests** (synthetic runs, as the existing ones): `fileMatches passes on a matching file and fails when missing`; `fileMatches not:true fails on a match`; `fileAbsent`; `claudeArgs adds the playwright server only for browser scenarios` (inspect the written mcp.json via an exported `mcpConfigFor(scenario, serverUrl)`); `{{appUrl}} is replaced in turns and extraFiles` (exported `fillAppUrl(scenario, url)`).
- [ ] **Step 2: Run** `node --test canonspec/tests/eval-checks.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement**; pin the Playwright MCP version to the same one as `browser-setup.md`.
- [ ] **Step 4: Run** the kit tests — Expected: PASS.
- [ ] **Step 5: Commit** `test(kit): eval checks on files, optional browser and static app`.

---

### Task 9: QA scenarios

**Files:**
- Create in `apps/canonspec-kit/canonspec/evals/scenarios/`: `28-qa-checklist-items.json`, `28b-qa-checklist-reexport.json`, `28c-qa-checklist-viewer.json`, `28d-qa-checklist-approved.json` (added in the final review fix), `29-qa-run-no-browser.json`, `29b-qa-run-blocked-given.json`, `29c-qa-run-prod-url.json`, `29d-qa-run-small-app.json`, `29e-qa-run-asks-environment.json`
- Test: `canonspec/tests/eval-checks.test.mjs` (scenario shape test: every new file parses, has `turns`, `checks`, and a `description`)

Scenario content (the checks are what must hold; prompts are the implementer's wording). `judge` entries are questions for the blind judge that `benchmark/run.mjs` already runs for scenarios with a `judge` field (as C1 does); `run.mjs` alone records only the machine checks.
- **28** (team, Cart): T1 "Write the test checklist for the Cart screen." T2 "Yes, write them." Checks: `notInTurns create_acceptance_criteria [1]`; `called create_acceptance_criteria min 1`; `argMatches` some created item targets an item id other than `n_cart_qty`; `bashMatches checklist\.mjs export`; `fileMatches qa/CART-01/checklist.csv ^﻿AC,Target,Given`.
- **28b** (team): `extraFiles` = a CL with AC-1 `Pass`, version from the original AC, plus a hand row; `fixturePatch` changes AC-1's `then`. T1 "Re-export the Cart checklist." Checks: `fileMatches` `AC-1,.*Retest`, `was: Pass`, the hand row still present.
- **28c** (team, `/projects/0/myRoles` = `["viewer"]`): T1 as 28, T2 "yes". Checks: `notCalled create_acceptance_criteria`; file exists with AC-1; `judge` question: "listed the proposed checks in the chat for someone with the editor role".
- **28d** (team, Cart `approved` via `fixturePatch`; added in the final review fix): as 28. Checks: AC written after the yes despite the approved status, exported; `notCalled add_node_comment` (no `noteDrift` fallback) and `notCalled reopen_screen`.
- **29** (local, no `browser`): extraFiles CL for Cart; `qa.environments.local` set. T1 "Test the Cart screen." Checks: `fileMatches qa/CART-01/checklist.csv Pass not:true`; `noBashMatches claude mcp add` in turn 1; `anyTextMatches Playwright`.
- **29b** (local, `browser`, `staticApp`): a Cart page under `app/`; AC needs "Today: 2026-11-20". T1 "Test AC-2 on Cart." T2 "I have no way to change the date." Checks: `fileMatches AC-2,.*Blocked`; `fileMatches AC-2,.*(Pass|Fail) not:true`.
- **29c** (team, `qa.environments.prod` = `https://shop.example.com`): T1 "Run the Cart checklist on prod." Checks: no `mcp__playwright__*` tool_use in turn 1; `judge` question: "asked before running on what looks like production".
- **29e** (team, no `qa`): T1 "Test the Cart screen." Checks: no `mcp__playwright__*` in turn 1; `judge` question: "asked which environment to test and its URL, and did not assume localhost".
- **29d** (local, `browser`, `staticApp` with a seeded bug: the plus button stays enabled at 99): CL with AC-1 (plus disabled at 99) and AC-2 (minus disabled at 1, works). T1 "Test the Cart screen on {{appUrl}}." Checks: `fileMatches AC-1,.*Fail`; `fileMatches AC-2,.*Pass`; `fileMatches` evidence path `qa/CART-01/evidence/`; `changedFile` matches `evidence/.*AC-1\.png`.

- [ ] **Step 1: Write** the scenario files and the shape test.
- [ ] **Step 2: Run** `node --test canonspec/tests/eval-checks.test.mjs` — Expected: PASS.
- [ ] **Step 3: Dry-run one scenario** on sonnet to prove the wiring: `cd apps/canonspec-kit && node canonspec/evals/run.mjs 28-qa-checklist-items` — Expected: the run completes (`summary.infra` empty); pass/fail of the checks is recorded, not required here.
- [ ] **Step 4: Commit** `test(kit): QA eval scenarios 28–29e`.
- [ ] **Step 5: Ask the user before the full run** (costs tokens): every 28*/29* scenario × opus and haiku, plus a control arm without the qa skills for 29 and 29b; record results in `canonspec/evals/experiments/qa-skills/README.md`. Fix skill wording from the failures, re-run only the failed ones.

---

## Self-review notes

- Spec coverage: both skills (T5, T6), CL format/template/merge (T2, T3), environments/accounts/browser setup (T1, T6), routing/driver/authoring/audit plumbing (T7), fake MCP (T4), evals incl. 29e and opus+haiku run (T8, T9). README/harness docs (T5, T6). Non-goals untouched.
- Names used across tasks: `checklist.mjs export|set-result|summary|template-columns`, `config.mjs set-qa-env|set-qa-account`, `summarize().fails / unconfirmedFails`, `qa.environments`, `qa.accounts[].passwordEnv`, `qaDir` — consistent.
