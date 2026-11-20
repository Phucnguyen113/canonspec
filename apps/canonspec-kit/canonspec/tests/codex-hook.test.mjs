// The Codex SessionStart hook (hooks/codex-session-start.mjs), run with node on stdin
// fixtures from a copy in a temp kit dir (path with a space and non-ASCII), next to its
// own addendum-<n>.md fixtures. No Codex process, no model call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../hooks/codex-session-start.mjs', import.meta.url));
const tmp = (label) => mkdtempSync(join(tmpdir(), `canonspec-kit-codex-${label}-`));

function kitDir(parts) {
  const dir = join(tmp('kit'), 'my kit é', 'canonspec-kit');
  mkdirSync(dir, { recursive: true });
  copyFileSync(script, join(dir, 'codex-session-start.mjs'));
  for (const [n, text] of Object.entries(parts)) writeFileSync(join(dir, `addendum-${n}.md`), text);
  return dir;
}

function tree(entries) {
  const root = join(tmp('repo'), 'a repo é');
  for (const [rel, content] of Object.entries(entries)) {
    const p = join(root, rel);
    if (rel.endsWith('/')) mkdirSync(p, { recursive: true });
    else {
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, content);
    }
  }
  return root;
}

function run(dir, stdin) {
  const r = spawnSync(process.execPath, [join(dir, 'codex-session-start.mjs')], { input: stdin, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const input = (cwd) =>
  JSON.stringify({ session_id: 's', hook_event_name: 'SessionStart', source: 'startup', cwd, model: 'm', transcript_path: null });

test('codex hook: canonspec repo gets every part as SessionStart additionalContext', () => {
  const dir = kitDir({ 1: 'part "one"\n', 2: 'part two\\\n', 10: 'part ten\n' });
  const repo = tree({ '.git/': '', '.canonspec.json': '{}', 'apps/web/': '' });
  const r = run(dir, input(join(repo, 'apps', 'web')));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), {
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'part "one"\n\npart two\\\n\npart ten' },
  });
});

test('codex hook: silent outside a canonspec repo', () => {
  const dir = kitDir({ 1: 'x' });
  const plain = tree({ '.git/': '', 'src/': '' });
  const nested = tree({ '.canonspec.json': '{}', 'inner/.git': 'gitdir: /x', 'inner/src/': '' });
  for (const stdin of [input(join(plain, 'src')), input(join(nested, 'inner', 'src')), '', 'not json', '{"cwd":5}', '{}']) {
    const r = run(dir, stdin);
    assert.equal(r.status, 0, stdin);
    assert.equal(r.stdout, '', stdin);
  }
});

test('codex hook: no addendum parts next to it prints nothing', () => {
  const dir = kitDir({});
  const repo = tree({ '.git/': '', '.canonspec.json': '{}' });
  const r = run(dir, input(repo));
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

// Per-plugin injection: the build puts a copy of the hook in each plugin's hooks/ next to that
// plugin's own parts, and the installer registers one Codex hook per plugin.
test('codex hook copied into a core dir prints only the core part', async () => {
  const { readFileSync, rmSync } = await import('node:fs');
  const { buildDist } = await import('../release/build-dist.mjs');
  const { loadAddendum, loadCoreRouting, renderAddendumParts, renderCoreParts } = await import('../lib/addendum.mjs');
  const srcDir = fileURLToPath(new URL('../../', import.meta.url));
  const config = { ...JSON.parse(readFileSync(join(srcDir, 'canonspec/kit.config.json'), 'utf8')), distRepo: 'https://github.com/acme/canonspec-kit' };
  const dist = join(tmp('dist'), 'dist');
  try {
    await buildDist(srcDir, dist, config);
    const repo = tree({ '.git/': '', '.canonspec.json': '{}' });
    const context = (plugin) => {
      const r = run(join(dist, 'plugins', plugin, 'hooks'), input(repo));
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    };
    const core = renderCoreParts(loadCoreRouting(join(srcDir, 'plugins/canonspec/addendum')));
    const dev = renderAddendumParts(loadAddendum(join(srcDir, 'plugins/canonspec-dev/addendum')));
    assert.equal(context('canonspec'), core.join('\n\n'));
    assert.ok(!context('canonspec').includes('plugin="canonspec-dev"'));
    assert.equal(context('canonspec-dev'), dev.join('\n\n'));
    assert.ok(!context('canonspec-dev').includes('plugin="canonspec" '));
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
