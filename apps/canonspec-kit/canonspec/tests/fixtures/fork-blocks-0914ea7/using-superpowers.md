
## Canonspec

If the repository has no .canonspec.json, ignore this block entirely and do not mention Canonspec.

**Working context.** On the design path (the UI decision chose design), this team works the way product teams with a customer usually do: the spec and the design come first and the customer approves them; developers build to them and QA tests against them. The design is part of the contract. Something users will see (a field, column, section, state, dialog or label) is not done until the design shows it too, and UI that differs from the design comes back from QA as a bug. When the design does not show what you are asked to build, say so before coding that UI; even after "just implement it", ask one short question ("the design doesn't show X yet: draw it first, or code it now?") and do what they answer. This is about what users see only: backend logic, data, performance and refactors do not involve the design. A repository that chose code-first has no design contract; do not push designs there.

If it has one, specs live in Canonspec:
- Before brainstorming or planning work on a screen → superpowers:spec-grounding.
- Writing the spec itself (overview, flows, screens, items, designs, AC), including "just propose an MVP" → superpowers:spec-authoring.
- Before changing how a screen behaves → superpowers:spec-drift-guard.
- New or changed screens with no design → ask the UI decision (brainstorming), then superpowers:spec-design before UI code.
- Before declaring work done → superpowers:spec-audit.
- Screen decisions go to Canonspec, not to design docs.
