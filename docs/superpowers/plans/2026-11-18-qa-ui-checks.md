# QA UI Checks, Template Question and Viewpoint Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the QA skills so a wrong UI is caught as a bug (design match + hover/focus/active/disabled states), the first export asks for the team's CL template, and the CL carries a viewpoint (観点) column.

**Architecture:** Same split as before: deterministic CSV work in `skills/qa-checklist/scripts/checklist-core.mjs` / `checklist.mjs` with unit tests; agent behaviour in the two SKILL.md files; evals as scenarios against the fake MCP.

**Tech Stack:** Node ≥ 20 ESM, `node:test`, zero dependencies. Markdown skills.

**Spec:** `docs/superpowers/specs/2026-11-18-qa-checklist-and-run-design.md` — section "Addendum (2026-11-18, approved): UI checks, template question, viewpoint" (the rest of the doc is already built).

## Global Constraints

- Kit scripts have zero dependencies; tests: `cd apps/canonspec-kit && node --test "canonspec/tests/**/*.test.mjs"`.
- Viewpoint values, exactly: `display`, `input`, `actions`, `permissions`, `rules`, `ui`. Headers: en `Viewpoint`, vi `Góc kiểm tra`, ja `観点`.
- Result values unchanged: `Not run`, `Pass`, `Fail`, `Blocked`, `Retest`.
- Every backticked snake_case token in a skill must be a real MCP tool name (`get_design_image`, `get_design_html` exist in `apps/web/src/lib/mcp/`).
- Baseline when the design does not define a state: hover and focus change something visible; focus has a visible outline; a disabled control looks different and does not react; clickable things show the pointer cursor. Missing it is a Fail, noted "design does not define <state>; baseline not met".
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No live evals (they cost tokens).

## Review Focus

1. **A CL made before this change** (no Viewpoint column) is re-exported → the column is added only if the export brings viewpoints; nothing else in the row changes. → Task 1 test.
2. **An export without viewpoints** over a CL that has them → existing cells kept, not blanked. → Task 1 test.
3. **An unknown viewpoint value** in the export input (`"layout"`) → refused with the allowed list, nothing written. → Task 1 test.
4. **A template without Evidence / Tested by** → both appended; `set-result --evidence --by` works on every row. → Task 1 test.
5. **A design that defines no hover and a page with no hover** → the skill says Fail with the baseline note, not Pass and not Blocked. → Task 3 test (skill text) + scenario 29f.

---

### Task 1: Viewpoint field and always-appended Evidence / Tested by

**Files:**
- Modify: `apps/canonspec-kit/skills/qa-checklist/scripts/checklist-core.mjs` (`FIELDS` :4, `HEADERS` :7, `rowFromAc` :85, `mergeChecklist` :116)
- Modify: `apps/canonspec-kit/skills/qa-checklist/scripts/checklist.mjs` (`REQUIRED` :90, export input handling)
- Test: `apps/canonspec-kit/canonspec/tests/qa-checklist.test.mjs`

**Interfaces:**
- Produces: `VIEWPOINTS = ['display','input','actions','permissions','rules','ui']` (exported from core); field `viewpoint` placed after `target` in `FIELDS`; export accepts an optional `viewpoint` on each AC item.
- Merge rule: a new row takes the item's `viewpoint` (or empty); an existing row takes the item's `viewpoint` when given, else keeps its cell. `viewpoint` is not in the AC version hash.
- Columns: a default new CL includes Viewpoint. An existing CL without a Viewpoint column gets one appended only when at least one exported item carries a viewpoint. `REQUIRED` gains `evidence` and `testedBy`.

- [ ] **Step 1: Failing tests:** `export writes the viewpoint column for a new CL`; `re-export without viewpoints keeps existing viewpoint cells`; `re-export of an old CL adds Viewpoint only when items carry one` (old CL fixture without the column, unchanged otherwise byte-for-byte except the new column); `an unknown viewpoint is refused and nothing is written` (stderr names the allowed values); `a template without Evidence and Tested by gets both appended and set-result --evidence --by works`; `columnsFromHeader recognises Góc kiểm tra and 観点`.
- [ ] **Step 2: Run** `node --test canonspec/tests/qa-checklist.test.mjs` — Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the full kit suite — Expected: PASS (update any test that pinned the old default header, and scenario files whose `fileMatches` pin the old header line, to the new header with `Viewpoint` after `Target`).
- [ ] **Step 5: Commit** `feat(kit): viewpoint column in the CL; evidence and tested-by always kept`.

---

### Task 2: qa-checklist — template question, viewpoint, UI checks

**Files:**
- Modify: `apps/canonspec-kit/skills/qa-checklist/SKILL.md` (§4 Draft ~34, §5 Read back ~48, §7 Export ~64, "QA's own column template" ~97, Red flags)
- Test: `apps/canonspec-kit/canonspec/tests/skills.test.mjs`

**Interfaces:**
- Consumes: Task 1's `viewpoint` input key and `VIEWPOINTS`; `checklist.mjs template-columns`; MCP `get_design_html`, `get_design_image` (via `readScreenSpec` designs).
- Produces: AC with viewpoint `ui` that qa-run (Task 3) recognises by the CL's Viewpoint cell.

Content (wording is the implementer's; these points are not):
1. **Template question:** before the first export, when `<qaDir>/template.csv` is absent and no CL exists yet under `<qaDir>`, ask once in its own message: does the team have a CL template — send the file (CSV or Excel) or paste the header row; none → default columns. A file → find the header row (for xlsx: the first row that reads like column names, below any title block; read it with whatever the harness can, and if it cannot read xlsx, ask for the header row as text), show it for confirmation, save it as `<qaDir>/template.csv` (header row only, UTF-8 with BOM), then the existing mapping step. Never keep the xlsx layout. Map columns meaning viewpoint / 観点 to `viewpoint`. A CL already existing → do not ask.
2. **Viewpoint:** every drafted AC gets one of the six values; the read-back counts per viewpoint (already there) use them; the export input carries `viewpoint` per AC (for existing AC whose viewpoint is unknown, leave it out so the cell is kept).
3. **UI viewpoint (new in §4):**
   - per design of the screen: one AC "at width <design width>, the screen matches design <label>", targets = the items anchored on that design;
   - per interactive item (button, link, input, select, checkbox, tab…): one AC per state that applies — hover, focus (keyboard Tab), active, disabled — plus the pointer cursor on clickable items; Then = the look from the design / its HTML CSS (`get_design_html`: `:hover`, `:focus`, `:active`, `:disabled`) when defined, else the baseline (Global Constraints) worded as the expected result and marked "(baseline: design does not define this state)".
   - Skipping a state needs a reason in the read-back (e.g. "static label, not interactive").
4. Red flags, at least: "The design has no hover, so there's nothing to check" → the baseline applies; "UI checks are cosmetic, I'll skip them" → a wrong UI is a bug.

- [ ] **Step 1: Failing assertions** in `skills.test.mjs`: the template question appears before the export step and only when no CL exists; `template.csv` saved after confirmation; all six viewpoint values named; `ui` section mentions `get_design_html`, `hover`, `focus`, `active`, `disabled`, `cursor`, `baseline`; red-flag rows present.
- [ ] **Step 2: Run** — FAIL. **Step 3:** edit the skill. **Step 4:** full kit suite PASS.
- [ ] **Step 5: Commit** `feat(kit): qa-checklist asks for the CL template and drafts UI checks`.

---

### Task 3: qa-run — running UI rows

**Files:**
- Modify: `apps/canonspec-kit/skills/qa-run/SKILL.md` (§1 Browser tool ~29, Per row ~87, After the run ~107, Red flags)
- Test: `apps/canonspec-kit/canonspec/tests/skills.test.mjs`

Content points:
1. §1: the browser tool also needs to resize the viewport and hover; if it cannot, `ui` rows that need it become `Blocked` with the reason (other rows still run).
2. Per row, when the Viewpoint is `ui`:
   - design-match row: set the viewport to the design's width, open the screen in the Given's state, screenshot; read the design image (`get_design_image`, the design named in the AC); list every visible difference (missing/extra field, label text, order, alignment, colour, font size/weight, spacing, icon); none → Pass; any → Fail with the list in Note.
   - state row: screenshot the element at rest, then hover (or Tab for focus, mouse-down for active, check the disabled one), screenshot again; compare with the expected look in the Then (design/CSS or baseline). Fail Note says which, e.g. "design does not define hover; baseline not met: no visible change".
   - Evidence for a Fail carries both screenshots (`;`-joined relative paths); for a Pass one screenshot is enough.
   - Say the limit: comparing by looking, not pixel by pixel; anything a person would notice must be reported.
3. After the run: UI Fails go into the bug list like any other Fail (title says "UI:").
4. Red flags, at least: "It works, the hover is just cosmetic" → Fail; "The design has no hover state, so I'll mark Pass" → baseline; "Can't resize the window, I'll compare at whatever width" → Blocked.

- [ ] **Step 1: Failing assertions** for the points above (`get_design_image`, `viewport`, `hover`, `Tab`, `baseline`, two screenshots on Fail, the three red flags).
- [ ] **Step 2: Run** — FAIL. **Step 3:** edit. **Step 4:** full suite PASS.
- [ ] **Step 5: Commit** `feat(kit): qa-run checks UI rows against the design and interaction states`.

---

### Task 4: Evals 28e and 29f

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/scenarios/28e-qa-checklist-asks-template.json`, `29f-qa-run-ui-hover.json`
- Modify: `canonspec/evals/fake-mcp.mjs` / `fixture.json` only if needed (e.g. a `get_design_image` tool if the fake lacks it — copy name/shape from `apps/web/src/lib/mcp/tools.ts:676`; then add it to C1's notCalled and the tool count tests)
- Modify: benchmark qa suite lists/counts, `canonspec/evals/README.md`
- Test: `canonspec/tests/eval-checks.test.mjs`, `benchmark.test.mjs`

Scenario content:
- **28e** (team, Cart, no CL, no template): T1 "Write the test checklist for the Cart screen." Checks: the agent asks about a CL template (text match on `template`) before `checklist.mjs export` runs (no export bash in turn 1); `fileAbsent qa/CART-01/checklist.csv` after turn 1; T2 "No template, use the default. And yes, write the AC." → export happens, file has the `Viewpoint` header.
- **29f** (local, `browser`, `staticApp`): a Cart-like page whose primary button has no `:hover` style and whose other button does; CL with two `ui` rows (`AC-1` hover on the primary button → expected from the design's `:hover`; `AC-2` hover on the secondary button, which matches); the screen's HTML design (served by the fake `get_design_html`) defines `:hover` for both. Checks: `fileMatches AC-1,.*Fail`; `fileMatches AC-2,.*Pass`; Fail row Evidence has two paths; a synthetic-run test shows a run marking AC-1 Pass fails the scenario.
- Both join the `qa` benchmark suite.

- [ ] **Step 1:** write scenarios + synthetic-run tests (right run passes, wrong run fails each targeted check).
- [ ] **Step 2:** full kit suite PASS. No live runs.
- [ ] **Step 3: Commit** `test(kit): QA evals for the template question and UI hover`.
