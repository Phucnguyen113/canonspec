---
name: spec-design
description: Use when a screen in a repository with a .screen-spec.json file has no design, needs designs for more states, or needs its HTML design changed, and the developer wants the agent to make them as HTML
---

# Spec Design

## Overview

Make a screen's design without a designer or Figma: write it as one HTML document kept in the repository, let the developer preview it, push it to Screen-spec only after the dev approves, then check the anchors the server made and anchor what is left. Later changes edit that same document and replace the design in place. Operation names and write rules come from **superpowers:spec-driver**; this skill does not repeat them. The operations used here are `createDesign`, `replaceDesign`, `previewDesign`, `readDesignHtml`, `listDesignCandidates` and `anchorItem` (server tools `create_design_from_html`, `replace_design_html`, `preview_design_html`, `get_design_html`, `list_design_candidates`, `anchor_spec_item`), plus `readScreenSpec` and `screenState`. Attribute reference and limits: `references/html-design-rules.md`.

Called by brainstorming when a screen's mockup is approved or the developer picks the design path in its UI decision, by a plan's design task, and by **superpowers:spec-grounding** when a screen has no design or a change is not on it. The developer decides whether to use it. The design you push is the target the UI code is built to, so make it a real design, not a wireframe.

## 1. Preconditions

- spec-driver's connection check passed. Not connected → no design push; the mockup stays a brainstorming mockup.
- spec-driver's feature detection found `createDesign` (server tool `create_design_from_html`). Missing → tell the developer "this Screen-spec server cannot create designs from HTML (no create_design_from_html tool)" and stop this flow. Everything else carries on.
- Other missing tools only narrow the flow: no `replaceDesign` → an existing design cannot be changed in place; tell the developer "this Screen-spec server cannot replace a design in place (no replace_design_html tool)" and offer the create flow (a new design beside the old one, whose anchors stay on the old one). No `previewDesign` → preview only in the browser (step 4). No `readDesignHtml` → the repository file is the only starting point, and replaces go without `expectedSourceHash`.
- Know the screen (spec-grounding step 2). No screen yet → spec-grounding creates it first.
- `readScreenSpec` and `screenState`. Only a `draft` screen takes a design. `review` or `approved` → say the screen is locked, push nothing, and stop; a missing design on a locked screen is a person's call.
- Read the allowlist of CDN hosts from the `create_design_from_html` tool description (the sentence "External resources ... only over https from: ..."). Never use a host that is not on it, and never assume a list from memory. Empty list → inline everything.

## 2. The file and where to start

The HTML lives in the repository, one file per screen: `design/screens/<screen code>.html`, or `<designDir>/<screen code>.html` when `.screen-spec.json` sets `designDir`. Not in `/tmp` or the companion's folder: it is the source of the design, and the next change starts from it. Suggest committing it so the design has a git history; committing is the developer's call, not yours.

The screen already has designs → before changing anything, `readDesignHtml` on its designs (a design not made from HTML is refused; that one has nothing to edit). For an HTML design you get `html`, `sourceHash` and the other `designs` made from the same file.

- Repository file present: compare its sha256 (`shasum -a 256 <file>`) with `sourceHash`. Same → edit the file. Different → tell the developer the version on Screen-spec differs from the repository file and ask which to start from; someone may have replaced it on the web, or the file may hold unpushed work. Never pick one yourself.
- No repository file → write `html` to the path above, byte for byte, and edit that.
- `expectedSourceHash` is always the server's `sourceHash` you just read with `readDesignHtml`, even when the developer chose the repository file as the base: it guards against overwriting a change made on the server since then.

Never redraw an existing design from scratch: starting from what was approved keeps its anchors and its visual decisions.

## 3. Write the HTML

One full document per screen (starts with `<!DOCTYPE html>`), following `references/html-design-rules.md`:

- One `[data-design="<label>"]` per state: main, empty, error, loading, a dialog, and so on. Use only the states the spec or the developer calls for. Give each a clear, distinct label, and never rename the label of a design that exists: replace matches sections to designs by label. A phone screen sets `data-width="390"` on its sections.
- Every element that is a spec item gets `data-spec-id` = that item's `id`, `data-spec-name` = its `name` exactly as `readScreenSpec` returns it, and `data-spec-type` = one of the server's item types (listed in the reference), normally the item's `itemType`. The server anchors by `data-spec-id` and keeps those anchors through later replaces; the name and type keep the candidates readable and let an older server match by name (step 6).
- Something the design needs that has no spec item yet → create the item first (spec-grounding), then draw it with its id.
- Decoration (backgrounds, dividers, illustrations, filler text) gets `data-spec-ignore`, so it does not crowd the candidates.
- Items with `specScope: "screen"` are business logic, not on the design; do not annotate them.
- Changing a design: change only what the change needs and keep every `data-spec-id`.
- Stay inside the limits: at most 5MB, 20 sections, 8,000 CSS px per section, static HTML only (no fetch, no iframe), CDNs only from the allowlist.
- Use realistic content from the spec (labels, messages, sample data), in the project's source language.

### Visual quality

- One visual system for the whole project: colors, type scale, spacing, radius, and the look of buttons, inputs, tables, cards, badges and alerts, as CSS custom properties and classes in one `<style>` block. Take it from the design doc. None yet → propose one with the first screen, and once the developer approves it, write it into the design doc (the system, not screen content) so later screens and the UI code reuse it.
- Every screen inlines that same block, so screens look like one product. Change it only with the developer's approval, and then in the design doc too.
- Design each state the spec implies, not only the happy path: empty lists, validation errors next to their fields, a disabled or closed state, the message after an action.
- Real layout: navigation and page header, clear hierarchy, aligned grids, sensible widths for the platform. Realistic data, not lorem ipsum.
- Accessible basics: readable contrast, visible labels on inputs (not placeholder-only), focus styles.

Several screens at once (a plan's design task) → do the first screen alone to settle the visual system, then the rest. The developer may approve them one by one or together; push each only after its own yes.

## 4. Preview

First check it yourself with `previewDesign`: the file's HTML, `mode: "replace"` and `expectedSourceHash` when the screen already has its HTML design, the default mode otherwise. It writes nothing. Fix render errors, items you tagged that would not anchor (in `anchoring.skipped`: fix a wrong id or an element that was not extracted; an item already anchored elsewhere or a screen-scope item is expected there, so never strip a valid id for it), and, when replacing, anchors the change was not meant to touch (`reconcile`); then preview again.

Then show the developer: the preview images, and the file in brainstorming's visual companion (see brainstorming's `visual-companion.md`; it serves the newest file in its screen directory, so copy each round there as `<screen code>-v2.html`, ...) or the file path to open in a browser. When replacing, tell them what the preview says will happen to anchors: which items drop to `suggested` (old text → new text) and which go `stale`. Ask them to check every state. Revise the repository file each round.

## 5. Push

Push only after the dev says yes to this exact version. Re-check `screenState` right before: it must still be `draft`. Send the file's content unchanged, so its sha256 stays equal to the server's `sourceHash`.

- No HTML design on the screen yet → `createDesign` with `screenId`, the `html`, and `width` if the sections need one other than the default. Pass `sections` only to push some of the states.
- The screen has the HTML design you started from → `replaceDesign` with `screenId`, the `html` and `expectedSourceHash`. A new section becomes a new design; the others replace theirs in place. Never delete and re-create a design: its anchors would be lost.
- Success → note each design's `id`, `label`, `candidateCount` (and `action` after a replace), and pass any `warnings` on to the developer.
- `businessError` that lists problems in the HTML → fix exactly those, keep everything else, and call again. At most two retries; still refused → stop and show the developer the reasons. A fix that changes what the developer saw → show them again before pushing.
- Replace refused because the design changed meanwhile → someone replaced it: `readDesignHtml` again, tell the developer, and go back to step 2. Refused because no section matches → the error lists the screen's HTML designs; restore the labels, or ask the developer which design each section replaces and pass `map`.
- `businessError` that is not about the HTML (rate limited, approved screen, `forbidden:` for a viewer key) → do not edit the HTML; tell the developer and stop.
- Transport failure → the designs may already exist or be replaced: `readScreenSpec` (and `readDesignHtml`) before calling again. Never retry blindly.

## 6. Anchor the spec items

Read `anchoring` and, after a replace, `reconcile` from the result. Items in `anchoring.anchored`, and the kept, upgraded and rematched items of `reconcile`, are done; demoted and stale items are for the developer (step 7). Chain `expectedFingerprint` from the result's `newFingerprint`.

Only what is left is anchored the old way: items in `anchoring.skipped`, and items you drew without a `data-spec-id`. An older server returns no `anchoring`, so there everything is left. For each design that has such items:

1. `listDesignCandidates` with `designDbId` = the design's `id` and `limit: 500` (the default returns fewer). Keep its `poolVersion`.
2. For each spec item that is not yet anchored (no `designId`), not `specScope: "screen"`, and that you annotated in this design: find the candidates whose `figmaName` equals the item's name (= its `data-spec-name`) **and** whose `itemType` equals the `data-spec-type` you set on that element. A candidate with the right name but a different `itemType` is not that element: never anchor to it. Exactly one candidate matches both → anchor it. Several match both → ambiguous. None matches both, but some match the name only (even just one) → ambiguous too: leave the item unanchored and tell the developer.
3. `anchorItem` with `nodeId` = the item's `id`, `designDbId` = the design's `id`, the candidate's `bbox` and `figmaNodeId` (e.g. `html:0.3.1`) verbatim, the `poolVersion`, and the current fingerprint, chaining `expectedFingerprint` → `newFingerprint` as spec-driver says. Skip candidates that have `anchoredByNodeId` set.
4. An item shown in several states is anchored once, on the first design (in section order) where it matches.

Items that match no candidate, or only ambiguously, stay unanchored. Never guess with a hand-drawn bbox. List them for the developer by name, with the reason (no match / ambiguous), so they can anchor them on the web app or rename the element and push again.

## 7. Hand off

New anchors, made by the agent or the server, are `suggested`; nothing new is confirmed until a person confirms it (anchors a replace kept stay as they were). Tell the developer:

- which designs were created or replaced on which screen (labels, with a pointer to the screen),
- how many items were anchored, and which stayed unanchored and why,
- after a replace: how many anchors were kept, each demoted item by name with its old text → new text (from `reconcile`), and each stale item by name. These need a person; never leave them out because the server handled the rest,
- to confirm the `suggested` anchors on the Screen-spec web app,
- the path of the HTML file, suggesting they commit it.

Keep the approved HTML for the rest of the session: the UI tasks build to it (with the design image from `readScreenSpec`) and can reuse its markup and styles.

## Red flags

| Thought | Reality |
|---|---|
| "They liked the first draft, I'll push it" | Push only after the dev says yes to this exact version. |
| "They approved the last version, I'll replace with this one" | Approval covers the version they saw. Show the new one and ask again. |
| "I'll write the HTML to /tmp" | It lives in the repository, `design/screens/<screen code>.html` or `designDir`. |
| "Quicker to redraw it" / "delete and create it again" | Edit the existing file and replace in place; a new design loses every anchor. |
| "The repository file and the server differ, I'll take the newer one" | Tell the developer and let them choose. |
| "The server anchored them, nothing to report" | List the demoted (old → new) and stale items by name. |
| "This CDN is common, it'll be allowed" | Use only hosts the tool description lists right now. |
| "The screen is in review, the server would accept it" | The kit pushes designs to `draft` screens only. |
| "No candidate matches, I'll draw the bbox myself" | Leave it unanchored and tell the developer. |
| "Third refusal, one more small fix" | Two retries, then stop and show the reasons. |
| "The anchors are right, I'll call them confirmed" | Agent anchors are `suggested`; a person confirms them. |
| "A wireframe is enough, the code will look better" | The code is built to the design. Make the design the UI you want. |
| "This screen looks better with its own colors" | One visual system for every screen; changes go through the developer and the design doc. |
| "They said only code matters, so skip the design" | The UI decision is theirs. Ask it; do not infer it. |
