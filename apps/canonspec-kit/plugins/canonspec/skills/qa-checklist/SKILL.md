---
name: qa-checklist
description: Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself. Use when writing, updating or exporting a test checklist (CL) or test cases for one or more screens, or when asked what QA should test on a screen
---

# QA Checklist

## Overview

Acceptance criteria (AC) are the test cases Canonspec keeps for a screen: Given / When / Then, coded `AC-1`, `AC-2`…, each linked to the items and rules it checks, plus one shared test fixture (the test data the AC refer to). A QA checklist (CL) is a CSV file in the repository with one row per AC and columns for the result.

**The AC in Canonspec are the source; the CL file is an export.** You write the missing checks as AC, then export the CL with this skill's script. Results written in the CL stay in the file; they do not reach Canonspec.

**CL or test specification.** Two files come from the same AC. The CL (this skill) is a CSV in the repository that canonspec:qa-run runs in a browser. The test specification (テスト仕様書) is the Excel workbook a QA team or the client receives: canonspec:spec-driver's "Excel deliverables" (`canonspec excel --kind test`), and the results QA fills in it import back into Canonspec (`canonspec test-import`), where the coding agent and the screen list see the NG cases. The person asks for the Excel test specification, or test cases for a QA team or the client → write the missing AC with steps 1–6 here, then export the test specification instead of step 7. Not said which → the CL, and mention the other in one line. Operation names and write rules come from **canonspec:spec-driver**; screen resolution from **canonspec:spec-driver**'s "Resolve the screens". This skill does not repeat them.

Several screens → one screen at a time, in the order the person gave, unless they ask for a batch. A batch still gets one read-back per screen before any write.

## The steps

### 1. Resolve and read

Resolve the screen (spec-driver's "Resolve the screens"), then `readScreenSpec`. Keep: the screen's `code` and id, its items and rules, its designs (id, label, width; an anchored item carries its `designId`), `screenUrl`, and from `list_acceptance_criteria` the AC list (each with `targets`), the fixture and `uncoveredRules`. From `listProjects`, keep the project's `primaryLanguage` and `myRoles`.

### 2. Coverage

`uncoveredRules` lists rules (items with `specScope: "screen"`) that no AC targets. It does not cover items: work those out yourself. An uncovered item is an item on the screen (not a rule) whose id appears in no AC's `targets`. Count only AC that are not `ui` checks (Viewpoint `ui` in the CL, or about the look): UI checks target every anchored item and would hide a missing display, input or action check.

Not every item needs a check. A static label or a decoration with nothing the spec asks of it is skipped, with a one-line reason in the read-back. Never skip an item silently.

### 3. Fixture

No fixture → propose one with the AC in step 5: the persona and role, a fixed "today", and named sample data (a product "Blue mug, 120,000 VND, 3 in stock", not "a product"). It is written in step 6, after the yes. A fixture that exists but lacks data your new AC need → propose the additions the same way.

Accounts are named by role ("a signed-in buyer"). Never put a password, key or token into the fixture, an AC or the CL.

### 4. Draft the missing AC

Only where the spec or its designs state something to check. Go through the screen by test viewpoint. Each AC you draft gets exactly one of these six words as its viewpoint; the AC has no field for it, so keep it with the AC and pass it at export (step 7):

- **display:** what is shown, default values, and the empty, loading and error states the spec names;
- **input:** required fields, limits, formats, and the messages the spec gives;
- **actions:** what each button or link does, where it navigates, confirm dialogs;
- **permissions:** what each actor can and cannot do, when the spec says so;
- **rules:** boundaries, just before, at and just after the limit, as the server's `draft_acceptance_criteria` prompt does;
- **ui:** what the screen looks like, against its designs (below).

**UI checks (viewpoint `ui`).** A wrong UI is a bug, even a small one such as a button with no hover state.

- Call `get_design_html` on each design first: the screen's design list does not say what a design was made from, and only a design made from HTML answers. It answers → an HTML design: W is the `data-width` on that design's `data-design` element when present, else half the design's `width` (HTML designs are stored at 2x), and its CSS gives the states below. It is refused → the refusal names the source: `source: figma` → a Figma design, stored at 2x, so W is half its `width`, no question; `source: image` → an uploaded image: ask in the read-back at what width it was made.
- A design narrower than the page (a modal or toast section) takes W from the page: the width of the screen's full-page design, not its own.
- Per design of the screen (each design is one state of it): one AC "at width W px, the screen matches design <label>", W in CSS px: fields, labels, order, layout, colours, type, spacing, icons. Targets: the items anchored on that design; no `sectionId`.
- Per interactive item (button, link, input, select, checkbox, tab…): one AC per state that applies: hover, focus (reached with the keyboard Tab key), active (pressed) and disabled, plus one for the pointer cursor on anything clickable (a text field shows the text cursor: no pointer check there). Target: that item.
- The Then is the look the design gives that state: another design of the screen that shows it, or, for an HTML design, its CSS from `get_design_html` (`:hover`, `:focus`, `:focus-visible`, `:active`, `:disabled`). When the design does not define the state, the Then is the baseline, worded as the expected result and ending "(baseline: design does not define this state)":
  - hover: something visible changes (colour, underline, shadow);
  - focus: a visible outline appears;
  - disabled: it looks different from the enabled control and does not react to clicks or typing;
  - cursor: the pointer cursor over anything clickable.
- "Matches design" and the baseline marker are written in the AC's language like the rest of the AC; qa-run recognises them in any language.
- A state the design leaves out is not an open question: the baseline is the check. Active has no baseline, so it gets an AC only when the design defines it. Disabled applies only when the spec or a design shows the item disabled.

Each AC checks one behaviour. The Given uses the fixture's concrete data. Set `targetIds` to the ids of the items and rules the AC checks, and `sectionId` to the section of the item or rule it checks (none when that item or rule has no section), and refer to an item in the text by its id (`[@Name](spec:node/<id>)`), never by a guessed name. Check the existing AC first: never draft one that repeats a check already there.

Where the spec leaves something out that a check needs (a limit, a message, who may do it), write no AC for it. It goes on the open questions list. Write the AC in the project's primary language.

### 5. Read back, then wait

One message, before anything is written:

- the count of new AC per viewpoint (display, input, actions, permissions, rules, ui);
- the list grouped by item or rule, one line each: the code it will likely get, its target, and the Then;
- the fixture, if you propose one or add to it;
- what you skipped and why, including each UI state you left out for an interactive item, with its reason ("static label, not interactive", "never disabled on this screen", "design defines no active look");
- the open questions: checks you could not write because the spec does not say.

Then wait. Write nothing before their yes. A yes with changes → work the changes in and read back what changed, as spec-authoring does.

### 6. Write

After the yes, write the fixture first, if you proposed one or added to it: `set_screen_fixture`, passing `expectedUpdatedAt` = the `fixture.updatedAt` you read, or null when there was none. Then the AC, with `writeAC` (`create_acceptance_criteria`, at most 50 per call; more → several calls). They land `suggested`; a person confirms them in the app. AC can be written on an approved screen too. A call that fails may still have landed: re-read with `list_acceptance_criteria` before calling again (spec-driver "Failures mid-session").

### 7. Export the CL

Always with the script, never by writing the CSV yourself: the script adds the byte-order mark Excel needs for Vietnamese and Japanese, keeps the results already in the file, and versions each row.

Always run `node <this skill's directory>/scripts/checklist.mjs template-columns` from the repository root first. It prints `template` (the header row of `<qaDir>/template.csv`, or null) and `checklists` (the CLs already under `<qaDir>`; `qaDir` comes from `.canonspec.json`, default `qa`). `template` is null and `checklists` is empty → ask about the team's template, as "Asking for the template" below says, and wait for the answer. `template` is not null → follow "QA's own column template" below before you run `export`. Decide this from that output, never from memory.

1. Call `list_acceptance_criteria` again, after the writes, so the export has the new codes.
2. Save its result object as JSON to a temporary file outside the repository (or pipe it in with `--ac -`). On each AC you drafted in this run, add its viewpoint as a `"viewpoint"` key (`"viewpoint": "ui"`). Do the same, picking the viewpoint from the AC's wording, for each existing AC whose Viewpoint cell in the CL is empty, and for every AC when there is no CL yet. For any other AC, leave it out: the Viewpoint cell already in the CL is kept. A value outside the six is refused and nothing is written.
3. From the repository root, run:

   ```
   node <this skill's directory>/scripts/checklist.mjs export --screen <screen code> --ac <file> --lang <en|vi|ja>
   ```

   `--lang` is the project's primary language when it is Vietnamese (`vi`) or Japanese (`ja`); otherwise `en`. It sets the column headers of a new file, and of any column the script adds to an existing one.
4. Delete the temporary file.

It prints one JSON object: `file` (the CL's path, `<qaDir>/<screen code>/checklist.csv`, with `qaDir` from `.canonspec.json`, default `qa`), `counts` (`added`, `kept`, `retest`, `removed`, `manual`) and `warnings`. On re-export it keeps every result whose AC did not change, sets `Retest` on rows whose AC changed (the old result moves into Note), keeps rows whose AC was deleted as `removed`, and keeps rows a person added by hand (no AC code, or a code repeated from a row above); `manual` counts those. Suggested AC are exported too, marked `suggested (unconfirmed)`.

On an error the script prints a message and exits with 1. "…is locked; close it in Excel (or wherever it is open) and run again" → tell the person to close the file, and run it again after they say so; do not retry in a loop.

A CL that uses `;` between columns (Excel does in many countries) is written back with `;`. A CL saved by Excel as plain "CSV" on Windows may be in the computer's local code page instead of UTF-8, which garbles Vietnamese and Japanese text. Tell people to save it as "CSV UTF-8".

### 8. Hand-off

In a few lines:

- where the CL file is, and that it is committed to the repository like any test artifact;
- the counts: new AC written, rows added, kept, set to `Retest`, `removed`, and rows a person added by hand (`manual`); and any `warnings`;
- the open questions about the spec;
- open the screen's `screenUrl` (spec-driver "Opening a Canonspec page for the developer") only when you wrote AC or the fixture in this run, and say why: the new AC are suggested until a person confirms them there;
- the next step, in one line: run the CL in the browser with **canonspec:qa-run**, or test by hand from the file and fill in Result and Note.

## QA's own column template

### Asking for the template

Ask once, in a message of its own, before the first export, only when `template-columns` prints `template` null and `checklists` empty: does the team have a CL template? They can send the file (CSV or Excel) or paste its header row; no template → the default columns, and you save nothing. When a CL already exists under `<qaDir>` (`checklists` is not empty), never ask: that is how "no template" is remembered.

- A pasted header row → that is the header.
- A file → find the header row yourself: the first row that reads like column names, below any title block (company, project, date). Read the file with whatever tool you have; if you cannot read an `.xlsx`, ask them to paste the header row as text.

Show the header row, columns in order, and wait for their yes. Then save it as `<qaDir>/template.csv`: the header row only, UTF-8 with a byte-order mark. Never keep the rest of the file's layout (title block, merged cells, other sheets). Then map it as below.

### Mapping it

If `<qaDir>/template.csv` exists, its header row sets the CL's columns and their order. Besides `template` and `checklists`, `template-columns` (step 7) prints `fields` (the fields the script fills) and `map` (the saved mapping, or null). `map` is null → match each template column to a field by meaning ("Expected result" → `then`, "Tester" → `testedBy`, "観点" or "Góc kiểm tra" → `viewpoint`) and show the whole mapping in one message. Columns that match no field are left for people to fill. After their yes, write `<qaDir>/template-map.json` as one JSON object, template header → field name (one of `fields`), for the matched columns only. The script refuses a map that is not valid JSON or names a field that does not exist, and says which file: fix the map and run again. The script always keeps the `ac`, `acStatus`, `result`, `evidence`, `testedBy`, `environment` and `acVersion` columns, adding any the template lacks at the end: re-export needs the AC code and version, and recording and summing up results needs the other five.

## Without the editor role

Writing AC and the fixture needs `editor` in the project's `myRoles` (a write refused with `forbidden:` means the same). Without it:

- skip the read-back and the writes (steps 5 and 6), and the fixture write;
- export the existing AC only (step 7);
- list the checks you would add in the chat, grouped as in the read-back, for someone with `editor` to add.

Never keep them in a local file to write later: the spec must not quietly move into a file.

## "Just export the CL"

Every item and rule worth testing already has AC → step 7 only, then the hand-off. Gaps remain → export what exists, say how many items and rules have no AC, and recommend drafting them next.

## Red flags

| Thought | Reality |
|---|---|
| "I'll write the AC now and show them after" | The read-back comes first. Nothing is written before their yes. |
| "This item obviously needs no check, I'll skip it silently" | Every skipped item is listed in the read-back with its reason. |
| "I'll write the CSV myself, it's just a few rows" | Always the script: byte-order mark, merge with the results already there, and row versions. |
| "The spec doesn't say the limit, I'll assume 255" | It goes on the open questions list, not into an AC. |
| "The user is a viewer, I'll keep the AC in a file for later" | List them in the chat for someone with `editor`. |
| "The export failed because the file is locked, I'll retry" | Tell the person to close it, then run again. |
| "The design has no hover, so there's nothing to check" | The baseline applies: hover must change something visible. Draft the check with the baseline as its Then. |
| "UI checks are cosmetic, I'll skip them" | A wrong UI is a bug. Draft them like any other viewpoint. |
| "There's no CL in qa/ yet, so I'll ask about the template" | Run `template-columns`; ask only when `template` is null and `checklists` is empty. |
| "The template is an Excel file, I'll keep its layout" | Save its header row only, as `template.csv`. |
