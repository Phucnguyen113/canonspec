---
name: test-results
description: Only in a repository whose root has a .canonspec.json file; otherwise do not load it or bring up Canonspec. Use when test results come back - QA sends a filled checklist or test specification (xlsx or csv), or the person reports results in the chat - to record them against the acceptance criteria, report NG and pending cases, and follow up on failures. Examples - "QA gửi file kết quả test đây - qa/result.xlsx", "nhập kết quả test vòng 2", "テスト結果を取り込んで", "QAからテスト仕様書が戻ってきた", "import the test results", "AC-3 failed on staging, the button stays grey"
---

# Test results

Canonspec keeps the latest result per acceptance criterion (AC); the checklist file keeps the rows. Importing a filled checklist matches its rows to the AC, so the screen list and the spec show the NG criteria to whoever reads or builds the screen next. Shared rules (the `canonspec` CLI, read-back, failures): `../spec/reference.md`; read it first.

## 1. Which file, which profile

- A test specification Canonspec exported (`canonspec excel --kind test`, sheet テスト仕様書) → `canonspec test-import <file>`, then step 4.
- Any other checklist → its profile in `.canonspec/qa/` (one: use it; several: ask). None, or the file is laid out differently → the test-cases skill's step 1 first (inspect, the mapping read back once, saved).
- Results told in the chat ("AC-3 failed on staging") → find the checklist file that holds those rows and write them with `canonspec checklist update <file> --profile <name> --results <updates.json>` (`tester` = who tested, or `manual`; their words as the note), then step 2. No checklist file → repeat the results back and say they are not recorded until they are in one.

## 2. Dry run and report

`canonspec checklist import <file> --profile <name> --dry-run`, then report, per screen:

- rows and results by kind (pass, fail, pending, n/a, blank), and per AC the result it adds up to (any fail → NG; else pending → on hold; else blank → in progress, not recorded; else pass → OK);
- the NG AC with their failing row ids;
- rows with no AC, AC with no row, rows written against an older spec version;
- sheets that match no screen and rows with no screen (never recorded);
- result words the profile does not know → ask what each means, and add it to the profile's `results` after a yes, then run the dry run again.

Then ask whether to record. Nothing is recorded by a dry run.

## 3. Record

After the yes: the same command without `--dry-run`. Report what was recorded, unchanged, and kept out as older: a row tested earlier than the result already stored never overwrites it (two QA filling copies of the file is the usual cause; say so). AC whose criterion or spec changed after their last run come back to re-test.

## 4. Follow up

One recommendation at a time, each read back before any write:

- **NG on a suggested (unconfirmed) AC** → the AC may be what is wrong: ask the person to confirm it first (`confirm_acceptance_criteria` only for the codes they confirm).
- **NG row with no AC** → a UI row (viewpoint `ui`) is a bug against the design; any other row checks behaviour the spec does not state: propose an AC for it (the test-cases skill's step 3), or, when the expected behaviour is not decided, a question for the client (client-qa).
- **Rows written against an older spec version** → propose updating those rows (the test-cases skill, "Updating a checklist after the spec changed"); their results may test what the spec no longer says.
- **AC with no row** → coverage gaps for the next round.
- **The bugs.** Per NG: the AC, its failing rows and their notes, ready to paste into a tracker. The person builds the app and its code is here → recommend fixing; read the AC's `lastResult` note and the items it targets: the spec says what is right, the code is what changes. Team QA → the list is the hand-off.

## Red flags

| Thought | Reality |
|---|---|
| "The report looks fine, I'll import straight away" | The dry run first, then the person's yes. |
| "`OK` must mean pass" | Ask what an unknown word means, then add it to the profile. |
| "This NG has no AC, I'll write one" | Propose it, read it back, write after the yes; or ask the client. |
| "The older file has a newer-looking result, I'll force it" | An earlier test date never overwrites a later one. |
| "The NG is on a suggested AC, it goes in the bug list" | Confirm the AC first. |
