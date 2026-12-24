// `canonspec import <folder | _SPEC.md>`: parse a BrSE spec folder (no LLM), check the parse against an independent
// count, and hand the bundles to the server's import tools (design 2026-12-14-spec-folder-import §7.4, §7.5).
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';
import { CommandError, optionalRepoConfig } from '../agent.mjs';
import { McpHttpError, callMcpToolResult } from '../mcp-http.mjs';
import { SyncError } from '../sync.mjs';
import { compareCounts, comparePieces, countInFile } from './count.mjs';
import { discoverSpecFolder } from './discover.mjs';
import { SsotFormatError, parseProject, parseScreen } from './formats/ssot.mjs';
import { resolveSource } from './git-source.mjs';
import { parseFrontmatter } from './markdown.mjs';
import { formatRunReport } from './report.mjs';

export const IMPORT_USAGE = 'Usage: canonspec import <folder|file> [--ref <git-ref>] [--project <id>] [--dry-run] [--json] [--force] [--yes]';
export const IMPORT_FLAGS = ['ref', 'project', 'dry-run', 'json', 'force', 'yes'];

// One call carries one screen: its design image is about 1 MB as base64 (up to 10 MiB allowed), and the server
// resizes it and writes the whole screen in one transaction. Seconds in practice; the default 60 s of the
// MCP client is too tight for a slow disk or a loaded team server, so use the 5 minutes `canonspec call` uses.
// A hung screen costs at most this long, and the others still go on.
export const IMPORT_TIMEOUT_MS = 300_000;

/** An `anchors` mismatch (a box without a matching item, a screenshot that did not load) imports the items
 * unanchored, so it only warns. Every other kind means the parser lost rows. */
export function blockingMismatches(mismatches) {
  return mismatches.filter((m) => m.kind !== 'anchors');
}

const slash = (p) => p.split('\\').join('/');
const structured = (result) => {
  if (result?.structuredContent !== undefined) return result.structuredContent;
  const text = (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  try {
    return JSON.parse(text);
  } catch {
    throw new McpHttpError('server', 'the server answered with something that is not JSON');
  }
};
// A dry run writes no shared specs, so the server cannot find `key:shared/<k>` targets the same run would create. Those
// are split off and counted: listed as unresolved they would send the user hunting for a problem a real run does not have.
const SHARED_REF = /: key:shared\/(.+)$/;
export function splitPendingSharedRefs(unresolved, pendingKeys) {
  const rest = [];
  let pending = 0;
  for (const u of unresolved) {
    const m = SHARED_REF.exec(u);
    if (m && pendingKeys.has(m[1])) pending++;
    else rest.push(u);
  }
  return { rest, pending };
}

const messageOf = (err) => (err instanceof McpHttpError || err instanceof SsotFormatError || err instanceof SyncError ? err.message : null);

async function chooseProject({ flags, cwd, connect, call, folderName, confirm, print, printError, dryRun }) {
  const found = optionalRepoConfig(cwd);
  const config = found?.config ?? null;
  const say = (text) => {
    if (!flags.json) print(text);
  };
  if (flags.project !== undefined && (typeof flags.project !== 'string' || !flags.project)) throw new CommandError('--project needs a project id');
  if (typeof flags.project === 'string') return { projectId: flags.project, config, created: false };
  if (config) {
    if (config.projects.length === 1) return { projectId: config.projects[0], config, created: false };
    throw new CommandError(`.canonspec.json links several projects (${config.projects.join(', ')}); name one with --project <id>`);
  }
  const connection = await connect(config);
  const opts = { timeoutMs: IMPORT_TIMEOUT_MS };
  // A project with the folder's name is the one an earlier run made: reuse it, so a re-import keeps its history.
  const listed = structured(await call(connection, 'list_projects', {}, fetch, opts));
  const same = (listed.projects ?? []).filter((p) => p.name === folderName);
  if (same.length > 1) {
    throw new CommandError(`several projects are named "${folderName}" (${same.map((p) => p.id).join(', ')}); name one with --project <id>`);
  }
  if (same.length === 1) {
    say(`Using existing project ${same[0].name} (${same[0].id}).`);
    return { projectId: same[0].id, config, created: false };
  }
  // Nothing to import into. A dry run must not create one: it reports from the files alone.
  if (dryRun) return { projectId: null, config, created: false };
  if (!flags.yes && !(await confirm(`No project given and no .canonspec.json here. Create a project named "${folderName}"?`))) {
    printError('canonspec import: nothing imported. Name a project with --project <id>, or answer yes to create one.');
    return null;
  }
  const created = structured(await call(connection, 'create_project', { name: folderName }, fetch, opts));
  await call(connection, 'set_project_languages', { projectId: created.projectId, languages: ['vi', 'ja'], primaryLanguage: 'vi' }, fetch, opts);
  say(`Created project "${folderName}" (${created.projectId}).`);
  return { projectId: created.projectId, config, created: true };
}

function parseOneScreen(files, read) {
  const { bundle, notes, unclaimed } = parseScreen(files, read);
  const text = (p) => Buffer.from(read(p)).toString('utf8');
  const counts = countInFile(text(files.spec), files.qa ? text(files.qa) : null, files.boxes ? JSON.parse(text(files.boxes)) : null);
  return { bundle, notes, unclaimed, counts, mismatches: [...compareCounts(counts, bundle), ...comparePieces(bundle)] };
}

/** The id a screen's pieces are stored under: its `screen_id`, as the parser reads it; the file name when unreadable. */
function declaredScreenId(files, read) {
  try {
    const { data } = parseFrontmatter(Buffer.from(read(files.spec)).toString('utf8'));
    if (data.screen_id != null) return String(data.screen_id);
  } catch {
    // The parse already failed for this screen; the file name is the best guess.
  }
  return files.screenId;
}

/** Piece paths, the files read and the source path become repo-relative: `prefix` is the import root in the repo. */
function underPrefix(bundle, prefix) {
  if (!prefix) return bundle;
  for (const p of bundle.pieces ?? []) p.path = `${prefix}${p.path}`;
  // The server compares `files` with the piece paths (a file read with no pieces left removes them): same prefix.
  if (bundle.files) bundle.files = bundle.files.map((f) => `${prefix}${f}`);
  if (bundle.source?.path) bundle.source.path = `${prefix}${bundle.source.path}`;
  return bundle;
}

/** `<kind>:<key>` of every row the screen bundle holds, in the kinds of `deleted`. */
function rowsInFile(bundle) {
  return new Set([
    ...bundle.items.map((i) => `item:${i.key}`),
    ...bundle.rules.map((r) => `rule:${r.key}`),
    ...bundle.acs.map((a) => `ac:${a.key}`),
    ...bundle.sections.map((s) => `section:${s.code}`),
  ]);
}

/** What `finish_source_sync` stores as the run's report: status and source changes per screen, not the whole text. */
function syncReport(report, exitCode) {
  const sourceOf = (server) => (server?.source ? { source: server.source, stale: server.stale.map((x) => x.key), uncovered: server.uncovered.length } : {});
  return {
    exitCode,
    project: { status: report.project.error ? 'failed' : report.project.server ? 'written' : 'not sent', ...(report.project.error ? { error: report.project.error } : {}), ...sourceOf(report.project.server) },
    screens: report.screens.map((s) => ({ screenId: s.screenId, status: s.status, ...(s.error ? { error: s.error } : {}), ...sourceOf(s.server), unclaimed: s.unclaimed?.length ?? 0 })),
  };
}

/**
 * Runs `resolveSource` (the working tree, or the folder at `--ref` in a temp dir removed at the end), discovery, the
 * project bundle, each screen, then closes the source sync with `finish_source_sync` (not on a dry run).
 * @returns {Promise<number>} 0 all written (or a dry run that would be clean; stale rows, uncovered pieces and unclaimed
 * text are information); 1 usage error; 2 any screen failed or was blocked by a count mismatch (without --force), the
 * project bundle failed, or the sync could not be closed.
 */
export async function runImport({
  cwd, args = [], flags = {}, connect, call = callMcpToolResult, read = (p) => readFileSync(p), print, printError = print, confirm = async () => false,
  color = false,
}) {
  let source;
  try {
    const unknown = Object.keys(flags).find((f) => !IMPORT_FLAGS.includes(f));
    if (unknown !== undefined) throw new CommandError(`unknown option --${unknown} for import`);
    if (args.length !== 1) throw new CommandError('name one spec folder or _SPEC.md file');
    if (flags.ref !== undefined && (typeof flags.ref !== 'string' || !flags.ref)) throw new CommandError('--ref needs a git ref (a branch, tag or commit)');
    const dryRun = Boolean(flags['dry-run']);
    const force = Boolean(flags.force);
    source = await resolveSource({ path: resolve(cwd, args[0]), ref: flags.ref });
    let found;
    // A folder import reads every shared file and every screen; one `_SPEC.md` reads only what it depends on.
    let complete;
    try {
      found = discoverSpecFolder(source.readPath, { root: source.readRoot });
      complete = statSync(source.readPath).isDirectory();
    } catch (err) {
      // Name the path as given, not the temp copy `--ref` reads.
      throw new CommandError(err.message.split(source.readPath).join(args[0]));
    }
    if (found.screens.length === 0) throw new CommandError(`no *_SPEC.md files under ${args[0]}`);

    const chosen = await chooseProject({
      flags, cwd, connect, call, confirm, print, printError, dryRun,
      // The spec folder (for one _SPEC.md: the folder above its specs/), so a folder import and a one-screen import
      // land in the same project.
      folderName: basename(found.root),
    });
    if (!chosen) return 1;
    const { projectId, config, created } = chosen;
    const offline = projectId === null;
    let connection;
    const callTool = async (tool, input) => {
      connection ??= await connect(config);
      return structured(await call(connection, tool, { projectId, ...input }, fetch, { timeoutMs: IMPORT_TIMEOUT_MS }));
    };
    // `--force` only decides which screens are sent; the server has no force.
    const send = (tool, input) => callTool(tool, { ...input, dryRun });
    // Every request of this run carries the same sync: the server keeps one SourceSync per run.
    const inGit = source.root !== null;
    const sync = {
      runId: randomUUID(),
      dirty: source.dirty,
      ...(source.ref ? { ref: source.ref } : {}),
      ...(source.commit ? { commit: source.commit } : {}),
      ...(source.repoUrl ? { repoUrl: source.repoUrl } : {}),
      ...(inGit ? { folderPath: source.prefix } : {}),
    };
    // A sync row exists on the server once one bundle of this run was stored.
    let stored = 0;

    let exit = 0;
    const report = {
      source: { ref: source.ref, commit: source.commit, dirty: source.dirty, repoUrl: source.repoUrl, folderPath: inGit ? source.prefix : null },
      screens: [],
      project: { notes: [...found.notes] },
    };
    const screenIds = [];
    // Shared specs a dry run would create (empty unless the project bundle's dry run went through).
    let pendingSharedKeys = new Set();

    // Project bundle first: `key:shared/…` references resolve only once the shared specs exist.
    try {
      const { bundle, notes, unreadable, unclaimed } = parseProject(found.root, found.common, found.docs, read);
      report.project.notes.push(...notes);
      if (unclaimed.length) report.project.unclaimed = unclaimed;
      // A file that could not be read is not a removed file.
      bundle.complete = complete && unreadable.length === 0;
      // Shared specs whose files a one-file import read (by shared key); the others are not "gone from the folder".
      const readKeys = new Set(bundle.files.map((f) => f.replace(/\.md$/i, '').replace(/^specs\//, '')));
      const overviewRead = Boolean(bundle.overview);
      underPrefix(bundle, source.prefix);
      bundle.sync = sync;
      // Also sent with no shared spec and no overview: its pieces are stored, and a whole folder without them says
      // the earlier ones are gone.
      const unsourced = comparePieces(bundle).flatMap((m) => m.missingInBundle);
      if (unsourced.length && !force) {
        report.project.error = `no source piece for ${unsourced.join(', ')} (not written; --force writes anyway)`;
        exit = 2;
      } else if (bundle.files.length || bundle.complete) {
        if (!offline) {
          const server = await send('import_project_bundle', { bundle });
          if (!bundle.complete && server.keptNotInFile?.length) {
            server.keptNotInFile = server.keptNotInFile.filter((r) => (r.kind === 'shared' ? readKeys.has(r.key) : r.kind === 'actor' ? overviewRead : true));
          }
          report.project.server = server;
          if (dryRun) pendingSharedKeys = new Set(bundle.sharedSpecs.map((sp) => sp.key));
          else stored++;
        }
      }
    } catch (err) {
      const message = messageOf(err);
      if (message === null) throw err;
      report.project.error = message;
      exit = 2;
    }

    for (const files of found.screens) {
      const entry = {
        screenId: files.screenId, specPath: slash(relative(files.root, files.spec)), counts: undefined, mismatches: [], notes: [], status: 'failed',
        commit: source.commit, dirty: source.dirty,
      };
      report.screens.push(entry);
      try {
        let parsed;
        try {
          parsed = parseOneScreen(files, read);
        } catch (err) {
          screenIds.push(declaredScreenId(files, read));
          throw err;
        }
        screenIds.push(parsed.bundle.screen.screenId);
        Object.assign(entry, { counts: parsed.counts, mismatches: parsed.mismatches, notes: parsed.notes, version: parsed.bundle.screen.version, unclaimed: parsed.unclaimed });
        underPrefix(parsed.bundle, source.prefix);
        parsed.bundle.sync = sync;
        if (blockingMismatches(parsed.mismatches).length && !force) {
          entry.status = 'blocked';
          exit = 2;
          continue;
        }
        if (offline) {
          entry.status = 'dry-run';
          continue;
        }
        const server = await send('import_screen_bundle', { bundle: parsed.bundle });
        if (!dryRun) stored++;
        entry.server = server;
        const inFile = rowsInFile(parsed.bundle);
        const covered = (server.deleted ?? []).map((d) => `${d.kind}:${d.key}`).filter((k) => inFile.has(k));
        if (covered.length) entry.deletedCovered = covered;
        if (pendingSharedKeys.size && server.unresolved?.length) {
          const { rest, pending } = splitPendingSharedRefs(server.unresolved, pendingSharedKeys);
          entry.server = { ...server, unresolved: rest };
          if (pending) entry.pendingSharedRefs = pending;
        }
        if (server.historyUrl) entry.historyUrl = server.historyUrl;
        entry.status = dryRun ? 'dry-run' : 'written';
      } catch (err) {
        const message = messageOf(err);
        if (message === null) throw err;
        entry.status = 'failed';
        entry.error = message;
        exit = 2;
      }
    }

    // Close the run, once, after every screen: it stamps the sync and, for a whole folder, marks the pieces of screens
    // no longer in it removed (`screenIds` holds failed and blocked screens too, so theirs are kept).
    if (!dryRun && !offline) {
      if (stored === 0) report.finish = { skipped: 'nothing was written' };
      else {
        try {
          report.finish = await callTool('finish_source_sync', { runId: sync.runId, complete, screenIds, report: syncReport(report, exit) });
        } catch (err) {
          const message = messageOf(err);
          if (message === null) throw err;
          report.finish = { error: message };
          exit = 2;
        }
      }
    }

    if (flags.json) {
      print(JSON.stringify({ ...report, projectId, projectCreated: created, ...(offline ? { offline: true } : {}), dryRun, exitCode: exit }));
    } else {
      print(formatRunReport(report, { color }));
      if (offline) print('No project to import into, so this dry run only checked the files; pass --project <id> to see what the server would change.');
      if (exit === 2) print(`${dryRun ? 'A real run' : 'This run'} was blocked or incomplete (see the lines above).`);
    }
    return exit;
  } catch (err) {
    if (err instanceof CommandError) {
      printError(`canonspec import: ${err.message}`);
      if (err.exitCode === 1) printError(IMPORT_USAGE);
      return err.exitCode;
    }
    const message = messageOf(err);
    if (message === null) throw err;
    printError(`canonspec import: ${message}`);
    return 2;
  } finally {
    source?.cleanup();
  }
}
