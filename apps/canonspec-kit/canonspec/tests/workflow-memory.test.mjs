// Auto-memory folder helpers (evals/workflow/memory.mjs).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listMemory, memoryDirOf } from '../evals/workflow/memory.mjs';

const made = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'cs-wf-mem-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

test('memoryDirOf encodes the real path under ~/.claude by default', () => {
  const base = tmp();
  const repo = join(base, 'x.y', 'repo');
  mkdirSync(repo, { recursive: true });
  const expected = realpathSync(repo).replace(/[^A-Za-z0-9]/g, '-');
  const dir = memoryDirOf(null, repo);
  assert.ok(dir.endsWith(`/.claude/projects/${expected}/memory`), dir);
  assert.ok(!expected.includes('.'));
});

test('memoryDirOf uses the given config dir', () => {
  const repo = tmp();
  assert.ok(memoryDirOf('/c', repo).startsWith('/c/projects/'));
});

test('listMemory: [] for a missing folder, sorted relative files for a real one', () => {
  const d = tmp();
  assert.deepEqual(listMemory(join(d, 'nope')), []);
  mkdirSync(join(d, 'sub'));
  writeFileSync(join(d, 'b.md'), 'bb');
  writeFileSync(join(d, 'a.md'), 'a');
  writeFileSync(join(d, 'sub', 'c.md'), 'ccc');
  assert.deepEqual(listMemory(d), [{ rel: 'a.md', bytes: 1 }, { rel: 'b.md', bytes: 2 }, { rel: 'sub/c.md', bytes: 3 }]);
});
