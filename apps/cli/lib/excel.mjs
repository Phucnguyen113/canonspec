// `canonspec excel`: writes the Excel deliverables (画面設計書 / テスト仕様書) of the repository's
// linked projects into a folder, so an agent can hand them over without the person leaving the
// session. The server builds each workbook (export_excel); this side only fetches and writes.
//
// Shipped on its own in the canonspec-sync package, so it may import only node: built-ins,
// mcp-http.mjs and sync.mjs, never anything else from the CLI.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { McpHttpError, callMcpTool } from './mcp-http.mjs';
import { SyncError, findRepoConfig } from './sync.mjs';

export const EXCEL_KINDS = ['spec', 'test'];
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
export async function runExcel({ cwd, kinds, out, connect, call = callMcpTool, print, printError = print }) {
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
        const result = await call(connection, 'export_excel', { projectId, kind, includeFile: true }, fetch, { timeoutMs: EXPORT_TIMEOUT_MS });
        const name = safeFileName(result?.fileName);
        if (!name || typeof result.base64 !== 'string') throw new McpHttpError('server', 'export_excel returned no file');
        const path = join(dir, name);
        writeFileSync(path, Buffer.from(result.base64, 'base64'));
        const what = kind === 'spec' ? `${result.screens} screens, ${result.rows} items and rules` : `${result.screens} screens, ${result.rows} test cases`;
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
