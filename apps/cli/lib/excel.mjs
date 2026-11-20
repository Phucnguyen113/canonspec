// `canonspec excel`: writes the Excel deliverables (画面設計書 / テスト仕様書) of the repository's
// linked projects into a folder, so an agent can hand them over without the person leaving the
// session. The server builds each workbook (export_excel); this side only fetches and writes.
//
// Shipped on its own in the canonspec-sync package, so it may import only node: built-ins,
// mcp-http.mjs and sync.mjs, never anything else from the CLI.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { McpHttpError, callMcpTool } from './mcp-http.mjs';
import { SyncError, findRepoConfig } from './sync.mjs';

export const EXCEL_KINDS = ['spec', 'test', 'qa'];
const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
// Rendering design images for a large project takes a while.
const EXPORT_TIMEOUT_MS = 300_000;

/** `--kind spec|test|all` (default all) → the kinds to build, or null when the value is unknown. */
export function parseKinds(value) {
  if (value === undefined || value === true || value === 'all') return [...EXCEL_KINDS];
  return EXCEL_KINDS.includes(value) ? [value] : null;
}

/** A file name from the server is only ever a name: no folder part, nothing a file system refuses. */
export function safeFileName(name) {
  const cleaned = basename(String(name ?? '')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
  return cleaned && cleaned !== '.' && cleaned !== '..' && cleaned.toLowerCase().endsWith('.xlsx') ? cleaned : null;
}

/** Returns the exit code: 0 written, 2 nothing could be written (message printed). */
export async function runExcel({ cwd, kinds, out, openOnly = false, connect, call = callMcpTool, print, printError = print }) {
  let found;
  let connection;
  try {
    found = findRepoConfig(cwd);
    connection = await connect(found.config);
  } catch (err) {
    if (!(err instanceof SyncError)) throw err;
    printError(`canonspec excel: ${err.message}`);
    return 2;
  }
  const dir = resolve(cwd, out ?? '.');
  mkdirSync(dir, { recursive: true });
  let failed = false;
  for (const projectId of found.config.projects) {
    for (const kind of kinds) {
      try {
        const args = { projectId, kind, includeFile: true, ...(openOnly && kind === 'qa' ? { openOnly: true } : {}) };
        const result = await call(connection, 'export_excel', args, fetch, { timeoutMs: EXPORT_TIMEOUT_MS });
        const name = safeFileName(result?.fileName);
        if (!name || typeof result.base64 !== 'string') throw new McpHttpError('server', 'export_excel returned no file');
        const path = join(dir, name);
        writeFileSync(path, Buffer.from(result.base64, 'base64'));
        const what =
          kind === 'spec' ? `${result.screens} screens, ${result.rows} items and rules` : kind === 'test' ? `${result.screens} screens, ${result.rows} test cases` : `${result.rows} questions`;
        print(`Wrote ${path} (${what})`);
      } catch (err) {
        if (!(err instanceof McpHttpError)) throw err;
        failed = true;
        printError(`canonspec excel: project ${projectId} (${kind}): ${err.message}`);
      }
    }
  }
  return failed ? 2 : 0;
}

/** `canonspec qa-import <file>`: records the answers in the Q&A sheet the client sent back. The
 * repository must link exactly one project, or `--project <id>` names it. Returns the exit code. */
export async function runQaImport({ cwd, file, project, connect, call = callMcpTool, print, printError = print }) {
  let found;
  let connection;
  let bytes;
  try {
    found = findRepoConfig(cwd);
    const projects = found.config.projects;
    if (project && !projects.includes(project)) throw new SyncError(`${project} is not one of the projects in .canonspec.json`);
    if (!project && projects.length !== 1) throw new SyncError('.canonspec.json links several projects; name one with --project <id>');
    const path = resolve(cwd, file);
    let size;
    try {
      size = statSync(path).size;
    } catch {
      throw new SyncError(`cannot read ${path}`);
    }
    if (size > MAX_IMPORT_BYTES) throw new SyncError(`${path} is larger than 10 MB`);
    bytes = readFileSync(path);
    connection = await connect(found.config);
  } catch (err) {
    if (!(err instanceof SyncError)) throw err;
    printError(`canonspec qa-import: ${err.message}`);
    return 2;
  }
  const projectId = project ?? found.config.projects[0];
  try {
    const r = await call(connection, 'import_question_answers', { projectId, fileBase64: bytes.toString('base64') }, fetch, { timeoutMs: EXPORT_TIMEOUT_MS });
    print(`Answers recorded: ${r.updated.length} updated${r.updated.length ? ` (${r.updated.join(', ')})` : ''}, ${r.unchanged.length} unchanged, ${r.unknown.length} not found${r.unknown.length ? ` (${r.unknown.join(', ')})` : ''}`);
    return 0;
  } catch (err) {
    if (!(err instanceof McpHttpError)) throw err;
    printError(`canonspec qa-import: ${err.message}`);
    return 2;
  }
}
