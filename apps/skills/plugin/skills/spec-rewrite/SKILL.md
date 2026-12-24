---
name: spec-rewrite
description: Only in a repository whose root has a .canonspec.json file; otherwise do not load it or bring up Canonspec. Use to rewrite a BrSE spec folder imported with `canonspec import` into readable Vietnamese cards (one card per item, screen parts, one AC per behaviour, spec issues with quoted sources), every card linked to the source pieces it was written from, and to keep that rewrite in step when the source changes after a new import. Examples - "viết lại spec màn sc0101 cho dễ đọc", "spec gốc vừa đổi, cập nhật bản viết lại", "sc0101の仕様を読みやすく書き直して", "rewrite the imported spec of sc0101 for readers", "rewrite the shared rules and the screen flow too". Not for writing a new spec (spec), the client's answers (client-qa) or test cases (test-cases)
---

# Spec rewrite

`canonspec import` stores every piece of a BrSE spec folder verbatim (the source layer), hard for developers and QA to read. This skill writes the **reading layer**: the same content as readable Vietnamese cards, each element linked to the source pieces it says, so a later import shows what went stale. The files stay the truth; the rewrite never adds, drops or decides content on its own.

Shared rules (the `canonspec` CLI, read before write, failures, subagents): `../spec/reference.md`; read it first. Then read `rules.md` in this directory (the person's rules for the text: language, sentences, layout, ACs, spec issues) and `write-input.md` in this directory (the input of the writes, with an example of each entry). Every Canonspec step goes through `canonspec call <operation> @<file.json>`, the JSON built in a file outside the repository; read `canonspec tools <operation>` before the first call of each operation in a session.

**No read-back before these writes.** The source decides the content, so the person's request is the go-ahead and you write without showing the text first: the checks, the links and the report are the review. A decision the source does not hold (what a rule should be) is still read back and asked, as `../spec/reference.md` says.

Needs the `editor` role. A project with no finished import refuses every write ("Import the spec folder first…"): run `canonspec import <folder>` (the person names the folder) and start again.

## Rewrite a screen

1. **Read the source.** `canonspec call get_source '{"screen":"sc0101"}'` (filter `all`): every piece with its key, kind, lines, text and linked elements. `counts.pieces` over 150 → "Large screens" below.
2. **Read what the screen depends on.** The project pieces the screen cites (the frontmatter's depends_on list in its `meta` piece, `_common/…` references in rows): `canonspec call get_source '{}'` (no `screen`) and read those shared specs (a card says what a shared rule means here). `get_screen_spec` for the screen's id, name, designs and `contentFingerprint`; `list_screens` for the names of the screens it mentions.
3. **Is there a reading layer already?** Any `links[]` with mode `rewritten` or `dropped` in step 1, or an element `get_screen_spec` shows that no piece links to (held by an `added` link) → yes (a rewrite, or a row a person edited in Canonspec). Then `replace: true` deletes every owned element the call does not name, a person's edit included. So, on such a screen:
   - to change some elements, write only those, without `replace` (the update procedure below);
   - to rewrite the whole screen again, first rewrite or acknowledge each stale element ("Update after a sync"); then carry forward every owned element you are not changing: its current text (`get_screen_spec`, `list_acceptance_criteria`, `list_questions`) and its current sources (its links in step 1) go into the call unchanged; an element `get_screen_spec` shows that no piece links to keeps an `added` reason. Never drop a person's edit silently; when you think one is wrong, keep it and say so in the report. After the write, read the result: `deleted` (why `replace`) holds an element you did not mean to remove → write it back as you read it; `refreshedStale` names one you did not mean to update → re-check it; `clearedWaits` lists ACs whose wait ended with a deleted `I-n` → bring back the issue or the wait.
   A screen never rewritten → `replace: true` is safe.
4. **Write the whole screen in one call.** Build the JSON (`write-input.md`) in a file: `fields`, `sections`, an item card for every item, the parts, the ACs, the questions, and `dropped`. Then `canonspec call write_reading_screen @<file>` with `replace: true`, `expectedFingerprint` = the `contentFingerprint` you read, and `reason` (e.g. "rewrite for readers"). Per element:
   - `sources`: the piece keys it says, its own pieces first: item `X` → `item:X`, `data:X`, `display:X`; part `BR-n` → `BR-n`; AC `AC-n.m` → `AC-n`; `Qn` → `Qn`; then the rules, messages and shared pieces it also uses. A card not written from its own piece is refused.
   - `added` instead of `sources`, only with a reason (3–300 characters), for an element no piece holds (`AC_CONTEXT` when the files name no persona).
   - `dropped`, with a reason, for each screen piece with nothing for a reader (a legend, the cross-check notes). A piece is either a source or dropped, never both.
   Every piece of the screen ends up in a `sources` list or in `dropped` (except `meta:version` and `Qn#state`, which always follow the file); `get_source` filter `uncovered` lists what is left. That includes every `Qn`, answered and closed ones too. A call takes at most 100 questions: on a screen with more, the `replace: true` call holds every `I-n` and every question an AC waits on (one left out is deleted, its answer lost); the other `Qn` go right after, in calls without `replace` that hold only `questions`.
5. **Fix the errors and warnings the result lists.** An **error** refuses the whole call: nothing was stored, the message names the entry (`acs[39].sources[0]: unknown source piece …`, or `check failed: own-pieces B1: …`). Fix it and send the same call again. On success, the result's `check` holds the **warnings** (`canonspec tools check_reading` lists them). Fix each one in the file and send it again, with `expectedFingerprint` = the result's `newFingerprint`. A warning you judge wrong (the check misread a sentence that follows `rules.md`) is not hidden by rewording the meaning away: leave it and list it in the report with why.
6. **Bring back what the write deleted.** The result's `reimport` set (it deleted elements whose pieces are now shown nowhere, `notShown`) → run that command with `--yes` (`canonspec import <folder> --ref <commit> --yes`), so the verbatim copies come back. A `<folder>` in it is the spec folder the person named (or the last import's). Then `canonspec check sc0101` for the counts.
7. **Report**, in a few lines: cards, parts, ACs and how many are testable now, spec issues (`I-n`, each title), warnings left and why, the person edits you carried forward. Then open the screen's `screenUrl` (`../spec/reference.md`, "Opening a Canonspec page").

## Update after a sync

The BrSE changed the files and the person ran (or asks you to run) `canonspec import <folder> --ref <ref>`; its report lists the stale elements.

1. `canonspec call get_source '{"screen":"sc0101","filter":"stale"}'`: `stale` lists each element whose source changed, with each changed piece's `oldText` (when the element was written) and `newText` (now; null when removed from the file). Then filter `uncovered`: pieces shown nowhere (`notShown`) or only verbatim (not rewritten yet).
2. For each stale element, compare `oldText` and `newText`:
   - **The reader must see the change** (a value, a rule, a message, a question's wording): rewrite that element with `write_reading_screen` **without `replace`**, naming only the elements you change, each with its full `sources`. A piece removed from the file leaves its `sources` (naming it is refused); an element whose pieces are all removed is reverted only after the person's yes (below).
   - **The text still says it** (a typo fixed, a reworded sentence with the same meaning, a reordered table): acknowledge it with `ack_source_change` (`canonspec call ack_source_change @<file>`): `elements` (kind and key as `get_source` names them: `item` B1, `part` BR-2, `ac` AC-6.1, `question` Q3, `section` B, `screen` sc0101), stale dropped pieces in `dropped`, and a `note` of at least 10 characters saying why nothing changes ("typo fixed in the source: 蔵書 was 臓書, same meaning"). You may do this without asking; each ack waits for a person's review. Never acknowledge without a note, and never to silence a change the reader needs.
3. Cover each `uncovered` piece: add it to the element it belongs to (its `sources`, text updated), write a new element, or drop it with a reason, in the same `write_reading_screen` call as step 2.
4. Fix errors and warnings as in "Rewrite a screen", step 5; run the `reimport` command when the result has one; then `canonspec check sc0101`.
5. Report what changed **for the reader** (not the diff): per element, old meaning → new meaning. Then the acks this session made, from your `ack_source_change` results (`acknowledged`, `ackIds`): one line each (element, piece, your note), and ask the person to review them in Canonspec. Their full review list, other sessions' acks included, is `list_source_acks` with `waiting: true` (`canonspec call list_source_acks '{"screen":"sc0101","waiting":true}'`). Mark them reviewed with `mark_source_acks_reviewed` only when the person says they have reviewed them.

A screen whose source was never rewritten has no stale elements: an import updates its verbatim rows itself. Several screens → one screen at a time, one report at the end.

## Project parts

The shared specs (`specs/_common/*`), the overview and roles (`docs/project-overview.md`), the glossary and the screen flow (`docs/screen-flow.md`) are project pieces: `canonspec call get_source '{}'`. Write them with `write_reading_project` (`canonspec call write_reading_project @<file>`; `write-input.md`, "The project parts"): the overview body, one actor per roles-table row, each shared spec rewritten by its key (`_common/loan-rules`), and the flows. A branching screen flow becomes several linear flows, one per path; each step's `note` says where the path branches and which flow continues the other branch. `sources`, `added`, `dropped`, `replace: true` (carry forward first, as for a screen), errors, warnings and `reimport` work as for a screen. A shared spec's new text also goes to every item linked to it: say which screens that touches. Rewrite the project parts before the screens when both are asked for, so the screens can cite them.

After a sync, project elements go stale too: `canonspec call get_source '{"filter":"stale"}'` (no `screen`), then per stale element the same choice as for a screen: rewrite it with `write_reading_project` without `replace` (only the changed elements), or `ack_source_change` without `screen`, kinds `shared`, `overview`, `actor`, `flow`, with the note. Then filter `uncovered`: write each new or still-verbatim project piece into an element, or drop it. Report and list the acks as in "Update after a sync".

## Large screens

More than 150 pieces: split the work by screen area (the sections, `area:A`, `area:B`, …), one subagent per area. Each gets the skill name to load first (this one), the area's pieces (saved from `get_source`), the shared specs, `rules.md` and `write-input.md`, and returns a JSON file with that area's `sections`, `items`, `parts`, `acs`, `questions` and `dropped`, and nothing else: it never calls a write, never asks the person. The screen-wide parts (`ROLES`, `DEFAULTS`, `COMMON`, `ERRORS`, `RELATED`, `GLOSSARY`, `HISTORY`, `AC_CONTEXT`) and `fields` are yours. Merge the files (check for repeated keys and sentences) into **one** `write_reading_screen` call: `replace: true` needs the whole screen in one call, and a second `replace: true` call would delete the first one's elements.

## Giving elements back to the file

`revert_to_verbatim` deletes the rewritten elements named (a Qn and the screen's fields only turn back to following the file) until the next import recreates them verbatim. Run it only after the person's yes, naming the elements; then run the `reimport` command it returns, with `--yes`. Reverting `AC-6.1` while `AC-6.2` still links `AC-6` brings nothing back (the piece is still shown): revert every AC split from it.

## Never

- Write text that has no source and no `added` reason; or content the source does not hold (a guessed limit, a message, a rule): that is a spec issue or a gap.
- Acknowledge a source change without a note, or when the reader needs the change.
- Call `mark_source_acks_reviewed` unless the person says the acks are reviewed.
- Run `revert_to_verbatim` without the person's yes.
- Send `replace: true` without every element you keep in the same call, or drop a person's edit without saying so.
- Edit the BrSE files: the source changes in their repository, by them.

## Red flags

| Thought | Reality |
|---|---|
| "The ack is quicker than rewriting this AC" | An ack says the reader needs no change. A new value or rule is a rewrite. |
| "This warning is noise, I'll reword until it goes" | Fix what the rule asks; a warning you judge wrong goes in the report. |
| "I'll write the first half with replace now, the rest later" | `replace: true` is the whole screen in one call. Use files and merge. |
| "The source does not say the max length, 100 is usual" | Not in the source → a gap on the card, or a spec issue. |
| "The person said ok to the report, so the acks are reviewed" | Only "the acks are reviewed" (or the like) is that. |
