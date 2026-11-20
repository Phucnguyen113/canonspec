---
name: spec-authoring
description: Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself. Use when building or extending the spec itself (a product or feature's overview, actors, flows, screen list, screen items, designs or acceptance criteria) or changing an approved screen, including when the developer says "just propose it yourself" or "do an MVP"
---

# Spec Authoring

## Overview

The process for writing the spec, one step at a time, in order (the counterpart of brainstorming for code, when superpowers is installed). Whoever writes it (PM, BrSE, or a developer doing it themselves) goes through the same steps, in order, one at a time. Operation names and write rules come from **canonspec:spec-driver**; screen resolution from **canonspec:spec-driver**'s "Resolve the screens"; designs from **canonspec:spec-design**. This skill does not repeat them.

Use it when:
- a product or feature has little or no spec yet and the work starts by writing it;
- the developer asks to write or finish the spec of screens, flows or acceptance criteria;
- brainstorming hands off here because the work is mainly writing the spec (when superpowers is installed);
- an `approved` screen's spec has to change ("Changing an approved screen", below).

Not when the work is to bring what is already built, or an existing spec document, into Canonspec: that is canonspec:spec-adopt. A new feature in an existing app stays here.

Changing code for a screen that already has a spec is not this skill: that is spec-grounding and spec-drift-guard when canonspec-dev is installed (with brainstorming when superpowers is installed), otherwise ordinary coding.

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

Ask it now, alone in its own message: should the UI follow a design on Canonspec (each screen drawn as HTML with spec-design and approved before UI code), or go code-first with no design? Recommend the design path and say why. Never put it into a list of next steps as one option among others: it is a decision about every later step.

Record the answer in the design doc (`docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md` when that folder exists, otherwise `docs/canonspec/YYYY-MM-DD-<topic>-design.md`; create the file if there is none). The design doc holds what belongs to no screen: the UI decision, the visual system, cross-screen rules, technical choices. Writing it is part of this process: write it and say where; do not ask for permission to write it.

Skip the question only when every screen already has a design, or spec-driver found no `createDesign` (say so instead).

### 5. All screens, batched

Recommend the order (usually the order the flows run) and take every screen in scope together: one read-back, one round of writes, one check. The developer asks for one screen at a time → do steps 1–4 for one screen, then the next.

1. **Items, one read-back for all screens in scope (or the one screen).** Draft the sections, items and business rules of every screen (`specScope: "screen"` for rules with no place on the design), with the states, messages and limits. Read them back in one message, grouped by screen, compact: per screen its sections, items (name, type, the rule or limit in a few words) and business rules; then what you decided yourself, each with its reason; then **open points**: what the requirement does not settle and you could not reasonably decide (a limit, a message, who may do what, an edge case), each with the item it belongs to. Offer to send the open points to the client as questions ("Questions for the client", below). The developer may answer per screen ("S03: drop the total column, rest ok"). Changes to some screens → "A yes with changes" (Scope, above), per screen: work them in and read back only those screens' changes; the other screens' yes stands. Write with `writeSpecItem` only after their yes. After a partial yes, write the accepted screens now; the changed ones after their yes. Write the screens one after another, with no user turn between screens: per screen one `writeSpecItem` call, then its AC (step 2).
2. **Acceptance criteria.** `writeAC` for each screen's business rules, right after its items: the main path, the edges and the failures. They land as suggested; a person confirms them. For full test coverage of items too (what QA tests), canonspec:qa-checklist.
3. **Design** (design path): spec-design for the screens, its "Several screens" procedure; for one screen, its normal steps. The first screen settles the visual system, which goes into the design doc once approved. A business rule added during design (an item a drafting subagent reported missing, for example) gets its `writeAC` too.
4. **Check, once for all screens in scope (or the one screen).** `readScreenSpec` per screen, or dispatch a fresh subagent: it loads canonspec:spec-driver first, only reads (no writes, no questions to the developer), and returns per screen the report and its `screenUrl`. Then one report: per screen its items, designs, AC, anything left open. Items (step 1) or AC (step 2) were written → open the first screen's `screenUrl` with the report (spec-driver's "Opening a Canonspec page for the developer") and list the other screens' links, so the developer can confirm the suggested AC there. Only a `screenUrl` a result gave; never build a link yourself. A design pushed in step 3 opened its own page then; this is a separate hand-off. One screen at a time → recommend the next screen.

### 6. Hand over to building

All screens in scope done, or the developer says it is enough → recommend the next phase, the code, from the design doc and the screens: superpowers:writing-plans when superpowers is installed, otherwise a plan written the usual way. Never submit a screen or flow for review; that is a person's call.

## How every step ends

End with **one** recommended next step and the reason for it. Alternatives get one line at most ("or, if you prefer, X"). Never a numbered menu of next steps: a menu turns a decided order into a free choice, and steps get skipped.

## Changing an approved screen

An `approved` screen is locked: its spec items change only after the screen is reopened. This section is the one flow for that, with two callers:

- **A person changing the spec directly** (a BrSE, PM or QA asks for it, in this skill or in canonspec:qa-run when an AC looks wrong and the person said yes) → no `[spec-drift]` notes: there is no code to describe. The reopen note and the screen version record the change.
- **spec-drift-guard** (the `canonspec-dev` plugin, when installed), option (1) on an approved screen → with `[spec-drift]` notes, in its two-line format. It makes its code change after this section returns, whatever the answers here.

The caller passes the change as lines for the reopen block (`Change` for an item or rule whose text changes, `Add` for a new item or rule, `AC` for an acceptance criterion), the `Reason` (from what the person said; ask in one line if they gave none), and whether to write `[spec-drift]` notes. "The person" below is whoever asked for the change (for spec-drift-guard, when canonspec-dev is installed, the developer).

**Comment only**, below, means: with `[spec-drift]` notes, `noteDrift` on each item to change, in the caller's format, and nothing else written to the spec. Without them, nothing is written: a direct change writes no `[spec-drift]` note. Tell the person which changes were not made and why (the line the check gives; for an item linked to a shared spec, that its rule is shared by every screen using it, so it is not changed from one screen).

A direct change with only `AC` lines (no item or rule changes) needs no reopen: AC can be written at any status (spec-driver's `writeAC`). Write it with `writeAC` after the person's yes to those lines.

If you have not called `listProjects` this session, call it now (only when connected, per spec-driver). Once it has been called, a missing `myRoles` means no roles, and a missing `allowAgentReopen` means `false` (`true` when `localMode` is true). The person says they turned agent reopen on (or got a new role) since then → call `listProjects` again before you decide.

Check these in order and stop at the first that matches:
1. Every item to change is linked to a shared spec → comment only. No reopen, and no role or settings line.
2. The project's `myRoles` (spec-driver) lacks `maintainer` or `editor` → comment only, and tell the person in one line that only someone with the `maintainer` role can reopen it, in the Canonspec app; do not offer to reopen it yourself. Say nothing about `allowAgentReopen`, the switch or the settings link, in any message: this key cannot reopen whatever the switch says, and it cannot use the link.
3. The key has both roles, but the project's `allowAgentReopen` is `false` → comment only, and tell the person in one line, with the project's `settingsUrl`: "This project does not let agents reopen approved screens. A maintainer can turn that on at <settingsUrl>, or reopen the screen in the Canonspec app." Do not offer to reopen it, and never turn it on yourself: no tool can, on purpose. No `settingsUrl` for the project → give the role line of check 2 instead; never build a link yourself.
4. Otherwise (both roles, `allowAgentReopen` is `true`, at least one item to change not linked to a shared spec) → do not write yet. Follow "Reopening an approved screen" below.

Checks 1–3 end the flow: return to the caller (spec-drift-guard then makes its code change). That caller exists when canonspec-dev is installed.

**Reopening an approved screen**

Only when check 4 above sent you here (`approved`, `myRoles` has both `maintainer` and `editor`, and the project's `allowAgentReopen` is `true`). Otherwise there is no reopen block.

Asking for the change (or spec-drift-guard's option (1), when canonspec-dev is installed) is not yet a yes to reopen. Write the two questions below in the language the person is writing in; the spec text you write still follows spec-driver's language rule, and a `[spec-drift]` note keeps the caller's format.

1. Read the screen's acceptance criteria and designs (`readScreenSpec`): find the AC that test the old behavior. For the designs, dispatch a fresh subagent (spec-driver's "Subagents"): its brief names the designs and the changed behavior, it loads canonspec:spec-driver first, writes nothing and does not ask the person, and it returns which designs still show the old behavior, in words. No subagent → look yourself, once. Show the reopen block, with one line per change: `Change` for an item or rule whose text changes, `Add` for a new item or rule, `AC` for an acceptance criterion that changes or tests the old behavior. Leave out lines that do not apply. Items linked to a shared spec never go in the block; they get comment only, in step 4. `After the change:` reads "the screen stays a draft until it is submitted for review in the app and approved" when `localMode` is false, and "I'll ask whether to re-approve" when it is true.

   ```
   To do this, the approved screen <SCREEN_CODE> (<screen name>) has to be reopened and its spec changed:
     Change [<item ref>]: <what the spec says> → <new text>
     Add [<new item>]   : <text>
     AC [<AC ref>]      : <change>
   Reason: <reason>
   After the change: <the screen stays a draft until it is submitted for review in the app and approved | I'll ask whether to re-approve>
   → Reopen and change the spec? (yes / no)
   ```

2. Stop and wait for the answer. Do not reopen, write or edit code before it. If you cannot ask the person (for example, you are a subagent), stop and hand the block, unanswered, to whoever dispatched you.
3. No → comment only, as on any locked screen. Tell the person what you wrote, if anything. Stop here and return to the caller; spec-drift-guard then makes its code change. That caller exists when canonspec-dev is installed.
4. Yes → `reopenScreen` with `note` = the `Reason` line. Then `writeSpecItem` (its `reason` = the `Reason` line, as spec-driver says) and `writeAC` for exactly the lines in the block, nothing else. With `[spec-drift]` notes: then `noteDrift` on each changed or added item, and keep each returned `commentId`; then also `noteDrift` on each shared-spec item to change; do not keep these `commentId`s (a reviewer resolves them). Without them (a direct change): no note; the shared-spec items to change go in the report as not changed. `reopenScreen` refused → comment only, tell the person why, and go to step 7.
5. `localMode` false → go to step 7. The screen stays `draft` until someone submits it for review in the app and it is approved.
6. `localMode` true → the spec is written; now work out what is still open. `listScreens` for the screen: items not complete = `itemCounts.total` minus `itemCounts.complete`. Add each design (from `readScreenSpec`) that still shows the old behavior. Then show the re-approval question:

   ```
   You are using Canonspec locally. The change "<summary>" is now in the spec of <SCREEN_CODE>;
   the screen is a draft. To lock it again, I would re-approve the screen and resolve the [spec-drift] comment(s) I wrote.
   Still open: <N items not complete; design <D> still shows the old behavior | nothing>
   → Re-approve the screen and resolve the comment now? (yes / no)
   ```

   Without `[spec-drift]` notes there is nothing to resolve: leave out "and resolve the [spec-drift] comment(s) I wrote" and "and resolve the comment".

   Stop and wait for the answer.
   - Yes → `approveScreen` with `acknowledgeIncomplete: true` only if `Still open:` listed something. After it succeeds, `resolveDriftNote` for each `commentId` from step 4 (none for a direct change). Refused as incomplete → do not retry with `acknowledgeIncomplete`; tell the person what is missing and leave the screen in draft. The approval failed with the screen left in `review` → tell the person to approve it in the app, and leave the comments open. Any other refusal (forbidden, stale fingerprint, nothing written) → tell the person what the server said; the screen stays draft and the comments stay open.
   - No → leave the screen in draft and the comments open. Tell the person they can approve it in the app later.
7. Report, then return to the caller. This flow changes no code; spec-drift-guard makes its code change after it, whatever the answers (when canonspec-dev is installed). Tell the person: which screen was reopened, which items, rules and AC were changed or added, the screen's status now, what is still open, and (when `localMode` is false) that the screen needs to be submitted for review in the app, then approved. Designs are not changed in this flow (that is spec-design's work); list the ones that still show the old behavior. List shared-spec items that only got a comment, or for a direct change were not changed.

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
| "They asked for the change, so I can reopen the screen now" | Only with `maintainer` and `editor` in `myRoles` and `allowAgentReopen: true` on the project; then the reopen block is its own question. Show it and wait for yes. |
| "I'll offer the reopen; the server will refuse if the key can't" | No `maintainer` + `editor` in `myRoles` means no reopen block. Comment only, and give the role line: only someone with the `maintainer` role can reopen it, in the app. |
| "The key lacks a role and the switch is off, so I'll give the settings link" | Roles come first. A key without `maintainer` + `editor` gets the role line, never the settings link: it cannot use it. |
| "I'll mention the switch too, to be complete" | With a role missing, the switch is not the reason. Name only the missing role, in the notes under spec-drift-guard's drift block (when canonspec-dev is installed) and in the summary. |
| "I have the roles, so I'll offer the reopen" | The project must also have `allowAgentReopen: true`. When it is `false`, comment only and give the `settingsUrl` line. |
| "They want it, I'll turn the switch on for them" | No tool turns it on. A maintainer ticks it in the app at `settingsUrl`; give them the link. |
| "The screen is open now, I'll fix this other item too" | Change only what the reopen block listed. Anything else is a new change: spec-drift-guard (when canonspec-dev is installed) shows a new drift block; a direct change gets its own read-back. |
| "They agreed to reopen, so I'll re-approve it too" | Re-approval is a separate question, asked only on a local install and only after the spec is changed. |
| "It's a direct change, I'll add a `[spec-drift]` note too" | No code changed, so the note has nothing to say. The reopen note and the screen version record it. |

## Questions for the client

In client work the spec belongs to the client: what the requirement leaves open is theirs to decide. Guessing it makes a spec that reads finished and fails acceptance; asking makes the gap visible until it is closed.

1. **Ask.** Open points the person wants confirmed (from the read-back, or found while reading a spec or the code) → after their yes, `askQuestions`, one per point, attached to the item. Write the item with what is known; leave the open part out of its logic rather than guessing it. Report the codes (Q-n) in one line. The person wants to send them now → `exportDeliverables` with `qa` and `--open-only`.
2. **Before writing or building.** `readQuestions` (or the questions at the end of `readScreenSpec`) for the screens in scope. An open question on an item → say that point is not decided; do not build or write it as if it were. An answered one not applied yet → apply it first (step 3).
3. **An answer arrives.** Pasted in the chat → `recordAnswer` with it, plus your translation into the other project languages. A returned Q&A sheet → `importAnswers`. Then, per answered question: read back the spec change the answer implies (item, old → new, and the acceptance criteria that check it), write both after their yes (an `approved` screen → "Changing an approved screen"), and close the question with what changed (the `resolution` is required). An answer that changes nothing (confirms the spec) → close it saying so. Never close a question whose answer is not yet in the spec.
4. **Not client work** (the person owns the product and decides themselves) → decide with them in the read-back as usual; questions are optional, offered at most once.
