// Per-project access is only as good as its least-guarded entry point. This test reads the
// source the way registry-drift.test.ts does and classifies every Server Action, MCP tool,
// route handler and project page: GUARDED means it calls the access module before its first
// other database touch. PENDING is the explicit list of entry points left unguarded and it must
// stay empty; the test fails in BOTH directions, so an entry must leave the list once guarded and a new,
// unguarded entry point (added by some later feature, as the plugin API once was) cannot
// slip in silently. No DB needed.
//
// Limits of a text scan: it proves a guard call textually precedes the first database touch in
// the entry's own body. It does not prove the guard dominates every path, that it authorizes the
// same id that is later written, or that no database read hides behind a helper missing from
// DB_TOUCHES. Review still has to cover those.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTION_NAMES, MCP_TOOL_NAMES } from '@/lib/usage/registry';

const SRC = path.resolve(__dirname, '../../../src');
// Comments are stripped first: a header comment that mentions `prisma.screen.findUnique` must
// not count as a database touch. Line comments only when preceded by whitespace or line start,
// so 'http://…' inside a string survives.
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const read = (relative: string) => stripComments(readFileSync(path.join(SRC, relative), 'utf8'));

function walk(dir: string, file: string, base = ''): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    const relative = base ? `${base}/${entry}` : entry;
    if (statSync(full).isDirectory()) return walk(full, file, relative);
    return entry === file ? [relative] : [];
  });
}

/** True when a guard call appears, and appears before every touch (string or RegExp; first index wins). */
function guardedBefore(body: string, guards: RegExp, touches: readonly (string | RegExp)[]): boolean {
  const guard = body.search(guards);
  if (guard < 0) return false;
  const indexes = touches.map((t) => (typeof t === 'string' ? body.indexOf(t) : body.search(t))).filter((i) => i >= 0);
  return guard < Math.min(...indexes, Number.POSITIVE_INFINITY);
}

/** An action block ends at its first column-0 `});`, so later helpers in the file are not part of it. */
const actionBlockEnd = (block: string) => {
  const end = block.search(/^\}\);/m);
  return end < 0 ? block : block.slice(0, end);
};

/** An MCP tool chunk ends at the next column-0 `}` (end of its register function). */
const toolChunkEnd = (chunk: string) => {
  const end = chunk.search(/^\}/m);
  return end < 0 ? chunk : chunk.slice(0, end);
};

const HTTP_HANDLER = /export\s+(?:const\s+(GET|POST|PUT|PATCH|DELETE)\s*=|(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b)/g;
const handlerCount = (source: string) => [...source.matchAll(HTTP_HANDLER)].length;

/** Files whose first statement is the 'use server' directive. */
const isUseServerFile = (source: string) => /^\s*(['"])use server\1;?[ \t]*$/m.test(source.split(/^\s*import\b/m)[0]);

function allFiles(dir: string, base = ''): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const relative = base ? `${base}/${entry}` : entry;
    return statSync(path.join(dir, entry)).isDirectory() ? allFiles(path.join(dir, entry), relative) : [relative];
  });
}

const DB_TOUCHES = ['prisma.', 'Core(', 'checkLocLanguages(', 'buildAgentSpecInput(', 'lookupDesignImage(', 'loadProjectSpecGraph(', 'loadSpecGraphInput(', 'findDuplicateSpecs(', 'previewResync(', 'resyncDesignFromFrame(', 'createDesignFromFrame(', 'preflightProjectExport(', 'buildExportHtml(', 'loadIncomingRefs(', 'loadRefTargets(', 'loadGuide(', 'loadFlowPage(', 'loadScreenFlows(', 'screenFlowsFor(', 'findBrokenRefs(', 'languageConfigFor(', 'primaryLanguageFor(', /\b(prisma|tx|db)\./];

// Entry points that are not project-scoped at all: org membership and account-level actions, project creation (admin or team lead, decided in createProjectCore), auth plumbing.
const NOT_PROJECT_SCOPED = new Set([
  'action:updateUserRole',
  // org membership, admin-only via requireRole(['admin'])
  'action:addOrgUser',
  'action:deactivateUser',
  'action:reactivateUser',
  'action:listApiKeys',
  'action:createApiKey',
  'action:revokeApiKey',
  'action:saveFigmaToken',
  'action:createProject',
  // org-level, admin-only via requireRole(['admin']) (no team exists yet to authorize against)
  'action:createTeam',
  'mcp:create_project',
  'route:app/api/auth/[...nextauth]/route.ts',
  // local mode only (lib/local-mode.ts): mints the local admin's own session, 404 unless the CLI
  // enabled it on loopback; touches no project data
  'route:app/api/local-session/route.ts',
  'route:app/api/mcp/route.ts',
  'route:app/api/plugin/me/route.ts',
  // account-level: the Figma plugin build itself, read from disk for any signed-in user; it
  // touches no database row and carries no project data
  'route:app/api/figma-plugin/download/route.ts',
]);

function scan(): { actions: number; tools: number; unguarded: string[] } {
  const out: string[] = [];
  let actions = 0;
  let tools = 0;

  // Server Actions: every `export const name = withUsage(` block in lib/actions.
  for (const file of readdirSync(path.join(SRC, 'lib/actions')).filter((f) => f.endsWith('.ts'))) {
    const source = read(`lib/actions/${file}`);
    const blocks = source.split(/(?=export const \w+ = withUsage\()/).slice(1);
    for (const whole of blocks) {
      const block = actionBlockEnd(whole);
      const name = /export const (\w+) = withUsage\(/.exec(block)![1];
      const id = `action:${name}`;
      actions += 1;
      if (NOT_PROJECT_SCOPED.has(id)) continue;
      if (!guardedBefore(block, /\b(tryAuthorize|authorize|tryAuthorizeTeam|authorizeTeam)\(/, DB_TOUCHES)) out.push(id);
    }
  }

  // MCP tools: each `server.registerTool('name'` chunk across the ten registrar files.
  // The html tools' bodies (createDesignFromHtmlTool, replaceDesignHtmlTool, previewDesignHtmlTool) live beside their registrations and run mcpAuthorize first.
  const mcp = ['lib/mcp/tools.ts', 'lib/mcp/write-tools.ts', 'lib/mcp/search-tools.ts', 'lib/mcp/related-tools.ts', 'lib/mcp/narrative-tools.ts', 'lib/mcp/ac-tools.ts', 'lib/mcp/diff-tools.ts', 'lib/mcp/history-tools.ts', 'lib/mcp/design-tools.ts', 'lib/mcp/sync-tools.ts', 'lib/mcp/import-tools.ts', 'lib/mcp/reading-tools.ts', 'lib/mcp/excel-tools.ts', 'lib/mcp/question-tools.ts', 'lib/mcp/change-request-tools.ts', 'lib/mcp/checklist-tools.ts', 'lib/mcp/project-tools.ts'].map(read).join('\n');
  for (const chunk of mcp.split(/(?=server\.registerTool\()/).slice(1)) {
    const name = /server\.registerTool\(\s*'([a-z0-9_]+)'/.exec(chunk)![1];
    const body = toolChunkEnd(chunk);
    const id = `mcp:${name}`;
    tools += 1;
    if (NOT_PROJECT_SCOPED.has(id)) continue;
    if (!guardedBefore(body, /\b(mcpAuthorize|accessibleProjectIds|createDesignFromHtmlTool|replaceDesignHtmlTool|previewDesignHtmlTool)\(/, DB_TOUCHES)) out.push(id);
  }

  // Route handlers.
  for (const relative of walk(path.join(SRC, 'app'), 'route.ts')) {
    const id = `route:app/${relative}`;
    if (NOT_PROJECT_SCOPED.has(id)) continue;
    if (!guardedBefore(read(`app/${relative}`), /\b(authorizeFor|authorize|accessibleProjectIds|designUploadRoute)\(/, DB_TOUCHES)) out.push(id);
  }

  // Pages under /projects/[projectId], plus the home page's project list.
  for (const relative of walk(path.join(SRC, 'app/[locale]/projects/[projectId]'), 'page.tsx')) {
    const id = `page:projects/[projectId]/${relative}`;
    if (!guardedBefore(read(`app/[locale]/projects/[projectId]/${relative}`), /\brequireProjectPage\(/, DB_TOUCHES)) out.push(id);
  }
  // Team pages: requireTeamPage must come before any DB touch (a team the caller is not in is a 404).
  for (const relative of walk(path.join(SRC, 'app/[locale]/teams/[teamId]'), 'page.tsx')) {
    const id = `page:teams/[teamId]/${relative}`;
    if (!guardedBefore(read(`app/[locale]/teams/[teamId]/${relative}`), /\brequireTeamPage\(/, DB_TOUCHES)) out.push(id);
  }
  if (!read('app/[locale]/page.tsx').includes('accessibleProjectIds(')) out.push('page:home');

  return { actions, tools, unguarded: out.sort() };
}

// Phase 1 shipped with every entry point guarded. Anything that shows up as unguarded from here
// on is a new entry point that has to call the access module first -- do not add it here.
const PENDING = new Set<string>();

describe('per-project access coverage', () => {
  it('scanner helpers bound blocks and detect touches (self-test)', () => {
    const guard = /\bauthorize\(/;
    expect(guardedBefore('authorize(x); prisma.a.find()', guard, DB_TOUCHES)).toBe(true);
    expect(guardedBefore('prisma.a.find(); authorize(x)', guard, DB_TOUCHES)).toBe(false);
    expect(guardedBefore('tx.a.find(); authorize(x)', guard, DB_TOUCHES)).toBe(false);
    expect(guardedBefore('await languageConfigFor(id); authorize(x)', guard, DB_TOUCHES)).toBe(false);
    expect(guardedBefore('await primaryLanguageFor(id); authorize(x)', guard, DB_TOUCHES)).toBe(false);
    expect(guardedBefore('projectIdForRefKey(k); authorize(x)', guard, DB_TOUCHES)).toBe(true);
    // A guard in a later helper must not count for the action before it.
    expect(actionBlockEnd('export const a = withUsage(\n  async () => {\n    prisma.x()\n  }\n});\nfunction h() { authorize(1) }')).not.toContain('authorize');
    expect(toolChunkEnd("server.registerTool('a', {}, () => { prisma.x() });\n}\nfunction h() { mcpAuthorize() }")).not.toContain('mcpAuthorize');
    expect(handlerCount('export const GET = a();\nexport async function POST() {}')).toBe(2);
    expect(handlerCount('export const GET = a();\nexport const OPTIONS = b();')).toBe(1);
    expect(guardedBefore('await requireTeamPage(id); prisma.team.find()', /\brequireTeamPage\(/, DB_TOUCHES)).toBe(true);
    expect(guardedBefore('prisma.team.find(); await requireTeamPage(id)', /\brequireTeamPage\(/, DB_TOUCHES)).toBe(false);
    expect(isUseServerFile("'use server';\nimport x from 'y';")).toBe(true);
    expect(isUseServerFile("import x from 'y';\n'use server';")).toBe(false);
  });

  // designUploadRoute() counts as the guard for the routes that use it, so the wrapper itself must
  // authorize the screen before it touches the database.
  it('designUploadRoute authorizes before any database touch', () => {
    const source = read('lib/design-ingest/web-route.ts');
    const body = source.slice(source.indexOf('export function designUploadRoute'));
    expect(guardedBefore(body, /\bauthorizeFor\(/, DB_TOUCHES)).toBe(true);
  });

  it('every route file exports exactly one HTTP handler (a second cannot hide behind the first guard)', () => {
    const multi = walk(path.join(SRC, 'app'), 'route.ts').filter((r) => handlerCount(readFileSync(path.join(SRC, 'app', r), 'utf8')) > 1);
    expect(multi).toEqual([]);
  });

  it('MCP tools are registered only in the ten scanned registrar files', () => {
    const registrars = ['tools.ts', 'write-tools.ts', 'search-tools.ts', 'related-tools.ts', 'narrative-tools.ts', 'ac-tools.ts', 'diff-tools.ts', 'history-tools.ts', 'design-tools.ts', 'sync-tools.ts', 'import-tools.ts', 'reading-tools.ts', 'excel-tools.ts', 'question-tools.ts', 'change-request-tools.ts', 'checklist-tools.ts', 'project-tools.ts'];
    const stray = allFiles(path.join(SRC, 'lib/mcp')).filter(
      (f) => !registrars.includes(f) && readFileSync(path.join(SRC, 'lib/mcp', f), 'utf8').includes('server.registerTool('),
    );
    expect(stray).toEqual([]);
  });

  it("every 'use server' file lives directly in lib/actions", () => {
    const outside = allFiles(SRC)
      .filter((f) => /\.tsx?$/.test(f) && isUseServerFile(readFileSync(path.join(SRC, f), 'utf8')))
      .filter((f) => !/^lib\/actions\/[^/]+$/.test(f));
    expect(outside).toEqual([]);
  });

  // A broken split regex would find nothing and pass with an empty list. The usage registry is
  // already kept equal to the source by registry-drift.test.ts, so it is the yardstick here.
  it('sees every action and every MCP tool the usage registry knows', () => {
    const { actions, tools } = scan();
    expect(actions).toBe(ACTION_NAMES.length);
    expect(tools).toBe(MCP_TOOL_NAMES.length);
  });

  it('the unguarded list must stay empty (matches PENDING, which is empty)', () => {
    expect(scan().unguarded).toEqual([...PENDING].sort());
  });
});
