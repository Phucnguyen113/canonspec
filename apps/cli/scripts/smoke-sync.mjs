#!/usr/bin/env node
// Packed smoke test for the canonspec-sync package.
// Usage: node scripts/smoke-sync.mjs <path-to-canonspec-sync-x.y.z.tgz>
// Needs no repo checkout. Installs the tarball into a temp prefix, then checks that the bin
// exits 2 with the right message in an empty folder and in a local-mode repository, and that
// `skills install` writes the skills it ships.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const win = process.platform === 'win32';
const tarballArg = process.argv[2];
if (!tarballArg || process.argv.length > 3) {
  console.error('usage: node smoke-sync.mjs <tarball>');
  process.exit(2);
}
const tarball = resolve(tarballArg);

const scratch = mkdtempSync(join(tmpdir(), 'canonspec-sync-smoke-'));
function fail(message) {
  console.error(`smoke-sync: FAILED: ${message}`);
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}

function run(command, args, cwd) {
  // On Windows npm and the installed bin are .cmd files, which Node only spawns through a shell.
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', shell: win, windowsHide: true });
  if (result.error) fail(`could not run ${command}: ${result.error.message}`);
  return result;
}

const prefix = join(scratch, 'prefix');
mkdirSync(prefix);
const install = run('npm', ['install', '--global', '--prefix', prefix, '--no-audit', '--no-fund', tarball], scratch);
if (install.status !== 0) fail(`npm install exited ${install.status}\n${install.stdout}${install.stderr}`);

const bin = win ? join(prefix, 'canonspec-sync.cmd') : join(prefix, 'bin', 'canonspec-sync');
const quoted = win ? `"${bin}"` : bin;

function expectExit2(label, cwd, needle) {
  const result = run(quoted, ['--check'], cwd);
  const output = `${result.stdout}${result.stderr}`;
  if (result.status !== 2) fail(`${label}: expected exit 2, got ${result.status}\n${output}`);
  if (!output.includes(needle)) fail(`${label}: output lacks "${needle}"\n${output}`);
}

const empty = join(scratch, 'empty');
mkdirSync(empty);
expectExit2('empty folder', empty, 'no .canonspec.json');

const local = join(scratch, 'local');
mkdirSync(local);
writeFileSync(join(local, '.canonspec.json'), JSON.stringify({ version: 1, mode: 'local', projects: ['p1'] }));
expectExit2('local-mode repository', local, 'this repository uses Canonspec in local mode; run canonspec sync instead');

const skillsDir = join(scratch, 'skills-target');
mkdirSync(skillsDir);
const skills = run(quoted, ['skills', 'install', '--agent', 'agents', '--dir', skillsDir], skillsDir);
if (skills.status !== 0) fail(`skills install exited ${skills.status}\n${skills.stdout}${skills.stderr}`);
for (const file of ['spec/SKILL.md', 'setup/config.json']) {
  if (!existsSync(join(skillsDir, '.agents', 'skills', file))) fail(`skills install did not write .agents/skills/${file}\n${skills.stdout}`);
}

rmSync(scratch, { recursive: true, force: true });
console.log('smoke-sync: ok');
