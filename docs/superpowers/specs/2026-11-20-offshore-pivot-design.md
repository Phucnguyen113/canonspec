# Offshore pivot: Canonspec for BrSE / QA / PM teams

Date: 2026-11-20. Branch `phucrr/feat.offshore-pivot`.

## Why

The workflow benchmarks (S1–S3, M1, M2) showed that a coding agent builds equally well with or
without Canonspec, at 2–25x the cost. Code is the source of truth for "what the app does", and an
agent reads code fast. The spec's value is elsewhere: it is **the intent a client approved,
independent of the code** — the oracle for "bug or intended", the thing the client signs, and the
record of what changed and why.

The people who live on that record are offshore teams: BrSE, QA and PM working for a client
(typically Japanese) through documents. Their week is: write 画面設計書, send it to the client,
answer and ask Q&A, absorb change requests, write テスト仕様書, test against the spec.

So the primary user changes from "vibe coder" to "offshore team", and the agent's job changes from
"read the spec while coding" to "do the paperwork the people would otherwise do by hand".

## What a BrSE found missing (trial on a sample project, 2026-11-20)

Sample: 経費精算システム for a Japanese client, spec in ja (primary) + vi, two screens, written
with the agent over MCP, HTML design, anchors, 10 acceptance criteria.

1. **The client receives Excel, not a ZIP of HTML.** Every deliverable in this business is a
   workbook: 画面設計書, テスト仕様書, 変更履歴. Without an Excel export the BrSE keeps the Excel
   by hand next to Canonspec, and the tool becomes double work. This is the adoption blocker.
2. **QA's test spec lives in Excel too**, with result / date / tester / bug columns. The AC in
   Canonspec are exactly the rows, but there is no way to hand them to the QA team as a sheet.
3. **Q&A with the client (質問表)** has no home: questions, answers, and which spec items an
   answer changed.
4. Minor: project languages cannot be set over MCP (the agent has to send the user to the web).

## Scope of this branch

Part 1 — **Excel deliverables** (this document):

- **画面設計書 workbook** (`spec`): `Screen_List` (index with links), one sheet per screen (header
  block, the annotated design images with the same badge numbers, the item table, then the
  business rules), `History of changes` (screen versions, newest first, with CR code and reason).
  The item table uses the same columns as the Excel importer (`ID | Name | Type | Validation
  (Required, Min, Max, Default, Format/Placeholder) | Logic (VN) | Logic (JP)`), so a sheet the
  team exported imports back. Same inclusion rules and customer scrubbing as the HTML export
  (anchored items only, shared-spec codes never shown).
- **テスト仕様書 workbook** (`test`): `Summary` with live formulas (cases, OK, NG, not run,
  progress), one sheet per screen: the screen's shared test data, then one row per acceptance
  criterion with targets, Given/When/Then, how it is verified, and empty result / date / tester /
  bug / note columns, the result column restricted to OK / NG / 保留 / 対象外. Internal document,
  so suggested AC are included and marked.
- Document labels follow the project's primary language (ja / vi / en).
- Download from the project export page; an MCP tool so the agent can produce the files from the
  session and save them into the repo (the user stays in the harness).

Part 2 — **Q&A (質問表)**: separate design once Part 1 has been used.

## Not in scope

Importing test results back; styling templates per client; Common spec sheet (shared-spec codes
are internal and never reach a customer file).

## Outcome (2026-11-21)

Built on this branch: Excel deliverables (spec, test, Q&A), Q&A with the client (model, web page,
MCP, Excel round trip, open questions in `get_screen_spec`), QA results imported back from the test
specification, criteria flagged when their items' spec changed after them, completeness that owes
no anchor on a screen with no design, and screen-list chips for open questions, unapplied answers
and failing tests. Kit skills route the agent to all of it. The user-perspective review is
`docs/offshore-pivot-review.md`.
