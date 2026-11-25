# Adopting an existing app or spec file

Part of the spec skill; `reference.md` applies. Bring what is already built (its code), a spec file the team already has (画面設計書, xlsx, md, csv, pdf), or both into a Canonspec project that is empty or partly filled. Not for a feature that is not built yet: that is the spec skill's normal steps.

## Read-backs: one part per message

Steps 3, 4, 5 and 7 each have their own read-back, in its own message, in that order: the overview and actors first; the screens and flows only after the overview is written; the shared rules after the screens; then one screen's items at a time. Never two parts in one message, even when you drafted both: a combined read-back gets one blanket yes. Mark what you inferred, with where it came from (file, sheet, code path).

**Differences between the file and the code**: one line each (what the file says, what the code does, your suggestion with its reason; the default suggestion is the code). The person picks each one; never pick a side yourself, and write neither value before they answer that line.

## 1. Read what exists

`list_projects`, `get_project_overview`, `list_screens`, `list_flows`, `get_screen_spec` for each screen, and the adoption record (below). This is also how an earlier session resumes: report progress in a few lines and recommend the next part. A screen that had items before this adoption is not rebuilt; skip it. What exists is extended, never rewritten.

## 2. Sources

Ask once: the code, which files, or both.

- **Code.** List the entry points first (routes, pages, navigation) and the folders you are about to read, so the person can stop you in the wrong module. A route or page is a screen; its fields, buttons, states and messages are items; its validation, guards and permissions are rules; its tests are a source of AC.
- **xlsx.** `node <this skill's directory>/scripts/xlsx-to-json.mjs <file> --list` prints each sheet with its row count; then one sheet at a time with `--sheet <name>` (rows of cell strings, merged ranges as `A1:C1`). Never the whole workbook at once: the output can overflow. An `.xls` must be saved as `.xlsx` first.
- **md, txt, csv** → read directly. **pdf** → only if you can read it; else ask for an md or txt export. **docx, pptx** → ask for a pdf or md export.

## 3. Overview and actors

Read back what the product is for, for whom, the scope and what is out of it, the actors, the large modules. Parts with no screen (API, batch jobs) are named here and never become screens. After the yes: `update_project_overview`, `upsert_actor`.

## 4. Screens and flows

Read back the screen list (code, name, source: code, file or both) and the flows (the screens in the order a user goes through them; a step with no screen, such as an email, is an `external` step). Never add a screen that is in neither source. After the yes: `create_screen` for each (after `list_screens`), then `create_flow` and `set_flow_steps`. More than about 12 screens → work module by module, steps 4–7 per module.

## 5. Shared rules

Rules repeated across screens (a "Common spec" sheet, a password policy the code repeats). `list_shared_specs` first and reuse a match as it is. Read back each new rule with the screens that use it; after the yes, `create_shared_spec`. Nothing repeats → say so in one line.

## 6. Design source

Ask once, alone: Figma, HTML rebuilt from the code (`design.md`, "Rebuilding a screen that is already built"), or no design for now. Recommend one with the reason. A screen only in the file has no UI to copy: ask whether to draw it new or leave the design for later.

## 7. Each screen, in flow order

1. Draft the items and rules from the sources.
2. Read back: the items, which link to which shared rule, and the differences list (only when both sources describe this screen).
3. After the yes: `write_screen_spec`; link shared rules with `link_shared_spec` on items just written. An item only in the file that the person kept → write it, then `add_node_comment` on it with a body starting `[not-in-code]`.
4. `create_acceptance_criteria` for every rule: main path, edges, failures; the repository's tests are a good source.
5. Design by step 6. Figma: open the screen's `screenUrl` and ask the person to import the frame there; then anchor by name and type as `design.md` §6 says; never confirm anchors here.
6. `get_screen_spec` once, report in a few lines, open the screen's page, update the record, recommend the next screen.

## 8. Wrap up

At the end of each module: add to the flows (a step's design, a note at a branch), never rewriting a title or note. Then summarize coverage: screens with items, AC and design; screens missing parts; the `[not-in-code]` count; the shared rules. Never submit for review.

## The adoption record

What Canonspec does not hold goes under `## Spec adoption` in the adoption's design doc (`docs/canonspec/YYYY-MM-DD-<topic>-design.md` unless the repository has its own place): the order, the modules, the adopted screens, the screens done, what is out of scope, the sources, the design source and each screen's exception. Decisions and screen codes only, never spec content. Update it after each step; write it without asking.
