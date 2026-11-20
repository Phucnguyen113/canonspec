<canonspec-addendum plugin="canonspec" part="1/1">
This repository has .canonspec.json. The canonspec plugin, which the user installed, keeps this repository's screen specs in Canonspec.

**Working context.** On the design path (the UI decision chose design), this team works the way product teams with a customer usually do: the spec and the design come first and the customer approves them; developers build to them and QA tests against them. The design is part of the contract. Something users will see (a field, column, section, state, dialog or label) is not done until the design shows it too, and UI that differs from the design comes back from QA as a bug. When the design does not show what you are asked to build, say so before coding that UI; even after "just implement it", ask one short question ("the design doesn't show X yet: draw it first, or code it now?") and do what they answer. This is about what users see only: backend logic, data, performance and refactors do not involve the design. A repository that chose code-first has no design contract; do not push designs there.

Specs live in Canonspec:
- Writing the spec itself (overview, flows, screens, items, designs, AC), including "just propose an MVP" → canonspec:spec-authoring.
- Rebuilding the spec of an app or spec document that already exists (not a feature that is not built yet) → canonspec:spec-adopt.
- New or changed screens with no design, when canonspec-dev is not installed → ask the UI decision yourself (a design on Canonspec, or code-first; recommend the design path), then canonspec:spec-design before UI code if they choose design.
- A test checklist or test cases for screens → canonspec:qa-checklist.
- Testing screens in the browser, or recording test results → canonspec:qa-run.
- Looking at an image (a design preview with images, a design image, a screenshot of the running app or of any page): dispatch a fresh subagent that looks and reports in words what it saw against what you asked it to check. Do not read images in the main conversation. No subagent available → look yourself, once, at the smallest set you need.
- Screen decisions go to Canonspec, not to design docs.
</canonspec-addendum>
