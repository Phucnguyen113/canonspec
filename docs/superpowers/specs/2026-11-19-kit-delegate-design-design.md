# Design: kit step B — batch the approvals, draft designs in subagents, look at images in subagents

Date: 2026-11-19. Branch `phucrr/feat.kit-delegate-design` (from local master 6998338, which has step A).
Step A (MCP batch write, merged 6998338) brought S2 sonnet kit from $22.92–25.70 to $11.34. This is step B: kit-side only.

## Why

The S2 sonnet kit run after step A (`~/php/kit-trials/workflow/mcp-batch/S2-mvp_sonnet_kit_1`) shows where the main agent's cost still goes:

1. **Images read in the main conversation.** In the build turn (turn 19) the agent, on its own initiative, screenshotted the running app with headless Chrome and read 6 PNGs itself: about 300k tokens in one turn. Every later call in the turn re-read them. Nothing in the kit asked for this, and nothing told it to look at images elsewhere.
2. **The design phase grows the main context from 92k to 340k** (turns 11–18). The main agent writes each screen's HTML, reads it back (9–14k per read), reads reviewer reports (5–9k), and once called `get_design_html` (44k).
3. **One approval per screen.** Turns 4–9: one spec read-back per screen; turns 10–16: one design approval per screen. About 13 of 20 user turns are "ok, next screen". Each is several main-agent calls over a large context. The cause is explicit text: spec-authoring §5 "go one screen at a time unless the developer asks for a batch"; spec-design §3 "The developer may approve them one by one or together".

Spec writes themselves are now cheap (about 3k context per screen with `write_screen_spec`), so delegating spec *writing* to a subagent buys little.

## Decisions the user made

- **Batch the approvals by default** (option A): the spec of all screens in one read-back; the first screen's design alone (it settles the visual system), then every remaining screen's design in one approval. The developer can still ask to go one by one.
- **Approach 1**: change the kit's skills and addendum: design drafts in subagents, every image look in a subagent, batched approvals. Inline fallback when the harness has no subagent. Not a plugin-shipped agent or `SubagentStart` hook (Claude Code only); that is a later option if subagents turn out to miss rules.
- **No verification runs** (no benchmark, no model evals): the user will verify. The kit's own unit tests (`pnpm --filter @canonspec/canonspec-kit test`, no model calls) must still pass.
- **The image rule covers every image check (option A)**: design previews, qa-run's visual comparisons, spec-audit's design comparison, screenshots of the running app. Building UI uses the approved HTML file as its reference, with an image look in a subagent only when there is no HTML (a Figma or uploaded-image design).

## Goals

- Fewer user turns and main-agent calls on a multi-screen spec + design session, with the same approval rules: nothing is written to Canonspec before the developer's yes to what they saw; no design is pushed before their yes to that exact version.
- Image looks (design previews with images, annotated designs, screenshots of the running app or of any page) never enter the main conversation when a subagent is available.
- Works on every harness the kit supports: the wording is harness-neutral ("dispatch a fresh subagent"), with the inline path when there is none.

## Non-goals

- MCP/server changes (e.g. compact `get_screen_spec`).
- A plugin-shipped agent, a `SubagentStart` hook, or harness-specific tooling.
- Changing qa-checklist's own one-screen-at-a-time rule (it has the same pattern; out of scope here).
- Model evals or a benchmark run.
- Batching design approvals in the plan path (writing-plans keeps one design task per screen; executing-plans keeps its per-task approval stop). Batching applies to spec-authoring sessions (and brainstorming when it hands a multi-screen design to spec-design). *(Controller's call.)*

## Anti-goals

- A batched read-back the developer cannot answer piecemeal ("S03: drop the total column, rest ok" must work without re-reading everything).
- A subagent writing to Canonspec or pushing a design before the developer's yes, or pushing a version other than the one approved.
- A subagent working without the kit's rules (it does not receive the session-start addendum): every brief tells it which skills to load.
- Breaking the existing anchor-review rule: the reviewer is a fresh subagent dispatched by the main agent; the main agent still does not review its own anchors.

## Approaches considered

1. **Skills + addendum: batch approvals, design drafts and image looks in subagents, inline fallback.** Chosen. Targets all three costs; harness-neutral; follows the pattern spec-design already uses for the anchor reviewer.
2. Batch approvals and move image looks to subagents, but the main agent still writes every HTML. Less change, but the design phase still grows the main context by an estimated 150–250k.
3. Approach 1 plus a plugin agent (`canonspec-kit:screen-designer`, `skills` preloaded) and a `SubagentStart` hook. Most reliable context for the subagent, but Claude Code only.

## The design

### 1. spec-authoring §5 "Each screen" → batched

- **Items, all screens in one read-back.** Draft the items of every screen in scope, then read them back in one message, grouped by screen, compact: per screen its sections, items (name, type, the rule or limit in a few words) and business rules, then what you decided yourself with the reason. The developer answers per screen in one reply. Changes to some screens → read back only those screens' changes (the existing "A yes with changes" rule, per screen). After the yes, write each screen with one `writeSpecItem` call (`write_screen_spec`) and its AC (`writeAC`), with no user turn between screens.
- **Design** (design path): spec-design for the screens, batched as in §2 below.
- **Check, once for all screens:** one `readScreenSpec` per screen (or a subagent that reads them and reports), then one report: per screen items, designs, AC, what is open. Open one page for the developer (the first screen's `screenUrl`, or the project's board when the result gives one) and list the other links.
- The developer asks to go one screen at a time → do that; the old per-screen flow stays valid.
- Replace "go one screen at a time unless the developer asks for a batch" with the batched default; keep the order recommendation (flow order).

### 2. spec-design: several screens → first alone, the rest drafted by subagents, approved together

Rewrite the "Several screens at once" paragraph (§3) into a short procedure (drop its "(a plan's design task)" label: a plan task covers one screen):

1. **First screen, main agent**, as today (steps 2–5 for that screen; its approval also approves the visual system, which goes into the design doc).
2. **Each remaining screen: a drafting subagent** (fresh context, one per screen, **dispatched one after another, not in parallel**: the server allows 10 HTML renders per user per 10 minutes, every preview and push counts, `maxImages: 0` included). Its brief holds only:
   - the screen (code, id), the repository file path to write (`design/screens/<code>.html` or `designDir`), and the design doc's path (the visual system to inline unchanged);
   - "load canonspec-kit:spec-driver and canonspec-kit:spec-design before any Canonspec tool; follow spec-design §2–§4 for this one screen; do not push (no `createDesign` / `replaceDesign`), do not write spec items, do not ask the developer anything";
   - for a screen that already has an HTML design: its `designDbId`, so the subagent runs `readDesignHtml` itself (the 44k HTML never enters the main context);
   - a render budget: at most 3 renders (previews) for the screen; on a "rate limited -- retry in Ns" refusal, wait that long once and retry, and if refused again return with status `rate_limited` instead of stopping silently;
   - the return format: status (`ok` / `rate_limited` / `blocked` with reason), file path, sha256 of the file, the states (section labels) drawn, preview result (render errors left, `anchoring.skipped` with reasons, `reconcile` changes when replacing), what it saw on the image check, what it decided or was unsure of, and any spec item it needed but could not find (it does not create items: the main agent does, via spec-grounding, then re-dispatches).
3. **One approval for all remaining screens.** The main agent shows the developer every file (visual companion or paths) with each subagent's summary, grouped by screen, and asks once. Changes to some screens → re-dispatch a drafting subagent for those screens with the developer's change (or edit inline when it is a one-line change), then show only those again.
4. **Push and anchor after the yes, in a subagent by default.** Pushing from the main agent would put each screen's whole HTML (10–15k tokens) into the main conversation, since `create_design_from_html` / `replace_design_html` take the HTML inline. So for each approved screen, one after another, dispatch a push subagent: "load canonspec-kit:spec-driver and canonspec-kit:spec-design; verify the file's sha256 equals `<approved sha256>` (different → push nothing, return `changed`); run spec-design §5–§6 for this screen; do not dispatch a reviewer and do not confirm anchors". Return format: status, design ids, labels, `candidateCount`, warnings, anchored / still-unanchored items with reasons, demoted / upgraded / stale items after a replace, the `screenUrl` and `url`s. Same render-budget and rate-limit handling as drafting. The §7 anchor review stays with the main agent: it dispatches a fresh reviewer per screen (a subagent cannot be relied on to dispatch another), and does the rare §7 fixes itself. The first screen (step 1) is pushed the same way. *(Controller's call: the builder check showed the main-agent push puts the full HTML into the main context.)*
5. **No subagent available** → the main agent drafts the remaining screens itself, one after another, and still asks for one approval for all of them.

Keep "push each only after its own yes" true by meaning: the one batched yes covers exactly the versions shown; a screen the developer changed needs a yes to its new version.

### 3. Images are looked at in a subagent (addendum + spec-driver)

Add one rule to the session-wide addendum (`addendum/routing.md`, which every session receives) and to spec-driver:

> Looking at an image (a design preview with images, `get_design_image` / `get_design_image_annotated`, a screenshot of the running app or of any page): dispatch a fresh subagent that looks and reports in words what it saw against what you asked it to check. Do not read images in the main conversation. No subagent available → look yourself, once, at the smallest set you need.

spec-design §4's preview text keeps the `maxImages: 0` rule and points at this rule.

Apply it in the skills that look at images today (user's choice A):

- **qa-run:** screenshots are still taken and saved as evidence files (saving needs no look). The checks that need eyes on them (the "Design match" row, the hover/focus/active state comparison, any visual "Then") go to a subagent: give it the screenshot paths, the design label and screen id (it reads the design with `get_design_image` itself), and the question; it returns `Pass`/`Fail` with the reason. The Note and the result recording stay with the agent running qa-run. A "Then" checked by reading the page (DOM/text) stays as it is.
- **spec-audit:** the design comparison ("compare the UI the code renders with it too") goes to a subagent with the design id, the screenshot or the code path, and the list of fields, labels, order, actions and states to check; it returns the differences in words.
- **Building UI** (`addendum/executing-plans.md` "Before coding a screen's UI, read its design…", spec-grounding's "items and design image"): build from the approved HTML file in the repository (the design's source, exact markup and styles). No HTML file (a Figma or image design) → a subagent looks at the design image and describes layout, fields, labels, order and states; the main agent builds from that. The subagent-driven-development addendum's UI-task dispatch is unchanged (the implementer is already a subagent and may read the image itself).
- **spec-adopt** rebuild mode ("a screenshot of the running app helps") → if the developer provides one, a subagent describes it.

### 4. Subagents do not get the session-start addendum

Add to spec-driver (one short paragraph): a subagent you dispatch does not receive this kit's session context; its brief must name the skills it loads first (at least canonspec-kit:spec-driver before any Canonspec tool, and the skill whose steps it follows), and what it must not do (ask the developer, push, write spec items) when that is the main agent's job.

### 5. Addendum text that forbids design in a subagent

- `addendum/subagent-driven-development.md`: "Design tasks run in the main session with canonspec-kit:spec-design, never in a subagent: they need your human partner's approval" → the design task is owned by the main session (it asks for the approval and pushes); spec-design may hand drafting a screen to a subagent of its own.
- `addendum/writing-plans.md`: "Mark design tasks 'main session'" stays (the task is the main session's); add nothing that implies the drafting must be inline.
- Changing addendum files means updating `ADDON_CHANGES` in `canonspec/lib/addendum.mjs`, which `canonspec/tests/addendum.test.mjs` checks entry by entry.
- Update the kit tests that pin the old wording (`canonspec/tests/skills.test.mjs:338`, `canonspec/tests/addendum.test.mjs:70`) to the new text, and add assertions for the new rules (batched read-back default, drafting subagent brief lines, image rule in routing addendum, "load the skills" line in spec-driver).

### 6. Evals text only where it would now be wrong

Kit eval scenarios are not run (user's decision), but a scenario check that would now fail by design (e.g. one that expects one read-back per screen) should be updated so the suite stays truthful. The builder lists any such check and updates it; no model run.

## Left to the builder

- Exact wording, kept short and in each file's voice; the order of the new spec-design procedure within §3/§4.
- No subagent available: the main agent pushes and anchors itself, as today.
- Where exactly in spec-driver the two new paragraphs go.
