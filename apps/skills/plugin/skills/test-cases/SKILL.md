---
name: test-cases
description: Only in a repository whose root has a .canonspec.json file; otherwise do not load it or bring up Canonspec. Use when the person wants test cases or a test checklist (テスト仕様書, チェックリスト) written or updated for screens, in the team's own template or the default one, or asks what QA should test, which items have no test, or for acceptance criteria to cover a screen. Examples - "viết test case cho màn đăng nhập theo template của team", "cập nhật checklist sau khi spec đổi", "この画面のテストケースをうちのテンプレートで作って", "テスト仕様書を作成して", "write the test checklist for EXP_001", "what should QA test on the cart screen"
---

# Test cases

The team's checklist file (xlsx, or csv exported from Google Sheets) is the one test document. Canonspec keeps the acceptance criteria (AC: Given / When / Then, coded `AC-1`, `AC-2`… per screen) and the latest result per AC; the file keeps the rows. You write the row content; `canonspec checklist` does the layout and the matching. Shared rules (the `canonspec` CLI, read before write, read-back, failures, secrets): `../spec/reference.md`; read it first.

Several screens → one read-back per screen before any write, in the order the person gave.

## 1. The profile: how the team's file is laid out

A profile (`.canonspec/qa/<name>.profile.json`, committed and shared by the team) says where the header row is, which column holds what, the result words, and how a row points at an AC. Every checklist command takes `--profile <name>`.

- One profile there → use it. Several → ask which, once.
- None → ask for the team's template (or an old filled checklist). No template → offer the default one (`default.profile.json` in this skill's directory): after a yes, copy it to `.canonspec/qa/default.profile.json`.
- A file → `canonspec checklist inspect <file>`: per sheet, the header row it found, each column with sample values, the result words and the AC references. Draft the profile from it (its fields: `canonspec tools checklist_inspect`). Show the mapping once, as a table (each key → the header it reads; each run's result, tester and date columns; the result words by kind; the sheets included), and wait. After the yes, save it, then `canonspec checklist inspect <file> --profile <name>` must find every column and know every result word: fix what it reports.

## 2. Read and find the gaps

Resolve the screen, `get_screen_spec`, `list_acceptance_criteria` (the AC with their `targets`, the fixture, `uncoveredRules`).

- A rule in `uncoveredRules`, or an item no AC targets (not counting UI checks), is a gap. A static label or decoration with nothing to check is skipped, with a one-line reason; never skip an item silently.
- AC marked "Spec changed after these criteria were written" are re-checked first.

## 3. Missing AC: draft, read back, write

Only where the spec or its designs state something to check. Each AC checks one behaviour, by viewpoint: display (what is shown, defaults, empty / loading / error states), input (required, limits, formats, messages), actions (buttons, navigation, confirm dialogs), permissions (who may do what), rules (boundaries: just before, at and just after the limit). The Given uses the fixture's concrete data; `targetIds` = the items and rules checked; never repeat an existing AC.

- **Fixture.** None, or it lacks data your AC need → propose it with the AC: the persona and role, a fixed "today", named sample data ("Blue mug, 120,000 VND, 3 in stock"). Accounts are named by role; never a password, key or token.
- **Open points.** The spec does not say what a check needs (a limit, a message) → no AC; it goes on the list of questions for the client (client-qa).
- **Read back** in one message: the count per viewpoint; the AC by item or rule (target, Then); the fixture; what you skipped and why; the open questions. Wait for the yes.
- **Write** after the yes: `set_screen_fixture` first (`expectedUpdatedAt` = the fixture's `updatedAt`, or null), then `create_acceptance_criteria` (at most 50 per call). They land suggested. The person confirms specific AC in the conversation → `confirm_acceptance_criteria` with exactly those codes; a yes to write is not a confirmation.
- Without `editor`: write nothing; list the AC you would add in the chat and go on with the existing ones.

## 4. Write the rows

One JSON file outside the repository, `{ "rows": [...] }`. A row: `screen`, `id` (in the team's ID style, as the inspect samples show), `area` (a list for split columns), `role`, `precondition`, `steps`, `expected`, `priority`, `notes`, `viewpoint`, `testData`, and `ac`: the numbers of the AC it checks (`[3]` for AC-3). A row `{ "group": "…" }` starts a group, as the team's file does.

- Several rows may check one AC (main path, each boundary), one row several AC. A row with no AC is an extra viewpoint the spec does not state as a rule: allowed, and counted in the report.
- Steps and Expected are concrete enough to run without reading the spec: the fixture's data, the exact message.
- **UI rows** (viewpoint `ui`), from the designs. W = the design's `data-width` (`get_design_html`), else half its stored `width`; a modal or toast takes the full-page design's width; an uploaded image → ask at what width it was made. Per design: "at width W px, the screen matches design <label>". Per interactive item: hover, focus (reached with Tab), active (only when the design defines it), disabled (only when the spec shows it), and the pointer cursor on anything clickable. Expected = the look the design or its CSS gives that state; the design defines none → the baseline, ending "(baseline: design does not define this state)": hover changes something visible, focus shows an outline, disabled looks different and does not react.
- In the project's primary language, unless the template is in another.

## 5. Export

```
canonspec checklist export --profile <name> --rows <rows.json> --template <the team's template> --out <new file>
```

- `--template` keeps the team's sheet as it is (styles, header, summary block, dropdowns), copied per screen; without a template, a plain sheet with the profile's headers. `--into` also keeps the template's other sheets. Each row gets a stamp (`Spec v<n> · AC-1, AC-2`) so results can be matched later.
- `--out` is a new file. Never write over the person's file unless they said to replace it.
- "…is locked" → ask them to close it in Excel, then run again once they say so; never retry in a loop.
- The person wants exactly one row per AC and nothing more → `--from-ac [--screens A,B]` instead of `--rows`.

## 6. Hand-off

In a few lines: the file path; rows per screen; rows with no AC; AC with no row (gaps left, with the reason); `warnings`; the open questions. When you wrote AC, open the screen's `screenUrl` (`reference.md`, "Opening a Canonspec page") so a person can confirm them. Next step, one line: run it in the browser (test-run), or QA runs it by hand and sends the file back (test-results).

## Updating a checklist after the spec changed

`canonspec checklist import <file> --profile <name> --dry-run` lists the rows written against an older spec version and the AC with no row. Re-read those AC, rewrite only those rows (same ids), export to a new file, and say which rows changed.

## Red flags

| Thought | Reality |
|---|---|
| "I'll write the AC now and show them after" | The read-back comes first. |
| "The spec doesn't say the limit, I'll assume 255" | It is a question for the client, not a test. |
| "I'll guess which column is Result" | `inspect` reads the file; the person confirms the mapping once. |
| "I'll fill the xlsx myself, it's a few rows" | `canonspec checklist export` keeps the team's layout and stamps each row. |
| "I'll export over their checklist" | A new file, unless they said to replace it. |
| "The design has no hover, so nothing to check" | The baseline applies: hover must change something visible. |
| "They said ok, so the AC are confirmed" | Confirm only the codes they named. |
