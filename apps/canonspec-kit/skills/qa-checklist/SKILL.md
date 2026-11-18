---
name: qa-checklist
description: Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself. Use when writing, updating or exporting a test checklist (CL) or test cases for one or more screens, or when asked what QA should test on a screen
---

# QA Checklist

## Overview

Acceptance criteria (AC) are the test cases Canonspec keeps for a screen: Given / When / Then, coded `AC-1`, `AC-2`…, each linked to the items and rules it checks, plus one shared test fixture (the test data the AC refer to). A QA checklist (CL) is a CSV file in the repository with one row per AC and columns for the result.

**The AC in Canonspec are the source; the CL file is an export.** You write the missing checks as AC, then export the CL with this skill's script. Test results live only in the file, never in Canonspec. Operation names and write rules come from **canonspec-kit:spec-driver**; screen resolution from **canonspec-kit:spec-grounding** step 2. This skill does not repeat them.

Several screens → one screen at a time, in the order the person gave, unless they ask for a batch. A batch still gets one read-back per screen before any write.

## The steps

### 1. Resolve and read

Resolve the screen (spec-grounding step 2), then `readScreenSpec`. Keep: the screen's `code` and id, its items and rules, `screenUrl`, and from `list_acceptance_criteria` the AC list (each with `targets`), the fixture and `uncoveredRules`. From `listProjects`, keep the project's `primaryLanguage` and `myRoles`.

### 2. Coverage

`uncoveredRules` lists rules (items with `specScope: "screen"`) that no AC targets. It does not cover items: work those out yourself. An uncovered item is an item on the screen (not a rule) whose id appears in no AC's `targets`.

Not every item needs a check. A static label or a decoration with nothing the spec asks of it is skipped, with a one-line reason in the read-back. Never skip an item silently.

### 3. Fixture

No fixture → propose one with the AC in step 5: the persona and role, a fixed "today", and named sample data (a product "Blue mug, 120,000 VND, 3 in stock", not "a product"). It is written in step 6, after the yes. A fixture that exists but lacks data your new AC need → propose the additions the same way.

Accounts are named by role ("a signed-in buyer"). Never put a password, key or token into the fixture, an AC or the CL.

### 4. Draft the missing AC

Only where the spec states something to check. Go through the screen by test viewpoint:

- **display:** what is shown, default values, and the empty, loading and error states the spec names;
- **input:** required fields, limits, formats, and the messages the spec gives;
- **actions:** what each button or link does, where it navigates, confirm dialogs;
- **permissions:** what each actor can and cannot do, when the spec says so;
- **rules:** boundaries, just before, at and just after the limit, as the server's `draft_acceptance_criteria` prompt does.

Each AC checks one behaviour. The Given uses the fixture's concrete data. Set `targetIds` to the ids of the items and rules the AC checks, and `sectionId` to the section of the item or rule it checks (none when that item or rule has no section), and refer to an item in the text by its id (`[@Name](spec:node/<id>)`), never by a guessed name. Check the existing AC first: never draft one that repeats a check already there.

Where the spec leaves something out that a check needs (a limit, a message, who may do it), write no AC for it. It goes on the open questions list. Write the AC in the project's primary language.

### 5. Read back, then wait

One message, before anything is written:

- the count of new AC per viewpoint;
- the list grouped by item or rule, one line each: the code it will likely get, its target, and the Then;
- the fixture, if you propose one or add to it;
- what you skipped and why;
- the open questions: checks you could not write because the spec does not say.

Then wait. Write nothing before their yes. A yes with changes → work the changes in and read back what changed, as spec-authoring does.

### 6. Write

After the yes, write the fixture first, if you proposed one or added to it: `set_screen_fixture`, passing `expectedUpdatedAt` = the `fixture.updatedAt` you read, or null when there was none. Then the AC, with `writeAC` (`create_acceptance_criteria`, at most 50 per call; more → several calls). They land `suggested`; a person confirms them in the app. AC can be written on an approved screen too. A call that fails may still have landed: re-read with `list_acceptance_criteria` before calling again (spec-driver "Failures mid-session").

### 7. Export the CL

Always with the script, never by writing the CSV yourself: the script adds the byte-order mark Excel needs for Vietnamese and Japanese, keeps the results already in the file, and versions each row.

`<qaDir>/template.csv` exists → follow "QA's own column template" below before you run `export`.

1. Call `list_acceptance_criteria` again, after the writes, so the export has the new codes.
2. Save its result object as JSON to a temporary file outside the repository (or pipe it in with `--ac -`).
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
- the next step, in one line: run the CL in the browser with **canonspec-kit:qa-run**, or test by hand from the file and fill in Result and Note.

## QA's own column template

If `<qaDir>/template.csv` exists, its header row sets the CL's columns and their order. Before the first export, run:

```
node <this skill's directory>/scripts/checklist.mjs template-columns
```

It prints `template` (the template's headers), `fields` (the fields the script fills) and `map` (the saved mapping, or null). `map` is null → match each template column to a field by meaning ("Expected result" → `then`, "Tester" → `testedBy`) and show the whole mapping in one message. Columns that match no field are left for people to fill. After their yes, write `<qaDir>/template-map.json` as one JSON object, template header → field name (one of `fields`), for the matched columns only. The script refuses a map that is not valid JSON or names a field that does not exist, and says which file: fix the map and run again. The script always keeps the `ac`, `acStatus`, `result`, `environment` and `acVersion` columns, adding any the template lacks at the end: re-export needs the AC code and version, and recording and summing up results needs the other three.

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
