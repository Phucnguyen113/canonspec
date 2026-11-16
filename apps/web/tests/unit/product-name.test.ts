import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The product is called Canonspec. This guard lists every tracked file line that still carries one of
// the old product names, so a stray "screen-spec" never ships in UI, CLI help, docs or config again.
// It only checks product names: the domain word "screen" (Screen models, /screens routes, MCP tools
// like get_screen_spec, identifiers like readScreenSpec, "screen spec" in lowercase prose) stays.

const REPO_ROOT = path.resolve(__dirname, '../../../..');

export const OLD_NAME_PATTERNS: RegExp[] = [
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

// History that is not rewritten, and this file (which names the old names on purpose).
export const ALLOWLIST: RegExp[] = [
  /^docs\/superpowers\/(specs|plans|verification)\//,
  /^apps\/agent-kit\/[^/]+\/evals\/experiments\/.*\.jsonl$/,
  /(^|\/)verdicts\.jsonl$/,
  /(^|\/)TRIAL\.md$/,
  /^apps\/web\/tests\/unit\/product-name\.test\.ts$/,
];

// Not the product name: the MCP test file and its client are named after the domain tool
// diff_screen_spec, and docs/project-roadmap.md names a historical plan folder.
const DOMAIN_EXCEPTIONS = [/diff-screen-spec/g, /2026-07-11-interactive-screen-spec/g];

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

function oldNameHits(): string[] {
  const hits: string[] = [];
  for (const file of trackedFiles()) {
    if (ALLOWLIST.some((re) => re.test(file))) continue;
    if (OLD_NAME_PATTERNS.some((re) => re.test(DOMAIN_EXCEPTIONS.reduce((acc, ex) => acc.replace(ex, ''), file)))) hits.push(`${file}: (path)`);
    let buf: Buffer;
    try {
      buf = readFileSync(path.join(REPO_ROOT, file));
    } catch {
      continue; // deleted in the working tree but still in the index
    }
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    buf
      .toString('utf8')
      .split('\n')
      .forEach((line, i) => {
        const text = DOMAIN_EXCEPTIONS.reduce((acc, re) => acc.replace(re, ''), line);
        if (OLD_NAME_PATTERNS.some((re) => re.test(text))) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 160)}`);
      });
  }
  return hits;
}

describe('product name', () => {
  it('no tracked file outside history still uses an old product name', () => {
    const hits = oldNameHits();
    expect(hits, `${hits.length} lines still use an old name:\n${hits.slice(0, 60).join('\n')}`).toEqual([]);
  });
});
