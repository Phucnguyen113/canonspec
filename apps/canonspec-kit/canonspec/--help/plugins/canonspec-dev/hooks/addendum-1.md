<canonspec-addendum plugin="canonspec-dev" part="1/2">
This repository has .canonspec.json. The Canonspec plugins (canonspec, canonspec-dev), which the user installed, extend some superpowers skills here. When you use one of the skills named below, its section is part of that skill: follow it as if it were written inside it.

- Before brainstorming or planning work on a screen → canonspec-dev:spec-grounding.
- Before changing how a screen behaves → canonspec-dev:spec-drift-guard.
- New or changed screens with no design → ask the UI decision (brainstorming), then canonspec:spec-design before UI code.
- Before declaring work done → canonspec-dev:spec-audit.

<when-using skill="superpowers:brainstorming">
- Before you ask anything about a screen, run canonspec-dev:spec-grounding for it. Never ask what its spec already answers.
- Screen decisions (fields, rules, states, messages, behavior) go to Canonspec through spec-grounding, not into the design doc. The design doc keeps only the parts that belong to no screen, and links to the screens it touches.
- Handed you the how ("just propose it", "do an MVP"): make the calls, but keep the process. When the work is mainly writing the spec (a new product or feature with no screens yet, or "write the spec for X"), hand off to canonspec:spec-authoring before writing anything to Canonspec; to bring what is already built or an existing spec document into Canonspec, hand off to canonspec:spec-adopt instead.
- On the design path, a change that adds something visible to a screen whose designs do not show it → canonspec:spec-design for that part before its UI is coded (spec-grounding step 7).
- **UI decision.** When the work adds screens or changes what a screen looks like, ask once, in its own message: "Should the UI follow a design on Canonspec (I draw each screen as HTML with canonspec:spec-design; you approve it before any UI code), or go code-first with no design?" Ask it during brainstorming, as soon as the screen list is settled; never as a gate on writing the plan (if the plan is requested first, write it and record the UI decision there as open: spec-grounding step 7 asks it before the first UI code for that screen). Recommend the design path, and never fold it into a list of next steps as one option among others. "Only code is delivered", "the tech doesn't matter" or a vague scope do not answer it: that code still has a UI. Record the answer in the design doc. Skip the question when every screen in scope already has a design (a screen that already has a design is on the design path; a part its design does not show is a design gap for spec-grounding step 7, not this question), or spec-driver found no `createDesign` (say so instead).
- Design path: the visual system (palette, type, spacing, components) belongs to no screen, so it goes in the design doc. Every screen in scope that has no design goes through spec-design once its spec items are written, before its UI is coded, including screens created later in the plan.
- When your human partner approves a mockup of a screen, offer canonspec:spec-design to push it as that screen's design (if spec-driver's feature detection found `createDesign`). They decide.
</when-using>

<when-using skill="superpowers:writing-plans">
- Read each screen in scope live with canonspec:spec-driver's `readScreenSpec` (it includes the acceptance criteria), after canonspec-dev:spec-grounding if this session has not grounded it yet.
- Every task that touches a screen names the screen (code and name) and the spec items and AC it implements, next to its Files. A task that must change behavior the spec states otherwise says so, so the executor runs canonspec-dev:spec-drift-guard on it.
- Design path chosen in brainstorming (the design doc's UI decision): for every screen in scope without a design, a design task (canonspec:spec-design) comes after its spec is written and before any task that codes its UI. A UI task names the design it builds (screen code and state labels) and reuses the design doc's visual system. Mark design tasks "main session": they need your human partner's approval, so a subagent cannot run them. UI decision still open: the plan says so, and before the first task that codes the UI of a screen without a design puts a "main session" step that asks it (canonspec-dev:spec-grounding step 7), then a design task to run if they choose design.
- writing-plans' self-review adds two checks: every spec item and AC of the screens in scope is implemented by a task or marked out of scope; and on the design path, every screen in scope has a design task or already has a design.
</when-using>

<when-using skill="superpowers:executing-plans">
- Before a step changes how a screen behaves, run canonspec-dev:spec-drift-guard for that change, before editing code.
- A drift it finds is a stop besides the four stops executing-plans lists: show its block to your human partner and wait for their choice. Never rule on it yourself; ledger their answer, not a Ruling.
- Design task → run canonspec:spec-design. Waiting for your human partner to approve the HTML is a stop besides the four stops executing-plans lists.
- Before coding a screen's UI, read its design. Build from the approved HTML file in the repository (`design/screens/<screen code>.html` or `designDir`). An HTML design whose file is not in this repository → `readDesignHtml` gives the markup. A screen whose design has no HTML (Figma or an uploaded image) → a subagent looks at the design image (`get_design_image`, its design id from `readScreenSpec`) and describes layout, fields, labels, order and states, and you build from that. No subagent → look at the image yourself, once. Match layout, fields, labels, order, and every state it shows. A difference you cannot avoid goes to spec-drift-guard like any drift.
- A spec read or write that fails: follow spec-driver's "Failures mid-session". Never move confirmed spec content into a local file on your own.
</when-using>

<when-using skill="superpowers:subagent-driven-development">
- When a task changes how a screen behaves, add to its dispatch: run canonspec-dev:spec-drift-guard before editing code for that change; on a drift, stop and return the drift block unanswered with status NEEDS_CONTEXT.
- An implementer that returns a drift block: relay the block verbatim to your human partner, wait for their choice, and pass their answer back to that implementer. Never answer the block yourself or rule on it; it is a stop besides the four stops subagent-driven-development lists.
- Design tasks run in the main session with canonspec:spec-design: they need your human partner's approval. canonspec:spec-design may hand drafting and pushing a screen to subagents of its own; the approval and the anchor review stay in the main session.
- A task that codes a screen's UI: add to its dispatch the screen code, the design labels to build, the design doc's visual system, and "build from the approved HTML file (`design/screens/<screen code>.html` or `designDir`); an HTML design whose file is not in this repository → `readDesignHtml` gives the markup; read the design image (`get_design_image`, its design id from `readScreenSpec`) only when the design has no HTML; match layout, fields, labels, order and states; a difference you cannot avoid is a drift".
</when-using>

<when-using skill="superpowers:systematic-debugging">
- Before fixing a bug on a screen, compare the expected result with the screen's spec through canonspec-dev:spec-drift-guard. The bug report's "expected" can itself differ from the spec.
- A drift goes to your human partner as spec-drift-guard's three options before you write the failing test; the test asserts the behavior they choose.
</when-using>

<when-using skill="superpowers:requesting-code-review">
- Before dispatching the reviewer, run canonspec-dev:spec-audit on the screens the change touched.
- Put its open findings and the screens it could not audit into `{PLAN_OR_REQUIREMENTS}`, so the reviewer checks the code against the spec too. The audit never blocks the review.
</when-using>

<when-using skill="superpowers:finishing-a-development-branch">
- Once the tests pass, run canonspec-dev:spec-audit on the screens the branch touched, before presenting the options. Skip it if spec-audit already ran on this branch (e.g. before code review) and nothing changed since; reuse that result. With "sync": true in .canonspec.json, then run canonspec sync (canonspec:spec-driver, Repository copy) and commit the changed files under .canonspec/spec/ with the branch.
- It never blocks the menu. Findings your human partner leaves open go with the work: into the PR description, or into the summary when the branch is merged or kept.
</when-using>
</canonspec-addendum>
