// Stub. The real checks are in eval-checks.task3.mjs: they import evals/run.mjs, which still imports the
// removed lib/layout.mjs and release/ build. Task 3 trims the evals, then renames that file back to
// eval-checks.test.mjs (replacing this stub) and removes the skip.
import { test } from 'node:test';

test('eval checks (evals/run.mjs)', { skip: 'Task 3' }, () => {});
