# Kit Step B: Batched Approvals, Subagent Drafting, Images in Subagents — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Change canonspec-kit's skills and session addendum so a multi-screen spec + design session asks for fewer approvals, drafts and pushes designs in subagents, and never reads images in the main conversation when a subagent exists.

**Architecture:** Text changes to skills (`apps/canonspec-kit/skills/*/SKILL.md`) and addendum parts (`apps/canonspec-kit/addendum/*.md`, whose differences from the superpowers fork are declared in `canonspec/lib/addendum.mjs` `ADDON_CHANGES`). Each task pins its new rules with `node --test` assertions in `canonspec/tests/` (no model calls).

**Tech Stack:** Markdown skills; Node `node --test` (`pnpm --filter @canonspec/canonspec-kit test`).

**Spec:** `docs/superpowers/specs/2026-11-19-kit-delegate-design-design.md`

## Global Constraints

- No model evals and no benchmark run (user's decision). `pnpm --filter @canonspec/canonspec-kit test` passes (the `install.test.mjs` "CLI --dry-run prints one block per detected harness" test is known flaky under the full run; it passes alone).
- Harness-neutral wording: "dispatch a fresh subagent" (not a Claude Code tool name), always with the inline path when no subagent is available.
- Approval rules unchanged in meaning: nothing written to Canonspec before the developer's yes to what they saw; no design pushed before their yes to that exact version (verified by sha256).
- Every subagent brief names the skills it loads first (at least `canonspec-kit:spec-driver` before any Canonspec tool) and what it must not do (ask the developer, push, write spec items, confirm anchors — whichever is the main agent's job).
- Drafting/push subagents run one after another (server: 10 HTML renders per user per 10 minutes, every preview and push counts, `maxImages: 0` included); render budget 3 per screen; on "rate limited -- retry in Ns": wait once, retry, then return status `rate_limited`.
- The anchor reviewer (spec-design §7) is still dispatched by the main agent; no self-review.
- Plan path unchanged: writing-plans keeps one design task per screen; batching applies to spec-authoring sessions.
- Each new addendum difference from the fork gets an `ADDON_CHANGES` entry (name, skill, reason citing this design, edits), and `canonspec/tests/addendum.test.mjs`'s list of names is updated.
- Keep each file's voice: short sentences, operation names from spec-driver, no Claude-Code-only names.

## Review Focus

1. **A partial yes on the batched spec read-back** ("S03: drop the total column, rest ok") must lead to writing the approved screens and reading back only S03's change — Task 3 asserts the rule text.
2. **The developer edits the HTML file after approving** — the push subagent must refuse when sha256 differs from the approved one and return `changed` — Task 4 asserts the brief line.
3. **A drafting subagent needs a spec item that does not exist** — it must not create it; it reports it and the main agent creates it (spec-grounding) and re-dispatches — Task 4 asserts the brief line.
4. **No subagent available** — every new delegation has its inline fallback (batching still applies) — Tasks 2, 4 and 5 assert a fallback line in each place.
5. **A UI build for a screen whose design is Figma or an uploaded image (no HTML file)** — the image is described by a subagent, not read in the main conversation — Task 1 asserts the executing-plans line.

---

### Task 1: Addendum — image rule, design drafting may be delegated, UI built from approved HTML

**Files:**
- Modify: `apps/canonspec-kit/addendum/routing.md`, `addendum/subagent-driven-development.md`, `addendum/executing-plans.md`
- Modify: `apps/canonspec-kit/canonspec/lib/addendum.mjs` (`ADDON_CHANGES`: three new entries)
- Test: `apps/canonspec-kit/canonspec/tests/addendum.test.mjs`, `canonspec/tests/skills.test.mjs` (the `sdd` / `exec` assertions near line 335)

**Interfaces:**
- Produces: `ADDON_CHANGES` names `images-in-subagent` (skill `using-superpowers`), `design-drafting-delegated` (skill `subagent-driven-development`), `ui-from-approved-html` (skill `executing-plans`), appended after `sync-at-branch-finish`.

Text to add/replace (keep these exact phrases so tests can pin them; surrounding wording is the implementer's):
- routing.md, new bullet: `- Looking at an image (a design preview with images, a design image, a screenshot of the running app or of any page): dispatch a fresh subagent that looks and reports in words what it saw against what you asked it to check. Do not read images in the main conversation. No subagent available → look yourself, once, at the smallest set you need.`
- subagent-driven-development.md: replace "Design tasks run in the main session with canonspec-kit:spec-design, never in a subagent: they need your human partner's approval." with a line keeping `Design tasks run in the main session` and adding `canonspec-kit:spec-design may hand drafting and pushing a screen to subagents of its own; the approval and the anchor review stay in the main session.`
- executing-plans.md: replace the "Before coding a screen's UI, read its design (`readScreenSpec` gives the design image; use the approved HTML too if you have it)" sentence with one that keeps `Before coding a screen's UI, read its design` and says: build from the approved HTML file in the repository (`design/screens/<screen code>.html` or `designDir`); a screen whose design has no HTML (Figma or an uploaded image) → a subagent looks at the design image and describes layout, fields, labels, order and states, and you build from that.

- [ ] **Step 1: Failing tests** — in `addendum.test.mjs`: the names list gains the three names; `routing block asks for images to be looked at in a subagent` (loadAddendum routing text includes `dispatch a fresh subagent that looks and reports in words` and `No subagent available → look yourself, once`); `subagent-driven-development lets spec-design delegate drafting` (includes `may hand drafting and pushing a screen to subagents of its own`); `executing-plans builds UI from the approved HTML` (includes `approved HTML file` and `a subagent looks at the design image`). In `skills.test.mjs` keep `/Design tasks run in the main session/` and `/Before coding a screen's UI, read its design/` and add the two new phrases.
- [ ] **Step 2:** `pnpm --filter @canonspec/canonspec-kit test` → the new tests FAIL.
- [ ] **Step 3:** Edit the three addendum files and add the three `ADDON_CHANGES` entries (reason: `Kit step B, 2026-11-19 (design 2026-11-19-kit-delegate-design): …`). Check the part budget still holds (the build throws if the routing part is over).
- [ ] **Step 4:** Re-run → PASS (apart from the known flaky install test).
- [ ] **Step 5:** Commit `feat(kit): addendum — images in subagents, design drafting may be delegated, UI from approved HTML`.

### Task 2: spec-driver — image rule and subagent briefs

**Files:**
- Modify: `apps/canonspec-kit/skills/spec-driver/SKILL.md`
- Test: `apps/canonspec-kit/canonspec/tests/skills.test.mjs`

Add a section `## Subagents` (after "Write rules") with two short paragraphs:
1. Images: the same rule as Task 1's routing bullet, plus "spec-design, qa-run and spec-audit say which checks this covers".
2. Briefs: `A subagent you dispatch does not receive this kit's session context.` Its brief names the skills it loads first (`canonspec-kit:spec-driver` before any Canonspec tool, and the skill whose steps it follows), what it must not do when that is your job (ask the developer, push a design, write spec items, confirm anchors), and the exact return format. Subagents that use the server's HTML renders run one after another, with the render budget and rate-limit handling spec-design gives.

Update the `previewDesign` row so it points at the section instead of restating the image rule (keep `maxImages: 0`).

- [ ] **Step 1: Failing test** `spec-driver tells how to brief subagents and where images are looked at`: asserts `## Subagents`, `does not receive this kit's session context`, `canonspec-kit:spec-driver before any Canonspec tool`, `No subagent available`, and that the `previewDesign` row still contains `maxImages: 0`.
- [ ] **Step 2:** Run the kit tests → FAIL.
- [ ] **Step 3:** Edit spec-driver.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(kit): spec-driver — subagent briefs and images in subagents`.

### Task 3: spec-authoring — batched read-back, writes and one check

**Files:**
- Modify: `apps/canonspec-kit/skills/spec-authoring/SKILL.md` (§5, red flags)
- Test: `apps/canonspec-kit/canonspec/tests/skills.test.mjs`

§5 becomes "All screens, batched" per the spec's §1: items of every screen in one read-back grouped by screen (sections, items with type and rule in a few words, business rules, own decisions with reasons); a reply may answer per screen; changed screens → read back only their changes (the existing "A yes with changes" rule, per screen); after the yes, one `writeSpecItem` call per screen and its `writeAC`, no user turn between screens; design via spec-design (its several-screens procedure); one check for all screens (one report; open the first screen's `screenUrl`, list the other links); the developer asks for one screen at a time → do that. Remove "go one screen at a time unless the developer asks for a batch". Add a red flag: "Six screens, I'll read them back one by one" → "One read-back for all of them; the developer answers per screen."

- [ ] **Step 1: Failing test** `spec-authoring reads back every screen at once and writes without a turn per screen`: asserts the file no longer matches `/go one screen at a time unless the developer asks for a batch/`, and matches `/one read-back/i`, `/grouped by screen/`, `/read back only (?:those|their) (?:screens'? )?changes/`, `/no user turn between screens/`, `/one screen at a time/` (the developer-asks fallback).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Edit spec-authoring.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(kit): spec-authoring — one read-back and one check for all screens`.

### Task 4: spec-design — first screen alone, drafting and push subagents, one approval

**Files:**
- Modify: `apps/canonspec-kit/skills/spec-design/SKILL.md` (§3 "Several screens at once" paragraph → a subsection `### Several screens`; §4 preview text points at spec-driver's Subagents section; §5 push says a push subagent may run it; red flags)
- Modify: `apps/canonspec-kit/skills/spec-design/references/html-design-rules.md` (the `preview_design_html` bullet points at spec-driver's Subagents section)
- Test: `apps/canonspec-kit/canonspec/tests/skills.test.mjs`

`### Several screens` follows the spec's §2 steps 1–5 exactly: first screen in the main session; each remaining screen a drafting subagent dispatched one after another, brief = screen code/id, file path, design doc path, `designDbId` for an existing HTML design, "load canonspec-kit:spec-driver and canonspec-kit:spec-design before any Canonspec tool; follow §2–§4 for this one screen; do not push, do not write spec items, do not ask the developer", render budget 3 with the rate-limit rule, return format (status `ok`/`rate_limited`/`blocked`, file path, sha256, section labels, preview result, image-check result, decisions/unsure, missing spec items); one approval for all remaining screens (re-dispatch or inline edit for changed screens, show only those again); after the yes, a push subagent per screen, one after another, brief = "verify sha256 equals `<approved>` (different → push nothing, return `changed`); run §5–§6; do not dispatch a reviewer, do not confirm anchors", return format per the spec; the main agent runs §7 per screen; no subagent → main agent drafts each screen itself, still one approval, and pushes itself.

- [ ] **Step 1: Failing test** `spec-design drafts the remaining screens in subagents and asks once`: asserts `### Several screens`, `one after another`, `do not push`, `do not write spec items`, `sha256`, `return \`changed\``, `rate_limited`, `do not dispatch a reviewer`, `one approval`, and a no-subagent line; and that the file no longer says `The developer may approve them one by one or together; push each only after its own yes`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Edit spec-design and html-design-rules.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(kit): spec-design — subagent drafting and push, one approval for the remaining screens`.

### Task 5: Image checks in qa-run, spec-audit, spec-grounding, spec-adopt

**Files:**
- Modify: `apps/canonspec-kit/skills/qa-run/SKILL.md` (~lines 91, 107–110: the visual checks), `skills/spec-audit/SKILL.md` (~line 43: design comparison), `skills/spec-grounding/SKILL.md` (~line 25: "items and design image"), `skills/spec-adopt/SKILL.md` (rebuild-mode screenshot)
- Test: `apps/canonspec-kit/canonspec/tests/skills.test.mjs`

Per the spec's §3 list: qa-run keeps taking and saving screenshots as evidence; the Design-match row, the state comparison and any visual "Then" are judged by a subagent given the screenshot paths, the design label and screen id, and the question; it returns `Pass`/`Fail` with the reason; Note and recording stay with qa-run's agent; DOM/text checks unchanged; no subagent → look yourself, once. spec-audit: the design comparison goes to a subagent with the design id, the screenshot or code path, and the list of what to check; it returns differences in words. spec-grounding: `readScreenSpec` for items; the design is read from the approved HTML file, or described by a subagent when there is no HTML. spec-adopt: a developer-provided screenshot is described by a subagent.

- [ ] **Step 1: Failing test** `image checks go to a subagent in qa-run, spec-audit, spec-grounding and spec-adopt`: each file matches `/subagent/` near its image wording (assert a phrase per file: qa-run `judged by a subagent`, spec-audit `a subagent compares`, spec-grounding `approved HTML file`, spec-adopt `a subagent describes it`) and qa-run still matches `/evidence/`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Edit the four skills.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(kit): image checks in subagents for qa-run, spec-audit, spec-grounding, spec-adopt`.

### Task 6: Eval scenarios that the new rules would now fail

**Files:**
- Modify: any `apps/canonspec-kit/canonspec/evals/scenarios/*.json`, `canonspec/evals/benchmark/scenarios/*.json`, `canonspec/evals/lifecycle/projects/*.json` check that contradicts the new rules (one read-back per screen, design pushed by the main agent, image read in the main conversation, "design tasks never in a subagent")
- Test: `apps/canonspec-kit/canonspec/tests/eval-checks.test.mjs` (only if a changed check has a unit test)

- [ ] **Step 1:** Search the scenario and project files for checks tied to the old rules (`grep -n` for `read-back`, `one screen`, `create_design_from_html`, `replace_design_html`, `notInTurns`, `get_design_image`) and list each with why it does or does not conflict, in the commit message body. No model run.
- [ ] **Step 2:** Update only the conflicting checks (or note none). Run `pnpm --filter @canonspec/canonspec-kit test` → PASS.
- [ ] **Step 3:** Commit `test(evals): align scenario checks with batched approvals and subagent drafting` (or skip the commit when nothing conflicts, and say so in the report).
