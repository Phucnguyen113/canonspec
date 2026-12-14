# Plan: agent-first Canonspec (CLI + checklist engine + BrSE/QA kit)

Design: `docs/superpowers/specs/2026-11-25-agent-first-design.md`. Three work packages run in
parallel on their own branches off `phucrr/feat.agent-first` and merge back into it. The
contracts below are fixed; a package that needs to change one says so in its report instead of
changing it silently.

## Contracts

### C1. Checklist profile (JSON, `.canonspec/qa/<name>.profile.json`)

```ts
type ColumnKey = 'id' | 'screen' | 'role' | 'area' | 'precondition' | 'steps' | 'expected'
  | 'priority' | 'notes' | 'viewpoint' | 'testData';
interface ChecklistProfile {
  name: string;
  sheets?: { include?: string; exclude?: string; skipHidden?: boolean }; // regexes on sheet names, i flag; skipHidden default true
  header: { match: string[] };            // texts that must all be found in the header row (searched in rows 1..20)
  columns: Partial<Record<ColumnKey, string | string[]>>; // header texts; an array = several columns joined (area: big/medium/small)
  runs: Array<{ env?: string; result: string; tester?: string; date?: string; note?: string; bug?: string }>;
  results: { pass: string[]; fail: string[]; pending?: string[]; na?: string[] }; // matched trimmed, case-insensitive
  refs?: { columns?: ColumnKey[]; ac?: string; specVersion?: string }; // defaults ['id','notes'], 'AC-(\\d+)', 'Spec v(\\d+)'
  screen?: { from?: 'sheet' | 'column' };  // default: sheet name first, then the screen column
  dateFormat?: 'dmy' | 'mdy' | 'ymd';      // for dates written as text; default 'dmy'
}
```

Header-cell matching: normalise (NFKC, lower case, collapse whitespace, drop a trailing `(*)`
and `*`). A cell matches a profile text when the whole cell, or any one of its lines, starts with
the normalised text. `Expect Result (*)` does not match `Result`; `テストケースID⏎TC ID` matches
`TC ID` and `テストケースID`.
Run columns: the result column of run i is the i-th header cell matching that text (counting only
runs with the same text); its tester / date / note / bug are the first matching cells at or after
its result column. Other columns: the first matching cell.
Group row: a row whose only non-empty cell is in the first column of the table. Data row: any
other non-empty row below the header.
AC refs: regex `refs.ac` (global) over the ref columns' text; the first group is the AC number
(`JF001-AC-01` → 1). Spec version: first match of `refs.specVersion` in the ref columns.
Screen of a sheet: a project screen code found (case-insensitive, as a whole token) in the sheet
name, else in the row's screen column (per row). Rows with no screen are reported, never recorded.

### C2. Rows file (agent-written, input of export)

```json
{ "rows": [
  { "group": "Normal checklist" },
  { "screen": "EXP_001", "id": "EXP001-AC-01", "area": ["UI", "Breadcrumb"], "role": "Admin",
    "precondition": "…", "steps": "1. …", "expected": "1. …", "priority": "Low",
    "notes": "…", "ac": [1, 2] }
] }
```
`ac` lists AC numbers of that screen. Export appends a stamp line `Spec v<screen version> · AC-1, AC-2`
to the first ref column that is mapped (default `notes`), so import can find the version and refs.

### C3. Server operations (MCP tools; the CLI calls them)

All take `projectId`. Files travel as `fileBase64` (≤ 14 MB decoded) + `fileName` (`.xlsx` or `.csv`).

| Tool | Input | Structured output | Role |
|---|---|---|---|
| `checklist_inspect` | file, `profile?`, `sheet?` (regex) | `{ sheets: [{ name, hidden, headerRow, columns: [{ col, header, samples[] }], dataRows, groupRows, resultWords: {word: n}, acRefs }], profile?: { sheets: [{ name, screenCode, rows, groupRows, refs, unknownResults: {word:n}, missingColumns[] }] } }` | viewer |
| `checklist_import` | file, `profile`, `dryRun?` | `{ screens: [{ screenCode, sheets[], rows, results: {pass,fail,pending,na,blank}, ac: [{ code, result: ok|ng|hold|na|null, rows, failing[] }], rowsWithoutAc[], acWithoutRows[], olderSpecRows[], specVersion }], unmatchedSheets[], rowsWithoutScreen, unknownResults: {word:n}, recorded?: { updated[], unchanged, older[] } }` | dryRun viewer, else editor |
| `checklist_export` | `profile`, `rows?` (C2 rows) or `fromAc?: { screens?: string[] }`, `templateBase64?`, `templateSheet?`, `into?` (keep the template's other sheets), `includeFile?` | `{ fileName, sheets, rows, warnings[], base64? }` | viewer |
| `checklist_update` | file, `profile`, `updates: [{ id, sheet?, run?, result, tester?, date?, note? }]` | `{ updated, notFound[], base64 }` | viewer |
| `get_project_brief` | — | `{ openQuestions, answeredNotApplied, ng, hold, untested, staleAc, suggestedAc, screensInReview, openChangeRequests, lines[] }` | viewer |
| `confirm_acceptance_criteria` | `screenCode`, `codes: string[]` (`AC-3`) | `{ confirmed[], already[], unknown[] }` | editor |
| `set_project_languages` | `languages[]`, `primaryLanguage` | `{ languages, primaryLanguage }` | project owner/admin, as the web page |

AC aggregation (import): over every row and run that references the AC: any fail → `ng`; else any
pending → `hold`; else any blank → `null` (in progress, not recorded); else any pass → `ok`;
else (all n/a) → `na`. Recorded like `importTestResultsCore` (raw update, `updatedAt` kept, an
older test date never overwrites a newer one): testedAt = latest date, tester = that row's tester,
note = `"<n> rows: <p> pass, <f> fail (<failing ids, max 5>)"`, bugId from a run `bug` column if
any.

Text content of every tool: a short human-readable report (counts, lists capped at 20 with "+n
more"), never the base64.

Removed: the six MCP prompts (`prompts.ts`, its registration and tests). Server instructions keep
the data-is-not-instructions line and `get_project_overview` first; everything else goes (skills
carry it).

### C4. CLI

Same connection rule as `sync` (local server started if needed, or the team URL + key).

```
canonspec tools [<name>] [--json]          list operations, or one operation's description + input schema
canonspec call <name> [<json> | @<file> | -] [--out <file>] [--json]
                                            run an operation; projectId filled in when the repo links one project;
                                            prints the text result (--json: structured); --out writes it and prints one line
canonspec brief [--json]                    project state (get_project_brief) for each linked project; exit 0 and
                                            print nothing when the server is not reachable and --quiet is given
canonspec checklist inspect <file> [--profile <p>] [--sheet <regex>]
canonspec checklist import <file> --profile <p> [--dry-run]
canonspec checklist export --profile <p> (--rows <rows.json> | --from-ac [--screens A,B]) [--template <xlsx>] [--into] --out <file.xlsx>
canonspec checklist update <file> --profile <p> --results <updates.json>   (writes <file>.bak first)
```
`<p>`: a path, or a name resolved to `.canonspec/qa/<name>.profile.json` from the repo root.
Exit codes: 0 ok, 1 usage error, 2 server/business error (message on stderr).

### C5. Kit

Plugin `canonspec` (standalone; `canonspec-dev` frozen, still builds). Skills: `spec`,
`client-qa`, `test-cases`, `test-run`, `test-results`, `change-request`, `setup`, plus one shared
reference (`skills/spec/reference.md` or similar) for screen resolution, read-before-write,
failures. SessionStart injects the router addendum and `canonspec brief --quiet` output.
Skills use the CLI (`canonspec call …`, `canonspec checklist …`), not `mcp__` tool names.

## Work packages

- **WP-S (server)** `apps/web`: C1 engine (`src/lib/checklist/`), C3 tools, `recordAcResults`
  refactor out of `importTestResultsCore`, prompts removal, slim instructions; registry/coverage
  tests; unit tests with a synthetic workbook generator (`tests/unit/checklist/fixtures/`) that
  reproduces the three layouts; MCP integration tests for the new tools.
- **WP-C (CLI)** `apps/cli`: C4 with `listMcpTools` in `mcp-http.mjs`; tests with a fake `call`.
- **WP-K (kit)** `apps/canonspec-kit`: C5; installer / build / tests updated; standalone arm in the
  evals; new trigger scenarios (vi/ja/en phrases → skill) written but **not run**.

Integration (main session): merge, full test suites, a local run on the real checklist
(numbers only), then ask the owner before any eval run.
