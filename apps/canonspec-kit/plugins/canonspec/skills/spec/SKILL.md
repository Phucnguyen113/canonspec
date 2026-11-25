---
name: spec
description: Only in a repository whose root has a .canonspec.json file; otherwise do not load it or bring up Canonspec. Use when the person wants to write, extend or change the spec of screens (overview, flows, screen items, business rules, acceptance criteria, HTML designs), or to bring an existing app or spec file (xlsx, md, csv, pdf) into Canonspec. Examples - "viết spec cho màn đăng nhập", "thêm trường số điện thoại vào màn EXP_002", "vẽ design cho màn này", "import design từ file html này", "この画面の仕様を書いて", "既存の画面設計書を取り込んで", "draft the spec for the expense list", "propose an MVP yourself", "adopt this app's screens". Not for the client's answers (client-qa), a change to an approved requirement (change-request) or test cases (test-cases)
---

# Spec

Write the spec one step at a time, with the person: a BrSE, a PM, or a developer writing it themselves. Rules every skill shares (the `canonspec` CLI, resolving a screen, read before write, read-back, failures, images, secrets): `reference.md` in this directory; read it first. This file holds the order of the work.

- Bringing an app that is already built, or an existing spec document, into Canonspec → `adopt.md` in this directory instead of the steps below. A new feature in an existing app stays here.
- Drawing or changing a screen's design → `design.md` in this directory.
- A screen that is `approved` must change → the change-request skill. A point the client must decide → the client-qa skill.

## The steps

### 1. Read what exists

`list_projects`, `get_project_overview`, `list_screens` and `list_flows` for every project in `.canonspec.json`; `get_screen_spec` for each screen in scope. Extend what exists; never rebuild it. Nothing yet → step 2. The screens exist and the work is on them → step 5.

### 2. Scope, as one read-back

Propose (or play back what they said): what the product is for, the actors, what is out of scope, the flows, and the screen list (code and name). Mark what you decided yourself, with a short reason. One message, then wait; write nothing before the yes.

### 3. Write the skeleton

After the yes: the overview and actors (`update_project_overview`, `upsert_actor`), the screens (`create_screen`, after `list_screens` to avoid duplicates), the flows (`create_flow`, `set_flow_steps`). Report what was written in a few lines.

### 4. UI decision, right after the screen list

Ask it alone, in its own message: should the UI follow a design drawn on Canonspec (each screen as HTML, `design.md`, approved before UI code), or no design for now? Recommend the design path and say why. It is a decision about every later step, never one item of a list of next steps. Record the answer where the team keeps decisions that belong to no screen (the design doc: `docs/canonspec/YYYY-MM-DD-<topic>-design.md` unless the repository has its own place); write it and say where. Skip it when every screen has a design, or `canonspec tools` lists no `create_design_from_html` (say so).

### 5. Screens, batched

Take every screen in scope together, in the order the flows run: one read-back, one round of writes, one check. The person asks for one screen at a time → do that.

1. **Items.** Draft each screen's sections, items and business rules (`specScope: "screen"` for a rule with no place on the design), with states, messages and limits. Read them back in one message, grouped by screen, compact: sections, items (name, type, the rule or limit in a few words), business rules; then what you decided yourself; then the **open points**, each with its item, and offer to send them to the client (client-qa). The person may answer per screen ("S03: drop the total column, rest ok"): write the accepted screens now, read back only the changed ones. Write with `write_screen_spec`, one call per screen, `reason` = what the person asked for; leave an open point out of the item's logic rather than guessing it.
2. **Acceptance criteria.** Right after a screen's items: `create_acceptance_criteria` for each business rule (the main path, the edges, the failures), Given / When / Then with concrete data, `targetIds` = the items and rules checked. They land suggested. Full test coverage of the items (what QA runs) is the test-cases skill.
3. **Design** (design path): `design.md`, its "Several screens" order.
4. **Check.** `get_screen_spec` per screen (or one read-only subagent that returns a short report per screen). One report: per screen its items, design, AC, open questions. Open the first screen's `screenUrl` (`reference.md`, "Opening a Canonspec page") so the person can review it there, and list the others' links.

### 6. Hand over

All screens in scope done, or the person says it is enough → recommend the next phase (send the spec to the client: `canonspec excel --kind spec --out <folder>`; test cases: the test-cases skill; or building it). Never submit for review: that is a person's call.

## Changing a screen's spec

- `draft` → read back the change: the item or rule, old → new, and the AC that check it. After the yes, write both, `reason` = the person's reason (ask in one line if none). AC marked "Spec changed after these criteria were written" are re-read and updated in the same task.
- `review` → write nothing; say it is in review, and offer a comment on the item (`add_node_comment`) for the reviewer.
- `approved` → the change-request skill.
- The item is linked to a shared spec → never edited from one screen; say so.

## Confirming acceptance criteria

AC land suggested. The person confirms them in the app, or in the conversation: when they answer yes to specific AC you showed ("AC-3 and AC-4 are right"), `confirm_acceptance_criteria` with exactly those codes. A general "ok" to a read-back is a yes to write them, not a confirmation; never confirm AC on your own judgment.

## Shared rules

A rule several screens repeat (a password policy, a date format, standard messages): `list_shared_specs` first and reuse a matching one as it is; a new one → read it back (name, content, the screens that use it), then `create_shared_spec` and `link_shared_spec` on the items. `link_shared_spec` makes the screen's fingerprint stale: read the screen again before the next write. Never `update_shared_spec`: it changes every screen using the rule.

## Red flags

| Thought | Reality |
|---|---|
| "They said propose it yourself, so I'll write it all now" | You make the calls; each read-back still comes before its write. |
| "The requirement doesn't say the limit; 255 is usual" | An open point. It goes to the client (client-qa), not into the item. |
| "Six screens, I'll read them back one by one" | One read-back for all of them; the person answers per screen. |
| "I'll list design as option 2 of the next steps" | The UI decision is its own question, asked right after the screen list. |
| "This screen is simple, no AC needed" | Every business rule gets acceptance criteria. |
| "They said ok, so the AC are confirmed" | A yes to write is not a confirmation. Confirm only the codes they named. |
| "The screen is approved but the change is tiny" | Approved screens change only through the change-request skill. |
| "The spec is done, I'll submit it" | Submitting is a person's call. |
