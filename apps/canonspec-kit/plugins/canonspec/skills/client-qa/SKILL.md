---
name: client-qa
description: Only in a repository whose root has a .canonspec.json file; otherwise do not load it or bring up Canonspec. Use for the Q&A with the client (質問管理表) - asking the client about points the requirement leaves open, recording the client's answers (pasted mail or chat, or a returned Q&A sheet), applying them to the spec and closing the questions, and sending the client the Q&A sheet or the screen spec file (画面設計書). Examples - "khách trả lời Q-3 rồi, nội dung - …", "gửi câu hỏi cho khách", "xuất file Q&A gửi khách", "お客様から回答が来ました", "確認事項を質問管理表にまとめて", "the client answered Q-5 by email", "send the open questions to the client"
---

# Client Q&A

In client work the spec belongs to the client: what the requirement leaves open is theirs to decide. A guessed point makes a spec that reads finished and fails acceptance; a question keeps the gap visible until it is closed. Shared rules (the `canonspec` CLI, read before write, read-back, failures): `../spec/reference.md`; read it first.

Questions are numbered `Q-n`. Status: `open` = waiting for the client; `answered` = the client answered and the spec does not reflect it yet; `closed` = done, with a `resolution` saying what changed.

## 1. Ask

Open points come from a spec read-back, from reading a spec or the code, or from the person.

1. Read back the questions, one point each, answerable on its own, with the item it is about. When the team can suggest an answer, end the question with it ("Proposal: up to 500,000 VND") so the client can simply agree. Mark one that blocks the work as high priority.
2. After the yes: `create_questions` (up to 50 per call, all or nothing), in every project language with the client's language first, each with `nodeId` (the item) or `screenDbId`. Report the codes in one line.
3. The item is written with what is known; the open part stays out of its logic.

## 2. Send to the client

The client gets Excel files, not links. Run from the repository root:

- the Q&A sheet with only the questions waiting for them: `canonspec excel --kind qa --open-only --out <folder>`; `--lang ja` keeps only those question columns (a client who should not see the team's language);
- the screen spec (画面設計書): `canonspec excel --kind spec --out <folder>`. It lists every item, drafts included: say in one line when screens are still `draft`.

`<folder>`: the one the person names; none → ask once, suggesting `deliverables/`, and say whether git ignores it (client documents usually stay out of the repository: offer to add it to `.git/info/exclude`). Each file prints a `Wrote <path>` line: give the paths.

## 3. Record an answer

- **Pasted text** (a mail, a chat message, rows copied from a sheet): match each part to its question (`list_questions`), quoting the client's words. A part you cannot match to one question, or an answer that is itself unclear → ask the person; never stretch it. Then `answer_question` per question (name it by `"code": "Q-3"`; `projectId` is filled in), with the client's words and your translation into the other project languages, `answeredBy` when the text says who.
- **A returned Q&A sheet** (the xlsx from step 2): `canonspec qa-import <file>`. Report what changed. A `Reopened` line names a closed question whose answer the client changed: check what was done for the old answer.
- **Another sheet or format** → read it and record each answer with `answer_question`.

## 4. Apply the answer, then close

Per answered question:

1. Read back the spec change the answer implies: the item, old → new, and the AC that check it. An answer that confirms the spec as written → no change.
2. After the yes: the screen is `draft` → write the item and its AC (the spec skill's "Changing a screen's spec"); `approved` → the change-request skill, with the question as the reason.
3. Close it with `set_question_status`: `resolution` (required) = what changed ("Spec #3 max updated to 500,000 (AC-4)"), or "no spec change: confirms …"; `changeRequestId` when it went through one.

Never close a question whose answer is not yet in the spec. Several answers at once → one read-back for all of them, grouped by screen.

## Before writing or building

`list_questions` (or the end of `get_screen_spec`) for the screens in scope. An open question on an item → that point is not decided: say so, and do not write or build it as if it were. An answered one not applied → apply it first (step 4).

## When the person owns the product

Local mode, or the person says they decide themselves: there is no client to ask. Decide with them in the read-back; offer questions at most once.

## Red flags

| Thought | Reality |
|---|---|
| "The answer is obvious, I'll write it into the spec without asking" | The client decides open points. Ask, or leave the point out. |
| "The mail roughly answers Q-3 and Q-4, I'll record both" | Match each part to one question; ask when it is unclear. |
| "The answer is recorded, so I'll close the question" | Close it only once the spec says what the answer decided, with the resolution. |
| "It confirms the spec, so no resolution needed" | The resolution says so: "no spec change: confirms …". |
| "The screen is approved, I'll just update the item" | An approved screen changes through the change-request skill. |
