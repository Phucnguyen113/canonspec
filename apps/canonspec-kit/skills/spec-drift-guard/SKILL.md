---
name: spec-drift-guard
description: Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself. Use when about to change the behavior of a screen - a plan task, a bug fix, or a plain chat request - before editing code
---

# Spec Drift Guard

## Overview

Before code changes how a screen behaves, check the result against the screen's spec. If they disagree, stop and let the developer choose. The developer decides whether the change goes ahead, and BrSE/PM decide the spec through the review gate. The agent never decides that the spec is wrong.

Operation names and write rules come from **canonspec-kit:spec-driver**. Screen resolution comes from **canonspec-kit:spec-grounding**. This skill does not repeat them.

## When to use

Use it for every request that changes the behavior of a screen: plan tasks (executing-plans, subagent-driven-development), bug fixes (systematic-debugging), and plain chat requests ("make this button disabled"), including backend, API or validation changes whose effect shows on a screen. spec-audit also sends each finding here.

Skip it for changes that leave screen behavior the same, such as a refactor, renames, tests only, or build config.

## 1. Opt-in and connection check

Run spec-driver's connection check first. No `.canonspec.json` → do nothing and work as plain superpowers. Not connected → no gate: make the change, and tell the developer it was not checked against the spec.

## 2. Resolve the screen

Follow spec-grounding step 2: use the name or code if given, otherwise infer from the code, route, component or UI text, then search by text, and ask the developer only if inference fails. Never invent a screen.

- Still unresolved and the developer does not know → go ahead without the gate, and say the change was not checked against the spec.
- Screen has no spec (no items) and the repository has code for it → follow canonspec-kit:spec-grounding step 4 for the part the request touches: draft its items from the current code, read them back in one message together with the change, and wait for the yes before editing code. After the yes, write them with the change in. Do not interview for what the code answers. Then continue with step 3 against that spec; the change agreed in that read-back matches it.
- Screen has no spec and no code for it (a stub, or not built yet) → nothing to drift from; go ahead.

## 3. Compare the expected result with the spec

`readScreenSpec` live and `screenState`. Work out the **expected result after the change**: what a user sees and what the screen does once the change is in. Compare that with the spec, not the code diff.

Compare against **all** of the screen's spec content: every item and acceptance criterion, on `draft` screens too, including items whose anchor is `suggested` or `stale`. A draft or unconfirmed item is still the spec.

- Contradicts any item or acceptance criterion → drift. Go to step 4. Check this first.
- Matches the spec → go ahead.
- A contradiction needs an item or acceptance criterion that states the opposite, or a different value, for the same thing. A new rule on something no item states (a filter, a limit or a condition the items never mention) is not one, even when the item describes the same list or field in general terms.
- The spec says nothing about it → no drift, but the spec must learn it. Only when no part of the change contradicts an item or acceptance criterion: a new rule that changes what an existing item or AC says happens is a contradiction. If any part contradicts, go to step 4 for the whole request (the new parts are written with option (1)). Otherwise make the change and go to section 3a.

## 3a. New behaviour the spec does not mention

No gate, no question. After the code change, in the same turn:

- Screen `draft`, item not linked to a shared spec, key can write → `writeSpecItem` (add an item for the new behaviour, or add the rule to the closest item's logic) **and** `noteDrift` on it, with the two-line comment of section 5. `<reason>` comes from the request (no stated reason → use the request itself; do not ask); `Spec:` reads "nothing about <topic>".
- Screen `review` or `approved`, a viewer-only key, or the closest item is linked to a shared spec → `noteDrift` only, on the closest related item. The second line says the new behaviour has no item yet. Never reopen for this.

Then tell the developer in one line what you wrote and where.

## 4. Drift: stop and ask

Stop **before editing code**. Do not make a partial change first. Show the developer this block, with one `Spec` line per item that drifts:

```
⚠ This request drifts from the spec of <SCREEN_CODE> (<screen name>):
  Spec [<item ref>]: <what the spec says>
  Request         : <what was asked>
→ (1) Do the request and update the spec
  (2) Follow the spec, drop the request
  (3) Stop and ask BrSE/PM first
```

For a spec-audit finding, `Request` is what the code currently does; (1) keeps the code and updates the spec, (2) changes the code to match the spec.

On an `approved` screen you may add one line under the block on what option (1) would mean there. That line follows the checks in section 5 in their order: a key without `maintainer` + `editor` hears only that a maintainer can reopen the screen in the app, with nothing about the switch or the settings link.

Then wait. Do not pick an option, assume a default, or carry on with other edits to the same behavior while waiting. If you cannot ask the developer (for example, you are a subagent), stop and hand the block, unanswered, to whoever dispatched you.

## 5. Apply the developer's choice

**(1) Do the request and update the spec**

Every `noteDrift` comment has two lines:

```
[spec-drift] Changed per dev request: <reason>. Needs review.
Spec: <what the spec says>. Code now: <new behavior>.
```

`<reason>` comes from what the developer said (ask in one line if they gave none). The marker `[spec-drift]` and the labels `Changed per dev request:`, `Needs review.`, `Spec:` and `Code now:` stay verbatim, in English, whatever the project language; only the content you fill in (`<reason>`, `<what the spec says>`, `<new behavior>`) follows spec-driver's language rule. On a locked screen the comment is the only record of the change, so the second line is never optional.

- If you have not called `listProjects` this session, call it now (only when connected, per spec-driver). Once it has been called, a missing `myRoles` means no roles, and a missing `allowAgentReopen` means `false` (`true` when `localMode` is true). The developer says they turned agent reopen on (or got a new role) since then → call `listProjects` again before you decide.
- Screen in `approved` → check these in order and stop at the first that matches:
  1. Every drifting item is linked to a shared spec → `noteDrift` only. No reopen, and no role or settings line.
  2. The project's `myRoles` (spec-driver) lacks `maintainer` or `editor` → `noteDrift` only, and tell the developer in one line that only someone with the `maintainer` role can reopen it, in the Canonspec app; do not offer to reopen it yourself. Say nothing about `allowAgentReopen`, the switch or the settings link, in any message: this key cannot reopen whatever the switch says, and it cannot use the link.
  3. The key has both roles, but the project's `allowAgentReopen` is `false` → `noteDrift` only, and tell the developer in one line, with the project's `settingsUrl`: "This project does not let agents reopen approved screens. A maintainer can turn that on at <settingsUrl>, or reopen the screen in the Canonspec app." Do not offer to reopen it, and never turn it on yourself: no tool can, on purpose. No `settingsUrl` for the project → give the role line of check 2 instead; never build a link yourself.
  4. Otherwise (both roles, `allowAgentReopen` is `true`, at least one drifting item not linked to a shared spec) → do not write yet. Follow "Reopening an approved screen" below.
- Screen in `review`, item linked to a shared spec, or key with only the `viewer` role → `noteDrift` only; do not edit the spec.
- Otherwise (screen in `draft`, item not shared, key can write) → `writeSpecItem` to change the item (or add one for new behavior) **and** `noteDrift` on that item. Both, every time: the comment is what puts the change in front of a reviewer.
- On a locked screen, new behavior may have no item to attach to → comment on the screen's closest related item, add to the second line that the new behavior has no item of its own, and tell the developer which item you used.

Then make the code change (a reopen does this in its step 7). Afterwards, tell the developer what you wrote to Canonspec and where.

The change can make other parts of the screen's spec stale: acceptance criteria that test the old value or behavior, and designs that show it. Read the criteria with `readScreenSpec`; for the designs, dispatch a fresh subagent (spec-driver's "Subagents"): its brief names the designs and the changed behavior, it loads canonspec-kit:spec-driver first, writes nothing and does not ask the developer, and it returns which designs still show the old behavior, in words. No subagent → look yourself, once. On a `draft` screen, update the criteria with `writeAC`; on a locked screen, or for a design, put them in the `noteDrift` comment. Then list them for the developer: which AC and designs were updated, and which still show the old behavior.

**Reopening an approved screen**

Only when check 4 above sent you here (`approved`, `myRoles` has both `maintainer` and `editor`, and the project's `allowAgentReopen` is `true`). Otherwise there is no reopen block.

Option (1) is not yet a yes to reopen. Write the two questions below in the language the developer is writing in; the spec text you write still follows spec-driver's language rule, and the `[spec-drift]` comment keeps its format above.

1. Read the screen's acceptance criteria and designs (`readScreenSpec`), as in the paragraph on stale parts above. Show the reopen block, with one line per change: `Change` for an item or rule whose text changes, `Add` for a new item or rule, `AC` for an acceptance criterion that tests the old behavior. Leave out lines that do not apply. Items linked to a shared spec never go in the block; they get `noteDrift` only, in step 4. `After the change:` reads "the screen stays a draft until it is submitted for review in the app and approved" when `localMode` is false, and "I'll ask whether to re-approve" when it is true.

   ```
   To do this, the approved screen <SCREEN_CODE> (<screen name>) has to be reopened and its spec changed:
     Change [<item ref>]: <what the spec says> → <new text>
     Add [<new item>]   : <text>
     AC [<AC ref>]      : <change>
   Reason: <reason>
   After the change: <the screen stays a draft until it is submitted for review in the app and approved | I'll ask whether to re-approve>
   → Reopen and change the spec? (yes / no)
   ```

2. Stop and wait for the answer. Do not reopen, write or edit code before it. If you cannot ask the developer (for example, you are a subagent), stop and hand the block, unanswered, to whoever dispatched you, as in section 4.
3. No → `noteDrift` only, as on any locked screen. Make the code change and tell the developer what you wrote. Stop here.
4. Yes → `reopenScreen` with `note` = the `Reason` line. Then `writeSpecItem` and `writeAC` for exactly the lines in the block, nothing else. Then `noteDrift` on each changed or added item, and keep each returned `commentId`. Then also `noteDrift` on each drifting shared-spec item; do not keep these `commentId`s (a reviewer resolves them). `reopenScreen` refused → `noteDrift` only, tell the developer why, and go to step 7.
5. `localMode` false → go to step 7. The screen stays `draft` until someone submits it for review in the app and it is approved.
6. `localMode` true → the spec is written; now work out what is still open. `listScreens` for the screen: items not complete = `itemCounts.total` minus `itemCounts.complete`. Add each design (from `readScreenSpec`) that still shows the old behavior. Then show the re-approval question:

   ```
   You are using Canonspec locally. The change "<summary>" is now in the spec of <SCREEN_CODE>;
   the screen is a draft. To lock it again, I would re-approve the screen and resolve the [spec-drift] comment(s) I wrote.
   Still open: <N items not complete; design <D> still shows the old behavior | nothing>
   → Re-approve the screen and resolve the comment now? (yes / no)
   ```

   Stop and wait for the answer.
   - Yes → `approveScreen` with `acknowledgeIncomplete: true` only if `Still open:` listed something. After it succeeds, `resolveDriftNote` for each `commentId` from step 4. Refused as incomplete → do not retry with `acknowledgeIncomplete`; tell the developer what is missing and leave the screen in draft. The approval failed with the screen left in `review` → tell the developer to approve it in the app, and leave the comments open. Any other refusal (forbidden, stale fingerprint, nothing written) → tell the developer what the server said; the screen stays draft and the comments stay open.
   - No → leave the screen in draft and the comments open. Tell the developer they can approve it in the app later.
7. Make the code change, whatever the answers. Then tell the developer: which screen was reopened, which items, rules and AC were changed or added, the screen's status now, what is still open, and (when `localMode` is false) that the screen needs to be submitted for review in the app, then approved. Designs are not changed in this flow (that is spec-design's work); list the ones that still show the old behavior. List shared-spec items that only got a comment.

**(2) Follow the spec, drop the request**

Make the code match the spec and leave out the part that drifted. Write nothing to Canonspec. Tell the developer what was left out.

**(3) Stop and ask BrSE/PM first**

Stop work on this change: no code edits, no spec writes. Tell the developer to ask the BrSE/PM who owns the screen's spec (its reviewer), and give them the drift block to ask with. Continue only once the developer comes back with an answer.

## Red flags

| Thought | Reality |
|---|---|
| "The spec is obviously wrong here, I'll just fix the code" | You never decide that the spec is wrong. Show the block and ask. |
| "It's a small fix, no need to check" | Any change in behavior gets the check, including one-line fixes and chat requests. |
| "I'll make the change and ask afterwards" | Ask before editing code. A change already made takes the choice away from the developer. |
| "The dev said 'just do it', so that's option (1)" | Only an answer to the block counts. Show it and wait. |
| "The spec doesn't mention it, so there's nothing to write" | No drift, but the spec is now missing a rule the app has. Write it (draft) or comment it (locked), section 3a. |
| "It's only an addition" | If it changes what an item or AC says happens, it is drift: section 4. |
| "That item is only a draft / its anchor is stale, so it doesn't count" | Every item counts, including draft screens and `suggested`/`stale` anchors. |
| "Draft screen, I updated the item, the comment is redundant" | Option (1) on `draft` means `writeSpecItem` **and** `noteDrift`. |
| "They chose (1), so I can reopen the screen now" | Only with `maintainer` and `editor` in `myRoles` and `allowAgentReopen: true` on the project; then the reopen block is its own question. Show it and wait for yes. |
| "I'll offer the reopen; the server will refuse if the key can't" | No `maintainer` + `editor` in `myRoles` means no reopen block. Comment, and give the role line: only someone with the `maintainer` role can reopen it, in the app. |
| "The key lacks a role and the switch is off, so I'll give the settings link" | Roles come first. A key without `maintainer` + `editor` gets the role line, never the settings link: it cannot use it. |
| "I'll mention the switch too, to be complete" | With a role missing, the switch is not the reason. Name only the missing role, in the drift block notes and in the summary. |
| "I have the roles, so I'll offer the reopen" | The project must also have `allowAgentReopen: true`. When it is `false`, comment and give the `settingsUrl` line. |
| "They want it, I'll turn the switch on for them" | No tool turns it on. A maintainer ticks it in the app at `settingsUrl`; give them the link. |
| "The screen is open now, I'll fix this other item too" | Change only what the reopen block listed. Anything else is a new drift: back to section 4 (Drift: stop and ask): show a new drift block. |
| "They agreed to reopen, so I'll re-approve it too" | Re-approval is a separate question, asked only on a local install and only after the spec is changed. |
