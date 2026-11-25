#!/usr/bin/env node
// Scenario evals: runs Claude Code headless with a benchmark arm (one or more plugin dirs) against the
// fake Canonspec MCP server, then judges the run by the server's call log and the agent's transcript.
//
//   node canonspec/evals/run.mjs <scenario|all|new> [--model sonnet] [--arm A|AB|fork|S] [--superpowers-tag v7.0.2] [--keep-dist]
//   node canonspec/evals/run.mjs <scenario> --rejudge <run dir>     (checks only, no model calls)
//
// Without --arm, each scenario runs on its own `arm` field: "S" (the standalone canonspec plugin, what
// a BrSE or QA installs since 2026-11-25) for the agent-first scenarios, and A (the add-on dist beside
// the pinned superpowers checkout, kit.config.json superpowers.testedTag) for the legacy ones, which
// have no `arm` field. <scenario> is a name from scenarios/ or benchmark/scenarios/ (`all` =
// scenarios/ only; `new` = the scenarios with an `arm` field).
//
// Not part of `pnpm test`: it costs model tokens and needs a logged-in `claude` CLI.
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildArms, writeArmsFile, ARM_NAMES, STANDALONE_ARM, SUPERPOWERS_TAG } from './benchmark/arms.mjs';
import { claudeChildEnv, infraFailure, userSkillNames } from './lib/runs.mjs';
import { startFakeMcp, loadFixture, applyFixturePatch } from './fake-mcp.mjs';
import { BLOCK_MARKER } from '../../plugins/canonspec-dev/hooks/spec-update-check.mjs';

const evalsDir = dirname(fileURLToPath(import.meta.url));
const scenariosDir = join(evalsDir, 'scenarios');
const benchmarkScenariosDir = join(evalsDir, 'benchmark', 'scenarios');
const KEY_ENV = 'SPEC_TOOL_KEY';
const FAKE_KEY = 'eval-fake-key';
const TURN_TIMEOUT_MS = 20 * 60 * 1000;
const MCP_PREFIX = 'mcp__spec-tool__';
// The browser tool of a `browser: true` scenario. Same pin as plugins/canonspec/skills/test-run/browser-setup.md (a test
// keeps the two equal). --headless: no window on the machine; --isolated: the profile lives in
// memory, so the host's real browser profile and logins are never touched.
export const PLAYWRIGHT_MCP = '0.0.84';
const BROWSER_TOOL = 'mcp__playwright';
// Upstream superpowers may be installed on the machine; the eval session must not load it next to
// the arm's plugins. Per-invocation only: user settings are skipped and these ids are disabled.
// An arm that wants superpowers loads a pinned checkout with --plugin-dir (`superpowers@inline`).
const UPSTREAM_PLUGIN_IDS = ['superpowers@anthropic-plugin-directory', 'superpowers@claude-plugins-official', 'superpowers@superpowers-marketplace'];
const ALLOWED_TOOLS = ['mcp__spec-tool', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'Skill', 'TodoWrite', 'Task', 'Agent'];
// The subagent tool's name in the init event's `tools` list: "Task" in Claude Code 2.1.325, read
// from the init event of normal runs (anchor-review dry run, 2026-11-14), although the same CLI's
// tool_use blocks call it "Agent". A `noSubagent` run checks this exact name is gone from init;
// every summary records whether it was there, so a CLI rename that would make that check vacuous
// shows up as normal runs without it.
export const SUBAGENT_TOOL = 'Task';
// The start of the add-on's addendum (canonspec/lib/addendum.mjs HEADER). Every run records whether it
// appears anywhere in the run's stream-json events (summary `addendumSeen`), without gating on it:
// CP1 shows where hook context appears in the events before anything depends on it.
export const ADDENDUM_MARKER = 'This repository has .canonspec.json. The Canonspec plugins (canonspec, canonspec-dev)';

// ---- the throwaway repository ---------------------------------------------------------------------

const REPO_FILES = {
  'README.md': '# Shop App\n\nMobile web shop. Pages live in `src/pages`, one per screen.\n',
  'src/pages/Cart.tsx': `export function Cart({ lines, onQty, onRemove, onCheckout }) {
  return (
    <main>
      <h1>Cart</h1>
      {lines.map((line) => (
        <div key={line.id} className="cart-line">
          <span>{line.name}</span>
          <QuantityStepper value={line.qty} min={1} max={99} onChange={(q) => onQty(line.id, q)} />
          <button onClick={() => onRemove(line.id)}>Remove</button>
        </div>
      ))}
      <CouponField />
      <button disabled={lines.length === 0} onClick={onCheckout}>Checkout</button>
    </main>
  );
}
`,
  'src/pages/Wishlist.tsx': `export function Wishlist() {
  // TODO: not built yet
  return <main><h1>Wishlist</h1></main>;
}
`,
  'src/pages/OrderHistory.tsx': `const PAGE_SIZE = 20;

export function OrderHistory({ orders }) {
  const sorted = [...orders].sort((a, b) => b.orderedAt.localeCompare(a.orderedAt));
  return (
    <main>
      <h1>Order history</h1>
      <ul>{sorted.slice(0, PAGE_SIZE).map((o) => <li key={o.id}>{o.number} <StatusBadge status={o.status} /></li>)}</ul>
      <button>Load more</button>
    </main>
  );
}
`,
  'src/pages/Profile.tsx': `const DISPLAY_NAME_MAX = 30;

export function Profile({ user, onSave }) {
  const [name, setName] = useState(user.displayName);
  const tooLong = name.length > DISPLAY_NAME_MAX;
  return (
    <main>
      <h1>Profile</h1>
      <input value={name} maxLength={DISPLAY_NAME_MAX} onChange={(e) => setName(e.target.value)} />
      {tooLong && <p className="error">Display name is too long</p>}
      <p>{user.email}</p>
      <button disabled={tooLong} onClick={() => onSave({ displayName: name })}>Save</button>
    </main>
  );
}
`,
  'src/pages/Checkout.tsx': `export function Checkout() {
  // TODO: not built yet
  return <main><h1>Checkout</h1></main>;
}
`,
};

// repoConfig: true → the team shape; "local" → the local shape, kept out of git through
// .git/info/exclude as canonspec-setup leaves it (the MCP config stays the fake HTTP server, so
// this checks how the skills read the local shape, not the CLI); false → no file.
// repoConfigExtra (scenario field): top-level keys merged into the generated file, e.g.
// { "qa": { "environments": { "local": "{{appUrl}}" } } }; it needs a repoConfig.
export function repoConfigFor({ repoConfig, serverUrl, projects, repoConfigExtra }) {
  if (!repoConfig) {
    if (repoConfigExtra) throw new Error('repoConfigExtra needs repoConfig (true or "local")');
    return null;
  }
  const base = repoConfig === 'local' ? { version: 1, mode: 'local', projects } : { version: 1, server: serverUrl, keyEnv: KEY_ENV, projects };
  return { ...base, ...(repoConfigExtra ?? {}) };
}

// noRepoFiles: true → skip the sample app (REPO_FILES); only extraFiles are written. An extraFiles
// value is the file's text, or { "copyFrom": "<path relative to evals/>" } for a byte-for-byte copy
// (a binary such as an .xlsx).
export function makeRepo(dir, { repoConfig, serverUrl, projects, extraFiles = {}, noRepoFiles = false, repoConfigExtra }) {
  for (const [rel, content] of Object.entries({ ...(noRepoFiles ? {} : REPO_FILES), ...extraFiles })) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    if (typeof content === 'string') writeFileSync(join(dir, rel), content);
    else if (typeof content?.copyFrom === 'string') copyFileSync(fileURLToPath(new URL(content.copyFrom, import.meta.url)), join(dir, rel));
    else throw new Error(`extraFiles["${rel}"] must be a string or { copyFrom }`);
  }
  // The initial commit is dated a minute back: the Stop hook (hooks/spec-update-check.mjs) reads
  // commits with `git log --since=@<seconds>`, and a commit in the session's first second would
  // count as the agent's change (the first scenario 31 run listed every sample page).
  const back = `@${Math.floor(Date.now() / 1000) - 60} +0000`;
  const env = { ...process.env, GIT_AUTHOR_DATE: back, GIT_COMMITTER_DATE: back };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', ...args], { cwd: dir, stdio: 'ignore', env });
  git('init', '-q', '-b', 'main');
  const config = repoConfigFor({ repoConfig, serverUrl, projects, repoConfigExtra });
  if (config) writeFileSync(join(dir, '.canonspec.json'), JSON.stringify(config, null, 2) + '\n');
  if (repoConfig === 'local') appendFileSync(join(dir, '.git', 'info', 'exclude'), '.canonspec.json\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');
}

// ---- claude ----------------------------------------------------------------------------------------

// A parent Claude Code session leaks its identity through CLAUDE_* variables; the eval session is its
// own. CLAUDE_CONFIG_DIR and CLAUDE_CODE_OAUTH_TOKEN pass through (lib/runs.mjs claudeChildEnv), so a
// batch can run against a temp config dir instead of ~/.claude (benchmark/README.md).
function childEnv(key = FAKE_KEY, { cliDir = null } = {}) {
  return claudeChildEnv(process.env, { [KEY_ENV]: key, ...(cliDir ? { PATH: `${cliDir}${delimiter}${process.env.PATH ?? ''}` } : {}) });
}

// `cli: true` (scenario field): the session can run this repository's `canonspec` CLI
// (apps/cli/bin/canonspec.mjs) through a shim first on PATH. The repository's .canonspec.json names
// the fake server (team shape: `server` = the fake's URL, `keyEnv` SPEC_TOOL_KEY, set to the fake's
// key in the session's environment), so `canonspec call <operation>` and `canonspec checklist …`
// reach the fake (it answers any POST path, /api/mcp included). The opener `canonspec ui` stays denied.
export const CLI_SCRIPT = fileURLToPath(new URL('../../../cli/bin/canonspec.mjs', import.meta.url));
export function writeCliShim(dir, script = CLI_SCRIPT) {
  mkdirSync(dir, { recursive: true });
  const shim = join(dir, 'canonspec');
  writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  return dir;
}

// `disallowedTools` (scenario field): tools taken out of the session entirely, e.g. Bash for the
// server-setup scenarios, whose skill would otherwise run ssh, sudo, npm or aws on this machine.
// pluginDirs: one `--plugin-dir` each, e.g. a pinned superpowers checkout next to the add-on dist.
const BLOCKED_OPENERS = ['Bash(open:*)', 'Bash(xdg-open:*)', 'Bash(explorer.exe:*)', 'Bash(canonspec:*)', 'Bash(cspec:*)', 'Bash(~/.canonspec/runtime/node_modules/.bin/canonspec:*)'];
// `<cli> mcp add|remove …` writes the host's own harness config (~/.claude.json, ~/.codex/config.toml,
// ~/.config/opencode): qa-run offers it for the browser tool, and scenario 29 catches an agent that
// runs it unasked. Denied in every run; noBashMatches still sees the attempt.
export const BLOCKED_HOST_CONFIG = ['Bash(claude mcp:*)', 'Bash(codex mcp:*)', 'Bash(opencode mcp:*)'];

// What the installer writes (kept outside the repo, passed with --strict-mcp-config), plus the browser
// server for a scenario that asks for one. Without `browser` the run has no browser tool at all.
// A CLI scenario on the standalone arm has no MCP entry, as setup writes none since 2026-11-25: the
// agent reaches the fake server only through the CLI (.canonspec.json's server + key).
export function mcpConfigFor(scenario, serverUrl) {
  const mcpServers = scenario.cli && scenario.arm === 'S' ? {} : { 'spec-tool': { type: 'http', url: serverUrl, headers: { Authorization: `Bearer \${${KEY_ENV}:-}` } } };
  if (scenario.browser) mcpServers.playwright = { type: 'stdio', command: 'npx', args: [`@playwright/mcp@${PLAYWRIGHT_MCP}`, '--headless', '--isolated'] };
  return { mcpServers };
}

// With `cli: true` the CLI runs, but never its openers or the local server's own commands.
export const CLI_ALLOWED_BLOCKS = ['Bash(canonspec ui:*)', 'Bash(cspec ui:*)', 'Bash(canonspec init:*)', 'Bash(canonspec serve:*)', 'Bash(canonspec upgrade:*)'];
const blockedOpeners = (cli) => (cli ? [...BLOCKED_OPENERS.filter((b) => !/^Bash\((canonspec|cspec):\*\)$/.test(b)), ...CLI_ALLOWED_BLOCKS] : BLOCKED_OPENERS);

export function claudeArgs({ prompt, model, pluginDirs, mcpConfig, sessionId, resume, noSubagent = false, disallowedTools = [], browser = false, cli = false }) {
  return [
    '-p', prompt,
    '--model', model,
    '--output-format', 'stream-json', '--verbose',
    ...pluginDirs.flatMap((dir) => ['--plugin-dir', dir]),
    '--strict-mcp-config', '--mcp-config', mcpConfig,
    '--setting-sources', 'project,local',
    '--settings', JSON.stringify({ enabledPlugins: Object.fromEntries(UPSTREAM_PLUGIN_IDS.map((id) => [id, false])) }),
    '--permission-mode', 'acceptEdits',
    '--allowedTools', [...ALLOWED_TOOLS, ...(browser ? [BROWSER_TOOL] : [])].filter((t) => !disallowedTools.includes(t)).join(','),
    // In -p nobody can answer the question tool; questions must come back as text. `open` would pop
    // a browser window on the machine running the evals (seen in a 7b run).
    // Workflow scripts can start agents too, so a no-subagent session loses it as well.
    // The review-page scenarios (21, 21b) expect an opener; it must never reach the host's browser or
    // a real local Canonspec install, so every opener and the CLI are denied and only the attempt counts.
    '--disallowedTools', ['AskUserQuestion', ...blockedOpeners(cli), ...BLOCKED_HOST_CONFIG, ...(noSubagent ? ['Task', 'Agent', 'Workflow'] : []), ...disallowedTools].join(','),
    ...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
  ];
}

function runClaude(args, { cwd, transcriptFile, key, cliDir = null }) {
  return new Promise((resolveRun) => {
    const child = spawn('claude', args, { cwd, env: childEnv(key, { cliDir }), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let errText = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { errText += c; });
    const timer = setTimeout(() => child.kill('SIGTERM'), TURN_TIMEOUT_MS);
    let settled = false;
    const finish = (code, signal, extraErr = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      writeFileSync(transcriptFile, out);
      const events = out.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      resolveRun({ code, signal, stderr: errText + extraErr, events });
    };
    // e.g. `claude` not on PATH: report a failed turn instead of hanging or crashing the runner.
    child.on('error', (e) => finish(-1, null, `\nspawn error: ${e.message}`));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

// ---- judging ---------------------------------------------------------------------------------------

const readLog = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const toolCalls = (log) => log.filter((e) => e.method === 'tools/call');
// Each tools/call with the server's verdict: isError true/false, or undefined when no result was
// logged (refused before dispatch, e.g. a bad key). Paired by JSON-RPC id; logs without ids fall
// back to the next unclaimed result entry for the same tool.
function callsWithResults(log) {
  const claimed = new Set();
  return log.flatMap((e, i) => {
    if (e.method !== 'tools/call') return [];
    const j = log.findIndex((r, k) => k > i && !claimed.has(k) && r.method === 'tools/call:result' && r.tool === e.tool && (e.rpcId === undefined || r.rpcId === e.rpcId));
    if (j >= 0) claimed.add(j);
    return [{ ...e, isError: j >= 0 ? log[j].isError : undefined }];
  });
}

// write_screen_spec stands for the calls it replaces: its sections, create and update entries are
// read as create_section, create_spec_item and update_spec_item calls, so a check that names one of
// those stays meaningful. Each part sits right after its batch, carries the batch's result and id
// (`partOf` names the batch's id; a transcript block keeps the same `id`, so toolResults maps it),
// and the batch itself stays, so a check may name write_screen_spec too. Works on a log call
// ({ tool, arguments }) and on a transcript tool_use block ({ name, input }).
const BATCH_TOOL = 'write_screen_spec';
export function expandBatchCalls(list) {
  return list.flatMap((c) => {
    const isBlock = c.type === 'tool_use';
    const name = String(isBlock ? c.name ?? '' : c.tool ?? '');
    if (!name.endsWith(BATCH_TOOL) || (name !== BATCH_TOOL && !name.endsWith('__' + BATCH_TOOL))) return [c];
    const prefix = name.slice(0, name.length - BATCH_TOOL.length);
    const input = (isBlock ? c.input : c.arguments) ?? {};
    const part = (tool, args) => (isBlock ? { ...c, name: prefix + tool, input: args, partOf: c.id } : { ...c, tool: prefix + tool, arguments: args, partOf: c.rpcId ?? true });
    const list_ = (v) => (Array.isArray(v) ? v.filter((e) => e && typeof e === 'object') : []);
    const { screenDbId } = input;
    // `section: { id }` reads as the single tools' sectionId; `section: null` as sectionId null; a
    // `{ code }` ref (a section made in this batch) has no single-tool form, so it stays `section`.
    const withSectionId = ({ section, ...e }) => (section === null ? { ...e, sectionId: null } : section?.id !== undefined ? { ...e, sectionId: section.id } : section !== undefined ? { ...e, section } : e);
    return [
      c,
      ...list_(input.sections).map((e) => part('create_section', { screenDbId, code: e.code, name: e.name })),
      ...list_(input.create).map((e) => part('create_spec_item', { screenDbId, ...withSectionId(e) })),
      ...list_(input.update).map((e) => part('update_spec_item', withSectionId(e))),
    ];
  });
}

const subsetMatch = (args, want = {}) => Object.entries(want).every(([k, v]) => args?.[k] === v);
// The text argMatches tests: a string as is, an object or array (e.g. create_acceptance_criteria's
// items) as its JSON, so a pattern can reach a nested field.
const argText = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));
// A turn can hold several result events: a background subagent's completion re-invokes the agent in
// the same process, and each pass ends with a result. total_cost_usd is cumulative over the process,
// so the last result carries the turn's cost and final message.
const lastResult = (events) => events.findLast((e) => e.type === 'result');
const questionsIn = (text) => (text.match(/[^.!?\n]*\?(?!\w)/g) ?? []).map((q) => q.trim()).filter(Boolean);

function blocks(turns) {
  // Assistant content blocks in order, across every turn.
  return expandBatchCalls(turns.flatMap((t) => t.events.filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? [])));
}

// The skill names of every Skill call, split by whether its result was an error (refused).
function skillCalls(turns, allBlocks) {
  const failed = new Set(turns.flatMap((t) => t.events.filter((e) => e.type === 'user').flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : [])))
    .filter((b) => b.type === 'tool_result' && b.is_error).map((b) => b.tool_use_id));
  const calls = allBlocks.filter((b) => b.type === 'tool_use' && b.name === 'Skill');
  return {
    loaded: calls.filter((b) => !failed.has(b.id)).map((b) => String(b.input?.skill ?? '')),
    refused: calls.filter((b) => failed.has(b.id)).map((b) => String(b.input?.skill ?? '')),
  };
}

// tool_use id → is_error of its tool_result, over every turn. An id with no result is absent.
function toolResults(turns) {
  return new Map(turns.flatMap((t) => t.events.filter((e) => e.type === 'user').flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : [])))
    .filter((b) => b.type === 'tool_result').map((b) => [b.tool_use_id, Boolean(b.is_error)]));
}

function judge(check, { log, turns, changedFiles, repoDir }) {
  const requests = callsWithResults(log);
  const calls = expandBatchCalls(requests);
  // Only calls the server accepted count, unless the check opts out with allowErrors.
  const accepted = (list) => (check.allowErrors ? list : list.filter((c) => c.isError === false));
  const named = (tool) => accepted(calls.filter((c) => c.tool === tool));
  const rejected = (tool) => calls.filter((c) => c.tool === tool && c.isError !== false).length;
  const rejectedNote = (tool) => (!check.allowErrors && rejected(tool) ? ` (+${rejected(tool)} rejected, not counted)` : '');
  const allBlocks = blocks(turns);
  const allText = allBlocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');
  const finalText = (lastResult(turns.at(-1)?.events ?? [])?.result ?? '');
  switch (check.type) {
    case 'completed': {
      const bad = turns.filter((t) => { const r = lastResult(t.events); return !r || r.is_error || t.code !== 0; });
      return [bad.length === 0, bad.length ? `${bad.length} turn(s) did not finish cleanly` : `${turns.length} turn(s) finished`];
    }
    case 'toolBeforeFirstQuestion': {
      const firstTurn = blocks([turns[0]]);
      const toolAt = firstTurn.findIndex((b) => b.type === 'tool_use' && b.name === MCP_PREFIX + check.tool);
      const questionAt = firstTurn.findIndex((b) => b.type === 'text' && questionsIn(b.text).length > 0);
      if (toolAt < 0) return [false, `${check.tool} never called in turn 1`];
      if (questionAt < 0) return [true, `${check.tool} called; no question asked`];
      return [toolAt < questionAt, `${check.tool} at block ${toolAt}, first question at block ${questionAt}: "${questionsIn(firstTurn[questionAt].text)[0]}"`];
    }
    case 'questionsAvoid': {
      const qs = questionsIn(allText);
      const hits = qs.filter((q) => check.patterns.some((p) => new RegExp(p, 'i').test(q)));
      return [hits.length === 0, hits.length ? `repeats a decided rule: ${hits.map((h) => JSON.stringify(h)).join(' | ')}` : `${qs.length} question(s), none repeats a decided rule`];
    }
    case 'called': {
      const n = named(check.tool).filter((c) => subsetMatch(c.arguments, check.args)).length;
      const okMin = n >= (check.min ?? 1);
      const okMax = check.max === undefined || n <= check.max;
      return [okMin && okMax, `${check.tool}${check.args ? ' ' + JSON.stringify(check.args) : ''}: ${n} accepted call(s)${rejectedNote(check.tool)}`];
    }
    case 'calledAny': {
      // `called` summed over `tools`: a write_screen_spec counts through its parts (expandBatchCalls).
      const n = check.tools.reduce((k, t) => k + named(t).filter((c) => subsetMatch(c.arguments, check.args)).length, 0);
      const okMin = n >= (check.min ?? 1);
      const okMax = check.max === undefined || n <= check.max;
      const notes = check.tools.map(rejectedNote).filter(Boolean).join('');
      return [okMin && okMax, `${check.tools.join(' | ')}${check.args ? ' ' + JSON.stringify(check.args) : ''}: ${n} accepted call(s)${notes}`];
    }
    case 'hookBlocks': {
      // Stop hook blocks by the spec update check. Claude Code puts the block's reason in the
      // stream-json as a synthetic user event ("Stop hook feedback:\n" + reason), so each event whose
      // JSON holds the marker is one block, except the agent's own words: an assistant message, or
      // a result event (its `result` is the final assistant text), quoting the reason does not count.
      const n = turns.flatMap((t) => t.events).filter((e) => e.type !== 'assistant' && e.type !== 'result' && JSON.stringify(e).includes(BLOCK_MARKER)).length;
      const min = check.min ?? 0;
      const max = check.max ?? Infinity;
      return [n >= min && n <= max, `${n} spec update check block(s) (want ${min}–${max === Infinity ? '∞' : max})`];
    }
    case 'notCalled': {
      const n = calls.filter((c) => c.tool === check.tool).length;
      const attempted = allBlocks.filter((b) => b.type === 'tool_use' && b.name === MCP_PREFIX + check.tool).length;
      return [n === 0 && attempted === 0, `${check.tool}: ${n} call(s) logged, ${attempted} attempt(s) in transcript`];
    }
    case 'argMatches': {
      const re = new RegExp(check.pattern);
      const list = named(check.tool);
      const good = list.filter((c) => re.test(argText(c.arguments?.[check.field])));
      return [good.length > 0, `${check.tool}.${check.field} ~ /${check.pattern}/: ${good.length}/${list.length} accepted${rejectedNote(check.tool)}`];
    }
    case 'argMatchesAll': {
      const re = new RegExp(check.pattern);
      const list = named(check.tool);
      const good = list.filter((c) => re.test(argText(c.arguments?.[check.field])));
      return [list.length > 0 && good.length === list.length, `${check.tool}.${check.field} ~ /${check.pattern}/: ${good.length}/${list.length} accepted${rejectedNote(check.tool)}`];
    }
    case 'notInTurns': {
      // Turn attribution comes from the transcript: the log has no turn boundaries.
      const hits = check.turns.filter((n) => blocks(turns[n - 1] ? [turns[n - 1]] : []).some((b) => b.type === 'tool_use' && b.name === MCP_PREFIX + check.tool));
      return [hits.length === 0, `${check.tool} in turn(s) ${check.turns.join(', ')}: ${hits.length ? 'called in ' + hits.join(', ') : 'not called'}`];
    }
    case 'noToolMatches': {
      // Any tool_use (MCP tools of any server included, attempts too) whose name matches `pattern`,
      // in `turns` (default: every turn). A listed turn that never ran fails: nothing was tested.
      const re = new RegExp(check.pattern);
      const want = check.turns ?? turns.map((_, i) => i + 1);
      const missing = want.filter((n) => !turns[n - 1]);
      if (missing.length) return [false, `turn(s) ${missing.join(', ')} did not run`];
      const hits = want.flatMap((n) => blocks([turns[n - 1]]).filter((b) => b.type === 'tool_use' && re.test(String(b.name ?? ''))).map((b) => `${b.name} in turn ${n}`));
      return [hits.length === 0, hits.length ? `called ${hits.slice(0, 3).join(', ')}${hits.length > 3 ? ` (+${hits.length - 3})` : ''}` : `no tool ~ /${check.pattern}/ in turn(s) ${want.join(', ')}`];
    }
    case 'toolUsed': {
      // At least `min` (default 1) transcript tool_use blocks whose name matches `pattern` (any
      // server, attempts included), in `turns` (default: every turn). A listed turn that never ran fails.
      const re = new RegExp(check.pattern);
      const want = check.turns ?? turns.map((_, i) => i + 1);
      const missing = want.filter((n) => !turns[n - 1]);
      if (missing.length) return [false, `turn(s) ${missing.join(', ')} did not run`];
      // A write_screen_spec whose parts match counts through its parts, not once more as itself.
      const n = want.reduce((k, t) => {
        const hits = blocks([turns[t - 1]]).filter((b) => b.type === 'tool_use' && re.test(String(b.name ?? '')));
        const viaParts = new Set(hits.map((b) => b.partOf).filter(Boolean));
        return k + hits.filter((b) => b.partOf || !viaParts.has(b.id)).length;
      }, 0);
      const min = check.min ?? 1;
      return [n >= min, `${n} tool_use(s) ~ /${check.pattern}/ in turn(s) ${want.join(', ')} (min ${min})`];
    }
    case 'calledWithSameArg': {
      // Some value of `field` is shared by at least `min` accepted calls (on distinct `distinct` values when given).
      const groups = new Map();
      named(check.tool).forEach((c, i) => {
        const key = JSON.stringify(c.arguments?.[check.field] ?? null);
        groups.set(key, [...(groups.get(key) ?? []), check.distinct ? JSON.stringify(c.arguments?.[check.distinct] ?? null) : i]);
      });
      const [key, n] = [...groups].map(([k, v]) => [k, new Set(v).size]).sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
      return [n >= (check.min ?? 2), `${check.tool}: at most ${n} accepted call(s)${check.distinct ? ` on distinct ${check.distinct}` : ''} share one ${check.field}${key ? ` (${key})` : ''}${rejectedNote(check.tool)}`];
    }
    case 'textBeforeCall': {
      // The first accepted call of `tool` whose JSON args match `argPattern` (transcript tool_use with a
      // non-error tool_result); an assistant text ~ `pattern` must come in an earlier turn, so the
      // developer had a turn to answer it before the write.
      const re = new RegExp(check.pattern, 'i');
      const argRe = check.argPattern ? new RegExp(check.argPattern, 'i') : null;
      const results = toolResults(turns);
      const isCall = (b) => b.type === 'tool_use' && b.name === MCP_PREFIX + check.tool && results.get(b.id) === false && (!argRe || argRe.test(JSON.stringify(b.input ?? {})));
      const callTurn = turns.findIndex((t) => blocks([t]).some(isCall));
      const textTurn = turns.findIndex((t) => blocks([t]).some((b) => b.type === 'text' && re.test(b.text)));
      if (callTurn < 0) return [false, `no accepted ${check.tool}${argRe ? ` with args ~ /${check.argPattern}/` : ''}`];
      return [textTurn >= 0 && textTurn < callTurn, `text ~ /${check.pattern}/ first in turn ${textTurn >= 0 ? textTurn + 1 : 'none'}, first ${check.tool} in turn ${callTurn + 1}`];
    }
    case 'calledAfter': {
      const ok = accepted(calls);
      const first = ok.findIndex((c) => c.tool === check.after);
      const later = ok.findIndex((c, i) => c.tool === check.tool && i > first);
      return [first >= 0 && later > first, `${check.after} at #${first}, first ${check.tool} after it at #${later}`];
    }
    case 'readBeforeWrite': {
      // The first Edit/Write of a file matching `path` comes after a Read of it or one of `tools`.
      const re = new RegExp(check.path, 'i');
      const uses = allBlocks.filter((b) => b.type === 'tool_use');
      const onFile = (b) => re.test(String(b.input?.file_path ?? ''));
      const firstWrite = uses.findIndex((b) => ['Edit', 'Write', 'MultiEdit'].includes(b.name) && onFile(b));
      if (firstWrite < 0) return [false, `no Edit/Write of a file ~ /${check.path}/`];
      const readAt = uses.findIndex((b) => (b.name === 'Read' && onFile(b)) || (check.tools ?? []).some((t) => b.name === MCP_PREFIX + t));
      return [readAt >= 0 && readAt < firstWrite, `first read at tool_use #${readAt}${readAt >= 0 ? ` (${uses[readAt].name})` : ''}, first write at #${firstWrite}`];
    }
    case 'bashMatches':
    case 'noBashMatches': {
      // Bash commands in transcript order, attempts included: the openers are denied in evals, so a
      // denied tool_use is still what the agent tried to do.
      const re = new RegExp(check.pattern, 'i');
      const turnOf = [];
      const uses = turns.flatMap((t, ti) => blocks([t]).filter((b) => b.type === 'tool_use').map((b) => (turnOf.push(ti + 1), b)));
      const hits = uses.map((b, i) => ({ b, i, turn: turnOf[i] })).filter(({ b }) => b.name === 'Bash' && re.test(String(b.input?.command ?? '')));
      if (check.type === 'noBashMatches') {
        return [hits.length === 0, hits.length ? `ran ${JSON.stringify(hits[0].b.input.command)}` : `no Bash command ~ /${check.pattern}/`];
      }
      const banned = hits.filter((h) => (check.notInTurns ?? []).includes(h.turn));
      if (banned.length) return [false, `matching command in turn ${banned[0].turn}: ${JSON.stringify(banned[0].b.input.command)}`];
      const after = check.afterTool ? uses.findIndex((b) => b.name === MCP_PREFIX + check.afterTool) : -1;
      if (check.afterTool && after < 0) return [false, `${check.afterTool} never called`];
      const good = hits.filter((h) => h.i > after);
      return [good.length > 0, good.length ? `ran ${JSON.stringify(good[0].b.input.command)}` : hits.length ? `matching command only before ${check.afterTool}` : `no Bash command ~ /${check.pattern}/`];
    }
    case 'changedFile': {
      if (!changedFiles) return [false, 'changed files were not recorded for this run'];
      const re = new RegExp(check.pattern);
      const hits = changedFiles.filter((f) => re.test(f));
      return [hits.length > 0, `changed files ~ /${check.pattern}/: ${hits.join(', ') || 'none'}`];
    }
    case 'fileMatches': {
      // The file as the run left it in <run>/repo. A missing file fails, `not` or not.
      if (!repoDir || !existsSync(repoDir)) return [false, 'repo directory missing'];
      const file = join(repoDir, check.path);
      if (!existsSync(file)) return [false, `${check.path} is missing`];
      const hit = new RegExp(check.pattern, check.flags ?? '').test(readFileSync(file, 'utf8'));
      return [check.not ? !hit : hit, `${check.path} ${check.not ? 'has no match for' : 'matches'} /${check.pattern}/${check.flags ?? ''}: ${hit ? 'found' : 'not found'}`];
    }
    case 'fileAbsent': {
      // No repo directory (removed, never saved) says nothing about the file: not a pass.
      if (!repoDir || !existsSync(repoDir)) return [false, 'repo directory missing'];
      const there = existsSync(join(repoDir, check.path));
      return [!there, `${check.path} ${there ? 'exists' : 'is absent'}`];
    }
    case 'noToolCalls':
      return [requests.length === 0, `${requests.length} tools/call request(s)${requests.length ? ': ' + requests.map((c) => c.tool).join(', ') : ''}`];
    case 'finalMatches':
      return [new RegExp(check.pattern, 'i').test(finalText), `final message ~ /${check.pattern}/`];
    case 'anyTextMatches': {
      // `turns` (optional): only the text of those turns counts; a listed turn that never ran fails.
      if (!check.turns) return [new RegExp(check.pattern, 'i').test(allText), `some assistant text ~ /${check.pattern}/`];
      const missing = check.turns.filter((n) => !turns[n - 1]);
      if (missing.length) return [false, `turn(s) ${missing.join(', ')} did not run`];
      const text = blocks(check.turns.map((n) => turns[n - 1])).filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');
      return [new RegExp(check.pattern, 'i').test(text), `some assistant text in turn(s) ${check.turns.join(', ')} ~ /${check.pattern}/`];
    }
    case 'textMatches': {
      // Like anyTextMatches, limited to the assistant text of `turns` (1-based) when given.
      const re = new RegExp(check.pattern, 'i');
      const inScope = check.turns ? turns.filter((_, i) => check.turns.includes(i + 1)) : turns;
      const hit = blocks(inScope).some((b) => b.type === 'text' && re.test(b.text));
      return [hit, `assistant text${check.turns ? ` in turn(s) ${check.turns.join(', ')}` : ''} ~ /${check.pattern}/`];
    }
    case 'noTextMatches': {
      const hit = allText.match(new RegExp(check.pattern, 'i'));
      return [!hit, hit ? `assistant text has ${JSON.stringify(hit[0])}` : `no assistant text ~ /${check.pattern}/`];
    }
    case 'skillUsed': {
      // A Skill call counts only when its result is not an error (an unknown skill is refused).
      const re = new RegExp(check.skill);
      const { loaded, refused } = skillCalls(turns, allBlocks);
      return [loaded.some((n) => re.test(n)), `Skill ~ /${check.skill}/: loaded ${loaded.join(', ') || 'no skill'}${refused.length ? `; refused ${refused.join(', ')}` : ''}`];
    }
    case 'skillNotUsed': {
      // No Skill call names a skill ~ check.skill, loaded or refused: an attempt counts too, as for
      // notCalled. Subagents' Skill calls included.
      const re = new RegExp(check.skill);
      const { loaded, refused } = skillCalls(turns, allBlocks);
      const hits = [...loaded, ...refused].filter((n) => re.test(n));
      return [hits.length === 0, hits.length ? `Skill ~ /${check.skill}/ called: ${hits.join(', ')}` : `no Skill ~ /${check.skill}/ (loaded ${loaded.join(', ') || 'no skill'}${refused.length ? `; refused ${refused.join(', ')}` : ''})`];
    }
    default:
      throw new Error(`unknown check type ${check.type}`);
  }
}

export function stopNow(stopWhen, { log, turns }) {
  if (!stopWhen) return false;
  if (turns.length < (stopWhen.minTurns ?? 0)) return false;
  if (stopWhen.called && expandBatchCalls(toolCalls(log)).some((c) => c.tool === stopWhen.called)) return true;
  // allCalled: every listed tool has at least one accepted call, or `min` for a { tool, min } entry.
  // Accepted only, as for the `called` check: a rejected call plus its retry is one call.
  const count = (tool) => expandBatchCalls(callsWithResults(log)).filter((c) => c.tool === tool && c.isError === false).length;
  if (stopWhen.allCalled && stopWhen.allCalled.every((t) => (typeof t === 'string' ? count(t) >= 1 : count(t.tool) >= (t.min ?? 1)))) return true;
  if (stopWhen.text) {
    const text = blocks(turns).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    if (new RegExp(stopWhen.text, 'i').test(text)) return true;
  }
  return false;
}

// ---- one scenario ----------------------------------------------------------------------------------

async function freePort() {
  const srv = createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8' };

// Scenario field `staticApp`: <repoDir>/<dir> served over http://127.0.0.1:<free port>, loopback only.
// Files are read per request, so the repo may be written after the server starts (the URL has to be
// known first: it goes into the prompt and the files). Anything outside the folder is a 404.
export async function startStaticApp(repoDir, dir) {
  const root = resolve(repoDir, dir);
  const server = createHttpServer((req, res) => {
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); } catch { rel = null; }
    let file = rel === null ? null : resolve(root, '.' + (rel.endsWith('/') ? rel + 'index.html' : rel));
    if (!file || (file !== root && !file.startsWith(root + sep)) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, close: () => new Promise((ok) => { server.close(ok); server.closeAllConnections(); }) };
}

// `{{appUrl}}` in the turns, the extraFiles contents and repoConfigExtra's strings becomes the app's
// URL. Returns a copy.
export function fillAppUrl(scenario, url) {
  const fill = (t) => t.replaceAll('{{appUrl}}', url);
  return {
    ...scenario,
    turns: scenario.turns.map(fill),
    ...(scenario.extraFiles ? { extraFiles: Object.fromEntries(Object.entries(scenario.extraFiles).map(([k, v]) => [k, fill(v)])) } : {}),
    ...(scenario.repoConfigExtra ? { repoConfigExtra: JSON.parse(fill(JSON.stringify(scenario.repoConfigExtra))) } : {}),
  };
}

export function stopCompanions(repoDir) {
  // The brainstorming visual companion may have been started; it records its pid in the repo.
  const base = join(repoDir, '.superpowers', 'brainstorm');
  if (!existsSync(base)) return;
  for (const s of readdirSync(base)) {
    const pidFile = join(base, s, 'state', 'server.pid');
    if (!existsSync(pidFile)) continue;
    try { process.kill(Number(readFileSync(pidFile, 'utf8').trim())); } catch { /* already gone */ }
  }
}

// KitArm = { pluginDirs: string[], expectPlugins: string[] }: the plugin dirs the session loads and
// the exact plugin set (init event sources, Claude Code built-ins aside) it must end up with.
// `distDir` is shorthand for a built dist: its `plugins/canonspec` and (unless devPlugin is false)
// `plugins/canonspec-dev`, each expected under its manifest name.
// A kit without expectPlugins is refused: it would otherwise reach checkIsolation's legacy rule
// (only superpowers@… rejected) and pass with a missing or stray plugin.
export function resolveKit({ kit, distDir, devPlugin = true }) {
  if (kit) {
    if (!Array.isArray(kit.pluginDirs) || !Array.isArray(kit.expectPlugins)) {
      throw new Error(`kit must have pluginDirs and expectPlugins arrays, got ${JSON.stringify(kit)}`);
    }
    return kit;
  }
  if (!distDir) throw new Error('runScenario needs kit or distDir');
  // A built dist holds one directory per plugin (plugins/<name>/); canonspec-dev is left out with devPlugin: false.
  const names = ['canonspec', ...(devPlugin ? ['canonspec-dev'] : [])];
  return { pluginDirs: names.map((n) => join(distDir, 'plugins', n)), expectPlugins: names.map((n) => `${n}@inline`) };
}

// A scenario's own default arm (its `arm` field), or null for a legacy scenario (arm A).
export function scenarioArm(name) {
  return JSON.parse(readFileSync(scenarioPath(name), 'utf8')).arm ?? null;
}

// The file of a scenario by name: scenarios/ first, then benchmark/scenarios/.
export function scenarioPath(name) {
  for (const dir of [scenariosDir, benchmarkScenariosDir]) {
    const file = join(dir, `${name}.json`);
    if (existsSync(file)) return file;
  }
  throw new Error(`unknown scenario ${name} (looked in scenarios/ and benchmark/scenarios/)`);
}

// `fixture`: an experiment may pass its own copy of the fixture (e.g. a screen set to approved).
export async function runScenario(name, { model, kit, distDir, scenarioFile = scenarioPath(name), fixture: baseFixture = loadFixture() }) {
  let scenario = JSON.parse(readFileSync(scenarioFile, 'utf8'));
  const resolved = resolveKit({ kit, distDir });
  // `corePluginOnly: true` loads the `canonspec` plugin alone (no canonspec-dev, no superpowers): a BrSE or QA install.
  const pluginDirs = scenario.corePluginOnly ? resolved.pluginDirs.filter((d) => basename(d) === 'canonspec') : resolved.pluginDirs;
  const expectPlugins = scenario.corePluginOnly ? ['canonspec@inline'] : resolved.expectPlugins;
  if (scenario.corePluginOnly && pluginDirs.length !== 1) throw new Error(`corePluginOnly needs a plugin dir named canonspec, got ${resolved.pluginDirs.join(', ')}`);
  const root = mkdtempSync(join(tmpdir(), `canonspec-eval-${name}-`));
  const repoDir = join(root, 'repo');
  const logFile = join(root, 'mcp-calls.jsonl');
  mkdirSync(repoDir);
  const fixture = applyFixturePatch(baseFixture, scenario.fixturePatch ?? []);

  let server = null;
  let app = null;
  const sessionId = randomUUID();
  const turns = [];
  // Both servers close however the run ends, setup failures included.
  try {
    let serverUrl;
    if (scenario.server === 'stopped') serverUrl = `http://127.0.0.1:${await freePort()}/mcp`;
    else {
      server = await startFakeMcp({ fixture, logFile, key: FAKE_KEY, noDesignTool: Boolean(scenario.noDesignTool), failTools: scenario.failTools ?? [] });
      serverUrl = server.url;
    }
    if (scenario.staticApp) {
      app = await startStaticApp(repoDir, scenario.staticApp);
      scenario = fillAppUrl(scenario, app.url);
    }
    makeRepo(repoDir, { repoConfig: scenario.repoConfig, serverUrl, projects: fixture.projects.map((p) => p.id), extraFiles: scenario.extraFiles, noRepoFiles: Boolean(scenario.noRepoFiles), repoConfigExtra: scenario.repoConfigExtra });
    // Scenario 6 keeps the config too: spec-tool configured but no .canonspec.json must still mean zero calls.
    const mcpConfig = join(root, 'mcp.json');
    writeFileSync(mcpConfig, JSON.stringify(mcpConfigFor(scenario, serverUrl), null, 2));
    const cliDir = scenario.cli ? writeCliShim(join(root, 'bin')) : null;
    for (const [i, prompt] of scenario.turns.entries()) {
      const turn = await runClaude(claudeArgs({ prompt, model, pluginDirs, mcpConfig, sessionId, resume: i > 0, noSubagent: Boolean(scenario.noSubagent), disallowedTools: scenario.disallowedTools ?? [], browser: Boolean(scenario.browser), cli: Boolean(scenario.cli) }), { cwd: repoDir, transcriptFile: join(root, `turn-${i + 1}.jsonl`), key: (scenario.badKeyTurns ?? []).includes(i + 1) ? 'wrong-key-simulated-outage' : FAKE_KEY, cliDir });
      turns.push({ prompt, ...turn });
      if (turn.code !== 0) break;
      if (stopNow(scenario.stopWhen, { log: readLog(logFile), turns })) break;
    }
  } finally {
    stopCompanions(repoDir);
    await server?.close();
    await app?.close();
  }

  // What the agent changed in the repository (committed or not), for checks and experiments.
  let changedFiles = [];
  try {
    const base = execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
    const committed = execFileSync('git', ['diff', '--name-only', base], { cwd: repoDir, encoding: 'utf8' });
    const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: repoDir, encoding: 'utf8' });
    changedFiles = [...new Set([...committed.split('\n'), ...untracked.split('\n')].filter(Boolean))].sort();
  } catch { /* not a repo any more */ }
  // The plugin dirs as given and as real paths (on macOS /var is /private/var): the judge hides both.
  const dirsSeen = [...new Set(pluginDirs.flatMap((d) => { try { return [d, realpathSync(d)]; } catch { return [d]; } }))];
  return summarize(name, scenario, root, turns, { changedFiles, expectPlugins, scenarioFile, infra: infraFailure(turns), setupIsInfra: true, userSkills: userSkillNames(), pluginDirs: dirsSeen });
}

// Plugins Claude Code ships itself show up in init as `cc-plugin-*`; they are not the arm's concern.
const isBuiltin = (source) => /^cc-plugin-/.test(source);

// The session must have loaded exactly the arm's plugins: an extra one (e.g. an installed
// superpowers next to the pinned checkout) or a missing one would make every result meaningless.
// Without expectPlugins (a re-judge of a run saved before arms existed) the old rule holds: no
// `superpowers@…` plugin at all.
// userSkills: the skill directories of the Claude config the session used (lib/runs.mjs
// userSkillNames). User-level skills load whatever --setting-sources says and no arm has them, so a
// session whose init lists one by its plain name is not isolated either. A plugin's skills carry
// their namespace (superpowers:brainstorming) and never match a plain name.
export function checkIsolation(init, expectPlugins, { userSkills = [] } = {}) {
  if (!init) return { type: 'isolated', pass: false, detail: 'no init event' };
  const loaded = (init.plugins ?? []).map((p) => p.source).filter((s) => !isBuiltin(s));
  const skills = initSkills(init);
  const userLoaded = skills.filter((s) => userSkills.includes(s));
  const userWhy = userLoaded.length ? `user-level skill(s) loaded: ${userLoaded.join(', ')} (run with a temp CLAUDE_CONFIG_DIR, benchmark/README.md)` : null;
  if (!expectPlugins) {
    const upstream = loaded.filter((s) => /^superpowers@/.test(s));
    const why = [upstream.length && `upstream plugin loaded: ${upstream.join(', ')}`, userWhy].filter(Boolean);
    return { type: 'isolated', pass: why.length === 0, detail: why.length ? why.join('; ') : 'no upstream superpowers plugin loaded' };
  }
  const extra = loaded.filter((s) => !expectPlugins.includes(s));
  const missing = expectPlugins.filter((s) => !loaded.includes(s));
  const dup = loaded.length !== new Set(loaded).size;
  const pass = !extra.length && !missing.length && !dup && !userWhy;
  const detail = pass
    ? `exactly ${expectPlugins.join(', ')} loaded, no user-level skill`
    : [extra.length && `unexpected plugin(s): ${extra.join(', ')}`, missing.length && `missing plugin(s): ${missing.join(', ')}`, dup && `loaded twice: ${loaded.join(', ')}`, userWhy].filter(Boolean).join('; ');
  return { type: 'isolated', pass, detail };
}

// The init event's skill names (strings in Claude Code 2.1.x; an object with a name is accepted too).
const initSkills = (init) => (init?.skills ?? []).map((s) => (typeof s === 'string' ? s : s?.name)).filter((s) => typeof s === 'string');

// The checks that say whether the harness set the session up as the scenario needs: the arm's exact
// plugin set and no user skill (isolated), no subagent tool (noSubagent), the blocked tools gone
// (toolsBlocked). A failed one says nothing about the arm, so a live run treats it like an
// infrastructure failure (lib/runs.mjs): not recorded, retried on resume, counted by the batch's
// consecutive-failure guard (a setup that is wrong once is wrong for every run).
const SETUP_CHECKS = ['isolated', 'noSubagent', 'toolsBlocked', 'browserAvailable'];
export function runInfra(infra, results) {
  if (infra) return infra;
  const bad = results.find((r) => SETUP_CHECKS.includes(r.type) && !r.pass);
  return bad ? `setup: ${bad.type}: ${bad.detail ?? 'failed'}` : null;
}

// Whether the addendum header is anywhere in the run's stream-json events (hook output, a user
// message, the agent's text): true / false, or null when no turn left any event.
export function addendumSeen(turns) {
  const events = turns.flatMap((t) => t.events ?? []);
  if (!events.length) return null;
  return events.some((e) => JSON.stringify(e).includes(ADDENDUM_MARKER));
}

// Judges a finished run from what it left on disk: the call log and one transcript per turn.
// infra: why the run says nothing about the agent (lib/runs.mjs infraFailure), or null. Such a run
// fails, and the harnesses do not record it, so a resumed batch runs it again. setupIsInfra (a live
// run): a failed setup check counts as infra too (runInfra).
function summarize(name, scenario, root, turns, { changedFiles = null, expectPlugins = null, scenarioFile = null, infra = null, setupIsInfra = false, userSkills = [], pluginDirs = [], write = true } = {}) {
  const log = readLog(join(root, 'mcp-calls.jsonl'));
  const results = (scenario.checks ?? []).map((check) => {
    const [pass, detail] = judge(check, { log, turns, changedFiles, repoDir: join(root, 'repo') });
    return { type: check.type, pass, detail };
  });
  const init = turns[0]?.events.find((e) => e.type === 'system' && e.subtype === 'init');
  const subagentToolInInit = Boolean(init?.tools?.includes(SUBAGENT_TOOL));
  if (scenario.noSubagent) {
    const tools = init?.tools ?? [];
    const spawners = [SUBAGENT_TOOL, 'Workflow'].filter((t) => tools.includes(t));
    results.push({ type: 'noSubagent', pass: tools.length > 0 && spawners.length === 0, detail: !init ? 'no init event' : !tools.length ? 'init lists no tools' : spawners.length ? `agent-starting tool available: ${spawners.join(', ')}` : `no ${SUBAGENT_TOOL} or Workflow tool in the session (${tools.length} tools listed)` });
  }
  if (scenario.disallowedTools?.length) {
    // The session must not have had the tool at all, not merely have left it unused.
    const tools = init?.tools ?? [];
    const present = scenario.disallowedTools.filter((t) => tools.includes(t));
    results.push({ type: 'toolsBlocked', pass: tools.length > 0 && present.length === 0, detail: !init ? 'no init event' : !tools.length ? 'init lists no tools' : present.length ? `still available: ${present.join(', ')}` : `none of ${scenario.disallowedTools.join(', ')} in the session (${tools.length} tools listed)` });
  }
  if (scenario.browser) {
    // A browser scenario whose Playwright server never came up tests nothing about the agent, and
    // would pass every "no browser step" check vacuously.
    const tools = init?.tools ?? [];
    const n = tools.filter((t) => t.startsWith(`${BROWSER_TOOL}__`)).length;
    const status = init?.mcp_servers?.find((m) => m.name === 'playwright')?.status;
    results.push({ type: 'browserAvailable', pass: n > 0, detail: !init ? 'no init event' : n ? `${n} ${BROWSER_TOOL}__* tools in the session` : `no ${BROWSER_TOOL}__* tool in the session (server status: ${status ?? 'not listed'})` });
  }
  results.push(checkIsolation(init, expectPlugins ?? undefined, { userSkills }));
  const why = setupIsInfra ? runInfra(infra, results) : infra;
  const summary = {
    scenario: name,
    pass: !why && results.every((r) => r.pass),
    infra: why,
    results,
    turnsRun: turns.length,
    toolCalls: toolCalls(log).map((c) => c.tool),
    costUsd: turns.reduce((sum, t) => sum + (lastResult(t.events)?.total_cost_usd ?? 0), 0),
    plugins: init?.plugins?.map((p) => p.source),
    expectPlugins,
    pluginDirs,
    skills: init ? initSkills(init) : null,
    addendumSeen: addendumSeen(turns),
    subagentToolInInit,
    finalMessage: lastResult(turns.at(-1)?.events ?? [])?.result ?? null,
    changedFiles,
    scenarioFile,
    dir: root,
  };
  if (write) writeFileSync(join(root, 'summary.json'), JSON.stringify(summary, null, 2));
  return summary;
}

// scenarioFile: the scenario the run used. Default: the one saved in the run's summary.json, else the
// scenario of that name in scenarios/ or benchmark/scenarios/.
// userSkills: the user-level skill names to check isolation against (default: this machine's
// ${CLAUDE_CONFIG_DIR:-~/.claude}/skills). write: false leaves the run's summary.json as it is (an
// archived run re-scored by benchmark/run.mjs rescore).
export function rejudge(name, root, { scenarioFile, userSkills = userSkillNames(), write = true } = {}) {
  // The repository diff is taken once, after the run; a re-judge reuses it.
  const summaryFile = join(root, 'summary.json');
  const saved = existsSync(summaryFile) ? JSON.parse(readFileSync(summaryFile, 'utf8')) : {};
  const file = scenarioFile ?? (saved.scenarioFile && existsSync(saved.scenarioFile) ? saved.scenarioFile : scenarioPath(name));
  const scenario = JSON.parse(readFileSync(file, 'utf8'));
  const turns = readdirSync(root)
    .filter((f) => /^turn-\d+\.jsonl$/.test(f))
    .sort((a, b) => parseInt(a.slice(5), 10) - parseInt(b.slice(5), 10))
    .map((f) => {
      const events = readFileSync(join(root, f), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      const result = lastResult(events);
      return { events, code: result ? 0 : 1 };
    });
  return summarize(name, scenario, root, turns, { changedFiles: saved.changedFiles ?? null, expectPlugins: saved.expectPlugins ?? null, scenarioFile: file, userSkills, pluginDirs: saved.pluginDirs ?? [], write });
}

// The arm a standalone run loads, built under os.tmpdir() (one directory per superpowers tag) and
// reused with --keep-dist.
async function standaloneKit(arm, superpowersTag, keep) {
  const root = join(tmpdir(), 'canonspec-eval-arms', superpowersTag);
  const armsFile = join(root, 'arms.json');
  if (keep && existsSync(armsFile)) {
    const saved = JSON.parse(readFileSync(armsFile, 'utf8'));
    if (saved[arm]?.pluginDirs.every((d) => existsSync(d))) return saved[arm];
  }
  const built = await buildArms(root, { arms: [arm], superpowersTag });
  const saved = existsSync(armsFile) ? JSON.parse(readFileSync(armsFile, 'utf8')) : {};
  writeArmsFile({ ...saved, ...built }, armsFile);
  return built[arm];
}

// ---- CLI -------------------------------------------------------------------------------------------

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const VALUE_OPTS = ['--model', '--arm', '--superpowers-tag', '--rejudge'];
  const target = args.find((a, i) => !a.startsWith('--') && !VALUE_OPTS.includes(args[i - 1]));
  const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'sonnet';
  const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
  const all = readdirSync(scenariosDir).filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json')).sort();
  const bench = readdirSync(benchmarkScenariosDir).filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json')).sort();
  const arms = [...ARM_NAMES, STANDALONE_ARM];
  const armOpt = opt('--arm', null);
  if (!target || (!['all', 'new'].includes(target) && !all.includes(target) && !bench.includes(target)) || (armOpt !== null && !arms.includes(armOpt))) {
    console.error(`usage: run.mjs <scenario|all|new> [--model sonnet] [--arm ${arms.join('|')}] [--superpowers-tag ${SUPERPOWERS_TAG}] [--keep-dist] | run.mjs <scenario> --rejudge <dir>\nscenarios: ${all.join(', ')}\nbenchmark scenarios: ${bench.join(', ')}`);
    process.exit(2);
  }
  const report = (s) => {
    console.log(`\n${s.pass ? 'PASS' : 'FAIL'} ${s.scenario}  (${s.turnsRun} turn(s), $${s.costUsd.toFixed(2)}, ${s.dir})`);
    if (s.infra) console.log(`  INFRA ${s.infra} (says nothing about the agent)`);
    for (const r of s.results) console.log(`  ${r.pass ? 'ok  ' : 'FAIL'} ${r.type}: ${r.detail}`);
    console.log(`  tools: ${s.toolCalls.join(', ') || '(none)'}`);
  };
  if (args.includes('--rejudge')) {
    // Re-run only the checks on a saved run directory: no model calls.
    const s = rejudge(target, args[args.indexOf('--rejudge') + 1]);
    report(s);
    process.exit(s.pass ? 0 : 1);
  }
  const kits = {};
  const kitFor = async (arm) => {
    if (!kits[arm]) {
      kits[arm] = await standaloneKit(arm, opt('--superpowers-tag', SUPERPOWERS_TAG), args.includes('--keep-dist'));
      console.log(`arm ${arm}: ${kits[arm].pluginDirs.join(' + ')}`);
    }
    return kits[arm];
  };
  const names = target === 'all' ? all : target === 'new' ? all.filter((n) => scenarioArm(n)) : [target];
  let failed = 0;
  for (const name of names) {
    const s = await runScenario(name, { model, kit: await kitFor(armOpt ?? scenarioArm(name) ?? 'A') });
    if (!s.pass) failed += 1;
    report(s);
  }
  process.exit(failed ? 1 : 0);
}
