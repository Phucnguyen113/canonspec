---
name: change-request
description: Only in a repository whose root has a .canonspec.json file; otherwise do not load it or bring up Canonspec. Use when an approved spec must change - the client changed a requirement, a client answer changes an approved screen, or the person asks to reopen, change, re-approve or review a change request (CR) on approved screens, flows or shared rules. Examples - "the client changed the approval rule on EXP_002", "khách đổi yêu cầu màn đã duyệt", "mở lại màn ORD-01 để sửa", "承認済みの画面の仕様を変更したい", "CR-3の状況は", "reopen the order history screen"
---

# Change request

Approved screens, flows and shared rules are locked: they change only through a change request (CR), a reasoned group of targets reopened, changed and reviewed together. Reopening one screen opens a one-member CR by itself. Shared rules (the `canonspec` CLI, read before write, read-back, images, opening pages): `../spec/reference.md`; read it first.

Callers: a person (BrSE, PM, QA) asking for the change directly, the client-qa skill (an answer that changes an approved screen; the question is the reason), or canonspec-dev's spec-drift-guard, which passes `[spec-drift]` notes (below). "The person" is whoever asked.

## 1. Impact

Read what the change touches: each screen (`get_screen_spec`), the shared rules its items link to, the flows it belongs to, and the AC that test the old behaviour. For the designs, a subagent (brief: the designs and the changed behaviour; it loads the canonspec:spec skill and reads `reference.md`, writes nothing, does not ask) returns which still show the old behaviour. `list_change_requests` for open CRs: a target held by another open CR cannot join this one (name that CR). `Reason`: from what the person said; ask in one line if they gave none.

## 2. What may be done

`list_projects` (once per session, again if the person says a role or setting changed). Check in order and stop at the first that matches:

1. Every item to change is linked to a shared spec, and no shared rule is part of the change → comment only.
2. `myRoles` lacks `maintainer` or `editor` → comment only, and one line: only someone with the `maintainer` role can reopen it, in the Canonspec app. Say nothing about the project switch or the settings link, in any message: this key could not use them.
3. Both roles, but the project's `allowAgentReopen` is false → comment only, and one line with `settingsUrl`: "This project does not let agents reopen approved screens. A maintainer can turn that on at <settingsUrl>, or reopen the screen in the Canonspec app." Never turn it on yourself: no tool can, on purpose. No `settingsUrl` → the line of check 2.
4. Otherwise → step 3.

**Comment only** = with `[spec-drift]` notes, `add_node_comment` on each item to change, in the caller's format, nothing else; without them (a direct change), nothing is written: tell the person what was not changed and why.

A change of AC only (no item or rule) needs no reopen: AC can be written at any status. Read back the AC lines, write after the yes.

## 3. The confirmation block, then wait

Write it in the person's language; the spec text keeps the project's languages.

- **One approved screen, its items only** (the usual case):
  ```
  To do this, the approved screen <SCREEN_CODE> (<screen name>) has to be reopened and its spec changed:
    Change [<item>]: <what the spec says> → <new text>
    Add [<new item>]: <text>
    AC [<AC code>]: <change>
  Reason: <reason>
  After the change: <the screen stays a draft until it is submitted for review in the app and approved | I'll ask whether to re-approve>
  → Reopen and change the spec? (yes / no)
  ```
  "I'll ask whether to re-approve" only when `localMode` is true.
- **Several approved screens, a shared rule, or a flow** → one CR block: its title, the reason, every member (screens, flows, shared rules; a shared rule pulls in the approved screens that use it: list them), the changes per member, and "→ Create this change request and reopen these? (yes / no)".

Stop and wait. Do not reopen, write or edit code before the answer. You cannot ask (you are a subagent) → hand the block back unanswered. No → comment only (as step 2), report, return to the caller.

## 4. After the yes

- **One screen** → `reopen_screen` with `note` = the reason; it opens a one-member CR (`changeRequestCode`).
- **A CR** → `create_change_request` (title, reason, members); tell the person about members `pulledIn`. Then `approve_change_request_scope` (it reopens every member) — it needs the same roles and switch as step 2; without them, stop here: open the CR's `reviewUrl` for a maintainer to approve the scope, and say so.
- Then write exactly what the block listed, nothing else: items with `write_screen_spec` (`reason` = the reason), AC, flows. Anything else you notice is a new change with its own block. Refused → tell the person what the server said.
- With `[spec-drift]` notes: `add_node_comment` on each changed or added item (keep each `commentId`), and on each shared-spec item to change (keep none: a reviewer resolves those). Without them: no note; the reopen and the screen version record the change.

## 5. Finish

- **Team** (`localMode` false) → the targets stay draft. A CR: ask whether to submit it for review now; after a yes, `submit_change_request` (refused while anything is incomplete: report what). Open the CR's `reviewUrl` (or the screen's `screenUrl`) for the reviewer.
- **Local** (`localMode` true) → work out what is still open (`list_screens`: items not complete; designs still showing the old behaviour), then ask:
  ```
  You are using Canonspec locally. The change "<summary>" is now in the spec of <SCREEN_CODE>;
  the screen is a draft. To lock it again, I would re-approve the screen and resolve the [spec-drift] comment(s) I wrote.
  Still open: <N items not complete; design <D> still shows the old behavior | nothing>
  → Re-approve the screen and resolve the comment now? (yes / no)
  ```
  Without `[spec-drift]` notes, leave out the parts about resolving comments. Yes → `approve_screen` (a CR: `approve_change_request`), with `acknowledgeIncomplete: true` only when "Still open" listed something; after it succeeds, `resolve_node_comment` for each kept `commentId`. Refused as incomplete → say what is missing; it stays draft. No → it stays draft; they can approve it in the app.

Report: what was reopened (and the CR code), which items, rules and AC changed, the status now, what is still open, designs still showing the old behaviour (a design change is the spec skill's `design.md`), shared-spec items that only got a comment. Then return to the caller: spec-drift-guard makes its code change after this, whatever the answers.

## Reading a CR

"What is in CR-3?" → `get_change_request` (`projectId` + `code`): members and their status, what changed, `acToReview` (AC aimed at a changed or removed item: re-check them with the test-cases skill), and `reviewUrl`. Never approve, reject or cancel a CR unless the person asked for exactly that in this conversation.

## Red flags

| Thought | Reality |
|---|---|
| "They asked for the change, so I can reopen now" | The block is its own question. Show it and wait. |
| "I'll offer the reopen; the server will refuse if the key can't" | No `maintainer` + `editor` → no block. Comment only, with the role line. |
| "The key lacks a role and the switch is off, I'll give the link too" | Roles first. Without them, never the settings link. |
| "They want it, I'll turn the switch on" | No tool can. A maintainer turns it on at `settingsUrl`. |
| "The screen is open now, I'll fix this other item too" | Only what the block listed. |
| "They agreed to reopen, so I'll re-approve too" | Re-approval is a separate question, local only, after the write. |
| "It's a direct change, I'll add a `[spec-drift]` note" | No code changed, so the note has nothing to say. |
| "Three screens change; I'll reopen them one by one" | One CR, one block, reviewed together. |
