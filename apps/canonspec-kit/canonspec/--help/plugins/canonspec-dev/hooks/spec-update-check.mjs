#!/usr/bin/env node
// Stop hook for canonspec-dev: when the agent is about to finish a turn after
// changing app code, and has not written the Canonspec spec since, block the
// stop once and ask it to update the spec (or say why no spec change is
// needed). It runs only in a repository with .canonspec.json, in the same
// directories the session-start hook looks at.
//
// Changed files come from git (files in commits since the window start, plus
// working tree changes), counted only when the file's mtime (for a removed
// file, its nearest existing folder's mtime) is after the window start, so a
// commit made after a spec write does not count an edit made before it. They
// do not come from Edit/Write calls in the transcript: subagents edit files too, and their calls are not in the main
// transcript. Spec writes are read from the main transcript and from the
// subagent transcripts, so a spec written by a subagent counts.
//
// The hook blocks at most once per stop (stop_hook_active) and remembers when
// it last blocked (a state file in the temp folder), so the same changes never
// trigger it twice. Run as a SessionStart hook on a resume, it records the
// resume time in the same file: a resumed transcript starts at the old run, and
// changes made between the runs are not this run's work. It holds off while a
// todo list still has open items. It fails open: any error, missing file or
// unexpected input lets the stop go.
//
// Turn it off for a repository with "specUpdateCheck": false in .canonspec.json.
//
// No dependencies: Node built-ins only.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BLOCK_MARKER = 'Canonspec spec check:';

export const SPEC_WRITE_TOOLS = new Set(
  [
    'write_screen_spec',
    'create_spec_item',
    'update_spec_item',
    'create_section',
    'create_screen',
    'create_shared_spec',
    'link_shared_spec',
    'create_acceptance_criteria',
    'update_acceptance_criterion',
    'delete_acceptance_criterion',
    'set_screen_fixture',
    'delete_spec_item',
    'update_shared_spec',
    'add_node_comment',
  ].map((name) => `mcp__spec-tool__${name}`),
);

const MAX_LISTED_FILES = 5;

/** Run git in root and return stdout as text. Throws on failure or timeout. */
export function gitRun(args, root) {
  return execFileSync('git', args, {
    cwd: root,
    timeout: 5000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * Walk up from cwd. The first .canonspec.json found, up to and including the
 * first folder that has .git, turns the check on. Returns the git root (the
 * folder with .git) and the parsed config, or null.
 */
export function findRepo(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return null;
  let dir = resolve(cwd);
  let configFile = null;
  for (;;) {
    if (!configFile && existsSync(join(dir, '.canonspec.json'))) configFile = join(dir, '.canonspec.json');
    if (existsSync(join(dir, '.git'))) break;
    // Past .canonspec.json the walk only looks for the git root.
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  if (!configFile) return null;
  let config;
  try {
    config = JSON.parse(readFileSync(configFile, 'utf8'));
  } catch {
    return null;
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  return { root: dir, config, configDir: dirname(configFile) };
}

/** JSONL file → parsed lines. Unparsable lines are skipped; a missing file gives []. */
export function readEntries(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const entries = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object') entries.push(entry);
    } catch {
      // skip
    }
  }
  return entries;
}

function entryMs(entry) {
  if (typeof entry?.timestamp !== 'string') return null;
  const ms = Date.parse(entry.timestamp);
  return Number.isFinite(ms) ? ms : null;
}

function contentBlocks(entry) {
  const content = entry?.message?.content;
  return Array.isArray(content) ? content.filter((b) => b && typeof b === 'object') : [];
}

function toolUses(entry) {
  if (entry?.type !== 'assistant') return [];
  return contentBlocks(entry).filter((b) => b.type === 'tool_use' && typeof b.name === 'string');
}

function toolResults(entry) {
  if (entry?.type !== 'user') return [];
  return contentBlocks(entry).filter((b) => b.type === 'tool_result' && typeof b.tool_use_id === 'string');
}

/** Earliest timestamp in the transcript. */
export function sessionStartMs(entries) {
  let min = null;
  for (const entry of entries) {
    const ms = entryMs(entry);
    if (ms !== null && (min === null || ms < min)) min = ms;
  }
  return min;
}

/** Latest timestamp of a spec write call whose result came back without error. */
export function lastSpecWriteMs(entries) {
  const results = new Map();
  for (const entry of entries) {
    for (const r of toolResults(entry)) results.set(r.tool_use_id, r.is_error === true);
  }
  let max = null;
  for (const entry of entries) {
    const ms = entryMs(entry);
    if (ms === null) continue;
    for (const use of toolUses(entry)) {
      if (!SPEC_WRITE_TOOLS.has(use.name)) continue;
      if (results.get(use.id) !== false) continue; // no result yet, or an error
      if (max === null || ms > max) max = ms;
    }
  }
  return max;
}

function resultText(result) {
  const c = result?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n');
  return '';
}

/** Task id from a TaskCreate result: JSON with an id, "#<id>", or "id <id>" text. */
function createdTaskId(result) {
  const text = resultText(result);
  try {
    const parsed = JSON.parse(text);
    const id = parsed?.task?.id ?? parsed?.id ?? parsed?.taskId;
    if (id !== undefined && id !== null) return String(id);
  } catch {
    // not JSON
  }
  // Only "#<id>" or an explicit "id <id>" / "id: <id>"; anything else is
  // skipped, so a wording like "Task created" never becomes an id.
  const m = /#([A-Za-z0-9_-]+)/.exec(text) ?? /\bid\b[:\s]+#?([A-Za-z0-9_-]+)/i.exec(text);
  return m ? m[1] : null;
}

/**
 * True when the agent's own todo list still has open items: the latest
 * TodoWrite has a todo that is not completed, or a task made with TaskCreate
 * was last seen in a status other than completed. Best effort; unknown shapes
 * are ignored.
 */
export function workInProgress(entries) {
  let latestTodos = null;
  const tasks = new Map();
  const createCalls = new Map(); // tool_use id → initial status
  for (const entry of entries) {
    for (const use of toolUses(entry)) {
      const inp = use.input;
      if (use.name === 'TodoWrite' && Array.isArray(inp?.todos)) {
        latestTodos = inp.todos;
      } else if (use.name === 'TaskCreate' && typeof use.id === 'string') {
        createCalls.set(use.id, typeof inp?.status === 'string' ? inp.status : 'pending');
      } else if (use.name === 'TaskUpdate' && inp && (typeof inp.taskId === 'string' || typeof inp.taskId === 'number')) {
        if (typeof inp.status === 'string') tasks.set(String(inp.taskId), inp.status);
      }
    }
    for (const result of toolResults(entry)) {
      if (!createCalls.has(result.tool_use_id) || result.is_error === true) continue;
      const id = createdTaskId(result);
      if (id !== null && !tasks.has(id)) tasks.set(id, createCalls.get(result.tool_use_id));
    }
  }
  if (latestTodos && latestTodos.some((t) => t && typeof t === 'object' && t.status !== 'completed')) return true;
  for (const status of tasks.values()) {
    if (status !== 'completed' && status !== 'deleted') return true;
  }
  return false;
}

const NON_APP_DIRS = new Set(['design', 'docs', 'test', 'tests', '__tests__', 'spec', 'e2e']);
const NON_APP_NAMES = [/\.(test|spec)\.[^.]+$/, /_test\.[^.]+$/, /^test_.*\.py$/, /Test\.php$/];
const NON_APP_EXTS = ['.md', '.mdx', '.txt'];
const LOCKFILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'composer.lock',
  'Gemfile.lock',
  'poetry.lock',
  'Cargo.lock',
  'go.sum',
]);

/**
 * The config's designDir and qaDir (relative to the folder of .canonspec.json)
 * as folders relative to the git root, / separators. A folder outside the
 * repository, or the repository root itself, is left out.
 */
export function configSkipDirs(repo) {
  const dirs = [];
  for (const field of ['designDir', 'qaDir']) {
    const value = repo?.config?.[field];
    if (typeof value !== 'string' || !value.trim()) continue;
    const rel = relative(repo.root, resolve(repo.configDir ?? repo.root, value.replaceAll('\\', '/')));
    if (!rel || rel.startsWith('..') || resolve(rel) === rel) continue;
    dirs.push(rel.split(sep).join('/'));
  }
  return dirs;
}

/**
 * True for a path (relative to the git root, / separators) that is app code.
 * skipDirs: more folders (relative to the git root) whose files are not app code.
 */
export function isAppFile(relPath, skipDirs = []) {
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length === 0) return false;
  if (skipDirs.some((d) => relPath === d || relPath.startsWith(`${d}/`))) return false;
  if (parts.some((p) => p.startsWith('.'))) return false;
  const name = parts[parts.length - 1];
  if (parts.slice(0, -1).some((p) => NON_APP_DIRS.has(p))) return false;
  if (NON_APP_NAMES.some((re) => re.test(name))) return false;
  const lower = name.toLowerCase();
  if (NON_APP_EXTS.some((ext) => lower.endsWith(ext))) return false;
  if (LOCKFILES.has(name)) return false;
  return true;
}

/**
 * A removed file has no mtime, but removing it updates its folder's mtime.
 * True when the nearest folder of relPath that still exists (up to root)
 * changed after sinceMs, so a deletion counts once, inside the window.
 */
function removedSince(root, relPath, sinceMs) {
  let dir = dirname(join(root, relPath));
  for (;;) {
    try {
      return statSync(dir).mtimeMs > sinceMs;
    } catch {
      // folder gone too: look one level up
    }
    if (resolve(dir) === resolve(root)) return false;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

/** True when the file at relPath changed after sinceMs: its mtime, or for a removed file its folder's. */
function changedSince(root, relPath, sinceMs) {
  try {
    return statSync(join(root, relPath)).mtimeMs > sinceMs;
  } catch {
    return removedSince(root, relPath, sinceMs);
  }
}

/**
 * App files changed since sinceMs: in a commit made since then (git log), or
 * changed in the working tree (git status), and in both cases with an mtime
 * after sinceMs (a deleted file counts when its nearest existing folder changed
 * after it). A commit does not touch mtimes, so an edit made before sinceMs and
 * committed after it does not count. Sorted, unique, filtered by isAppFile.
 */
export function changedAppFiles(root, sinceMs, run = gitRun, skipDirs = []) {
  const files = new Set();

  let log = '';
  try {
    // A coarse prefilter: a commit is never older than the edits in it. One
    // second earlier, since --since has whole seconds; mtime decides below.
    // --no-renames: a rename is listed as its removed source and its new path,
    // since git mv keeps the mtime and only the source's folder shows the change.
    const sec = Math.floor(sinceMs / 1000) - 1;
    log = run(['log', `--since=@${sec}`, '--no-renames', '--name-only', '--format=', '-z'], root);
  } catch {
    // A repository with no commit yet has no log; the working tree still counts.
  }
  for (const path of log.split('\0')) {
    const p = path.trim();
    if (p && changedSince(root, p, sinceMs)) files.add(p);
  }

  // Throws on failure: not a usable repository, the caller fails open.
  const status = run(['status', '--porcelain=v1', '-z', '--untracked-files=all'], root);
  const fields = status.split('\0');
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (field.length < 4) continue;
    const xy = field.slice(0, 2);
    const path = field.slice(3);
    // A rename or copy is followed by its source path in the next field; a
    // rename source is gone from the working tree, like a deleted file.
    if (xy[0] === 'R' || xy[0] === 'C') {
      const source = fields[++i];
      if (xy[0] === 'R' && source && removedSince(root, source, sinceMs)) files.add(source);
    }
    if (xy.includes('D')) {
      if (removedSince(root, path, sinceMs)) files.add(path);
      continue;
    }
    try {
      if (statSync(join(root, path)).mtimeMs > sinceMs) files.add(path);
    } catch {
      // gone between status and stat
    }
  }

  return [...files].filter((f) => isAppFile(f, skipDirs)).sort();
}

export function defaultStateDir() {
  return join(tmpdir(), 'canonspec-kit-stop');
}

function stateFilePath(stateDir, sessionId) {
  return join(stateDir, `${String(sessionId).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
}

/** The session's state file as { lastBlockAt?, resumedAt? }, finite numbers only. */
function readState(file) {
  const state = {};
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    for (const key of ['lastBlockAt', 'resumedAt']) if (Number.isFinite(saved?.[key])) state[key] = saved[key];
  } catch {
    // no state yet
  }
  return state;
}

function writeState(stateDir, file, state) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(file, JSON.stringify(state));
}

/** SessionStart with source "resume": remember when this run began. Anything
 * else is ignored. Never throws. */
export function recordResume({ input, now = Date.now(), stateDir = defaultStateDir() }) {
  try {
    if (!input || typeof input !== 'object' || input.source !== 'resume') return;
    const sessionId = input.session_id;
    if (typeof sessionId !== 'string' || !sessionId) return;
    const file = stateFilePath(stateDir, sessionId);
    writeState(stateDir, file, { ...readState(file), resumedAt: now });
  } catch {
    // fail open
  }
}

function subagentEntries(transcriptPath, sessionId) {
  const dir = join(dirname(transcriptPath), String(sessionId), 'subagents');
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => n.endsWith('.jsonl')).flatMap((n) => readEntries(join(dir, n)));
}

function formatFiles(files) {
  const shown = files.slice(0, MAX_LISTED_FILES).join(', ');
  const more = files.length - MAX_LISTED_FILES;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

const ALLOW = Object.freeze({ block: false });

/** The whole rule. Any error allows the stop. */
export function decide({ input, now = Date.now(), stateDir = defaultStateDir(), run = gitRun }) {
  try {
    if (!input || typeof input !== 'object') return { ...ALLOW };
    if (input.stop_hook_active) return { ...ALLOW };

    const repo = findRepo(input.cwd);
    if (!repo || repo.config.specUpdateCheck === false) return { ...ALLOW };

    const transcriptPath = input.transcript_path;
    const sessionId = input.session_id;
    if (typeof transcriptPath !== 'string' || !transcriptPath) return { ...ALLOW };
    if (typeof sessionId !== 'string' || !sessionId) return { ...ALLOW };

    const main = readEntries(transcriptPath);
    const all = main.concat(subagentEntries(transcriptPath, sessionId));

    const start = sessionStartMs(main);
    if (start === null) return { ...ALLOW };
    const stateFile = stateFilePath(stateDir, sessionId);
    const state = readState(stateFile);
    const windowStart = Math.max(start, lastSpecWriteMs(all) ?? start, state.lastBlockAt ?? start, state.resumedAt ?? start);

    if (workInProgress(main)) return { ...ALLOW };

    const files = changedAppFiles(repo.root, windowStart, run, configSkipDirs(repo));
    if (files.length === 0) return { ...ALLOW };

    writeState(stateDir, stateFile, { ...state, lastBlockAt: now });

    return {
      block: true,
      reason:
        `${BLOCK_MARKER} app code changed since the spec was last written (${formatFiles(files)}). ` +
        'Before you finish, update the spec of the screens this changes, with a reason taken from the request ' +
        '(canonspec-dev:spec-drift-guard has the rules), or reply with one line starting "No spec change:" and why.',
    };
  } catch {
    return { ...ALLOW };
  }
}

async function main() {
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (input?.hook_event_name === 'SessionStart') {
      recordResume({ input });
    } else {
      const result = decide({ input });
      if (result.block) process.stdout.write(JSON.stringify({ decision: 'block', reason: result.reason }));
    }
  } catch {
    // fail open
  }
  process.exitCode = 0;
}

// Run main() only when this file is executed, not when a test imports it.
// realpath: Node resolves symlinks for import.meta.url but not in argv[1].
function isEntryPoint() {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) main();
