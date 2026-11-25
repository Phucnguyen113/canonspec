---
name: spec-drift-guard
description: Only in a repository whose root has a .canonspec.json file; without that file, do not load this skill or bring up Canonspec yourself. Use when about to change the behavior of a screen - a plan task, a bug fix, or a plain chat request - before editing code
---

# Spec Drift Guard

## Overview

Before code changes how a screen behaves, check the result against the screen's spec. If they disagree, stop and let the developer choose. The developer decides whether the change goes ahead, and BrSE/PM decide the spec through the review gate. The agent never decides that the spec is wrong.

Operation names come from **canonspec:spec**'s `operations.md`; write rules and screen resolution ("Resolve the screens") from its `reference.md`. This skill does not repeat them.

## When to use

Use it for every request that changes the behavior of a screen: plan tasks (executing-plans, subagent-driven-development), bug fixes (systematic-debugging), and plain chat requests ("make this button disabled"), including backend, API or validation changes whose effect shows on a screen. spec-audit also sends each finding here.

Skip it for changes that leave screen behavior the same, such as a refactor, renames, tests only, or build config.

## 1. Opt-in and connection check

Run the connection check of canonspec:spec's `reference.md` first. No `.canonspec.json` → do nothing and work as plain superpowers. Not connected → no gate: make the change, and tell the developer it was not checked against the spec.

If the `canonspec:spec` skill is not available (the `canonspec` plugin is not installed), say that canonspec-dev needs the `canonspec` plugin, give the install command (`npx github:Phucnguyen113/canonspec-kit`, the installer, which handles every harness), and stop.

## 2. Resolve the screen

Follow "Resolve the screens" in canonspec:spec's `reference.md`: use the name or code if given, otherwise infer from the code, route, component or UI text, then search by text, and ask the developer only if inference fails. Never invent a screen.

- Still unresolved and the developer does not know → go ahead without the gate, and say the change was not checked against the spec.
- Screen has no spec (no items) and the repository has code for it → follow canonspec-dev:spec-grounding step 4 for the part the request touches: draft its items from the current code, read them back in one message together with the change, and wait for the yes before editing code. After the yes, write them with the change in. Do not interview for what the code answers. Then continue with step 3 against that spec; the change agreed in that read-back matches it.
- Screen has no spec and no code for it (a stub, or not built yet) → nothing to drift from; go ahead.

## 3. Compare the expected result with the spec

`readScreenSpec` live and `screenState`. Work out the **expected result after the change**: what a user sees and what the screen does once the change is in. Compare that with the spec, not the code diff.

Compare against **all** of the screen's spec content: every item and acceptance criterion, on `draft` screens too, including items whose anchor is `suggested` or `stale`. A draft or unconfirmed item is still the spec.

- Contradicts any item or acceptance criterion → drift. Go to step 4. Check this first.
- Matches the spec → go ahead.
- The spec says nothing about it → no drift, but the spec must learn it. Only when no part of the change contradicts an item or acceptance criterion: a new rule that changes what an existing item or AC says happens is a contradiction. If any part contradicts, go to step 4 for the whole request (the new parts are written if the developer picks (1)). Otherwise make the change and go to section 3a.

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

On an `approved` screen you may add one line under the block on what option (1) would mean there. That line follows the checks of canonspec:change-request in their order: a key without `maintainer` + `editor` hears only that a maintainer can reopen the screen in the app, with nothing about the switch or the settings link.

Then wait. Do not pick an option, assume a default, or carry on with other edits to the same behavior while waiting. If you cannot ask the developer (for example, you are a subagent), stop and hand the block, unanswered, to whoever dispatched you.

## 5. Apply the developer's choice

**(1) Do the request and update the spec**

Every `noteDrift` comment has two lines:

```
[spec-drift] Changed per dev request: <reason>. Needs review.
Spec: <what the spec says>. Code now: <new behavior>.
```

`<reason>` comes from what the developer said (ask in one line if they gave none). The marker `[spec-drift]` and the labels `Changed per dev request:`, `Needs review.`, `Spec:` and `Code now:` stay verbatim, in English, whatever the project language; only the content you fill in (`<reason>`, `<what the spec says>`, `<new behavior>`) follows the language rule of canonspec:spec's `reference.md`. On a locked screen the comment is the only record of the change, so the second line is never optional.

- Screen in `approved` → do not write yet. Follow **canonspec:change-request**, with `[spec-drift]` notes: pass the drifting items as its block lines (`Change` / `Add`) and `<reason>` as its `Reason`. It reads the roles and the project's `allowAgentReopen` switch, shows the reopen block when it may, writes the spec and the notes, and returns. Then make the code change, whatever the answers there.
- Screen in `review`, item linked to a shared spec, or key with only the `viewer` role → `noteDrift` only; do not edit the spec.
- Otherwise (screen in `draft`, item not shared, key can write) → `writeSpecItem` to change the item (or add one for new behavior) **and** `noteDrift` on that item. Both, every time: the comment is what puts the change in front of a reviewer.
- On a locked screen, new behavior may have no item to attach to → comment on the screen's closest related item, add to the second line that the new behavior has no item of its own, and tell the developer which item you used.

Then make the code change (on an `approved` screen, after canonspec:change-request returns). Afterwards, tell the developer what you wrote to Canonspec and where.

The change can make other parts of the screen's spec stale: acceptance criteria that test the old value or behavior, and designs that show it. Read the criteria with `readScreenSpec`; for the designs, dispatch a fresh subagent ("Subagents" in canonspec:spec's `reference.md`): its brief names the designs and the changed behavior, it loads the canonspec:spec skill and reads its `reference.md` first, writes nothing and does not ask the developer, and it returns which designs still show the old behavior, in words. No subagent → look yourself, once. On a `draft` screen, update the criteria with `writeAC`; on a locked screen, or for a design, put them in the `noteDrift` comment. Then list them for the developer: which AC and designs were updated, and which still show the old behavior. When canonspec:change-request reopens the screen, its step 1 does this and its report lists them.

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
| "They chose (1), so I can reopen the screen now" | Only with `maintainer` and `editor` in `myRoles` and `allowAgentReopen: true` on the project; then the reopen block of canonspec:change-request is its own question. Show it and wait for yes. |
| "The screen is open now, I'll fix this other item too" | Change only what the reopen block listed. Anything else is a new drift: back to section 4 (Drift: stop and ask): show a new drift block. |
