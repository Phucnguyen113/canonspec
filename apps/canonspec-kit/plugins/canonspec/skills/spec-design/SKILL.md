---
name: spec-design
description: Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself. Use when a screen has no design, needs designs for more states, or needs its HTML design changed, and the developer wants the agent to make them as HTML
---

# Spec Design

## Overview

Make a screen's design without a designer or Figma: write it as one HTML document kept in the repository, let the developer preview it, push it to Canonspec only after the dev approves, then check the anchors the server made, anchor what is left, and have a fresh-context reviewer check them before any is confirmed. Later changes edit that same document and replace the design in place. Operation names and write rules come from **canonspec:spec-driver**; this skill does not repeat them. The operations used here are `createDesign`, `replaceDesign`, `previewDesign`, `readDesignHtml`, `listDesignCandidates`, `anchorItem` and `confirmAnchors` (server tools `create_design_from_html`, `replace_design_html`, `preview_design_html`, `get_design_html`, `list_design_candidates`, `anchor_spec_item`, `confirm_anchors`), plus `readScreenSpec`, `readOverview` and `screenState`. Attribute reference and limits: `references/html-design-rules.md`.

Called, when canonspec-dev or superpowers is installed, by brainstorming when a screen's mockup is approved or the developer picks the design path in its UI decision, by a plan's design task, by **canonspec-dev:spec-grounding** when a screen has no design or a change is not on it (both only when installed), and by **canonspec:spec-adopt** to rebuild a screen that already has UI (see "Rebuilding a screen that already has UI"). The developer decides whether to use it. The design you push is the target the UI code is built to, so make it a real design, not a wireframe.

## 1. Preconditions

- spec-driver's connection check passed. Not connected → no design push; the mockup stays where it is (a brainstorming mockup, when superpowers is installed).
- spec-driver's feature detection found `createDesign` (server tool `create_design_from_html`). Missing → tell the developer "this Canonspec server cannot create designs from HTML (no create_design_from_html tool)" and stop this flow. Everything else carries on.
- Other missing tools only narrow the flow: no `replaceDesign` → an existing design cannot be changed in place; tell the developer "this Canonspec server cannot replace a design in place (no replace_design_html tool)" and offer the create flow (a new design beside the old one, whose anchors stay on the old one). No `previewDesign` → preview only in the browser (step 4). No `readDesignHtml` → the repository file is the only starting point, and replaces go without `expectedSourceHash`.
- Know the screen (spec-driver's "Resolve the screens"). No screen yet → **canonspec:spec-authoring** creates it first (spec-grounding when canonspec-dev is installed).
- `readScreenSpec` and `screenState`. Only a `draft` screen takes a design. `review` or `approved` → say the screen is locked, push nothing, and stop; a missing design on a locked screen is a person's call.
- Read the allowlist of CDN hosts from the `create_design_from_html` tool description (the sentence "External resources ... only over https from: ..."). Never use a host that is not on it, and never assume a list from memory. Empty list → inline everything.

## 2. The file and where to start

The HTML lives in the repository, one file per screen: `design/screens/<screen code>.html`, or `<designDir>/<screen code>.html` when `.canonspec.json` sets `designDir`. Not in `/tmp` or the companion's folder: it is the source of the design, and the next change starts from it. Suggest committing it so the design has a git history; committing is the developer's call, not yours.

The screen already has designs → before changing anything, `readDesignHtml` on its designs (a design not made from HTML is refused; that one has nothing to edit). For an HTML design you get `html`, `sourceHash` and the other `designs` made from the same file.

- Repository file present: compare its sha256 (`shasum -a 256 <file>`) with `sourceHash`. Same → edit the file. Different → tell the developer the version on Canonspec differs from the repository file and ask which to start from; someone may have replaced it on the web, or the file may hold unpushed work. Never pick one yourself.
- No repository file → write `html` to the path above, byte for byte, and edit that.
- `expectedSourceHash` is always the server's `sourceHash` you just read with `readDesignHtml`, even when the developer chose the repository file as the base: it guards against overwriting a change made on the server since then.

Never redraw an existing design from scratch: starting from what was approved keeps its anchors and its visual decisions.

### Rebuilding a screen that already has UI

**canonspec:spec-adopt** calls this mode for a screen whose UI is already in the code. The HTML is a copy of that UI, so the goal is to match the UI the code renders and do not add or improve.

- Source: the screen's code (components, styles, the app's tokens and CSS variables, the strings it displays). A screenshot of the running app helps when the developer can run it; ask for one as a file path, and a subagent describes it (spec-driver's "Subagents"); carry on from the code if they cannot.
- Copy what the code renders: layout, labels, order, and only the states the code has (empty, error, loading, a dialog). A state the code lacks gets no section, even when the spec implies it. A control the code does not have is not drawn; a flaw is copied, not fixed.
- Where the code does not say (data from an API, images, computed text) use plausible sample data, and note it as something you were unsure of.
- §3 applies for annotation (`data-design`, `data-spec-id`, `data-spec-name`, `data-spec-type`, `data-spec-ignore`) and the limits. Its "Visual quality" advice does not: take the visual system from the app's own tokens and styles, not a new one; fidelity wins.
- Steps 4 to 8 are unchanged: preview, the developer's yes, push, anchor, review. At approval, say plainly that this is a copy of the current UI, not a new design, and list what you were unsure of (sample data, a state or style you could not read from the code).

## 3. Write the HTML

One full document per screen (starts with `<!DOCTYPE html>`), following `references/html-design-rules.md`:

- One `[data-design="<label>"]` per state: main, empty, error, loading, a dialog, and so on. Use only the states the spec or the developer calls for. Give each a clear, distinct label, and never rename the label of a design that exists: replace matches sections to designs by label. A phone screen sets `data-width="390"` on its sections.
- Every element that is a spec item gets `data-spec-id` = that item's `id`, `data-spec-name` = its `name` exactly as `readScreenSpec` returns it, and `data-spec-type` = one of the server's item types (listed in the reference), normally the item's `itemType`. The server anchors by `data-spec-id` and keeps those anchors through later replaces; the name and type keep the candidates readable and let an older server match by name (step 6).
- Something the design needs that has no spec item yet → create the item first (spec-grounding when canonspec-dev is installed, otherwise spec-authoring), then draw it with its id.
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

### Several screens

Several screens in one session (spec-authoring's design step, or brainstorming handing over several mockups, when superpowers is installed) → this order. Not a plan's design tasks: each covers one screen and stops for its own approval. The developer asks to go one screen at a time → do that, §2–§8 per screen.

1. **The first screen, alone, in this session.** §2–§4 for it. Its yes also approves the visual system: write that into the design doc. Note the file's sha256 at that yes: item 4's push checks it. Push it as in item 4 below.
2. **Each remaining screen: a drafting subagent.** Dispatch a fresh subagent per screen, one after another, never in parallel: the server allows 10 HTML renders per user per 10 minutes, and every preview and push counts, `maxImages: 0` included. Its brief holds only:
   - the screen (code and id), the file to write (§2's path), and the design doc's path: its visual system is inlined unchanged;
   - a screen that already has an HTML design → its `designDbId`; the subagent runs `readDesignHtml` itself;
   - the approved mockup's path, when brainstorming made one: start from it and keep what was approved (brainstorming runs only if superpowers is installed);
   - on a re-dispatch: the developer's change, or the question it returned with the developer's answer;
   - "Load canonspec:spec-driver and canonspec:spec-design before any Canonspec tool. Follow spec-design §1's CDN allowlist, then §2–§4 for this one screen; on the last preview, look at the images yourself, then stop: showing the file to the developer and asking for approval is the main agent's job. Do not push (no `createDesign` or `replaceDesign`), do not write spec items, do not ask the developer anything. A question that blocks drafting (such as §2's repository file differing from the server's `sourceHash`) → stop and return `question` with it.";
   - the render budget: at most 3 renders for the screen; budget used up with render errors left → return `blocked` with the errors. A "rate limited -- retry in Ns" refusal → wait that long once and retry; refused again → stop and return `rate_limited`;
   - the return format: status (`ok`, `question` with the question, `rate_limited`, or `blocked` with the reason); the file path, its sha256, and the `sourceHash` it read when replacing; the section labels drawn; when replacing, a one-line change note; the preview result (render errors left, `anchoring.skipped` with reasons, `reconcile` changes when replacing); what the image check saw; what it decided or was unsure of; any spec item it needed but could not find.

   A spec item reported missing → create it (spec-grounding when canonspec-dev is installed, otherwise spec-authoring), then dispatch that screen's drafting again. `question` → ask the developer, then dispatch again with the developer's answer. `blocked` because it cannot reach the Canonspec tools → treat it as no subagent (item 5). `blocked` with render errors left → fix them yourself when they are small, or dispatch again with the errors listed, starting from the current file. Another `blocked` → tell the developer the reason. `rate_limited` → tell the developer how long the wait is; dispatch again on their next message, or after the wait if you can wait.
3. **One approval for the remaining screens.** Show the developer every file with its subagent's summary, grouped by screen, and ask once. Lead with the file paths. The visual companion serves only the newest file, so there copy the screens' files into its screen directory and write one index page last that links each as `/files/<screen code>.html`, not one turn per screen. Changes to some screens → dispatch a drafting subagent again for those, with the developer's change in the brief (a one-line change: edit the file yourself), then show only those again. The yes covers exactly the versions shown: note each file's sha256 at that moment; the push checks it. A changed screen needs a yes to its new version.
4. **Push after the yes, in a subagent.** `createDesign` and `replaceDesign` take the whole HTML inline (10–15k tokens a screen), so for each approved screen, one after another, dispatch a fresh push subagent. Its brief: the screen (code and id), the file path, when replacing the `sourceHash` the draft started from and the one-line change note for §5's `note`, on a re-dispatch the question it returned with the developer's answer, the same render budget and rate-limit rule, and "Load canonspec:spec-driver and canonspec:spec-design before any Canonspec tool. Verify the file's sha256 equals `<approved sha256>`; different → push nothing and return `changed`. The screen already has a design whose `sourceHash` (`readDesignHtml`) equals `<approved sha256>` → it was pushed before: do not push again; go on at §6, where every annotated item still without an anchor is left. Run spec-design §5–§6 for this screen; do not dispatch a reviewer, do not confirm anchors, do not write spec items, do not ask the developer anything. A question that must be answered before the push (such as which design each section replaces) → stop and return `question` with it. After the push, what §5–§6 say to tell or list for the developer goes into your return, not a stop. Do not edit the file: a refusal that needs an HTML fix → return `blocked` with the reasons." Return format: status (`ok`, `changed`, `question` with the question, `rate_limited`, or `blocked` with the reason); per design its id, label, `action`, `candidateCount` and `url`; `warnings`; the items anchored and those still unanchored with the reason; after a replace, how many anchors were kept and the rematched, demoted, upgraded and stale items (old text → new text where `reconcile` gives it); and the `screenUrl`.

   `changed` → show the developer the file as it is now and ask again. `blocked` with reasons → fix as §5 says (show the developer again when what they saw changes), then push again with the new sha256; these rounds count toward §5's two retries. `question` → ask the developer, then dispatch again with the developer's answer. `rate_limited` → as in item 2. Cannot reach the Canonspec tools → item 5. After each push, §7 is yours: you dispatch the reviewer for that screen and make the fixes yourself. Then §8 once for all screens: open the first screen's `screenUrl` and give the other screens' links.
5. **No subagent available → draft each remaining screen yourself**, one after another, and still ask one approval for all of them. Then push and anchor yourself (§5–§7) every screen not pushed yet.

## 4. Preview

First check it yourself with `previewDesign`: the file's HTML, `mode: "replace"` and `expectedSourceHash` when the screen already has its HTML design, the default mode otherwise. It writes nothing, but every call is one render against the server's render limit (`maxImages: 0` too), so render once per check. Every round you preview in the main conversation, pass `maxImages: 0` (you need the errors and anchoring, not the pictures). Look at the images once, on the last round before you ask the developer, as spec-driver's "Subagents" says: that round's `previewDesign` runs with images (no `maxImages`) in a subagent, which reports what it saw (each state rendered, nothing broken or clipped) plus the JSON findings, in place of your own preview. Fix render errors, items you tagged that would not anchor (in `anchoring.skipped`: fix a wrong id or an element that was not extracted; an item already anchored elsewhere or a screen-scope item is expected there, so never strip a valid id for it), and, when replacing, anchors the change was not meant to touch (`reconcile`); then preview again.

Then show the developer the file, with what the image check found: in brainstorming's visual companion when it is available (see brainstorming's `visual-companion.md`; it serves the newest file in its screen directory, so copy each round there as `<screen code>-v2.html`, ...), otherwise open the HTML file in the browser, or the Canonspec preview page (spec-driver's "Opening a Canonspec page for the developer"). When replacing, tell them what the preview says will happen to anchors: which items drop to `suggested` (old text → new text) and which go `stale`. Ask them to check every state. Revise the repository file each round.

## 5. Push

Push only after the dev says yes to this exact version. A push subagent may run this step and step 6 for you, as "Several screens" item 4 says; step 7 stays with you. Re-check `screenState` right before: it must still be `draft`. Send the file's content unchanged, so its sha256 stays equal to the server's `sourceHash`.

- No HTML design on the screen yet → `createDesign` with `screenId`, the `html`, and `width` if the sections need one other than the default. Pass `sections` only to push some of the states.
- The screen has the HTML design you started from → `replaceDesign` with `screenId`, the `html`, `expectedSourceHash` and a one-line `note` saying what changed. A new section becomes a new design; the others replace theirs in place. Never delete and re-create a design: its anchors would be lost.
- Success → note each design's `id`, `label`, `candidateCount` (and `action` after a replace), and pass any `warnings` on to the developer.
- `businessError` that lists problems in the HTML → fix exactly those, keep everything else, and call again. At most two retries; still refused → stop and show the developer the reasons. A fix that changes what the developer saw → show them again before pushing.
- Replace refused because the design changed meanwhile → someone replaced it: `readDesignHtml` again, tell the developer, and go back to step 2. Refused because no section matches → the error lists the screen's HTML designs; restore the labels, or ask the developer which design each section replaces and pass `map`.
- `businessError` that is not about the HTML (rate limited, approved screen, `forbidden:` for a viewer key) → do not edit the HTML; tell the developer and stop (a push subagent: per its brief).
- Transport failure → the designs may already exist or be replaced: `readScreenSpec` (and `readDesignHtml`) before calling again. Never retry blindly.

## 6. Anchor the spec items

Read `anchoring` and, after a replace, `reconcile` from the result. Items in `anchoring.anchored`, and the kept, demoted, upgraded and rematched items of `reconcile`, need no anchoring here (step 7 reviews the `suggested` ones); stale items are for the developer (step 8). Chain `expectedFingerprint` from the result's `newFingerprint`.

Only what is left is anchored the old way: items in `anchoring.skipped`, and items you drew without a `data-spec-id`. An older server returns no `anchoring`, so there everything is left. For each design that has such items:

1. `listDesignCandidates` with `designDbId` = the design's `id` and `limit: 500` (the default returns fewer). Keep its `poolVersion`.
2. For each spec item that is not yet anchored (no `designId`), not `specScope: "screen"`, and that you annotated in this design: find the candidates whose `figmaName` equals the item's name (= its `data-spec-name`) **and** whose `itemType` equals the `data-spec-type` you set on that element. A candidate with the right name but a different `itemType` is not that element: never anchor to it. Exactly one candidate matches both → anchor it. Several match both → ambiguous. None matches both, but some match the name only (even just one) → ambiguous too: leave the item unanchored and tell the developer.
3. `anchorItem` with `nodeId` = the item's `id`, `designDbId` = the design's `id`, the candidate's `bbox` and `figmaNodeId` (e.g. `html:0.3.1`) verbatim, the `poolVersion`, and the current fingerprint, chaining `expectedFingerprint` → `newFingerprint` as spec-driver says. Skip candidates that have `anchoredByNodeId` set.
4. An item shown in several states is anchored once, on the first design (in section order) where it matches.

Items that match no candidate, or only ambiguously, stay unanchored. Never guess with a hand-drawn bbox. List them for the developer by name, with the reason (no match / ambiguous), so they can anchor them on the web app or rename the element and push again.

Then review and confirm (step 7).

## 7. Review and confirm

New anchors, yours and the server's, land `suggested`. A reviewer in a fresh context decides which of them are right, and only those may be confirmed with `confirmAnchors`. There is no self-review path: never review your own anchors and call it a review.

Run this once per screen, after step 6, on the `suggested` anchors this push produced: `anchoring.anchored`, the items you anchored in step 6, and after a replace the `reconcile` items demoted, rematched or upgraded that are now `suggested`. Kept anchors were not touched by the change: leave them out. Nothing in scope → go to step 8. The developer asks you to confirm `suggested` anchors that already exist → run the same steps on those anchors; the request alone never confirms anything. Only these anchors are in scope: fix and confirm nothing else, and pass the reviewer's findings on other items to the developer.

0. **Gate.** Skip steps 1–4 and leave every anchor `suggested` when any of these holds; step 8 then tells the developer to confirm them on the Canonspec web app:
   - `readOverview` (`get_project_overview`) does not show `project.allowAgentAnchorConfirm` as `true`;
   - spec-driver's feature detection found no `confirmAnchors` (no `confirm_anchors` tool);
   - you have no subagent tool that can start a reviewer in a fresh context (in Claude Code: the Task/Agent tool with a new agent, not `fork`), or the subagent cannot reach the Canonspec tools;
   - `screenState` is not `draft`.

   A person confirms them on the screen's board: step 8 opens it.
1. **Dispatch a reviewer**: one new subagent that starts with no conversation history: not a fork, not a resumed or continued agent, not a teammate already in the session. Its brief holds only:
   - the screen (code and id), the designs to review (label and `designDbId`), and the names of the items in scope when that is not every boxed item;
   - how to read them, read-only: `readScreenSpec` (`get_screen_spec`) for the items, and `get_design_image_annotated({ designDbId })` for the image, where each anchored item is boxed and labelled `#badge`;
   - its role: a developer or QA who sees this screen for the first time;
   - the questions and the answer format: first state that you read the annotated image and the spec through the tools; then answer for every boxed item in scope, as name, `#badge`, then "ok" or the problem. A problem is only something that would make a developer build the item wrong or a tester test it wrong: the box is on the wrong element; the item contradicts the design or another item; it can be read two ways; or a rule or value is missing that it cannot be built or tested without. Anything else (a nice-to-have detail, an edge case a sensible developer handles by default, polish) goes in a separate list, "Non-blocking notes", and does not stop the item from being "ok".

   Non-blocking notes are not problems and not questions for the developer: they do not stop an item from being clean. Put them in the `reviewNote` and pass them on to the developer in step 8.

   Nothing else: none of your conclusions, no "I already checked X", no summary of the conversation, no hint about which items worry you.

   A reply that does not state it read both, reports a read failure, or could not reach the Canonspec tools counts as no review for every item; an item the reply skips counts as no review for that item. No review → step 0's outcome for those items: they stay `suggested`, and you tell the developer.
2. **Sort the findings**, per item:
   - **Anchor issue** (the box is on the wrong element) → re-anchor the item to the candidate that is the right element (`listDesignCandidates`, then `anchorItem` as in step 6). Not sure which candidate that is, or it is taken (`anchoredByNodeId` set) → `unanchor_spec_item` and list the item for the developer as ambiguous.
   - **Wording issue** (unclear, but what it means is not in doubt) → reword it with `writeSpecItem`, same meaning, in every configured language. This is the one case where you rewrite existing spec text.
   - **Meaning issue** (contradicts the design, lacks information, needs a decision, or making it clear would change what it says) → change nothing. The item stays `suggested`; add a question for the developer. Unsure whether it is wording or meaning → it is meaning. An item linked to a shared spec is never edited → treat it as a meaning issue.
   - You think the reviewer is wrong → you do not overrule it. The item stays `suggested`; tell the developer why you disagree.
3. **Re-review.** After any fix, dispatch a new reviewer with the same kind of brief (not the earlier findings, not your fixes). At most two rounds of fixes: review, fix, review, fix, review. Then stop; items the last review still flags stay `suggested`.
4. **Confirm.** Clean = in scope, still anchored, the last review explicitly answered "ok" for it, and no question for the developer is open on it. `readScreenSpec` for the current `contentFingerprint` and anchor statuses, then one `confirmAnchors` call for every clean item whose anchor is `suggested`: `screenDbId`, `nodeIds`, `expectedFingerprint`, and `reviewNote` = the rounds run, the issues each round found, the fixes made, and that the last round answered "ok" for the items you confirm. No clean item → no call. Refused → do not retry or split the batch; the anchors stay `suggested`, and tell the developer the reason. Transport failure → spec-driver's "Failures mid-session" (re-read before calling again).

## 8. Hand off

First open one page to review (spec-driver's "Opening a Canonspec page for the developer"): run the open command before you write the hand-off, also when the hand-off ends with a question for the developer. Anchors left `suggested` for a person to confirm, or several designs pushed → the push result's `screenUrl` (the screen's board), and give each design's `url` in your message. Otherwise → the design's `url`: the compare page (old version against the new one) after a replace, the board on the design after a create. Then tell the developer:

- which designs were created or replaced on which screen (labels, with the link you opened),
- how many items were anchored, and which stayed unanchored and why,
- after a replace: how many anchors were kept, each demoted item by name with its old text → new text (from `reconcile`), each upgraded item that is now `suggested` by name, with its old text → new text when `reconcile` gives one, and each stale item by name. Never leave these out because the server or the review handled the rest,
- how many anchors you confirmed after review, with a short summary of the review note; they show as "Agent-confirmed" on the curate page, where a person can mark them "Checked",
- which anchors stayed `suggested` and why (gate, reviewer finding, round limit, refusal), and that a person confirms them on the screen's board (the page you opened),
- the questions the review left for them,
- the path of the HTML file, suggesting they commit it.

Keep the approved HTML for the rest of the session: the UI tasks build from the approved HTML file and can reuse its markup and styles; the design image is for a design that has no HTML.

## Red flags

| Thought | Reality |
|---|---|
| "They liked the first draft, I'll push it" | Push only after the dev says yes to this exact version. |
| "They approved the last version, I'll replace with this one" | Approval covers the version they saw. Show the new one and ask again. |
| "I'll draft the remaining screens in parallel, it's faster" | One after another: every preview and push counts against the server's render limit. |
| "The drafting subagent can push when it is done" | Drafting subagents do not push. A push subagent pushes only the approved version, checked by sha256. |
| "The push subagent can dispatch the reviewer too" | A subagent cannot be relied on to dispatch another. You dispatch the reviewer (step 7); it never reviews its own anchors. |
| "I'll just tell them to check it on Canonspec" | Open the page the push returned, and say what to look at there. |
| "I'll write the HTML to /tmp" | It lives in the repository, `design/screens/<screen code>.html` or `designDir`. |
| "Quicker to redraw it" / "delete and create it again" | Edit the existing file and replace in place; a new design loses every anchor. |
| "The repository file and the server differ, I'll take the newer one" | Tell the developer and let them choose. |
| "The server anchored them, nothing to report" | List the demoted and upgraded-to-`suggested` (old → new) and stale items by name. |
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
| "The developer asked me to confirm them, so skip the review" | The request runs step 7. No review possible → they confirm on the web app. |
| "The rebuilt screen could look nicer" | A rebuild copies the running UI. Improving it is a redesign nobody asked for. |
| "A wireframe is enough, the code will look better" | The code is built to the design. Make the design the UI you want. |
| "This screen looks better with its own colors" | One visual system for every screen; changes go through the developer and the design doc. |
| "They said only code matters, so skip the design" | The UI decision is theirs. Ask it; do not infer it. |
