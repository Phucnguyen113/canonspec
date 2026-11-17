
In a repository with .canonspec.json:
- Before dispatching the reviewer, run superpowers:spec-audit on the screens the change touched.
- Put its open findings and the screens it could not audit into `{PLAN_OR_REQUIREMENTS}`, so the reviewer checks the code against the spec too. The audit never blocks the review.
