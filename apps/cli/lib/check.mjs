// `canonspec check [<screenId>]`: the reading checks of one screen, or of the project parts, as the
// server runs them after every reading write (check_reading; design 2026-12-22-spec-rewrite §5.7).
// Prints the counts, then the errors and warnings grouped by check.
import { CALL_TIMEOUT_MS, CommandError, checkFlags, optionalRepoConfig, structuredOf } from './agent.mjs';
import { McpHttpError, callMcpToolResult } from './mcp-http.mjs';
import { SyncError } from './sync.mjs';

export const CHECK_USAGE = 'Usage: canonspec check [<screenId>] [--project <id>] [--json]';
/** Findings listed per check; the rest are counted. */
export const CHECK_SHOWN = 10;

const paint = (code, color) => (text) => (color ? `\x1b[${code}m${text}\x1b[39m` : text);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The findings of one level, grouped by check in the order they came, at most CHECK_SHOWN each. */
function findingLines(title, findings, tint) {
  if (!findings.length) return [];
  const byCheck = new Map();
  for (const f of findings) byCheck.set(f.check, [...(byCheck.get(f.check) ?? []), f]);
  const out = [tint(`${title} (${findings.length})`)];
  for (const [check, list] of byCheck) {
    out.push(tint(`  ${check} (${list.length})`));
    for (const f of list.slice(0, CHECK_SHOWN)) out.push(`    ${f.key}: ${f.message}`);
    if (list.length > CHECK_SHOWN) out.push(`    … and ${list.length - CHECK_SHOWN} more`);
  }
  return out;
}

/** The check result as lines: counts, errors (red), warnings (yellow). `screen`: null for the project parts. */
export function formatCheck(result, { screen = null, color = false } = {}) {
  const c = result.counts;
  const out = [
    screen
      ? `${screen}: ${plural(c.cards, 'card')}, ${plural(c.parts, 'part')}, ${plural(c.acs, 'AC')} (${c.acsTestableNow} testable now), ${plural(c.issues, 'spec issue')}`
      : 'project parts:',
    `source: ${c.stale} stale, ${c.staleDropped ?? 0} dropped but changed in the file, ${c.notShown} not shown, ${c.notRewritten} not rewritten; ${plural(c.acksWaitingReview, 'ack')} waiting for review`,
  ];
  if (!result.errors.length && !result.warnings.length) return [...out, 'No errors or warnings.'];
  return [...out, ...findingLines('Errors', result.errors, paint(31, color)), ...findingLines('Warnings', result.warnings, paint(33, color))];
}

/** --project, else the one project .canonspec.json links. */
function projectOf(flags, cwd) {
  const found = optionalRepoConfig(cwd);
  if (flags.project !== undefined) {
    if (typeof flags.project !== 'string' || !flags.project) throw new CommandError('--project needs a project id');
    return { projectId: flags.project, config: found?.config ?? null };
  }
  if (!found) throw new CommandError('no .canonspec.json here or above: name a project with --project <id>');
  const { projects } = found.config;
  if (projects.length !== 1) throw new CommandError(`.canonspec.json links several projects (${projects.join(', ')}); name one with --project <id>`);
  return { projectId: projects[0], config: found.config };
}

/** `canonspec check [<screenId>] [--project <id>] [--json]`. Returns the exit code: 0 no errors, 1 usage, 2 errors found or the server failed. */
export async function runCheck({ cwd, args = [], flags = {}, connect, call = callMcpToolResult, print, printError = print, color = false }) {
  try {
    checkFlags(flags, ['project', 'json'], 'check');
    if (args.length > 1) throw new CommandError('check takes at most one screen id');
    const [screen] = args;
    const { projectId, config } = projectOf(flags, cwd);
    const connection = await connect(config);
    const result = structuredOf(await call(connection, 'check_reading', { projectId, ...(screen && { screen }) }, fetch, { timeoutMs: CALL_TIMEOUT_MS }));
    if (!Array.isArray(result?.errors) || !Array.isArray(result?.warnings) || !result.counts) {
      throw new McpHttpError('server', 'check_reading returned something that is not a check result');
    }
    if (flags.json) print(JSON.stringify(result, null, 2));
    else for (const line of formatCheck(result, { screen: screen ?? null, color })) print(line);
    return result.errors.length ? 2 : 0;
  } catch (err) {
    if (err instanceof CommandError) {
      printError(`canonspec check: ${err.message}`);
      if (err.exitCode === 1) printError(CHECK_USAGE);
      return err.exitCode;
    }
    if (err instanceof SyncError || err instanceof McpHttpError) {
      printError(`canonspec check: ${err.message}`);
      return 2;
    }
    throw err;
  }
}
