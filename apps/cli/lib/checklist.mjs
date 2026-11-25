// `canonspec checklist inspect|import|export|update`: the team's QA checklist (xlsx, or csv from
// Google Sheets) against the server's checklist engine. This side only ships bytes: it reads the
// file and the profile, sends them, prints the server's report and writes the files it returns.
// The server parses and builds every workbook.
//
// Shipped on its own in the canonspec-sync package, so it may import only node: built-ins,
// mcp-http.mjs, sync.mjs and agent.mjs, never anything else from the CLI.
import { copyFileSync, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { McpHttpError, callMcpToolResult, resultText } from './mcp-http.mjs';
import { SyncError, findRepoConfig } from './sync.mjs';
import { CALL_TIMEOUT_MS, CommandError, checkFlags, structuredOf, writeFileAtomic, writeOut } from './agent.mjs';

export const CHECKLIST_USAGE = `Usage:
  canonspec checklist inspect <file> [--profile <p>] [--sheet <regex>]
  canonspec checklist import <file> --profile <p> [--dry-run]
  canonspec checklist export --profile <p> (--rows <rows.json> | --from-ac [--screens A,B])
      [--template <xlsx>] [--template-sheet <name>] [--into] --out <file.xlsx>
  canonspec checklist update <file> --profile <p> --results <updates.json>
  (every one also takes --project <id> and --json; <p>: a path, or a name for .canonspec/qa/<name>.profile.json)`;

export const MAX_FILE_BYTES = 14 * 1024 * 1024;
const FILE_TYPES = ['.xlsx', '.csv'];
const SUBCOMMANDS = ['inspect', 'import', 'export', 'update'];
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** `--profile <p>`: a path (it has a folder part or ends in .json), else a name resolved to
 * `<repo root>/.canonspec/qa/<name>.profile.json`. */
export function resolveProfilePath(value, { cwd, root }) {
  if (/[\\/]/.test(value) || value.toLowerCase().endsWith('.json')) return resolve(cwd, value);
  if (!PROFILE_NAME.test(value)) throw new CommandError(`--profile ${value} is neither a file nor a profile name`);
  return join(root, '.canonspec', 'qa', `${value}.profile.json`);
}

function readJsonFile(path, what) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new CommandError(`cannot read ${what} ${path}`);
  }
  try {
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch (err) {
    throw new CommandError(`${what} ${path} is not valid JSON (${err.message})`);
  }
}

/** The profile object `--profile` names. */
export function readProfile(value, ctx) {
  const path = resolveProfilePath(value, ctx);
  if (!existsSync(path)) throw new CommandError(`no profile at ${path}`);
  const profile = readJsonFile(path, 'the profile');
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new CommandError(`the profile ${path} is not a JSON object`);
  return profile;
}

/** A checklist file to send: `{ path, fileName, fileBase64 }`. Only .xlsx and .csv, at most 14 MB. */
export function readUpload(file, cwd, types = FILE_TYPES) {
  const path = resolve(cwd, file);
  if (!types.includes(extname(path).toLowerCase())) throw new CommandError(`${path} is not a ${types.join(' or ')} file`);
  let size;
  try {
    size = statSync(path).size;
  } catch {
    throw new CommandError(`cannot read ${path}`);
  }
  if (size > MAX_FILE_BYTES) {
    throw new CommandError(`${path} is ${(size / 1024 / 1024).toFixed(1)} MB; the server takes files up to 14 MB (remove unused sheets or images, or split the workbook)`);
  }
  return { path, fileName: basename(path), fileBase64: readFileSync(path).toString('base64') };
}

/** `--rows <file>`: a C2 rows file, `{ "rows": [ {…}, … ] }`. */
export function readRows(file, cwd) {
  const path = resolve(cwd, file);
  const value = readJsonFile(path, 'the rows file');
  if (!value || typeof value !== 'object' || !Array.isArray(value.rows)) throw new CommandError(`the rows file ${path} must be { "rows": [ … ] }`);
  const bad = value.rows.findIndex((row) => !row || typeof row !== 'object' || Array.isArray(row));
  if (bad !== -1) throw new CommandError(`the rows file ${path}: rows[${bad}] is not an object`);
  return value.rows;
}

/** `--results <file>`: `[ { id, result, … } ]` or `{ "updates": [ … ] }`. */
export function readUpdates(file, cwd) {
  const path = resolve(cwd, file);
  const value = readJsonFile(path, 'the results file');
  const updates = Array.isArray(value) ? value : value?.updates;
  if (!Array.isArray(updates)) throw new CommandError(`the results file ${path} must be a list of { id, result } or { "updates": [ … ] }`);
  updates.forEach((u, i) => {
    if (!u || typeof u !== 'object' || Array.isArray(u)) throw new CommandError(`the results file ${path}: entry ${i} is not an object`);
    if (!(typeof u.id === 'string' && u.id.trim()) && typeof u.id !== 'number') throw new CommandError(`the results file ${path}: entry ${i} has no id`);
    if (typeof u.result !== 'string') throw new CommandError(`the results file ${path}: entry ${i} (${u.id}) has no result`);
  });
  if (!updates.length) throw new CommandError(`the results file ${path} has no results`);
  return updates;
}

// The project of a checklist command: --project, else the repository's one linked project.
function projectOf(config, project) {
  const projects = config.projects;
  if (project) {
    if (!projects.includes(project)) throw new CommandError(`${project} is not one of the projects in .canonspec.json`);
    return project;
  }
  if (projects.length !== 1) throw new CommandError(`.canonspec.json links several projects (${projects.join(', ')}); name one with --project <id>`);
  return projects[0];
}

function sameFile(a, b) {
  if (a === b) return true;
  try {
    const sa = statSync(a);
    const sb = statSync(b);
    if (sa.ino === sb.ino && sa.dev === sb.dev && sa.ino !== 0) return true;
    return realpathSync(a) === realpathSync(b);
  } catch {
    // The output does not exist yet: compare names, ignoring case where the file system does.
    return process.platform !== 'linux' && a.toLowerCase() === b.toLowerCase();
  }
}

function requireOne(args, what) {
  if (args.length === 0) throw new CommandError(`name the ${what}`);
  if (args.length > 1) throw new CommandError(`unexpected argument ${args[1]}`);
  return args[0];
}

const fileCount = (value) => (Array.isArray(value) ? value.length : Number(value) || 0);

/** Builds what one subcommand sends and does with the answer; checks the command line first. */
function plan(sub, { cwd, args, flags, root, projectId }) {
  const common = ['project', 'json'];
  const profileOf = () => {
    if (!flags.profile) throw new CommandError(`checklist ${sub} needs --profile <p>`);
    return readProfile(flags.profile, { cwd, root });
  };
  if (sub === 'inspect') {
    checkFlags(flags, [...common, 'profile', 'sheet'], 'checklist inspect');
    const file = readUpload(requireOne(args, 'checklist file to inspect'), cwd);
    if (flags.sheet) {
      try {
        new RegExp(flags.sheet, 'i');
      } catch (err) {
        throw new CommandError(`--sheet is not a valid regular expression (${err.message})`);
      }
    }
    return {
      tool: 'checklist_inspect',
      input: { projectId, fileBase64: file.fileBase64, fileName: file.fileName, ...(flags.profile && { profile: profileOf() }), ...(flags.sheet && { sheet: flags.sheet }) },
    };
  }
  if (sub === 'import') {
    checkFlags(flags, [...common, 'profile', 'dry-run'], 'checklist import');
    const file = readUpload(requireOne(args, 'checklist file to import'), cwd);
    return {
      tool: 'checklist_import',
      input: { projectId, fileBase64: file.fileBase64, fileName: file.fileName, profile: profileOf(), ...(flags['dry-run'] && { dryRun: true }) },
    };
  }
  if (sub === 'export') {
    checkFlags(flags, [...common, 'profile', 'rows', 'from-ac', 'screens', 'template', 'template-sheet', 'into', 'out'], 'checklist export');
    if (args.length) throw new CommandError(`unexpected argument ${args[0]}`);
    if (Boolean(flags.rows) === Boolean(flags['from-ac'])) throw new CommandError('checklist export needs either --rows <rows.json> or --from-ac');
    if (flags.screens && !flags['from-ac']) throw new CommandError('--screens goes with --from-ac');
    if ((flags.into || flags['template-sheet']) && !flags.template) throw new CommandError(`--${flags.into ? 'into' : 'template-sheet'} goes with --template`);
    if (!flags.out || flags.out === true) throw new CommandError('checklist export needs --out <file.xlsx>');
    const out = resolve(cwd, flags.out);
    const profile = profileOf();
    const template = flags.template ? readUpload(flags.template, cwd, ['.xlsx']) : null;
    if (template && sameFile(template.path, out)) throw new CommandError(`--out ${out} is the template itself; write the checklist to another file`);
    const screens = typeof flags.screens === 'string' ? flags.screens.split(',').map((s) => s.trim()).filter(Boolean) : [];
    return {
      tool: 'checklist_export',
      input: {
        projectId,
        profile,
        ...(flags.rows ? { rows: readRows(flags.rows, cwd) } : { fromAc: screens.length ? { screens } : {} }),
        ...(template && { templateBase64: template.fileBase64 }),
        ...(typeof flags['template-sheet'] === 'string' && { templateSheet: flags['template-sheet'] }),
        ...(flags.into && { into: true }),
        includeFile: true,
      },
      after: (structured, print, printError) => {
        if (typeof structured?.base64 !== 'string') throw new CommandError('checklist_export returned no file', 2);
        const returned = extname(String(structured.fileName ?? '')).toLowerCase();
        if (returned && returned !== extname(out).toLowerCase()) printError(`canonspec checklist export: note: the server built a ${returned} file; ${out} has another extension`);
        writeOut(cwd, out, Buffer.from(structured.base64, 'base64'), print);
      },
    };
  }
  if (sub === 'update') {
    checkFlags(flags, [...common, 'profile', 'results'], 'checklist update');
    const file = readUpload(requireOne(args, 'checklist file to update'), cwd);
    const profile = profileOf();
    if (!flags.results || flags.results === true) throw new CommandError('checklist update needs --results <updates.json>');
    const updates = readUpdates(flags.results, cwd);
    return {
      tool: 'checklist_update',
      input: { projectId, fileBase64: file.fileBase64, fileName: file.fileName, profile, updates },
      after: (structured, print, printError) => {
        if (fileCount(structured?.updated) === 0) {
          print(`Nothing updated; ${file.path} left as it was.`);
          return;
        }
        if (typeof structured?.base64 !== 'string') throw new CommandError('checklist_update returned no file', 2);
        const backup = `${file.path}.bak`;
        try {
          copyFileSync(file.path, backup);
        } catch (err) {
          throw new CommandError(`could not write the backup ${backup} (${err.code ?? err.message}); ${file.path} left as it was`, 2);
        }
        print(`Backup of the original: ${backup}`);
        try {
          writeFileAtomic(file.path, Buffer.from(structured.base64, 'base64'));
        } catch (err) {
          throw new CommandError(`could not replace ${file.path} (${err.code ?? err.message}); close it in Excel and run again (the backup is ${backup})`, 2);
        }
        print(`Wrote ${file.path} (${Buffer.from(structured.base64, 'base64').length} bytes)`);
        printError(`canonspec checklist update: if ${basename(file.path)} is open in Excel, close it without saving and open it again; saving from Excel would overwrite these results.`);
      },
    };
  }
  throw new CommandError(sub ? `unknown checklist command ${sub} (inspect, import, export or update)` : 'checklist needs a command: inspect, import, export or update');
}

/** `canonspec checklist <sub> …`. `args` are the positional arguments after the subcommand.
 * Returns the exit code: 0 done, 1 usage error, 2 server or business error. */
export async function runChecklist({ cwd, sub, args = [], flags = {}, connect, call = callMcpToolResult, print, printError = print }) {
  const command = `checklist${sub ? ` ${sub}` : ''}`;
  try {
    if (!SUBCOMMANDS.includes(sub)) {
      throw new CommandError(sub ? `unknown checklist command ${sub} (inspect, import, export or update)` : 'checklist needs a command: inspect, import, export or update');
    }
    const found = findRepoConfig(cwd);
    const projectId = projectOf(found.config, typeof flags.project === 'string' ? flags.project : undefined);
    const { tool, input, after } = plan(sub, { cwd, args, flags, root: found.root, projectId });
    const connection = await connect(found.config);
    const result = await call(connection, tool, input, fetch, { timeoutMs: CALL_TIMEOUT_MS });
    const structured = structuredOf(result);
    if (flags.json) {
      const { base64, ...rest } = structured && typeof structured === 'object' ? structured : {};
      print(JSON.stringify(base64 === undefined ? structured : rest));
    } else {
      const text = resultText(result);
      if (text) print(text);
    }
    after?.(structured, print, printError);
    return 0;
  } catch (err) {
    if (err instanceof CommandError) {
      printError(`canonspec ${command}: ${err.message}`);
      if (err.exitCode === 1) printError(CHECKLIST_USAGE);
      return err.exitCode;
    }
    if (err instanceof SyncError || err instanceof McpHttpError) {
      printError(`canonspec ${command}: ${err.message}`);
      return 2;
    }
    throw err;
  }
}
