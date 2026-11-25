// `canonspec tools`, `call` and `brief`: an agent's generic way into the server's operations.
// `tools` lists them (or describes one), `call` runs one with JSON arguments, `brief` prints the
// linked projects' state (get_project_brief) and is what the kit's SessionStart hook runs.
//
// Shipped on its own in the canonspec-sync package, so it may import only node: built-ins,
// mcp-http.mjs and sync.mjs, never anything else from the CLI.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { McpHttpError, callMcpToolResult, listMcpTools, resultText } from './mcp-http.mjs';
import { SyncError, findRepoConfig } from './sync.mjs';

export const TOOLS_USAGE = 'Usage: canonspec tools [<name>] [--json]';
export const CALL_USAGE = 'Usage: canonspec call <name> [<json> | @<file> | -] [--out <file>] [--json]';
export const BRIEF_USAGE = 'Usage: canonspec brief [--json] [--quiet]';

// A slow operation (an export of a large project, a big checklist) may take minutes.
export const CALL_TIMEOUT_MS = 300_000;
// `brief --quiet` runs in a session hook: everything, connecting included, fits in this.
export const QUIET_BRIEF_MS = 4_000;

/** A command that cannot run; `exitCode` 1 is a usage error, 2 a server or business error. */
export class CommandError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'CommandError';
    this.exitCode = exitCode;
  }
}

/** `--name value` / `--name=value` for the names in `valueFlags`, `--name` (true) for any other;
 * everything else is positional. Throws a CommandError when a value is missing. */
export function parseCommandLine(argv, valueFlags = []) {
  const flags = {};
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      args.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!valueFlags.includes(name)) {
      flags[arg.slice(2)] = true;
      continue;
    }
    const value = eq === -1 ? argv[i + 1] : arg.slice(eq + 1);
    if (value === undefined || value === '' || (eq === -1 && value.startsWith('--'))) throw new CommandError(`--${name} needs a value`);
    flags[name] = value;
    if (eq === -1) i++;
  }
  return { flags, args };
}

/** Throws a usage error for a flag not in `allowed`. */
export function checkFlags(flags, allowed, command) {
  const unknown = Object.keys(flags).find((name) => !allowed.includes(name));
  if (unknown !== undefined) throw new CommandError(`unknown option --${unknown} for ${command}`);
}

/** The nearest .canonspec.json's { root, config }, or null when there is none (an invalid one
 * still throws). */
export function optionalRepoConfig(cwd) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.canonspec.json'))) return findRepoConfig(dir);
    if (dirname(dir) === dir) return null;
  }
}

// Turns what a run threw into the exit code, printing the message. Anything that is not a
// command, config or server failure is a bug and is thrown on.
function failure(err, command, printError, usage) {
  if (err instanceof CommandError) {
    printError(`canonspec ${command}: ${err.message}`);
    if (err.exitCode === 1 && usage) printError(usage);
    return err.exitCode;
  }
  if (err instanceof SyncError || err instanceof McpHttpError) {
    printError(`canonspec ${command}: ${err.message}`);
    return 2;
  }
  throw err;
}

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** A tool's short title: its title, else its annotations' title, else its description's first sentence. */
export function toolTitle(tool) {
  const title = oneLine(tool.title ?? tool.annotations?.title);
  if (title) return title;
  const description = oneLine(tool.description);
  const end = description.search(/[.!?](\s|$)/);
  return end === -1 ? description : description.slice(0, end + 1);
}

/** One line per tool, `name — title`, sorted by name. */
export function formatToolList(tools) {
  return [...tools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((tool) => {
      const title = toolTitle(tool);
      return title ? `${tool.name} — ${title}` : tool.name;
    });
}

function typeLabel(schema) {
  if (!schema || typeof schema !== 'object') return 'any';
  if (Object.hasOwn(schema, 'const')) return JSON.stringify(schema.const);
  if (Array.isArray(schema.enum)) return schema.enum.map((v) => JSON.stringify(v)).join(' | ');
  const union = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(union)) return [...new Set(union.map(typeLabel))].join(' | ');
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.includes('array')) {
    const item = typeLabel(schema.items);
    return [`array of ${item.includes(' | ') ? `(${item})` : item}`, ...types.filter((t) => t !== 'array')].join(' | ');
  }
  return types.length ? types.join(' | ') : schema.properties ? 'object' : 'any';
}

// The object schema to show nested under a property: its own properties, an array's items', or
// those of the one object member of a union.
function nestedObject(schema) {
  if (!schema || typeof schema !== 'object') return null;
  if (schema.properties) return schema;
  if (schema.items) return nestedObject(schema.items);
  const union = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(union)) {
    const objects = union.map(nestedObject).filter(Boolean);
    return objects.length === 1 ? objects[0] : null;
  }
  return null;
}

/** An input schema as lines: `name: type[, required][, default x] — description`, nested object
 * properties indented below their parent. */
export function renderSchema(schema, indent = '  ', depth = 0) {
  const properties = schema?.properties ?? {};
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const lines = [];
  for (const [name, prop] of Object.entries(properties)) {
    const parts = [typeLabel(prop)];
    if (required.has(name)) parts.push('required');
    if (prop && Object.hasOwn(prop, 'default')) parts.push(`default ${JSON.stringify(prop.default)}`);
    const description = oneLine(prop?.description);
    lines.push(`${indent.repeat(depth + 1)}${name}: ${parts.join(', ')}${description ? ` — ${description}` : ''}`);
    const nested = depth < 6 ? nestedObject(prop) : null;
    if (nested) lines.push(...renderSchema(nested, indent, depth + 1));
  }
  return lines;
}

/** One tool: name and title, its description, then its input. */
export function formatToolDetail(tool) {
  const title = oneLine(tool.title ?? tool.annotations?.title);
  const lines = [title ? `${tool.name} — ${title}` : tool.name];
  const description = String(tool.description ?? '').trim();
  if (description) lines.push('', description);
  const input = renderSchema(tool.inputSchema);
  lines.push('', input.length ? 'Input:' : 'Input: none', ...input);
  return lines;
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** Up to five names close to `name`: those a few edits away; failing that, those containing it
 * (or contained in it); failing that, those sharing a longer word with it. */
export function suggestNames(name, names) {
  const wanted = name.toLowerCase();
  const words = new Set(wanted.split(/[_\-\s]+/).filter((w) => w.length > 3));
  const near = Math.max(2, Math.floor(wanted.length / 3));
  const scored = names.map((candidate) => {
    const lower = candidate.toLowerCase();
    const distance = editDistance(wanted, lower);
    let tier = 3;
    if (distance <= near) tier = 0;
    else if (lower.includes(wanted) || wanted.includes(lower)) tier = 1;
    else if (lower.split(/[_\-]+/).some((w) => words.has(w))) tier = 2;
    return { candidate, tier, distance };
  });
  const best = Math.min(...scored.map((s) => s.tier));
  if (best === 3) return [];
  return scored
    .filter((s) => s.tier === best)
    .sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate))
    .slice(0, 5)
    .map((s) => s.candidate);
}

function unknownTool(name, tools) {
  const close = suggestNames(name, tools.map((t) => t.name));
  return new CommandError(`no operation named ${name}${close.length ? `; did you mean ${close.join(', ')}?` : '; run canonspec tools to list them'}`);
}

/** `canonspec tools [<name>] [--json]`. Returns the exit code: 0 listed, 1 usage error or unknown
 * name, 2 the server could not be asked. `connect(config | null)` gives the server connection. */
export async function runTools({ cwd, args = [], flags = {}, connect, list = listMcpTools, print, printError = print }) {
  try {
    checkFlags(flags, ['json'], 'tools');
    if (args.length > 1) throw new CommandError('tools takes at most one operation name');
    const found = optionalRepoConfig(cwd);
    const connection = await connect(found?.config ?? null);
    const tools = await list(connection);
    const [name] = args;
    if (name === undefined) {
      const sorted = [...tools].sort((a, b) => a.name.localeCompare(b.name));
      if (flags.json) print(JSON.stringify(sorted));
      else for (const line of formatToolList(sorted)) print(line);
      return 0;
    }
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw unknownTool(name, tools);
    if (flags.json) print(JSON.stringify(tool));
    else for (const line of formatToolDetail(tool)) print(line);
    return 0;
  } catch (err) {
    return failure(err, 'tools', printError, TOOLS_USAGE);
  }
}

async function readAllStdin() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

/** The arguments of `call`: inline JSON, `@<file>`, `-` (stdin) or nothing ({}). Must be a JSON object. */
export async function readCallInput(input, { cwd, readStdin = readAllStdin }) {
  if (input === undefined) return {};
  let text;
  let where = 'the arguments';
  if (input === '-') {
    text = await readStdin();
    where = 'the arguments on stdin';
  } else if (input.startsWith('@')) {
    const path = resolve(cwd, input.slice(1));
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      throw new CommandError(`cannot read ${path}`);
    }
    where = path;
  } else {
    text = input;
  }
  let value;
  try {
    value = JSON.parse(text.replace(/^﻿/, ''));
  } catch (err) {
    throw new CommandError(`${where} are not valid JSON (${err.message})`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CommandError(`${where} must be a JSON object`);
  return value;
}

// Writes the file through a temp file next to it, so no half file is left behind.
export function writeFileAtomic(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, content);
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/** `--out <file>`: writes `content`, prints `Wrote <path> (<bytes> bytes)`. */
export function writeOut(cwd, out, content, print) {
  const path = resolve(cwd, out);
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  try {
    writeFileAtomic(path, bytes);
  } catch (err) {
    throw new CommandError(`could not write ${path} (${err.code ?? err.message})`, 2);
  }
  print(`Wrote ${path} (${bytes.length} bytes)`);
  return path;
}

function tryJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The JSON form of a tool result: its structured content, else its text when that is JSON, else { text }. */
export function structuredOf(result) {
  if (result?.structuredContent !== undefined) return result.structuredContent;
  const text = resultText(result);
  return tryJson(text) ?? { text };
}

/** `canonspec call <name> [<json> | @<file> | -] [--out <file>] [--json]`. When the tool takes a
 * projectId, none is given and .canonspec.json links exactly one project, that one is used.
 * Returns the exit code: 0 done, 1 usage error, 2 the server or the tool reported an error. */
export async function runCall({ cwd, args = [], flags = {}, connect, call = callMcpToolResult, list = listMcpTools, readStdin, print, printError = print }) {
  try {
    checkFlags(flags, ['out', 'json'], 'call');
    const [name, input, ...extra] = args;
    if (!name) throw new CommandError('call needs the name of an operation (canonspec tools lists them)');
    if (extra.length) throw new CommandError('call takes one argument after the name: inline JSON, @<file> or -');
    const toolArgs = await readCallInput(input, { cwd, readStdin });
    const found = optionalRepoConfig(cwd);
    const connection = await connect(found?.config ?? null);
    const projects = found?.config.projects ?? [];
    if (!Object.hasOwn(toolArgs, 'projectId') && projects.length > 0) {
      const tools = await list(connection);
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw unknownTool(name, tools);
      if (tool.inputSchema?.properties && Object.hasOwn(tool.inputSchema.properties, 'projectId')) {
        if (projects.length > 1) {
          throw new CommandError(`.canonspec.json links several projects (${projects.join(', ')}); give "projectId" in the arguments`);
        }
        toolArgs.projectId = projects[0];
      }
    }
    const result = await call(connection, name, toolArgs, fetch, { timeoutMs: CALL_TIMEOUT_MS });
    const output = flags.json ? JSON.stringify(structuredOf(result), null, 2) : resultText(result);
    if (flags.out) writeOut(cwd, flags.out, output.endsWith('\n') || output === '' ? output : `${output}\n`, print);
    else print(output);
    return 0;
  } catch (err) {
    return failure(err, 'call', printError, CALL_USAGE);
  }
}

// Settles like `promise`, or rejects once `ms` have passed. The timer is cleared as soon as the
// promise settles, so a quick answer never keeps the process waiting; it is not unref'd, so a
// hung request ends in the rejection instead of an exit with the top-level await unsettled.
function withDeadline(promise, ms) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CommandError(`no answer within ${ms / 1000} s`, 2)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function collectBrief({ found, quiet, json, connect, call, budgetMs }) {
  const started = Date.now();
  // Each request gets what is left of the budget in quiet mode, so none outlives it.
  const timeout = (fallback) => (quiet ? Math.max(1, budgetMs - (Date.now() - started)) : fallback);
  const connection = await connect(found.config, { start: !quiet });
  const names = new Map();
  try {
    const listed = await call(connection, 'list_projects', {}, fetch, { timeoutMs: timeout(60_000) });
    for (const p of structuredOf(listed)?.projects ?? []) if (p && typeof p.id === 'string') names.set(p.id, oneLine(p.name));
  } catch (err) {
    // The names are a nicety: the ids are printed instead. An unreachable server fails the rest anyway.
    if (!(err instanceof McpHttpError) || err.kind === 'unreachable') throw err;
  }
  const out = [];
  const errors = [];
  const briefs = [];
  for (const projectId of found.config.projects) {
    try {
      const result = await call(connection, 'get_project_brief', { projectId }, fetch, { timeoutMs: timeout(60_000) });
      const brief = structuredOf(result);
      const lines = Array.isArray(brief?.lines) ? brief.lines.map(String) : resultText(result).split('\n').filter((l) => l.trim());
      const name = names.get(projectId);
      briefs.push({ projectId, ...(name && { name }), ...brief });
      out.push(`Canonspec project ${name ? `${name} (${projectId})` : projectId}:`);
      out.push(...(lines.length ? lines.map((l) => `  ${l}`) : ['  Nothing open.']));
    } catch (err) {
      if (!(err instanceof McpHttpError)) throw err;
      if (err.kind === 'unreachable' && quiet) throw err;
      errors.push(`project ${projectId}: ${err.message}`);
    }
  }
  return { lines: json ? (briefs.length ? [JSON.stringify({ projects: briefs })] : []) : out, errors };
}

/** `canonspec brief [--json] [--quiet]`: get_project_brief for each linked project, its lines
 * under a one-line header. `connect(config, { start })`: with start false (quiet), a local server
 * that is not running is not started. With `quiet` nothing is ever printed on failure: no
 * .canonspec.json, an unreachable server, a failing project or `quietMs` passing all end in exit 0
 * (a session hook runs it). Otherwise returns 0, 1 usage error, 2 any project failed. */
export async function runBrief({ cwd, args = [], flags = {}, connect, call = callMcpToolResult, print, printError = print, quietMs = QUIET_BRIEF_MS }) {
  const quiet = Boolean(flags.quiet);
  if (quiet) {
    try {
      const found = optionalRepoConfig(cwd);
      if (!found) return 0;
      const { lines } = await withDeadline(collectBrief({ found, quiet, json: Boolean(flags.json), connect, call, budgetMs: quietMs }), quietMs);
      for (const line of lines) print(line);
    } catch {
      // Silent by design: the session starts without the brief.
    }
    return 0;
  }
  try {
    checkFlags(flags, ['json', 'quiet'], 'brief');
    if (args.length) throw new CommandError('brief takes no arguments');
    const found = optionalRepoConfig(cwd);
    if (!found) throw new SyncError(`no .canonspec.json in ${resolve(cwd)} or any folder above it; set up Canonspec in this repository first`);
    const { lines, errors } = await collectBrief({ found, quiet, json: Boolean(flags.json), connect, call });
    for (const line of lines) print(line);
    for (const error of errors) printError(`canonspec brief: ${error}`);
    return errors.length ? 2 : 0;
  } catch (err) {
    return failure(err, 'brief', printError, BRIEF_USAGE);
  }
}
