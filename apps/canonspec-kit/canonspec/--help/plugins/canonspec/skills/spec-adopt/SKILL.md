---
name: spec-adopt
description: Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself. Use when bringing what is already built, or an existing spec document (xlsx, md, csv, pdf), into a Canonspec project that is empty or only partly filled: rebuilds its overview, actors, flows, screens, items, AC and designs. Not for a feature that is not built yet
---

# Spec Adopt

## Overview

The process for bringing an app that already exists into Canonspec: its code, a spec file the developer already has, or both become the overview, actors, flows, screens, items, acceptance criteria and designs. Operation names and write rules come from **canonspec:spec-driver**; screen resolution from **canonspec:spec-driver**'s "Resolve the screens"; designs from **canonspec:spec-design**. This skill does not repeat them.

Not this skill:
- a new product with no code and no spec file → **canonspec:spec-authoring**;
- a feature not built yet, even in an existing app → canonspec:spec-authoring;
- a screen that already has a spec, compared with the code → **canonspec-dev:spec-audit** when canonspec-dev is installed, otherwise say the comparison needs canonspec-dev;
- one task on one screen → spec-grounding when canonspec-dev is installed, otherwise ordinary coding.

**"Just propose it yourself" hands you the content, not the process.** You still go through every read-back.

## Read-backs

**One part per message.** Steps 3, 4, 5 and 7 each have their own read-back, in its own message, in that order: overview and actors alone first; the screens and flows only after the overview is written; the shared rules only after the screens and flows are written; then one screen's items at a time. Never put two parts in one message, and never show a later part's read-back early, even if you have already drafted it. One line naming what comes next is enough.

Mark what you inferred, with where it came from (file path, sheet, code path) and a short reason. Write nothing to Canonspec before their yes.

A yes with changes ("ok, but add X") is not yet a yes to write. Work the change in and read back what changed. Write after their yes to that. Only a pure wording change or rename is applied without another read-back.

**Differences between the file and the code.** List each one as a line: what the file says, what the code does, and your suggestion with its reason (default suggestion: follow the code). The developer picks. Never pick a side yourself, not even when one side is obviously right, and write neither value before they answer that line.

## 1. Read what exists

`listProjects`, `readOverview`, `listScreens` and `readFlows` for every project in `.canonspec.json`, `readScreenSpec` for each screen that exists, and the adoption record (below; in a new session, search `docs/superpowers/specs/` for `## Spec adoption`, or `docs/canonspec/` when that folder does not exist). This is also how an earlier session is resumed: a screen with items, AC or a design has that part done.

- Something exists → report progress in a few lines (screens done, screens left, what the record says is out of scope or has no design yet) and recommend the next part.
- A screen with items that is not among the record's adopted screens had them before this adoption: it is not rebuilt; skip it in step 7. Comparing it with the code is spec-audit's job when canonspec-dev is installed (say "use spec-audit to compare them with the code"); otherwise say the comparison needs canonspec-dev.
- An adopted screen continues from the part it lacks (AC, design); what it has is not written again.
- An overview, actor or flow that exists is extended, never rewritten.

## 2. Sources

Ask once: the code, which files (paths), or both.

- **Code.** Find the entry points first (routes, pages, navigation, the main component per page) and list the folders, routes and files you are about to read, before reading deep, as `audit_spec`'s CODEBASE mode does, so the developer can stop you in the wrong module. A route or page is a screen; its fields, buttons, states and messages are items; its validation, guards and permissions are rules; its tests are a source of AC.
- **xlsx.** List the sheets first: `node <this skill's directory>/scripts/xlsx-to-json.mjs <file> --list` prints each sheet's name and row count. Then read one sheet at a time with `--sheet <name>`, which prints `{ sheets: [{ name, merges, rows }] }`, one row per line: rows of cell strings, merged ranges as `A1:C1`. Reading the whole workbook at once can overflow your tool's output and lose sheets without notice. An error is one line on stderr; pass it on (an old .xls must be saved as .xlsx first). A file in Canonspec's Excel import template reads the same way; you may mention the web app's per-screen importer, never require it.
- **md, txt, csv** → read directly. **PDF** → only where your harness can read it; otherwise ask for an md or txt export. **docx, pptx** → not read: ask for a PDF or md export.

## 3. Overview and actors

Read back: what the product is for and for whom, its scope, what is out of scope, the actors, and the large modules if you see them. Parts with no screen (API, batch jobs, integrations) are named here and never become screens. After the yes: `writeOverview` (overview and actors). A large app does this once for the whole app.

## 4. Screens and flows

Read back the screen list and the flows together; the flows are how both of you check that no screen is missing.

- Each screen: code, name, source (code, file, or both). Screen-level differences: a screen only in the file (if kept, its items carry `[not-in-code]` (step 7)), a screen only in the code.
- Each flow: the screens in the order a user goes through them, from links, redirects and navigation in the code and from the file. A step with no screen (an email, a payment gateway) is an `external` step.
- Never add a screen that is in neither the code nor the file. The developer may drop parts as out of scope.

After the yes, screens before flows: `listScreens` to avoid duplicates, `create_screen` (`writeSpecItem`) for each screen, then `writeFlow` with `set_flow_steps` using the `screenDbId`s just created and the `actorIds` from step 3. Report what was written in a few lines. Then list every screen this adoption creates or takes on as the record's adopted screens, in flow order.

**Large app** (more than about 12 screens): step 3 named the modules. Recommend an order, then do steps 4 and 5 for one module when you start it (step 6 once, after the first module's step 5), step 7 for its screens, and step 8 at its end.

## 5. Shared rules

After the screen list, because each rule must name the screens that use it. Sources: the file's "Common spec" or "Common error msg" sheet or section, and rules the code repeats across screens (password policy, date format, standard error messages). `readSharedSpec` first: a matching rule is reused as it is, never changed. Read back each new rule: name, content, the screens that use it. After the yes: `writeSharedSpec` to create them. Nothing repeats → say so in one line and go on. A large app adds rules in later modules, with their own read-back.

## 6. Design source

Ask once, alone in its own message, after step 5 (large app: after the first module's step 5): Figma, HTML rebuilt from the UI in the code, or no design for now. Recommend one with the reason: a Figma file that matches the current UI → Figma; none → HTML from the code. It is the project default; a screen differs only when the developer says so. A screen only in the file has no UI to copy: when you reach it, ask "draw it new with spec-design, or leave the design for later?", and never call that a rebuild. Record the answers in the adoption record. No `createDesign` → say the HTML path is unavailable; Figma still works.

## 7. Each screen, in flow order

One screen at a time, unless the developer asks for a batch. Skip screens with items that are not among the record's adopted screens (step 1).

1. **Items and rules.** Draft from the sources: fields, buttons, states, messages, limits, validation, permissions.
2. **Read-back.** One message: the items and rules to write, which items link to which shared rule, and the differences list. Only one source → no differences list. The file describes this screen but lacks an item the code has → a difference (suggest writing it, following the code). The file never mentions this screen → no difference; use the code. The screen applies a rule differently from the shared rule → a difference. Wait for an answer on every difference.
3. **Write** with `writeSpecItem`. An item that carries a shared rule → link it with `writeSharedSpec` instead of retyping the rule, only on items you just wrote that have no `sharedSpecId` yet. Name the linked items in your report: a linked item is never edited afterwards (spec-driver). A file-only item the developer kept → write it, then `noteDrift` on it with a comment whose body starts with `[not-in-code]`. A screen only in the file → that comment on each of its items.
4. **Acceptance criteria.** `writeAC` for every rule: the main path, the edges, the failures. Tests in the repository are a good source.
5. **Design**, by step 6:
   - **Figma.** You cannot import it. Give the developer the screen's `screenUrl` from `readScreenSpec`, opened as spec-driver's "Opening a Canonspec page for the developer" says (this hand-off's one page), and ask them to import the Figma frame there (or use the Figma plugin) and to tell you when done. Then `listDesignCandidates`; for each item, the candidates whose `figmaName` or `textContent` equals the item's name **and** whose `itemType` equals its type. Exactly one → `anchorItem`. None or several → leave it unanchored and list it with the reason. Anchors stay `suggested`; never `confirmAnchors` here. A person confirms them on the screen's board, opened in 7.6.
   - **HTML from the code.** spec-design's "Rebuilding a screen that already has UI" mode: a copy of the running UI, never an improved one. A screenshot the developer provides is not read in the main conversation: a subagent describes it (spec-driver's "Subagents": the brief gives the screenshot path and asks for layout, labels, order and states in words, and it loads canonspec:spec-driver first and writes nothing and does not ask the developer). Ask the developer for the screenshot as a file path (a pasted image is already in the main conversation). No subagent → look yourself, once.
   - **No design.** Nothing; the screen still has a full spec.
6. **Check.** `readScreenSpec` once, report in a few lines, and open the screen's `screenUrl` (spec-driver's "Opening a Canonspec page for the developer", one page per hand-off) so the developer can confirm the suggested AC and anchors there. If 7.5 already opened this screen's page in this turn, do not open it again; point to it. Update the adoption record and recommend the next screen.

## 8. Finish the flows

At the end of each module (a small app: after its last screen). The skeleton flows hold screens only; now, with `writeFlow`, set the step's `designDbId` where a screen has several designs or states, and add a note pointing at the rule at steps where one matters (a branch, a condition). No read-back: report what you added; the developer changes it if they want. Only add: never rewrite an existing title or note.

## 9. Wrap up

Scope done, or the developer stops → summarize coverage: screens with items, AC and design; screens still missing parts; the number of `[not-in-code]` items; the shared rules created. When canonspec-dev is installed, say that spec-grounding, spec-drift-guard and spec-audit now work on the rebuilt screens. Never submit a screen or flow for review; that is a person's call.

## How every step ends

End with **one** recommended next step and the reason for it. Alternatives get one line at most ("or, if you prefer, X"). Never a numbered menu of next steps: a menu turns a decided order into a free choice, and steps get skipped.

## The adoption record

What Canonspec does not hold goes under `## Spec adoption` in the design doc of this adoption (`docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md` when that folder exists, otherwise `docs/canonspec/YYYY-MM-DD-<topic>-design.md`; create the file if there is none): the agreed order, the modules, the adopted screens (every screen this adoption creates or takes on, in flow order, listed right after step 4's write), the screens done (the progress list), the parts out of scope, the sources used, the default design source and each screen's exception ("no design yet", "draw new later"). Decisions and screen codes only, never spec content. Update it after each step. Writing it is part of the process: write it and say where; do not ask for permission. Step 1 reads it; a screen marked "no design yet" or out of scope is not unfinished.

## Red flags

| Thought | Reality |
|---|---|
| "The file and the code differ, I'll go with the code to save time" | The developer picks each difference. You suggest; you never choose. |
| "Small app, I'll write the overview, screens and flows without a read-back" | Every write waits for a yes to its read-back. |
| "I've drafted every part, I'll show them all so they can approve at once" | One part per message, in order. A combined read-back gets one blanket yes, and the developer loses the thread. |
| "The rebuilt HTML could look a bit nicer" | It copies the running UI. Improving it is a redesign nobody asked for. |
| "This screen must exist, I'll add it" | A screen in neither the code nor the file is invented. Ask instead. |
| "This screen already had items, I'll rebuild it from the code" | Skip it; comparing it with the code is spec-audit (when canonspec-dev is installed; otherwise it needs canonspec-dev). |
| "The shared rule is slightly off, I'll fix it" | An existing shared rule is never changed: it spreads to every screen. List the difference. |
| "The file-only item isn't in the code, I'll drop it" | The developer decides; a kept item is written with `[not-in-code]`. |
| "I'll read the whole codebase first, then report" | List the entry points before reading deep. |
| "The spec is rebuilt, I'll submit it for review" | Submitting is a person's call. |
