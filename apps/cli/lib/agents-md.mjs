// `canonspec agents-md`: writes a short Canonspec guidance block between markers into the
// repository's CLAUDE.md and AGENTS.md, so any coding agent reads the spec before it answers or
// changes behaviour. Text outside the markers is never touched.
//
// Shipped in the canonspec-sync package as well, so it may import only node: built-ins.
import { existsSync, lstatSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const START_MARK = '<!-- canonspec:start -->';
export const END_MARK = '<!-- canonspec:end -->';

export const AGENTS_BLOCK = `## Canonspec

The steps below apply only when the \`spec-tool\` MCP server (Canonspec) is connected in this session. Without it, ignore this section.

Canonspec holds the spec of each screen in this app: what it shows, its rules, and how they changed.

- **Questions** about what a screen does, its rules, or how it worked before and why it changed: read the spec first (\`get_screen_spec\`; for history, \`list_screen_versions\` and \`diff_screen_spec\` when the server has them). Use code and git only for what the spec does not answer, and say which source each part of the answer came from.
- **Before changing behaviour** on a screen: read its spec.
- **After changing behaviour**: update that screen's spec in the same session, with a \`reason\` taken from the request when the write tool accepts one. This includes behaviour the spec never mentioned. If no spec change is needed, reply with one line starting \`No spec change:\` and why.
- \`.canonspec/spec/\`, if present, is a generated read-only copy: never edit it.
- If the \`canonspec-dev\` plugin is installed, its skills cover the details (\`spec-grounding\`, \`spec-drift-guard\`, \`spec-audit\`); the \`canonspec\` plugin covers writing the spec and QA.

<!-- Written by \`canonspec agents-md\`; edit outside the canonspec markers. -->`;

// A refusal that stops before any file is written; exit code 2.
export class AgentsMdError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AgentsMdError';
    this.exitCode = 2;
  }
}

// Returns the marker positions, or null when the text has none. Throws when they are broken.
function findMarkers(text) {
  const start = text.indexOf(START_MARK);
  const end = text.indexOf(END_MARK);
  if (start === -1 && end === -1) return null;
  const broken = start === -1 || end === -1
    || start !== text.lastIndexOf(START_MARK) || end !== text.lastIndexOf(END_MARK) || end < start;
  if (broken) {
    throw new AgentsMdError(`unbalanced ${START_MARK} / ${END_MARK} markers; fix them by hand and run again`);
  }
  return { start, end: end + END_MARK.length };
}

const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
const render = (block, eol) => START_MARK + eol + block.replace(/\n/g, eol) + eol + END_MARK;

// Returns the file text with the block in place: replaced between existing markers, else appended
// after one blank line. `null` means the file does not exist yet.
export function applyBlock(text, block = AGENTS_BLOCK) {
  if (text === null) return render(block, '\n') + '\n';
  const eol = eolOf(text);
  const found = findMarkers(text);
  if (found) return text.slice(0, found.start) + render(block, eol) + text.slice(found.end);
  const head = text.replace(/(\r?\n[ \t]*)+$/, '');
  return (head === '' ? '' : head + eol + eol) + render(block, eol) + eol;
}

// Removes the markers, the block and the blank line applyBlock added before them.
export function removeBlock(text) {
  const found = findMarkers(text);
  if (!found) return text;
  const eol = eolOf(text);
  let before = text.slice(0, found.start);
  let after = text.slice(found.end);
  if (after.startsWith(eol)) after = after.slice(eol.length);
  if (before.endsWith(eol + eol)) before = before.slice(0, -eol.length);
  return before + after;
}

export function blockState(text, block = AGENTS_BLOCK) {
  if (text === null) return 'missing';
  const found = findMarkers(text);
  if (!found) return 'missing';
  return text.slice(found.start, found.end) === render(block, eolOf(text)) ? 'current' : 'outdated';
}

// Walks up to the first folder that contains .git (a folder, or a file in worktrees).
export function findGitRoot(startDir) {
  const start = resolve(startDir);
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) break;
  }
  throw new AgentsMdError(`not inside a git repository: ${start}`);
}

// CLAUDE.md that already points at AGENTS.md needs no block of its own.
export function targetFiles(root) {
  const claude = join(root, 'CLAUDE.md');
  try {
    if (lstatSync(claude).isSymbolicLink() && resolve(root, readlinkSync(claude)) === join(root, 'AGENTS.md')) {
      return ['AGENTS.md'];
    }
    if (readFileSync(claude, 'utf8').split(/\r?\n/).some((line) => line.trim() === '@AGENTS.md')) return ['AGENTS.md'];
  } catch {
    // Missing or unreadable: treat it as an ordinary file.
  }
  return ['CLAUDE.md', 'AGENTS.md'];
}

function readOrNull(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new AgentsMdError(`cannot read ${path}: ${err.code ?? err.message}`);
  }
}

function isSymlink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

// Returns the exit code. Every file is read and checked before any is written.
export function runAgentsMd({ cwd, dir, check = false, remove = false, print }) {
  if (check && remove) throw new AgentsMdError('--check and --remove cannot be combined');
  const root = findGitRoot(dir ? resolve(cwd, dir) : cwd);
  // Removing looks at both files: a block written before CLAUDE.md imported @AGENTS.md is still
  // there. A symlinked CLAUDE.md is never followed; it is AGENTS.md or someone else's file.
  const names = remove
    ? ['CLAUDE.md', 'AGENTS.md'].filter((n) => !isSymlink(join(root, n)))
    : targetFiles(root);
  const files = names.map((name) => {
    const path = join(root, name);
    const before = readOrNull(path);
    const state = blockState(before);
    const after = remove ? (before === null ? null : removeBlock(before)) : check ? before : applyBlock(before);
    return { name, path, before, state, after };
  });

  if (check) {
    for (const f of files) print(`${f.state}: ${f.name}`);
    return files.every((f) => f.state === 'current') ? 0 : 1;
  }
  for (const f of files) {
    const changed = f.after !== f.before;
    if (changed) writeFileSync(f.path, f.after);
    print(`${changed ? (remove ? 'removed' : f.before === null ? 'created' : 'updated') : 'unchanged'}: ${f.name}`);
  }
  return 0;
}
