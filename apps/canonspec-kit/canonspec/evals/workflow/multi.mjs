// The multi-session benchmark's plumbing (scenario M1, kind "multi-session"): the simulated person's
// persona per session, a snapshot of the code, the agent's auto-memory and (kit) the spec at each
// phase end, and the account pin: every turn of a run uses the same Claude account, so its auto-memory
// carries from session to session.
//
// The pin: the account shim (~/php/kit-trials/workflow/acct/bin/claude) reads $WFB_ACCOUNT_PIN. A
// missing pin file is written with the current account (name, then config dir; empty for ~/.claude) on
// the run's first `claude` call; later calls use the account it names, whatever acct/current says.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { listMemory, memoryDirOf, memoryUsable } from './memory.mjs';

// run.mjs SPEC_EXPORT (not imported: run.mjs imports this file).
export const PHASE_SPEC_EXPORT = 'spec-export';

const writeJson = (f, o) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(o, null, 2) + '\n'); };
// COPYFILE_DISABLE: macOS tar adds no ._ files for extended attributes.
const tarEnv = () => ({ ...process.env, COPYFILE_DISABLE: '1' });
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });

// ---- persona ---------------------------------------------------------------------------------------

// runLifecycle's deps.personaFor: the person in session phase.phase knows only that session's book
// entries (persona.book: [{ id, session, text }]), told when asked (ifAsked), and has the phase's own
// decisions on top of the shared ones. The book itself is never shown.
export function personaForSession(persona, phase) {
  const { book = [], ...rest } = persona;
  return {
    ...rest,
    decisions: [...(rest.decisions ?? []), ...(phase.decisions ?? [])],
    ifAsked: book.filter((b) => b.session === phase.phase).map((b) => b.text),
  };
}

// ---- account pin -----------------------------------------------------------------------------------

// Kept outside the run dir: a fresh init removes the run dir, and the pin must still be found (and reset).
export const pinFileOf = (root, label, runName) => join(root, label, '.accounts', runName);

// { name, configDir } (configDir null: ~/.claude), or null without a pin file.
export function readPin(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return null; }
  const [name = '', configDir = ''] = text.split('\n');
  return name.trim() ? { name: name.trim(), configDir: configDir.trim() || null } : null;
}

// The config dir whose memory the run uses: the pinned account's, else the environment's.
const accountOf = (pinFile, env) => {
  const pin = readPin(pinFile);
  return pin ? { account: pin.name, configDir: pin.configDir } : { account: null, configDir: env.CLAUDE_CONFIG_DIR || null };
};

// A fresh start: the repository's auto-memory under the pinned config dir (if any) and the
// environment's goes, then the pin file, so the run starts with no memory and pins the account anew.
// Returns the memory folders that were there and were removed.
export function resetRunMemory({ repoDir, pinFile, env = process.env, rm = rmSync }) {
  const pin = readPin(pinFile);
  const dirs = [...new Set([...(pin ? [memoryDirOf(pin.configDir, repoDir)] : []), memoryDirOf(env.CLAUDE_CONFIG_DIR || null, repoDir)])];
  const removed = dirs.filter((d) => existsSync(d));
  for (const d of removed) rm(d, { recursive: true, force: true });
  rm(pinFile, { force: true });
  return removed;
}

// The server deps with WFB_ACCOUNT_PIN in the agent's environment (not a CLAUDE_ name: claudeChildEnv
// keeps it).
export function withAccountPin(server, pinFile) {
  return { ...server, agentEnv: () => ({ ...server.agentEnv(), WFB_ACCOUNT_PIN: pinFile }) };
}

const unusable = (who, configDir) => new Error(`${who} keeps its Claude data in ${configDir ?? '~/.claude'}, whose projects folder is a symlink: Claude Code does not write auto-memory under a symlinked projects folder, so this run would measure no memory. Use an account with a real config dir (a real <config dir>/projects folder).`);

// runLifecycle's deps.prepareStart for a multi-session run: refuses (throws, so the run stops with
// "setup: start:") when the environment's config dir or the pinned one cannot hold auto-memory
// (memoryUsable); else resets the run's memory and pin (resetRunMemory), then prepares the start.
export function multiPrepareStart(prepare, { pinFile, env = process.env, reset = resetRunMemory }) {
  return async (a) => {
    if (env.CLAUDE_CONFIG_DIR && !memoryUsable(env.CLAUDE_CONFIG_DIR)) throw unusable('CLAUDE_CONFIG_DIR', env.CLAUDE_CONFIG_DIR);
    const pin = readPin(pinFile);
    if (pin && !memoryUsable(pin.configDir)) throw unusable(`the pinned account ${pin.name} (${pinFile})`, pin.configDir);
    reset({ repoDir: a.repoDir, pinFile, env });
    return prepare(a);
  };
}

// ---- per-phase snapshots ---------------------------------------------------------------------------

// Every worktree of the repository: [{ wi, root, branch, head }] in git's order.
function worktreesOf(repoDir) {
  const out = [];
  for (const block of git(repoDir, 'worktree', 'list', '--porcelain').split('\n\n')) {
    const root = block.match(/^worktree (.+)$/m)?.[1];
    if (root) out.push({ wi: out.length, root, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null, head: block.match(/^HEAD (\w+)$/m)?.[1] ?? null });
  }
  return out;
}

// <pdir>/code.tgz: each worktree's tracked and untracked, not ignored files (no node_modules) under
// <wi>/; <pdir>/code.json: the worktrees. Overwrites both.
function snapshotCode(repoDir, pdir) {
  const trees = worktreesOf(repoDir);
  const work = mkdtempSync(join(tmpdir(), 'wfb-code-'));
  try {
    const stage = join(work, 'stage');
    for (const w of trees) {
      const dest = join(stage, String(w.wi));
      mkdirSync(dest, { recursive: true });
      if (!existsSync(w.root)) continue;
      const files = [...new Set(git(w.root, 'ls-files', '-co', '--exclude-standard', '-z').split('\0').filter(Boolean))]
        .filter((rel) => !rel.endsWith('/') && !rel.split('/').includes('node_modules'))
        .filter((rel) => { try { const st = lstatSync(join(w.root, rel)); return st.isFile() || st.isSymbolicLink(); } catch { return false; } });
      if (!files.length) continue;
      const list = join(work, `${w.wi}.list`);
      writeFileSync(list, files.join('\0') + '\0');
      const tar = join(work, `${w.wi}.tar`);
      execFileSync('tar', ['-cf', tar, '-C', w.root, '--null', '-T', list], { stdio: ['ignore', 'ignore', 'pipe'], env: tarEnv() });
      execFileSync('tar', ['-xf', tar, '-C', dest], { stdio: ['ignore', 'ignore', 'pipe'], env: tarEnv() });
    }
    const out = join(work, 'code.tgz');
    execFileSync('tar', ['-czf', out, '-C', stage, ...trees.map((w) => String(w.wi))], { stdio: ['ignore', 'ignore', 'pipe'], env: tarEnv() });
    mkdirSync(pdir, { recursive: true });
    renameSync(out, join(pdir, 'code.tgz'));
  } finally { rmSync(work, { recursive: true, force: true }); }
  writeJson(join(pdir, 'code.json'), trees);
  return trees;
}

// <pdir>/memory/: a copy of the run's auto-memory folder (the pinned account's, else the
// environment's); <pdir>/memory.json: { account, configDir, files }. Replaces both.
function snapshotMemory(repoDir, pdir, pinFile, env) {
  const { account, configDir } = accountOf(pinFile, env);
  const src = memoryDirOf(configDir, repoDir);
  const dest = join(pdir, 'memory');
  rmSync(dest, { recursive: true, force: true });
  if (existsSync(src)) cpSync(src, dest, { recursive: true }); else mkdirSync(dest, { recursive: true });
  const rec = { account, configDir, files: listMemory(src) };
  writeJson(join(pdir, 'memory.json'), rec);
  return rec;
}

// runLifecycle's deps.afterPhase for a multi-session run: the phase's code, memory and (kit) spec
// export (exportSpec(projectId, outDir): exportOnce, so a resumed phase-end does not export again; a
// throw stops the run). Safe to repeat.
export function multiAfterPhase({ arm, pinFile, exportSpec, env = process.env }) {
  return async ({ pdir, repoDir, projectId }) => {
    snapshotCode(repoDir, pdir);
    snapshotMemory(repoDir, pdir, pinFile, env);
    if (arm === 'kit') await exportSpec(projectId, join(pdir, PHASE_SPEC_EXPORT));
  };
}
