---
name: spec-authoring
description: Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself. Use when building or extending the spec itself (a product or feature's overview, actors, flows, screen list, screen items, designs or acceptance criteria), including when the developer says "just propose it yourself" or "do an MVP"
---

# Spec Authoring

## Overview

The process for writing the spec, the way brainstorming is the process for building code. Whoever writes it (PM, BrSE, or a developer doing it themselves) goes through the same steps, in order, one at a time. Operation names and write rules come from **canonspec-kit:spec-driver**; screen resolution from **canonspec-kit:spec-grounding** step 2; designs from **canonspec-kit:spec-design**. This skill does not repeat them.

Use it when:
- a product or feature has little or no spec yet and the work starts by writing it;
- the developer asks to write or finish the spec of screens, flows or acceptance criteria;
- brainstorming hands off here because the work is mainly writing the spec.

Not when the work is to bring what is already built, or an existing spec document, into Canonspec: that is canonspec-kit:spec-adopt. A new feature in an existing app stays here.

Changing code for a screen that already has a spec is not this skill: that is brainstorming, spec-grounding and spec-drift-guard.

**"Just propose it yourself" hands you the content, not the process.** Make the calls for them, then still go through the steps below; each read-back is where they correct your calls.

## The steps

### 1. Read what exists

`listProjects`, `readOverview`, `listScreens` and `readFlows` for every project in `.canonspec.json`. Never rebuild what exists; extend it. A project with nothing in it → step 2.

### 2. Scope, as one read-back

Propose (or play back what they said): what the product is for, the actors, what is out of scope, the flows, and the screen list (code and name per screen). Mark what you decided yourself, with a short reason. One message, then wait. Write nothing to Canonspec before their yes.

A yes with changes ("ok, but add X") is not yet a yes to write. Work the change into the scope and read back what changed: screens, flows or actors added or removed, and anything you had to decide to make the change. Write after their yes to that. Only a pure wording change or rename is applied without another read-back.

### 3. Write the skeleton

After the yes: `writeOverview` (overview, actors), the screens (`writeSpecItem` → `create_screen`, after `listScreens` to avoid duplicates), and `writeFlow` (flows and their steps). Report what was written in a few lines, with a pointer to each.

### 4. UI decision, right after the screen list is written

Ask it now, alone in its own message, in brainstorming's words: should the UI follow a design on Canonspec (each screen drawn as HTML with spec-design and approved before UI code), or go code-first with no design? Recommend the design path and say why. Never put it into a list of next steps as one option among others: it is a decision about every later step.

Record the answer in the design doc (`docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`; create it if there is none). The design doc holds what belongs to no screen: the UI decision, the visual system, cross-screen rules, technical choices. Writing it is part of this process: write it and say where; do not ask for permission to write it.

Skip the question only when every screen already has a design, or spec-driver found no `createDesign` (say so instead).

### 5. All screens, batched

Recommend the order (usually the order the flows run) and take every screen in scope together: one read-back, one round of writes, one check. The developer asks for one screen at a time → do steps 1–4 for one screen, then the next.

1. **Items, one read-back for all screens in scope (or the one screen).** Draft the sections, items and business rules of every screen (`specScope: "screen"` for rules with no place on the design), with the states, messages and limits. Read them back in one message, grouped by screen, compact: per screen its sections, items (name, type, the rule or limit in a few words) and business rules; then what you decided yourself, each with its reason. The developer may answer per screen ("S03: drop the total column, rest ok"). Changes to some screens → "A yes with changes" (Scope, above), per screen: work them in and read back only those screens' changes; the other screens' yes stands. Write with `writeSpecItem` only after their yes. After a partial yes, write the accepted screens now; the changed ones after their yes. Write the screens one after another, with no user turn between screens: per screen one `writeSpecItem` call, then its AC (step 2).
2. **Acceptance criteria.** `writeAC` for each screen's business rules, right after its items: the main path, the edges and the failures. They land as suggested; a person confirms them. For full test coverage of items too (what QA tests), canonspec-kit:qa-checklist.
3. **Design** (design path): spec-design for the screens, its "Several screens" procedure; for one screen, its normal steps. The first screen settles the visual system, which goes into the design doc once approved. A business rule added during design (an item a drafting subagent reported missing, for example) gets its `writeAC` too.
4. **Check, once for all screens in scope (or the one screen).** `readScreenSpec` per screen, or dispatch a fresh subagent: it loads canonspec-kit:spec-driver first, only reads (no writes, no questions to the developer), and returns per screen the report and its `screenUrl`. Then one report: per screen its items, designs, AC, anything left open. Items (step 1) or AC (step 2) were written → open the first screen's `screenUrl` with the report (spec-driver's "Opening a Canonspec page for the developer") and list the other screens' links, so the developer can confirm the suggested AC there. Only a `screenUrl` a result gave; never build a link yourself. A design pushed in step 3 opened its own page then; this is a separate hand-off. One screen at a time → recommend the next screen.

### 6. Hand over to building

All screens in scope done, or the developer says it is enough → recommend the next phase: superpowers:writing-plans for the code, from the design doc and the screens. Never submit a screen or flow for review; that is a person's call.

## How every step ends

End with **one** recommended next step and the reason for it. Alternatives get one line at most ("or, if you prefer, X"). Never a numbered menu of next steps: a menu turns a decided order into a free choice, and steps get skipped.

## Red flags

| Thought | Reality |
|---|---|
| "They said propose it yourself, so I'll write the whole spec now" | You make the calls; they still see each read-back before anything is written. |
| "I'll list design as option 2 of the next steps" | The UI decision is its own question, asked right after the screen list. |
| "Three good next steps, I'll let them pick" | Recommend one, with the reason. |
| "The design doc is in their repo, I should ask first" | Writing it is part of the process. Write it and say where. |
| "This screen is simple, I'll skip its AC" | Every business rule gets acceptance criteria. |
| "The spec is done, I'll submit it for review" | Submitting is a person's call. |
| "Six screens, I'll read them back one by one" | One read-back for all of them; the developer answers per screen. |
