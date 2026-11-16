
In a repository with .canonspec.json:
- Before fixing a bug on a screen, compare the expected result with the screen's spec through superpowers:spec-drift-guard. The bug report's "expected" can itself differ from the spec.
- A drift goes to your human partner as spec-drift-guard's three options before you write the failing test; the test asserts the behavior they choose.
