---
name: spec-grounding
description: Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself. Use when brainstorming or planning work that touches one or more screens, or when asked how a screen worked before or why it changed
---

# Spec Grounding

## Overview

Before brainstorming or planning for a screen, read what the screen spec already decides, ask only about what it leaves open, and record new answers back into Canonspec. Operation names and write rules come from **canonspec:spec-driver**; this skill decides *when* to use them and does not repeat the rules.

## 1. Opt-in and connection check

Run spec-driver's connection check first. No `.canonspec.json` → do nothing; return to the calling skill as plain superpowers. Not connected → spec-driver's connection check decides: with a repository copy of the spec (`.canonspec/spec/README.md` exists), its one warning, then ground on that copy for the reads below; nothing can be written to Canonspec meanwhile (the plan says "checked against the repository copy of the spec"). Without a copy, its one warning, then continue without spec (the plan says "not checked against spec").

If `canonspec:spec-driver` is not available (the `canonspec` plugin is not installed), say that canonspec-dev needs the `canonspec` plugin, give the install command (`claude plugin install canonspec@canonspec-kit`), and stop.

## 2. Resolve the screens

- Screen named → find it with `listScreens`.
- Not named → infer it from the code being changed, the route, the component, or UI text, and match against `listScreens`. Ask the developer only if inference fails.
- Search every project listed in `.canonspec.json`, not just the first.
- No match by code → also search by text with `listScreens` (its text search) before concluding anything. Still nothing → ask the developer whether this is a new screen, one you missed, or a screen already built but not yet in Canonspec. Treat it as absent (step 4) only after they confirm it is new or built but not yet in Canonspec; a built one follows step 4's bullet for a repository that already has code.

## 3. Screen has a spec

A question about how a screen worked before, or why it changed (no code change asked): `readScreenHistory` first. List its versions, read the one before the change or diff two, and answer from what they say. Cite version numbers and the reason each carries; a version with no reason → say so. Read code or git only for what the history lacks (for example the commit behind a change), and say which source each part of the answer came from. Then stop: this is a read-only answer. Skip the design reading, the interview and steps 4–5 unless the developer also asks for a change. No history (or no history tools on the server) → answer from the live spec and code, and say so.

`readScreenSpec` (the items) and `screenState`. The design: build UI from the approved HTML file (`design/screens/<screen code>.html` or `designDir`). An HTML design whose file is not in this repository → `readDesignHtml` gives the markup. A Figma or uploaded-image design → a subagent describes its image (spec-driver's "Subagents"). Its brief gives the design id; it loads canonspec:spec-driver first, writes nothing and does not ask the developer; it returns layout, fields, labels, order, actions and states, in words. No subagent → look at the image yourself, once. Summarize the decided points to the developer, and do not ask again about anything the spec already decides. Interview only the gaps the task needs: errors, permissions, edge cases, empty and loading states, and similar. Record the answers as in step 4 (`draft`) or step 5 (`review`/`approved`).

## 4. Screen missing or spec thin

Thin = the spec says nothing about the behavior this task touches. Interview the developer, read your summary of their answers back, and record them only after they confirm. Afterwards, tell them what was written and where.

- Screen in `draft` → `writeSpecItem`: new items unanchored, in a fitting section; a rule with no place on the design gets `specScope: "screen"`.
- Screen absent → `writeSpecItem` (`create_screen`), then write the items. Create it in the project the task belongs to; if more than one listed project fits, ask which.
- Repository already has code for the screen (absent, or a screen with no items such as one spec-adopt created) → do not interview for what the code answers. Draft the items for the part this task touches from the code, read them back together with the change, and write only after their yes. Ask only what the code cannot tell: intent, rules, edge cases nobody built.
- Project almost empty while the repo has code → add one line suggesting `canonspec:spec-adopt`; never block the task on it.
- Write in the project's source language; never translate existing text. Other languages the project requires: follow spec-driver.

## 5. Locked screens and shared specs

- Screen in `review` or `approved` → do not write, unless spec-drift-guard's reopen applies. A gap or conflict becomes a `noteDrift` comment on the related item, and a **risk assumption** in the design doc and plan.
- Item linked to a shared spec → never edit it, on any screen; comment with `noteDrift`.

## 6. What goes in the design doc

- Per screen: its code and project, its state, and a pointer to it. Do not copy spec content into the design doc; the spec stays the source.
- A list of what was written to Canonspec (screen and item, with a pointer to each), never the written content itself; plus the risk assumptions from step 5.
- Parts that belong to no screen (cross-screen logic, APIs, batch jobs, technical decisions) stay in the design doc, linking to the screens they affect.

## 7. Screen has no design

A design can come from `figma`, `html` or `image`; any of them counts. Check this for every screen in scope, including screens you create with `create_screen` during the session, not only the ones that existed when you grounded.

A screen with none (and spec-driver's feature detection found `createDesign`):
- The UI decision (brainstorming) is already made → follow it: design path → **canonspec:spec-design** before its UI is coded; code-first → nothing to do.
- Not made yet → ask it, as brainstorming words it, before any UI code for that screen: in brainstorming, now; while writing a plan, never as a gate on the plan (the plan records it as open), but before the first UI code for that screen. The developer decides; record the answer in the design doc (or the plan, outside brainstorming).

A screen that already has a design, on the design path, where the change adds or changes something users see that its designs do not show (a field, column, section, state or dialog) → draw that part with **canonspec:spec-design** (change its HTML design in place, or a new design when it has none in HTML) and get it approved before its UI is coded. The developer asked to just implement it → ask one short question first (draw it first, or code it now?) and do what they answer. A change to something the approved design already shows differently is a drift: **canonspec-dev:spec-drift-guard**.

## Red flags

| Thought | Reality |
|---|---|
| "I'll confirm the spec's rules with them to be safe" | It is decided. Summarize it; do not ask again. |
| "This approved screen is missing a rule, I'll add it" | Comment and record a risk assumption. Locked screens are comment-only, unless spec-drift-guard's reopen applies. |
| "I'll paste the spec into the design doc for context" | Point to the screen. Copies go stale. |
| "I'll tidy the wording of this existing item while I'm here" | Never rewrite or translate existing text. Add only what is missing. |
