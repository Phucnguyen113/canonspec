# Rules for agents in this repository

This repository is public. Anything committed here, in any commit of a branch, is published when it is pushed.

## Nothing from a real project

Canonspec is often tried on real client projects. Never put anything from one into this repository: code, comments, tests, fixtures, docs, plans, commit messages.

- Not allowed: client, project and repository names; screen, rule, message and ticket codes; screen names; sentences or terms from a spec; commit ids and branch names; Figma links; screenshots; paths under a home directory; people's names and e-mail addresses.
- Write invented examples from the start. The house example is a library app with screens `sc0101`, `sc0102` (`apps/cli/tests/fixtures/ssot`).
- When a bug shows only on real data, rebuild the structure that causes it with invented text.
- Describe a real run by its counts and timings, not by its contents.
- Read the staged diff for these before every commit. If one was committed already, a later commit does not remove it from the history: tell the user before anything is pushed.
