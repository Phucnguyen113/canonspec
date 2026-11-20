import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { systemEnv } from '../lib/app-env.mjs';
import { runAsync } from './helpers/fake-mcp.mjs';

const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'canonspec.mjs');
const cli = (cwd, home, args) =>
  runAsync(process.execPath, [bin, ...args], { cwd, env: { ...systemEnv(), CANONSPEC_HOME: home }, encoding: 'utf8' });

test('canonspec agents-md', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cs-amhome-'));
  const repo = mkdtempSync(join(tmpdir(), 'cs-amrepo-'));
  const outside = mkdtempSync(join(tmpdir(), 'cs-amout-'));
  try {
    mkdirSync(join(repo, '.git'));
    const ok = await cli(outside, home, ['agents-md', '--dir', repo]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(readFileSync(join(repo, 'CLAUDE.md'), 'utf8'), /canonspec:start/);
    assert.match(readFileSync(join(repo, 'AGENTS.md'), 'utf8'), /canonspec:end/);
    assert.equal((await cli(outside, home, ['agents-md', `--dir=${repo}`, '--check'])).status, 0);

    const noValue = await cli(repo, home, ['agents-md', '--dir']);
    assert.equal(noValue.status, 1);
    assert.match(noValue.stderr, /--dir needs a value/);

    const extra = await cli(repo, home, ['agents-md', 'extra']);
    assert.equal(extra.status, 1);
    assert.match(extra.stderr, /Usage: canonspec/);

    const typo = mkdtempSync(join(tmpdir(), 'cs-amtypo-'));
    try {
      mkdirSync(join(typo, '.git'));
      const unknown = await cli(typo, home, ['agents-md', '--chek']);
      assert.equal(unknown.status, 1);
      assert.match(unknown.stderr, /canonspec: unknown option --chek for agents-md/);
      assert.match(unknown.stderr, /Usage: canonspec/);
      assert.equal(existsSync(join(typo, 'CLAUDE.md')), false);
      assert.equal(existsSync(join(typo, 'AGENTS.md')), false);
    } finally {
      rmSync(typo, { recursive: true, force: true });
    }

    const nogit = await cli(outside, home, ['agents-md']);
    assert.equal(nogit.status, 2);
    assert.match(nogit.stderr, /canonspec: not inside a git repository: /);
    assert.equal(existsSync(join(outside, 'CLAUDE.md')), false);
  } finally {
    for (const d of [home, repo, outside]) rmSync(d, { recursive: true, force: true });
  }
});
