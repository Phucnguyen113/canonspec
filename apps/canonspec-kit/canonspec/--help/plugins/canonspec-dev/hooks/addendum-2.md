<canonspec-addendum plugin="canonspec-dev" part="2/2">
<when-using skill="superpowers:verification-before-completion">
- Before claiming the whole work complete (an ad-hoc change outside a plan, or the end of a branch or plan), run canonspec-dev:spec-audit on the screens it touched, and state its result (or why it was skipped) with your claim.
- Skip it for per-task claims inside a running plan (executing-plans, subagent-driven-development): the audit runs once, via requesting-code-review or finishing-a-development-branch.
- Spec writes still pending because the server failed (spec-driver's "Failures mid-session") → list them with your claim. Never call the spec side done while any are pending.
- The audit is advisory: it never blocks the claim, and its findings go to your human partner through canonspec-dev:spec-drift-guard. Never decide them yourself.
</when-using>
</canonspec-addendum>
