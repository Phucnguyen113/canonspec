---
name: spec-design
description: Use when a screen in a repository with a .screen-spec.json file has no design, or needs designs for more states, and the developer wants the agent to make them as HTML
---

# Spec Design

## Overview

Make a screen's design without a designer or Figma: write it as one HTML document, let the developer preview it, push it to Screen-spec only after the dev approves, then anchor the screen's spec items to the elements the server extracted. Operation names and write rules come from **superpowers:spec-driver**; this skill does not repeat them. The operations used here are `createDesign`, `listDesignCandidates`, `anchorItem` and `confirmAnchors` (server tools `create_design_from_html`, `list_design_candidates`, `anchor_spec_item`, `confirm_anchors`), plus `readScreenSpec`, `readOverview` and `screenState`. Attribute reference and limits: `references/html-design-rules.md`.

Called by brainstorming when a screen's mockup is approved or the developer picks the design path in its UI decision, by a plan's design task, and by **superpowers:spec-grounding** when a screen has no design. The developer decides whether to use it. The design you push is the target the UI code is built to, so make it a real design, not a wireframe.

## 1. Preconditions

- spec-driver's connection check passed. Not connected → no design push; the mockup stays a brainstorming mockup.
- spec-driver's feature detection found `createDesign` (server tool `create_design_from_html`). Missing → tell the developer "this Screen-spec server cannot create designs from HTML (no create_design_from_html tool)" and stop this flow. Everything else carries on.
- Know the screen (spec-grounding step 2). No screen yet → spec-grounding creates it first.
- `readScreenSpec` and `screenState`. Only a `draft` screen takes a design. `review` or `approved` → say the screen is locked, push nothing, and stop; a missing design on a locked screen is a person's call.
- Read the allowlist of CDN hosts from the `create_design_from_html` tool description (the sentence "External resources ... only over https from: ..."). Never use a host that is not on it, and never assume a list from memory. Empty list → inline everything.

## 2. Write the HTML

One full document per screen (starts with `<!DOCTYPE html>`), following `references/html-design-rules.md`:

- One `[data-design="<label>"]` per state: main, empty, error, loading, a dialog, and so on. Use only the states the spec or the developer calls for. Give each a clear, distinct label. A phone screen sets `data-width="390"` on its sections.
- Every element that is a spec item gets `data-spec-name` = that item's `name` exactly as `readScreenSpec` returns it, and `data-spec-type` = one of the server's item types (listed in the reference), normally the item's `itemType`.
- Items whose name repeats within the screen are ambiguous; annotate them anyway but expect them not to anchor (step 5).
- Decoration (backgrounds, dividers, illustrations, filler text) gets `data-spec-ignore`, so it does not crowd the candidates.
- Items with `specScope: "screen"` are business logic, not on the design; do not annotate them.
- Stay inside the limits: at most 5MB, 20 sections, 8,000 CSS px per section, static HTML only (no fetch, no iframe), CDNs only from the allowlist.
- Use realistic content from the spec (labels, messages, sample data), in the project's source language.

### Visual quality

- One visual system for the whole project: colors, type scale, spacing, radius, and the look of buttons, inputs, tables, cards, badges and alerts, as CSS custom properties and classes in one `<style>` block. Take it from the design doc. None yet → propose one with the first screen, and once the developer approves it, write it into the design doc (the system, not screen content) so later screens and the UI code reuse it.
- Every screen inlines that same block, so screens look like one product. Change it only with the developer's approval, and then in the design doc too.
- Design each state the spec implies, not only the happy path: empty lists, validation errors next to their fields, a disabled or closed state, the message after an action.
- Real layout: navigation and page header, clear hierarchy, aligned grids, sensible widths for the platform. Realistic data, not lorem ipsum.
- Accessible basics: readable contrast, visible labels on inputs (not placeholder-only), focus styles.

Several screens at once (a plan's design task) → do the first screen alone to settle the visual system, then the rest. The developer may approve them one by one or together; push each only after its own yes.

## 3. Preview

Show the document through brainstorming's visual companion (see brainstorming's `visual-companion.md`): write it as a new file in the companion's screen directory. A file that starts with `<!DOCTYPE` is served as a full document, as-is. No companion running → offer to start it as that guide says; the developer declines → give them the file path to open in a browser.

Ask the developer to check every state. Revise with a new file each round (`<screen>-v2.html`, ...). The file is a working copy: do not commit it to the repository unless the developer asks.

## 4. Push

Push only after the dev says yes to this exact version. Re-check `screenState` right before: it must still be `draft`.

`createDesign` with `screenId`, the `html` (the approved file, not what the companion served), and `width` if the sections need one other than the default. Pass `sections` only to push some of the states.

- Success → note each new design's `id`, `label` and `candidateCount`, and pass any `warnings` on to the developer.
- `businessError` that lists problems in the HTML → fix exactly those, keep everything else, and call again. At most two retries; still refused → stop and show the developer the reasons. A fix that changes what the developer saw → show them again before pushing.
- `businessError` that is not about the HTML (rate limited, approved screen, `forbidden:` for a viewer key) → do not edit the HTML; tell the developer and stop.
- Transport failure → the designs may already exist: `readScreenSpec` and look for them before calling again. Never retry blindly.

## 5. Anchor the spec items

For each new design:

1. `listDesignCandidates` with `designDbId` = the design's `id` and `limit: 500` (the default returns fewer). Keep its `poolVersion`.
2. For each spec item that is not yet anchored (no `designId`), not `specScope: "screen"`, and that you annotated in this design: find the candidates whose `figmaName` equals the item's name (= its `data-spec-name`) **and** whose `itemType` equals the `data-spec-type` you set on that element. A candidate with the right name but a different `itemType` is not that element: never anchor to it. Exactly one candidate matches both → anchor it. Several match both → ambiguous. None matches both, but some match the name only (even just one) → ambiguous too: leave the item unanchored and tell the developer.
3. `anchorItem` with `nodeId` = the item's `id`, `designDbId` = the design's `id`, the candidate's `bbox` and `figmaNodeId` (e.g. `html:0.3.1`) verbatim, the `poolVersion`, and the current fingerprint, chaining `expectedFingerprint` → `newFingerprint` as spec-driver says. Skip candidates that have `anchoredByNodeId` set.
4. An item shown in several states is anchored once, on the first design (in section order) where it matches.

Items that match no candidate, or only ambiguously, stay unanchored. Never guess with a hand-drawn bbox. List them for the developer by name, with the reason (no match / ambiguous), so they can anchor them on the web app or rename the element and push again.

Then review and confirm (step 6).

## 6. Review and confirm

Your anchors land `suggested`. A reviewer in a fresh context decides which of them are right, and only those may be confirmed with `confirmAnchors`. There is no self-review path: never review your own anchors and call it a review.

Run this once per screen, after step 5, on the anchors you placed there (every design you pushed for the screen). Nothing anchored → go to step 7. The developer asks you to confirm `suggested` anchors that already exist → run the same steps on those anchors; the request alone never confirms anything. Only these anchors are in scope: fix and confirm nothing else, and pass the reviewer's findings on other items to the developer.

0. **Gate.** Skip steps 1–4 and leave every anchor `suggested` when any of these holds; step 7 then tells the developer to confirm them on the Screen-spec web app:
   - `readOverview` (`get_project_overview`) does not show `project.allowAgentAnchorConfirm` as `true`;
   - spec-driver's feature detection found no `confirmAnchors` (no `confirm_anchors` tool);
   - you have no subagent tool that can start a reviewer in a fresh context (in Claude Code: the Task/Agent tool with a new agent, not `fork`), or the subagent cannot reach the Screen-spec tools;
   - `screenState` is not `draft`.
1. **Dispatch a reviewer**: one new subagent that starts with no conversation history: not a fork, not a resumed or continued agent, not a teammate already in the session. Its brief holds only:
   - the screen (code and id), the designs to review (label and `designDbId`), and the names of the items in scope when that is not every boxed item;
   - how to read them, read-only: `readScreenSpec` (`get_screen_spec`) for the items, and `get_design_image_annotated({ designDbId })` for the image, where each anchored item is boxed and labelled `#badge`;
   - its role: a developer or QA who sees this screen for the first time;
   - the questions and the answer format: first state that you read the annotated image and the spec through the tools; then answer for every boxed item in scope, as name, `#badge`, then "ok" or the problem. A problem is only something that would make a developer build the item wrong or a tester test it wrong: the box is on the wrong element; the item contradicts the design or another item; it can be read two ways; or a rule or value is missing that it cannot be built or tested without. Anything else (a nice-to-have detail, an edge case a sensible developer handles by default, polish) goes in a separate list, "Non-blocking notes", and does not stop the item from being "ok".

   Non-blocking notes are not problems and not questions for the developer: they do not stop an item from being clean. Put them in the `reviewNote` and pass them on to the developer in step 7.

   Nothing else: none of your conclusions, no "I already checked X", no summary of the conversation, no hint about which items worry you.

   A reply that does not state it read both, reports a read failure, or could not reach the Screen-spec tools counts as no review for every item; an item the reply skips counts as no review for that item. No review → step 0's outcome for those items: they stay `suggested`, and you tell the developer.
2. **Sort the findings**, per item:
   - **Anchor issue** (the box is on the wrong element) → re-anchor the item to the candidate that is the right element (`listDesignCandidates`, then `anchorItem` as in step 5). Not sure which candidate that is, or it is taken (`anchoredByNodeId` set) → `unanchor_spec_item` and list the item for the developer as ambiguous.
   - **Wording issue** (unclear, but what it means is not in doubt) → reword it with `writeSpecItem`, same meaning, in every configured language. This is the one case where you rewrite existing spec text.
   - **Meaning issue** (contradicts the design, lacks information, needs a decision, or making it clear would change what it says) → change nothing. The item stays `suggested`; add a question for the developer. Unsure whether it is wording or meaning → it is meaning. An item linked to a shared spec is never edited → treat it as a meaning issue.
   - You think the reviewer is wrong → you do not overrule it. The item stays `suggested`; tell the developer why you disagree.
3. **Re-review.** After any fix, dispatch a new reviewer with the same kind of brief (not the earlier findings, not your fixes). At most two rounds of fixes: review, fix, review, fix, review. Then stop; items the last review still flags stay `suggested`.
4. **Confirm.** Clean = in scope, still anchored, the last review explicitly answered "ok" for it, and no question for the developer is open on it. `readScreenSpec` for the current `contentFingerprint` and anchor statuses, then one `confirmAnchors` call for every clean item whose anchor is `suggested`: `screenDbId`, `nodeIds`, `expectedFingerprint`, and `reviewNote` = the rounds run, the issues each round found, the fixes made, and that the last round answered "ok" for the items you confirm. No clean item → no call. Refused → do not retry or split the batch; the anchors stay `suggested`, and tell the developer the reason. Transport failure → spec-driver's "Failures mid-session" (re-read before calling again).

## 7. Hand off

Tell the developer:

- which designs were created on which screen (labels, with a pointer to the screen),
- how many items were anchored, and which stayed unanchored and why,
- how many anchors you confirmed after review, with a short summary of the review note; they show as "Agent-confirmed" on the curate page, where a person can mark them "Checked",
- which anchors stayed `suggested` and why (gate, reviewer finding, round limit, refusal), and that a person confirms them on the Screen-spec web app,
- the questions the review left for them.

Keep the approved HTML working copy for the rest of the session: the UI tasks build to it (with the design image from `readScreenSpec`) and can reuse its markup and styles.

## Red flags

| Thought | Reality |
|---|---|
| "They liked the first draft, I'll push it" | Push only after the dev says yes to this exact version. |
| "This CDN is common, it'll be allowed" | Use only hosts the tool description lists right now. |
| "The screen is in review, the server would accept it" | The kit pushes designs to `draft` screens only. |
| "No candidate matches, I'll draw the bbox myself" | Leave it unanchored and tell the developer. |
| "Third refusal, one more small fix" | Two retries, then stop and show the reasons. |
| "No fresh-context reviewer available, I'll review it myself" | No reviewer → no confirmation. Leave the anchors `suggested`; a person confirms them. |
| "I'll fork so the reviewer already knows the screen" | A fork is the same context. Start a fresh subagent with only the brief. |
| "I'll tell the reviewer what I already checked, it saves time" | The brief holds only the screen, the designs, how to read them, the role and the questions. |
| "The reviewer only nitpicks wording, I'll rewrite the rule" | Reword only when the meaning stays. A change in meaning is a question for the developer. |
| "Third round, nearly clean" | Two rounds of fixes, then stop. What is still flagged stays `suggested`. |
| "The reviewer said it's fine, so confirm everything" | Confirm only the items the last round answered "ok". |
| "The developer asked me to confirm them, so skip the review" | The request runs step 6. No review possible → they confirm on the web app. |
| "A wireframe is enough, the code will look better" | The code is built to the design. Make the design the UI you want. |
| "This screen looks better with its own colors" | One visual system for every screen; changes go through the developer and the design doc. |
| "They said only code matters, so skip the design" | The UI decision is theirs. Ask it; do not infer it. |
