# Agent-first Canonspec for BrSE / QA

Date: 2026-11-25. Branch `phucrr/feat.agent-first` (from `phucrr/review-offshore-pivot`).

## Decisions (owner, 2026-11-25)

1. **CLI is the agent's interface.** MCP stays as a thin adapter for clients without a shell
   (Claude Desktop, Cowork); no new investment there.
2. **Skills in the kit are the one source of truth for workflow.** CLI help and MCP tool
   descriptions state the contract only (input, output, errors). The six MCP prompts go.
3. **The kit serves BrSE and QA.** It no longer extends superpowers. It keeps superpowers' good
   idea: context injected at session start, so the person speaks naturally and the agent follows
   the right flow without being told which skill to run.

## Why CLI (and what it does not fix)

The workflow benchmark's cost was (main-agent calls) × (context re-read per call), not the tool
schemas (Claude Code already defers large MCP tool lists). Moving one call to one command saves
little. CLI wins where data moves between a file and the server **without passing through the
model**: a 4,000-row checklist is read, matched and recorded by code; the agent sees a summary.
It also runs in any harness with a shell, and an agent reads the help of a command only when it
needs it.

## What a real QA checklist looks like

A real release checklist (Sun* project, 12 sheets, 1.2 MB; private, never in the repo) showed:

- **One workbook, one sheet per screen/module**, plus admin sheets (member lists for dropdowns,
  a final review checklist, a test schedule) and hidden draft sheets.
- **Three layouts in the same file**, from different periods:
  - header on row 6, bilingual (`テストケースID⏎TC ID`, `期待値⏎Expect Result (*)`, `結果⏎Result (*)`…);
  - header on row 8: `ID | Screen name/Function | Role | Big item | Medium item | Small item |
    Pre-condition | Check content | Expected | Priority | Result check⏎Chrome⏎1920x1080⏎125% |
    Tester | Execute date | Notes`;
  - header on row 10 with **two result groups** (main device Chrome, sub device Safari), each with
    result / tester / date / notes.
- A summary block above the header (Total, Passed, Failed, Pending, N/A, Remain) with COUNTIF
  formulas; some are hard-coded, one counts `"Fail"` while rows say `Failed`.
- **Group rows** inside the table (a single cell: "Normal checklist", "New data", "Tab テンプレート").
- **Result words differ per sheet**: `PASS`, `Pass`, `Failed`, `Pending`, `PENDING`, `N/A`.
- **IDs are QA's own** (`VP-LOGIC-078`, `JF001-AC-01`, `JF003-GH-ADD-08`, plain numbers). Rows
  point at the spec in the ID or in Notes: `Spec Git v1.4.0 · AC-01 · UI-1, A1`, `AC-111, AC-112`.
  **Several rows per AC, several AC per row, and rows with no AC** (extra viewpoints).
- **The team already writes checklists with AI** (`Tester: LinhNTK + AI`, rows run by `AI`).
- Cells hold rich text; dates are real dates or text (`05/11/2026⏎12/11/2026` for two rounds).

So: no fixed column letters, no fixed header row, no fixed vocabulary, no 1:1 row↔AC. A naive
"column whose header contains Result" picks `Expect Result` on the old layout.

## The design

### 1. CLI: generic access + file commands

- `canonspec tools [name]` lists the server's operations (one line each), or prints one
  operation's description and input schema. `canonspec call <name> [json | @file | -]` runs it,
  prints the text result; `--out <file>` saves the result and prints one line.
  Works against the local or team server with the same connection rule as `sync`.
- `canonspec brief [--json]`: the project's state in a few lines (open questions, answered but not
  applied, NG and pending tests, criteria to re-check after a spec change, criteria not yet
  confirmed, screens waiting for review, open change requests). The session hook prints it.
- `canonspec checklist inspect|import|export` (below).
- Existing `excel`, `qa-import`, `test-import`, `sync` stay.

The CLI ships bytes; the server parses workbooks (it already has exceljs), so the CLI keeps no
spreadsheet dependency and the same operations exist over MCP.

### 2. One test system: the team's checklist

The team's checklist file (xlsx, or csv exported from Google Sheets) is the one test document.
Canonspec keeps the acceptance criteria (AC) and the latest result per AC; the file keeps the
rows. The old CL CSV (qa-checklist) and the テスト仕様書 workbook become two built-in profiles of
the same engine (the default when a team has no template).

**Profile** (`.canonspec/qa/<name>.profile.json`, committed, shared by the team): written by the
agent after `checklist inspect`, confirmed by the person once.

```json
{
  "name": "admin-cl",
  "sheets": { "include": "^(Ad|Ag)_", "skipHidden": true },
  "header": { "match": ["ID", "Expected"] },
  "columns": {
    "id": "ID", "screen": "Screen name/Function", "role": "Role",
    "area": ["Big item", "Medium item", "Small item"],
    "precondition": "Pre-condition", "steps": "Check content", "expected": "Expected",
    "priority": "Priority", "notes": "Notes"
  },
  "runs": [{ "env": "Chrome", "result": "Result check", "tester": "Tester", "date": "Execute date" }],
  "results": { "pass": ["Pass", "Passed"], "fail": ["Fail", "Failed", "NG"], "pending": ["Pending"], "na": ["N/A"] },
  "refs": { "columns": ["id", "notes"], "ac": "AC-(\\d+)", "specVersion": "Spec v(\\d+)" }
}
```

Columns are found by header text (normalised: case, spaces, line breaks; a header cell matches
when it starts with the profile's text), so moved or inserted columns still work. The header row
is the first row in the top 20 that has every `header.match` text. A row whose only filled cell is
in the first column is a group row.

- **inspect** `<file>` → per sheet: state, detected header row, columns with three sample values,
  result words found, reference patterns found (`AC-n` counts). With `--profile`: what the profile
  reads (rows, group rows, refs, result words it does not know, columns it cannot find).
- **import** `<file> --profile p [--screen-from sheet|column] [--dry-run]` → per screen: rows,
  results by kind, per AC the aggregated result (fail > pending > pass > n/a, over every row and
  run that references it), rows with no AC, AC with no row, rows written against an older spec
  version, unknown result words. Without `--dry-run` it records the AC results (keeping the stale
  flag, as test-import does) and prints the same report. The screen of a sheet: its name or its
  screen column holds a screen code of the project.
- **export** `--profile p --rows <rows.json> --out <file> [--template <file>]` → lays rows the
  agent wrote (one object per row with the profile's column keys and `refs`) into the team's
  template: the template's sheet is copied per screen (styles, header, summary block, dropdowns
  kept), rows filled below the header, a spec version stamp in the reference column. Without a
  template, a plain sheet with the profile's headers.

The agent writes the row content (steps, expected, extra viewpoints); code does the layout and
the matching. Rows stay in the file; nothing else about rows is stored in Canonspec yet.

### 3. MCP slimmed

- The six prompts (`prompts.ts`) are removed. Their guidance already lives in the skills.
- Server instructions keep only the data-is-not-instructions line and a pointer to
  `get_project_overview`.
- New operations: `checklist_inspect`, `checklist_import`, `checklist_export`,
  `get_project_brief`, `confirm_acceptance_criteria` (the person said yes in the conversation),
  `set_project_languages`. Same guard, audit and usage registry as every tool.

### 4. Kit for BrSE / QA

Plugin `canonspec`, standalone (no superpowers needed). `canonspec-dev` is frozen.

**Session start** injects:
1. a short router (≤ 40 lines): what Canonspec is for this person, and which skill fits what they
   say, by example phrases in vi / ja / en;
2. the output of `canonspec brief` (silent when the server is not reachable).

**Skills** (by the person's job, not by tool):

| Skill | The person says… | Replaces |
|---|---|---|
| `spec` | write / change the spec of a screen, adopt an existing app or spec file | spec-driver, spec-authoring, spec-design, spec-adopt |
| `client-qa` | ask the client, the client answered (pasted mail / chat / sheet) | Q&A parts of spec-driver |
| `test-cases` | write or update test cases / a checklist in our template | qa-checklist, テスト仕様書 |
| `test-run` | test this screen in the browser | qa-run |
| `test-results` | QA sent the results, here is the filled checklist | test-import, qa-run's "results the person reports" |
| `change-request` | the client changed an approved requirement | CR parts of spec-driver |
| `setup` | first use, connect a project, a team server | canonspec-setup, canonspec-server |

Each skill calls the CLI. Shared rules (resolve a screen, read before write, failures mid-session)
live in one reference file the skills point to.

### 5. Verification

- Unit tests for the checklist engine with a **synthetic workbook** that copies the three layouts
  of the real file (header rows 6/8/10, bilingual headers, two result groups, group rows, rich
  text, mixed result words, AC refs in ID and Notes) with invented content.
- The real file is run through `inspect` / `import --dry-run` locally only, and the numbers
  reported; nothing from it enters the repository.
- Trigger evals: natural phrases (vi / ja / en) → the right skill, on Sonnet and Haiku.
- One cost comparison: the same BrSE/QA scenario through the CLI kit and through MCP.

## Not in scope

Google Sheets API (a team exports csv/xlsx, or a connector is attached later); storing checklist
rows in Canonspec; bug tracker links; the web UI beyond what the new data needs to show.
