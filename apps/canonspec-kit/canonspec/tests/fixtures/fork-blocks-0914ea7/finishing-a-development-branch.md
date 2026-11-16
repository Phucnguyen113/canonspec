
In a repository with .canonspec.json:
- Once the tests pass, run superpowers:spec-audit on the screens the branch touched, before presenting the options. Skip it if spec-audit already ran on this branch (e.g. before code review) and nothing changed since; reuse that result.
- It never blocks the menu. Findings your human partner leaves open go with the work: into the PR description, or into the summary when the branch is merged or kept.
