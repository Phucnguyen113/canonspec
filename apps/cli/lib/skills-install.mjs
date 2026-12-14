// `canonspec skills install|remove`: copies the Canonspec skills into the skills folder of an agent
// that reads one (OpenCode, or `.agents/skills` for Codex and other agents), at project or user
// level, or removes them. Claude Code and Codex normally install the skills from the marketplace
// instead; `.claude/skills` is never a target, so a Claude plugin user never gets every skill twice.
//
// Each folder written gets a MARKER file. Only marked folders are ever replaced or removed; a
// folder with a skill's name and no marker is someone else's and is left alone (exit code 2).
//
// Shipped on its own in the canonspec-sync package, so it may import only node: built-ins, never
// anything else from the CLI.
import { cpSync, existsSync, lstatSync, realpathSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILLS_USAGE = 'Usage: canonspec skills install|remove --agent <opencode|agents> [--global] [--dir <path>]';

// The folders each agent reads skills from (opencode.ai/docs/skills; Codex: .agents/skills from
// the working directory up to the repository root, and $HOME/.agents/skills). `global` is
// resolved by globalRoot().
export const AGENT_DIRS = {
  opencode: { project: '.opencode/skills', global: '<XDG_CONFIG_HOME or ~/.config>/opencode/skills' },
  agents: { project: '.agents/skills', global: '~/.agents/skills' },
};

export const MARKER = '.canonspec-skill';

/** A command line that cannot run: `exitCode` 1 is a usage error, 2 a refusal. */
export class SkillsError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'SkillsError';
    this.exitCode = exitCode;
  }
}

const here = dirname(fileURLToPath(import.meta.url));

/** The skills this package ships: dist/skills in the canonspec package, skills/ in
 * canonspec-sync, apps/skills/plugin/skills in a source checkout. */
export function skillsSource() {
  const found = [join(here, '..', 'dist', 'skills'), join(here, '..', 'skills'), join(here, '..', '..', 'skills', 'plugin', 'skills')].find(
    (dir) => existsSync(join(dir, 'setup', 'config.json')),
  );
  if (!found) throw new SkillsError('the Canonspec skills are missing from this package', 2);
  return found;
}

const usage = (message) => new SkillsError(`${message}\n${SKILLS_USAGE}`, 1);

function gitRoot(start) {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

function globalRoot(agent, home, env) {
  if (agent === 'opencode') return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode', 'skills');
  return join(home, '.agents', 'skills');
}

const isDir = (path) => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};
// lstat: a symlink (even a broken one) is a name taken by someone else, never followed.
const taken = (path) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};
// The marker counts only as a plain file: a `.canonspec-skill` folder or link in someone's own
// skill folder must not make it ours.
const isFile = (path) => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};
const isMarked = (folder) => isDir(folder) && isFile(join(folder, MARKER));

// The real path `path` will have: realpath of its nearest existing ancestor plus the segments below.
function realPlanned(path) {
  let head = path;
  const rest = [];
  for (;;) {
    try {
      return join(realpathSync(head), ...rest.reverse());
    } catch {
      const up = dirname(head);
      if (up === head) return path;
      rest.push(basename(head));
      head = up;
    }
  }
}

/** The skills folder must be a plain folder (or not exist yet). A symlink is refused: install
 * would write through it (`.agents/skills -> .claude/skills` is a common setup, and .claude/skills
 * is never a target) and remove would not see what it wrote. */
function checkRoot(root) {
  const real = realPlanned(root);
  const parts = real.split(sep).filter(Boolean);
  if (parts.length >= 2 && parts.at(-2) === '.claude' && parts.at(-1) === 'skills' && real !== root) {
    throw new SkillsError(`${shown(root)} resolves to ${shown(real)} through a symlink; Canonspec never writes into .claude/skills (Claude Code uses the plugin). Pass --dir or remove the link.`, 2);
  }
  let stat;
  try {
    stat = lstatSync(root);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) {
    throw new SkillsError(`${shown(root)} is a symlink; Canonspec only writes into a plain folder. Pass --dir or replace the link with a folder.`, 2);
  }
  if (!stat.isDirectory()) throw new SkillsError(`${shown(root)} is not a folder; move that file away or pass --dir.`, 2);
}

// A free name in `root` for a temporary copy of skill `name` (dot-prefixed: no agent loads it).
const besides = (root, name, kind) => join(root, `.${name}.canonspec-${kind}-${process.pid}-${Date.now().toString(36)}`);

/** Copies `from` to `root/name` with the marker: into a temporary sibling first, then renamed into
 * place, so a failed copy never leaves half a skill and an existing marked folder is replaced
 * whole (no file the new version dropped stays behind). */
function writeSkill(from, root, name, version) {
  const dest = join(root, name);
  const tmp = besides(root, name, 'new');
  try {
    cpSync(from, tmp, { recursive: true });
    writeFileSync(join(tmp, MARKER), `${JSON.stringify({ version })}\n`);
    if (taken(dest)) {
      const old = besides(root, name, 'old');
      renameSync(dest, old);
      try {
        renameSync(tmp, dest);
      } catch (err) {
        renameSync(old, dest);
        throw err;
      }
      rmSync(old, { recursive: true, force: true });
    } else {
      renameSync(tmp, dest);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const shown = (path) => path.split(sep).join('/');

/** Runs `skills install|remove`; returns the exit code (0, or 2 when a folder was not ours). */
export function runSkills({ action, agent, global = false, dir, cwd, home, env = {}, source, version, print = console.log }) {
  if (action !== 'install' && action !== 'remove') throw usage(action ? `unknown action ${action}` : 'install or remove?');
  if (!agent) throw usage('--agent is required');
  if (!Object.hasOwn(AGENT_DIRS, agent)) throw usage(`unknown --agent ${agent}`);
  if (global && dir !== undefined) throw usage('--global and --dir cannot be used together');

  const project = global ? null : resolve(cwd, dir ?? gitRoot(cwd) ?? cwd);
  const root = global ? globalRoot(agent, home, env) : join(project, ...AGENT_DIRS[agent].project.split('/'));
  checkRoot(root);
  const existing = isDir(root) ? readdirSync(root).filter((name) => !name.startsWith('.')) : [];

  if (action === 'remove') {
    const ours = existing.filter((name) => isMarked(join(root, name)));
    if (!ours.length) {
      print(`nothing to remove in ${shown(root)}`);
      return 0;
    }
    for (const name of ours) {
      rmSync(join(root, name), { recursive: true, force: true });
      print(`removed: ${shown(join(root, name))}`);
    }
    return 0;
  }

  const from = source ?? skillsSource();
  const skills = readdirSync(from)
    .filter((name) => existsSync(join(from, name, 'SKILL.md')))
    .sort();
  mkdirSync(root, { recursive: true });
  let refused = false;
  for (const name of skills) {
    const dest = join(root, name);
    if (taken(dest) && !isMarked(dest)) {
      print(`skipped: ${name} (not written by Canonspec)`);
      refused = true;
      continue;
    }
    writeSkill(join(from, name), root, name, version);
    print(`written: ${shown(dest)}`);
  }
  // A marked folder for a skill this version no longer ships would stay loaded by the agent.
  for (const name of existing.filter((n) => !skills.includes(n) && isMarked(join(root, n)))) {
    rmSync(join(root, name), { recursive: true, force: true });
    print(`removed: ${shown(join(root, name))} (no longer shipped)`);
  }
  if (refused) print('Move or rename the skipped folders, then run the same command again to install those skills.');
  if (project) {
    print(`The folders in ${shown(relative(project, root))}/ can be committed with the code or git-ignored, as the team prefers; run this command again to update them.`);
  }
  return refused ? 2 : 0;
}

/** `skills` from a parsed command line (positional `args`, `flags`): the shared front of the
 * canonspec and canonspec-sync commands. */
export function runSkillsCommand({ args, flags, ...rest }) {
  const unknown = Object.keys(flags).find((name) => !['agent', 'global', 'dir'].includes(name));
  if (unknown !== undefined) throw usage(`unknown option --${unknown} for skills`);
  if (args.length > 1) throw usage(`unexpected argument ${args[1]}`);
  if (flags.agent === true) throw usage('--agent needs a value');
  if (flags.dir === true) throw usage('--dir needs a value');
  return runSkills({ ...rest, action: args[0], agent: flags.agent, global: Boolean(flags.global), dir: flags.dir });
}
