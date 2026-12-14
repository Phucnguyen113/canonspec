import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

// The product is called Canonspec. This guard lists every tracked file line that still carries one of
// the old product names, so a stray old name never ships in UI, CLI help, docs or config again. It
// lives in the CLI suite because CI runs that suite and it needs no database.
// It only checks product names: the domain word "screen" (Screen models, /screens routes, MCP tools
// like get_screen_spec, identifiers like readScreenSpec, "screen spec" in lowercase prose) stays.

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const OLD_NAME_PATTERNS = [
  /screen-spec/i,
  // Lowercase only: camelCase ScreenSpec is the domain (readScreenSpec, DiffScreenSpecResult).
  /screenspec/,
  /screenSpecHome/,
  /SCREEN_SPEC/,
  /\bsspec\b/,
  /x-frame-spec/i,
  // Case-sensitive: "screen spec" in lowercase prose means "the spec of a screen".
  /\bScreen Spec\b/,
];

// History that is not rewritten, this file, and code that names an old name on purpose.
const ALLOWLIST = [
  /^docs\/archive\/superpowers\/(specs|plans|verification)\//,
  /^apps\/canonspec-kit\/[^/]+\/evals\/experiments\/.*\.jsonl$/,
  /(^|\/)verdicts\.jsonl$/,
  // Benchmark records keep each run's directory, and the worktrees live under the old repo folder name.
  /^apps\/canonspec-kit\/canonspec\/evals\/benchmark\/(results|verdicts)-[^/]+\.jsonl$/,
  /(^|\/)TRIAL\.md$/,
  /^apps\/cli\/tests\/repo-product-name\.test\.mjs$/,
  // The kit's installer finds an old install of the kit by its old plugin names (screen-spec-agent
  // among them) and offers to remove it; its tests and harness doc name them too.
  /^apps\/canonspec-kit\/canonspec\/bin\/install\.mjs$/,
  /^apps\/canonspec-kit\/canonspec\/tests\/install\.test\.mjs$/,
  /^apps\/canonspec-kit\/canonspec\/docs\/harness-install\.md$/,
  // The benchmark judge strips old plugin namespaces from transcripts so it stays blind to the arm.
  /^apps\/canonspec-kit\/canonspec\/evals\/lib\/judge\.mjs$/,
];

// Not the product name: the MCP test files and their clients are named after the domain tools
// diff_screen_spec and write_screen_spec, the batch write core after write_screen_spec's batch,
// docs/project-roadmap.md names a historical plan folder, and a handoff doc names the worktree
// folder of the benchmark branch, which still lives under the old repo folder name.
const DOMAIN_EXCEPTIONS = [
  /diff-screen-spec/g,
  /write-screen-spec/g,
  /screen-spec-batch/g,
  /2026-07-11-interactive-screen-spec/g,
  /workspaces\/Screen-spec\/feat\.workflow-benchmark/g,
];

const withoutExceptions = (text) => DOMAIN_EXCEPTIONS.reduce((acc, re) => acc.replace(re, ''), text);

function oldNameHits() {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
  const hits = [];
  for (const file of files) {
    if (ALLOWLIST.some((re) => re.test(file))) continue;
    if (OLD_NAME_PATTERNS.some((re) => re.test(withoutExceptions(file)))) hits.push(`${file}: (path)`);
    let buf;
    try {
      buf = readFileSync(join(REPO_ROOT, file));
    } catch {
      continue; // deleted in the working tree but still in the index
    }
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    buf
      .toString('utf8')
      .split('\n')
      .forEach((line, i) => {
        if (OLD_NAME_PATTERNS.some((re) => re.test(withoutExceptions(line)))) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 160)}`);
      });
  }
  return hits;
}

test('no tracked file outside history still uses an old product name', () => {
  const hits = oldNameHits();
  assert.deepEqual(hits, [], `${hits.length} lines still use an old name:\n${hits.slice(0, 60).join('\n')}`);
});
