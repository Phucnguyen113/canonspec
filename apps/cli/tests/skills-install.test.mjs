// `canonspec skills install|remove`: copies the Canonspec skills into an agent's skills folder,
// owning only the folders it marked. Run against a fixture copy of apps/skills/plugin/skills.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { AGENT_DIRS, MARKER, SKILLS_USAGE, SkillsError, runSkills, skillsSource } from '../lib/skills-install.mjs';
import { systemEnv } from '../lib/app-env.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PLUGIN_SKILLS = join(here, '..', '..', 'skills', 'plugin', 'skills');
const SKILLS = ['change-request', 'client-qa', 'setup', 'spec', 'spec-rewrite', 'test-cases', 'test-results', 'test-run'];
const VERSION = '9.8.7';

const dirs = [];
const tmp = (prefix = 'cs-skills-') => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fixtureSource() {
  const source = join(tmp('cs-skills-src-'), 'skills');
  cpSync(PLUGIN_SKILLS, source, { recursive: true });
  return source;
}

// Messages print paths with forward slashes on every system.
const shown = (path) => path.replaceAll('\\', '/');

function run(options) {
  const lines = [];
  const code = runSkills({ home: tmp('cs-skills-home-'), env: {}, version: VERSION, print: (line) => lines.push(line), ...options });
  return { code, out: lines.join('\n') };
}

test('AGENT_DIRS: the documented folders, never .claude/skills', () => {
  assert.deepEqual(Object.keys(AGENT_DIRS).sort(), ['agents', 'opencode']);
  assert.equal(AGENT_DIRS.opencode.project, '.opencode/skills');
  assert.equal(AGENT_DIRS.agents.project, '.agents/skills');
  assert.doesNotMatch(JSON.stringify(AGENT_DIRS), /\.claude/);
});

test('skillsSource finds the skills of this checkout', () => {
  assert.ok(existsSync(join(skillsSource(), 'spec', 'SKILL.md')));
});

test('install --agent agents --dir T writes every skill with the marker and setup/config.json', () => {
  const source = fixtureSource();
  const target = tmp();
  const { code, out } = run({ action: 'install', agent: 'agents', dir: target, cwd: tmp(), source });
  assert.equal(code, 0, out);
  const root = join(target, '.agents', 'skills');
  assert.deepEqual(readdirSync(root).sort(), SKILLS);
  for (const name of SKILLS) {
    assert.ok(existsSync(join(root, name, 'SKILL.md')), `${name}/SKILL.md`);
    assert.deepEqual(JSON.parse(readFileSync(join(root, name, MARKER), 'utf8')), { version: VERSION });
  }
  // Review Focus 5: the skills read cliVersion from <skill dir>/../setup/config.json.
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'spec', '..', 'setup', 'config.json'), 'utf8')), JSON.parse(readFileSync(join(source, 'setup', 'config.json'), 'utf8')));
  assert.ok(existsSync(join(root, 'spec', 'references', 'html-design-rules.md')));
  assert.equal(out.split('\n').filter((line) => line.startsWith('written: ')).length, SKILLS.length, out);
  assert.match(out, /can be committed .* or git-ignored/);
});

test('--global --agent opencode writes under XDG_CONFIG_HOME/opencode/skills', () => {
  const xdg = tmp();
  const { code, out } = run({ action: 'install', agent: 'opencode', global: true, cwd: tmp(), env: { XDG_CONFIG_HOME: xdg }, source: fixtureSource() });
  assert.equal(code, 0, out);
  assert.ok(existsSync(join(xdg, 'opencode', 'skills', 'spec', 'SKILL.md')));
  assert.ok(existsSync(join(xdg, 'opencode', 'skills', 'setup', 'config.json')));
  assert.doesNotMatch(out, /git-ignored/);
});

test('--global without XDG_CONFIG_HOME: ~/.config/opencode/skills and ~/.agents/skills', () => {
  const home = tmp();
  const source = fixtureSource();
  assert.equal(run({ action: 'install', agent: 'opencode', global: true, cwd: tmp(), home, source }).code, 0);
  assert.ok(existsSync(join(home, '.config', 'opencode', 'skills', 'spec', MARKER)));
  assert.equal(run({ action: 'install', agent: 'agents', global: true, cwd: tmp(), home, source }).code, 0);
  assert.ok(existsSync(join(home, '.agents', 'skills', 'spec', MARKER)));
});

test('re-install after a file was removed upstream leaves no stale file (Review Focus 3)', () => {
  const source = fixtureSource();
  const target = tmp();
  assert.equal(run({ action: 'install', agent: 'agents', dir: target, cwd: target, source }).code, 0);
  const root = join(target, '.agents', 'skills');
  assert.ok(existsSync(join(root, 'spec', 'adopt.md')));
  rmSync(join(source, 'spec', 'adopt.md'));
  writeFileSync(join(source, 'spec', 'SKILL.md'), 'new body\n');
  const { code, out } = run({ action: 'install', agent: 'agents', dir: target, cwd: target, source });
  assert.equal(code, 0, out);
  assert.equal(existsSync(join(root, 'spec', 'adopt.md')), false);
  assert.equal(readFileSync(join(root, 'spec', 'SKILL.md'), 'utf8'), 'new body\n');
  assert.ok(existsSync(join(root, 'spec', MARKER)));
  // No temp folder is left beside the skills.
  assert.deepEqual(readdirSync(root).sort(), SKILLS);
});

test('a marked folder for a skill the package no longer ships is removed on install', () => {
  const source = fixtureSource();
  const target = tmp();
  assert.equal(run({ action: 'install', agent: 'agents', dir: target, cwd: target, source }).code, 0);
  rmSync(join(source, 'client-qa'), { recursive: true });
  const { code, out } = run({ action: 'install', agent: 'agents', dir: target, cwd: target, source });
  assert.equal(code, 0, out);
  assert.equal(existsSync(join(target, '.agents', 'skills', 'client-qa')), false);
  assert.match(out, /removed: .*client-qa/);
});

test('an unmarked folder named like a skill is left untouched, reported, exit 2; the others are written (Review Focus 2)', () => {
  const source = fixtureSource();
  const target = tmp();
  const own = join(target, '.agents', 'skills', 'spec');
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, 'SKILL.md'), 'my own spec skill\n');
  writeFileSync(join(own, 'notes.md'), 'mine\n');
  const { code, out } = run({ action: 'install', agent: 'agents', dir: target, cwd: target, source });
  assert.equal(code, 2, out);
  assert.match(out, /^skipped: spec \(not written by Canonspec\)$/m);
  assert.equal(readFileSync(join(own, 'SKILL.md'), 'utf8'), 'my own spec skill\n');
  assert.deepEqual(readdirSync(own).sort(), ['SKILL.md', 'notes.md']);
  for (const name of SKILLS.filter((n) => n !== 'spec')) {
    assert.ok(existsSync(join(target, '.agents', 'skills', name, MARKER)), name);
  }
  assert.equal(out.split('\n').filter((line) => line.startsWith('written: ')).length, SKILLS.length - 1, out);
});

test('a .canonspec-skill that is a directory is not the marker: the folder is skipped, exit 2', () => {
  const target = tmp();
  const own = join(target, '.agents', 'skills', 'spec');
  mkdirSync(join(own, MARKER), { recursive: true });
  writeFileSync(join(own, 'mine.md'), 'mine\n');
  const { code, out } = run({ action: 'install', agent: 'agents', dir: target, cwd: target, source: fixtureSource() });
  assert.equal(code, 2, out);
  assert.match(out, /^skipped: spec \(not written by Canonspec\)$/m);
  assert.deepEqual(readdirSync(own).sort(), [MARKER, 'mine.md']);
  assert.equal(readFileSync(join(own, 'mine.md'), 'utf8'), 'mine\n');
  const removed = run({ action: 'remove', agent: 'agents', dir: target, cwd: target });
  assert.equal(removed.code, 0, removed.out);
  assert.ok(existsSync(join(own, 'mine.md')));
});

test('a symlinked skills folder is refused (exit 2) by install and remove; nothing is written through it', () => {
  const target = tmp();
  const real = join(target, 'real');
  mkdirSync(real);
  mkdirSync(join(target, '.agents'));
  symlinkSync(real, join(target, '.agents', 'skills'), 'dir');
  const root = join(target, '.agents', 'skills');
  for (const action of ['install', 'remove']) {
    assert.throws(
      () => run({ action, agent: 'agents', dir: target, cwd: target, source: fixtureSource() }),
      (err) => err instanceof SkillsError && err.exitCode === 2 && err.message.includes(shown(root)) && /symlink/.test(err.message),
      action,
    );
    assert.deepEqual(readdirSync(real), [], action);
  }
  // remove does not touch marked folders behind the link either.
  mkdirSync(join(real, 'spec'));
  writeFileSync(join(real, 'spec', MARKER), '{}');
  assert.throws(() => run({ action: 'remove', agent: 'agents', dir: target, cwd: target }), (err) => err.exitCode === 2);
  assert.ok(existsSync(join(real, 'spec', MARKER)));
});

test('a symlinked parent that makes the skills folder resolve to .claude/skills is refused (exit 2)', () => {
  const target = tmp();
  mkdirSync(join(target, '.claude', 'skills'), { recursive: true });
  symlinkSync(join(target, '.claude'), join(target, '.agents'), 'dir');
  for (const action of ['install', 'remove']) {
    assert.throws(
      () => run({ action, agent: 'agents', dir: target, cwd: target, source: fixtureSource() }),
      (err) => err instanceof SkillsError && err.exitCode === 2 && err.message.includes(shown(join(target, '.agents', 'skills'))) && err.message.includes('.claude'),
      action,
    );
    assert.deepEqual(readdirSync(join(target, '.claude', 'skills')), [], action);
  }
  // an ordinary symlinked parent is fine
  const other = tmp();
  const realParent = join(other, 'real');
  mkdirSync(realParent);
  symlinkSync(realParent, join(other, 'link'), 'dir');
  const ok = run({ action: 'install', agent: 'agents', dir: join(other, 'link'), cwd: other, source: fixtureSource() });
  assert.equal(ok.code, 0, ok.out);
});

test('a regular file where the skills folder goes is refused with exit 2 and the path', () => {
  const target = tmp();
  mkdirSync(join(target, '.opencode'));
  const root = join(target, '.opencode', 'skills');
  writeFileSync(root, 'not a folder\n');
  for (const action of ['install', 'remove']) {
    assert.throws(
      () => run({ action, agent: 'opencode', dir: target, cwd: target, source: fixtureSource() }),
      (err) => err instanceof SkillsError && err.exitCode === 2 && err.message.includes(shown(root)) && /not a folder/.test(err.message),
      action,
    );
  }
  assert.equal(readFileSync(root, 'utf8'), 'not a folder\n');
});

test('remove deletes only marked folders; with nothing installed it prints nothing to remove', () => {
  const source = fixtureSource();
  const target = tmp();
  const root = join(target, '.opencode', 'skills');
  const empty = run({ action: 'remove', agent: 'opencode', dir: target, cwd: target });
  assert.equal(empty.code, 0);
  assert.match(empty.out, /nothing to remove/);
  mkdirSync(join(root, 'spec'), { recursive: true });
  writeFileSync(join(root, 'spec', 'SKILL.md'), 'mine\n');
  assert.equal(run({ action: 'install', agent: 'opencode', dir: target, cwd: target, source }).code, 2);
  const { code, out } = run({ action: 'remove', agent: 'opencode', dir: target, cwd: target });
  assert.equal(code, 0, out);
  assert.deepEqual(readdirSync(root), ['spec']);
  assert.equal(readFileSync(join(root, 'spec', 'SKILL.md'), 'utf8'), 'mine\n');
  assert.equal(out.split('\n').filter((line) => line.startsWith('removed: ')).length, SKILLS.length - 1, out);
  const again = run({ action: 'remove', agent: 'opencode', dir: target, cwd: target });
  assert.equal(again.code, 0);
  assert.match(again.out, /nothing to remove/);
});

test('a missing or unknown --agent, or a bad action, is a SkillsError with exit code 1 and the usage', () => {
  for (const options of [
    { action: 'install' },
    { action: 'install', agent: 'claude' },
    { action: 'remove', agent: 'codex' },
    { action: 'frobnicate', agent: 'agents' },
    { action: undefined, agent: 'agents' },
  ]) {
    assert.throws(
      () => run({ cwd: tmp(), source: fixtureSource(), ...options }),
      (err) => err instanceof SkillsError && err.exitCode === 1 && err.message.includes(SKILLS_USAGE),
      JSON.stringify(options),
    );
  }
});

test('--dir defaults to the git root found from cwd, or cwd without one', () => {
  const source = fixtureSource();
  const repo = tmp();
  mkdirSync(join(repo, '.git'));
  const sub = join(repo, 'a', 'b');
  mkdirSync(sub, { recursive: true });
  assert.equal(run({ action: 'install', agent: 'agents', cwd: sub, source }).code, 0);
  assert.ok(existsSync(join(repo, '.agents', 'skills', 'spec', 'SKILL.md')));
  assert.equal(existsSync(join(sub, '.agents')), false);

  const plain = tmp();
  assert.equal(run({ action: 'install', agent: 'opencode', cwd: plain, source }).code, 0);
  assert.ok(existsSync(join(plain, '.opencode', 'skills', 'spec', 'SKILL.md')));
});

test('a relative --dir is resolved from cwd', () => {
  const cwd = tmp();
  assert.equal(run({ action: 'install', agent: 'agents', dir: 'proj', cwd, source: fixtureSource() }).code, 0);
  assert.ok(existsSync(join(cwd, 'proj', '.agents', 'skills', 'spec', 'SKILL.md')));
});

// Through the real bin: the dispatch, option checks and the package version in the marker.
const bin = join(here, '..', 'bin', 'canonspec.mjs');
const cli = (args, cwd) =>
  spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...systemEnv(), CANONSPEC_HOME: join(cwd, '.home') }, encoding: 'utf8', timeout: 60_000 });

test('canonspec skills install|remove through the bin', () => {
  const cwd = tmp();
  const version = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version;
  const installed = cli(['skills', 'install', '--agent', 'agents', '--dir', cwd], cwd);
  assert.equal(installed.status, 0, installed.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, '.agents', 'skills', 'spec', MARKER), 'utf8')), { version });
  assert.ok(existsSync(join(cwd, '.agents', 'skills', 'setup', 'config.json')));
  const removed = cli(['skills', 'remove', '--agent=agents', '--dir', cwd], cwd);
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(existsSync(join(cwd, '.agents', 'skills', 'spec')), false);

  for (const args of [['skills', 'install'], ['skills', 'install', '--agent', 'agents', '--bogus'], ['skills'], ['skills', 'install', 'extra', '--agent', 'agents']]) {
    const r = cli(args, cwd);
    assert.equal(r.status, 1, `${args.join(' ')}: ${r.stderr}`);
    assert.ok(r.stderr.includes(SKILLS_USAGE), r.stderr);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  }
});
