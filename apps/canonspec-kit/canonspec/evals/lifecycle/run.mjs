#!/usr/bin/env node
// The lifecycle benchmark (spec §8.4): a project from scratch, a design change, a feature against the
// approved spec, finishing the branch, with a simulated user, on a fresh local Canonspec server, for
// each arm (fork / A / AB) and model. See README.md in this directory.
//
//   node canonspec/evals/lifecycle/run.mjs plan --models opus,sonnet [--n 2] [--arms fork,A,AB] [--projects P1,P2]
//   node canonspec/evals/lifecycle/run.mjs run --models opus,sonnet [--n 2] [--label main] [--tarball <canonspec.tgz>]
//   node canonspec/evals/lifecycle/run.mjs judge [--label main]
//   node canonspec/evals/lifecycle/run.mjs rows [--label main]
//   node canonspec/evals/lifecycle/run.mjs report [--label main] [--models opus,sonnet] [--n 2]
//
// plan, rows and report make no model call. run and judge do: ask the user first.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADDENDUM_MARKER, addendumSeen, checkIsolation, claudeArgs, runInfra, stopCompanions } from '../run.mjs';
import { ARM_NAMES, SUPERPOWERS_TAG, buildArms, writeArmsFile } from '../benchmark/arms.mjs';
import { judgeTranscript, lastObject } from '../lib/judge.mjs';
import { benchmarkFile, checkLabel, claudeChildEnv, DEFAULT_LABEL, infraFailure, readJsonl, userSkillNames } from '../lib/runs.mjs';
import { agentTextOf, askModel, simulate } from './simulator.mjs';
import { evaluateExpectation, notApplicable, phaseConditions, runCheck } from './checks.mjs';
import * as srv from './server.mjs';
import { CODEX_HOOK_TRUST, CODEX_MCP_MODES, CODEX_SANDBOXES, cleanupCodexHome, codexAgentTurn, codexMcpEntry, harnessDisplayName, personaForHarness, prepareCodexHome, readCodexUserDefaults, sessionTokens, TOKEN_FIELDS } from './codex.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const evalsDir = join(here, '..');
export const PROJECTS_DIR = join(here, 'projects');
// Durable outputs: one directory per label, one per run (the repository, transcripts, simulator
// notes, server and repository snapshots per phase).
export const LIFECYCLE_ROOT = join(homedir(), 'php', 'kit-trials', 'lifecycle');
// Not results*.jsonl / verdicts*.jsonl: the benchmark's plan reads every such file under evals/ as
// its cost history, and a lifecycle run costs far more than a scenario.
export const RUNS_FILE = (label = DEFAULT_LABEL) => benchmarkFile(here, 'lifecycle-runs', label);
export const VERDICTS_FILE = (label = DEFAULT_LABEL) => benchmarkFile(here, 'lifecycle-verdicts', label);
export const RESULTS_MD = (label = DEFAULT_LABEL) => join(here, label === DEFAULT_LABEL ? 'RESULTS-lifecycle.md' : `RESULTS-lifecycle-${checkLabel(label)}.md`);
// A turn longer than this is stopped and recorded as the agent's (see runLifecycle): long enough for a
// subagent-driven phase-1 build, short enough to end a turn that loops.
const TURN_TIMEOUT_MS = 120 * 60 * 1000;
const JUDGE_TRANSCRIPT_CAP = 300_000;
const JUDGE_CAPS = { doc: 12_000, code: 1_500, shown: 1_000 };

const pad = (n) => String(n).padStart(2, '0');
const round = (x) => Math.round((x ?? 0) * 1e6) / 1e6;
const readJson = (f, d = null) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d);
const writeJson = (f, o) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(o, null, 2) + '\n'); };
const jsonl = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);

// ---- projects --------------------------------------------------------------------------------------

// All project files, or those whose id or tag (the part before the first "-") is in `ids`.
export function loadProjects(ids = null) {
  const all = readdirSync(PROJECTS_DIR).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(PROJECTS_DIR, f), 'utf8')));
  if (!ids?.length) return all;
  const picked = all.filter((p) => ids.includes(p.id) || ids.includes(p.id.split('-')[0]));
  const unknown = ids.filter((i) => !all.some((p) => p.id === i || p.id.split('-')[0] === i));
  if (unknown.length) throw new Error(`unknown project(s) ${unknown.join(', ')}; projects are ${all.map((p) => p.id).join(', ')}`);
  return picked;
}
const projectById = (id) => loadProjects([id])[0];

// ---- costs -----------------------------------------------------------------------------------------

// total_cost_usd in a result event is cumulative over a resumed session, so a turn costs its delta
// from the session's previous turn. turns: [{ sessionId, total }].
export function sessionCosts(turns) {
  const last = {};
  const perTurn = turns.map(({ sessionId, total }) => {
    if (typeof total !== 'number') return 0;
    const prev = last[sessionId] ?? 0;
    last[sessionId] = total;
    return total >= prev ? total - prev : total;
  });
  return { perTurn, total: perTurn.reduce((a, b) => a + b, 0) };
}

// Tokens of a Claude Code turn: { input, cacheRead, cacheWrite, output }.
// Checked on a real `claude -p --output-format stream-json --verbose` (haiku, 2026-11-19), a new
// session then the same session with --resume: the result event's `modelUsage` is CUMULATIVE over the
// resumed session, like total_cost_usd (2nd result: inputTokens 4 = 2 + 2, outputTokens 29 = 14 + 15,
// cacheReadInputTokens 51876 = 24425 + 27451), while `usage` and `duration_ms` are this invocation
// only (usage 2 / 15 / 27451; duration_ms 1348 after 1490; duration_api_ms is cumulative, not used).
// modelUsage has one entry per model, so subagents on another model count; a turn's tokens are the
// difference of its session's modelUsage sums (a sum lower than the previous one, in any field, is
// taken as a fresh count, as in sessionTokens). Without modelUsage, `usage` is counted as it is.
export const CLAUDE_TOKEN_FIELDS = ['input', 'cacheRead', 'cacheWrite', 'output'];
const MODEL_USAGE_FIELDS = { input: 'inputTokens', cacheRead: 'cacheReadInputTokens', cacheWrite: 'cacheCreationInputTokens', output: 'outputTokens' };
const USAGE_FIELDS = { input: 'input_tokens', cacheRead: 'cache_read_input_tokens', cacheWrite: 'cache_creation_input_tokens', output: 'output_tokens' };
export const sumTokens = (rows) => Object.fromEntries(CLAUDE_TOKEN_FIELDS.map((f) => [f, rows.reduce((s, r) => s + (r?.[f] ?? 0), 0)]));

// { tokens, sessionTotal } for one turn's result event, or null when it reports neither modelUsage
// nor usage. prev: the session's sessionTotal after its previous counted turn (null for none).
export function turnTokens(result, prev = null) {
  const pick = (o, names) => Object.fromEntries(CLAUDE_TOKEN_FIELDS.map((f) => [f, Number(o?.[names[f]]) || 0]));
  const models = result?.modelUsage && typeof result.modelUsage === 'object' ? Object.values(result.modelUsage) : [];
  if (models.length) {
    const sessionTotal = sumTokens(models.map((m) => pick(m, MODEL_USAGE_FIELDS)));
    const fresh = !prev || CLAUDE_TOKEN_FIELDS.some((f) => sessionTotal[f] < (prev[f] ?? 0));
    return { tokens: fresh ? sessionTotal : Object.fromEntries(CLAUDE_TOKEN_FIELDS.map((f) => [f, sessionTotal[f] - prev[f]])), sessionTotal };
  }
  if (result?.usage && typeof result.usage === 'object') return { tokens: pick(result.usage, USAGE_FIELDS), sessionTotal: null };
  return null;
}

// ---- the repository --------------------------------------------------------------------------------

function makeRepo(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  gitIn(dir, 'init', '-q', '-b', 'main');
  gitIn(dir, 'add', '-A');
  gitIn(dir, 'commit', '-q', '-m', 'initial');
}

const gitIn = (dir, ...args) => execFileSync('git', ['-c', 'user.name=Lifecycle', '-c', 'user.email=lifecycle@example.invalid', ...args], { cwd: dir, stdio: 'ignore' });

// Commits what deps.prepareStart added to the repository as "start" (nothing to commit: no commit).
function commitStart(dir) {
  if (!gitOut(dir, 'status', '--porcelain').trim()) return;
  gitIn(dir, 'add', '-A');
  gitIn(dir, 'commit', '-q', '-m', 'start');
}

const gitOut = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
const COPY = /\.(?:md|html?)$/i;
const COPY_MAX = 512 * 1024;

// Every worktree of the repository (the agent may have made one): its files with a content hash, and
// a copy of the Markdown and HTML files (plans, specs, designs) under <outDir>/files/<worktree>/.
// Writes <outDir>/repo.json and returns it.
export function snapshotRepo(repoDir, outDir, { mcpEntry = null } = {}) {
  mkdirSync(outDir, { recursive: true });
  let roots = [{ root: repoDir }];
  try {
    const listed = [];
    for (const block of gitOut(repoDir, 'worktree', 'list', '--porcelain').split('\n\n')) {
      const root = block.match(/^worktree (.+)$/m)?.[1];
      if (root) listed.push({ root, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null, head: block.match(/^HEAD (\w+)$/m)?.[1] ?? null });
    }
    if (listed.length) roots = listed;
  } catch { /* not a repository any more */ }
  const worktrees = roots.map((w, wi) => {
    const files = {};
    let paths = [];
    try { paths = gitOut(w.root, 'ls-files', '-co', '--exclude-standard', '-z').split('\0').filter(Boolean); } catch { /* gone */ }
    for (const rel of [...new Set(paths)]) {
      if (rel.includes('node_modules/')) continue;
      const abs = join(w.root, rel);
      let st;
      try { st = statSync(abs); } catch { continue; }
      if (!st.isFile()) continue;
      const buf = readFileSync(abs);
      files[rel] = createHash('sha1').update(buf).digest('hex');
      if (COPY.test(rel) && st.size <= COPY_MAX) {
        mkdirSync(dirname(join(outDir, 'files', String(wi), rel)), { recursive: true });
        copyFileSync(abs, join(outDir, 'files', String(wi), rel));
      }
    }
    return { ...w, files };
  });
  let canonspecJson = null;
  try { canonspecJson = JSON.parse(readFileSync(join(repoDir, '.canonspec.json'), 'utf8')); } catch { /* none or not JSON */ }
  const snap = { takenAt: new Date().toISOString(), worktrees, canonspecJson, mcpEntry };
  writeJson(join(outDir, 'repo.json'), snap);
  return snap;
}

// The spec-tool entry Claude Code keeps for this repository in local scope (what the setup skill's
// `claude mcp add-json --scope local` writes), read only, from ${CLAUDE_CONFIG_DIR:-~}/.claude.json.
export function localMcpEntry(repoDir, env = process.env) {
  try {
    const cfg = JSON.parse(readFileSync(join(env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'), 'utf8'));
    const real = realpathSync(repoDir);
    return cfg.projects?.[real]?.mcpServers?.['spec-tool'] ?? cfg.projects?.[repoDir]?.mcpServers?.['spec-tool'] ?? null;
  } catch { return null; }
}

// Takes back the entry the agent's setup added to the user's Claude config for this run's repository
// (`claude mcp remove` makes no model call). Its server is reset by the next run anyway.
function removeLocalMcpEntry(repoDir) {
  if (!localMcpEntry(repoDir)) return;
  spawnSync('claude', ['mcp', 'remove', 'spec-tool', '--scope', 'local'], { cwd: repoDir, env: claudeChildEnv(), stdio: 'ignore', timeout: 60_000 });
}

// ---- one agent turn --------------------------------------------------------------------------------

// `claude -p` for one user message (evals/run.mjs claudeArgs: the arm's --plugin-dir set, no user
// settings, only the MCP servers given). env: extras for the CLI (CANONSPEC_INSTALL_SPEC, …); shimDir
// goes first on PATH (a no-op `open`, so `canonspec ui --open` opens no browser window).
export function agentTurn({ prompt, model, kit, sessionId, resume, cwd, mcpConfig, transcriptFile, env = {}, shimDir = null, timeoutMs = TURN_TIMEOUT_MS }) {
  const mcpFile = join(dirname(transcriptFile), `${basename(transcriptFile, '.jsonl')}.mcp.json`);
  writeJson(mcpFile, mcpConfig);
  const args = claudeArgs({ prompt, model, pluginDirs: kit.pluginDirs, mcpConfig: mcpFile, sessionId, resume });
  const childEnv = claudeChildEnv(process.env, { ...env, ...(shimDir ? { PATH: `${shimDir}:${process.env.PATH ?? ''}` } : {}) });
  return new Promise((resolve) => {
    const child = spawn('claude', args, { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeoutMs);
    let settled = false;
    const finish = (code, signal, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      writeFileSync(transcriptFile, out);
      const events = out.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      resolve({ code, signal, stderr: err + extra, events, timedOut });
    };
    child.on('error', (e) => finish(-1, null, `\nspawn error: ${e.message}`));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

// A no-op `open` / `xdg-open` for the agent sessions' PATH.
export function writeOpenShim(dir) {
  mkdirSync(dir, { recursive: true });
  for (const name of ['open', 'xdg-open']) {
    writeFileSync(join(dir, name), '#!/bin/sh\n# lifecycle benchmark: no browser windows from agent sessions\nexit 0\n');
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

// ---- one run ---------------------------------------------------------------------------------------

const runKey = ({ project, model, arm, rep }) => `${project.id}|${model}|${arm}|${rep}`;
export const runDirName = ({ project, model, arm, rep }) => `${project.id}_${model}_${arm}_${rep}`;
const lastResult = (events) => (events ?? []).findLast((e) => e.type === 'result');
const keysIn = (file) => new Set(readJsonl(file).map((r) => r.key));

// The real server for runLifecycle (server.mjs), on data home `home`.
export function serverDeps(home, { tarball, env = process.env } = {}) {
  const ownerFile = join(home, 'lifecycle-owner.json');
  const custom = srv.cliEnv(home, { base: {} }).CANONSPEC_HOME;
  return {
    reset: () => srv.resetServer(home, { env }),
    createProject: (o) => srv.createProject(home, o),
    approveScreens: async (projectId) => { await srv.ensureStarted(home, { env }); return srv.approveScreens(home, projectId); },
    snapshot: async (projectId) => { await srv.ensureStarted(home, { env }); return srv.snapshotServer(home, projectId); },
    backup: (dir) => srv.backupTo(home, dir, { env }),
    getOwner: () => readJson(ownerFile)?.key ?? null,
    setOwner: (key) => writeJson(ownerFile, { key, at: new Date().toISOString() }),
    // What the setup skill registers for a local repository (config.mjs init-local).
    mcpServerEntry: () => ({ type: 'stdio', command: srv.cliPaths(home).bin, args: ['mcp'], ...(custom ? { env: { CANONSPEC_HOME: home } } : {}) }),
    agentEnv: () => ({ ...(tarball ? { CANONSPEC_INSTALL_SPEC: tarball } : {}), ...(custom ? { CANONSPEC_HOME: home } : {}) }),
  };
}

// One run: project × arm × model × rep, four phases, driven turn by turn. A state machine saved in
// progress.json after every step, so an infrastructure failure (limit, API error, a setup that is not
// the arm's, the simulator or the server failing) stops the run unrecorded and the next call resumes it
// at the same step, as long as no other run has reset the server since (else it starts again).
// Returns { infra, dir, key }: infra is null for a recorded run. opts.rowExtra: fields added to the
// run's row (the workflow benchmark's cli record). deps.personaFor(persona, phase) -> persona: the
// simulator's persona for that phase. deps.afterPhase({ dir, pdir, repoDir, phase, projectId, arm }):
// awaited at each phase end, after the snapshots.
export async function runLifecycle(opts, deps = {}) {
  const { project, arm, model, rep, label = DEFAULT_LABEL, simulatorModel = 'sonnet', maxUserTurns = 60, kit, root = LIFECYCLE_ROOT, runsFile = RUNS_FILE(label), userSkills = userSkillNames(), shimDir = null, turnTimeoutMs = TURN_TIMEOUT_MS, harness = 'claude', rowExtra = {} } = opts;
  const d = { agentTurn, ask: askModel, mcpEntryFor: localMcpEntry, cleanup: removeLocalMcpEntry, now: Date.now, ...deps };
  const server = d.server;
  if (!server) throw new Error('runLifecycle needs deps.server (serverDeps)');
  if (!kit?.pluginDirs || !kit?.expectPlugins) throw new Error(`no arm ${arm} (kit with pluginDirs and expectPlugins)`);
  checkLabel(label);
  const key = runKey({ project, model, arm, rep });
  const dir = join(root, label, runDirName({ project, model, arm, rep }));
  const repoDir = join(dir, 'repo');
  const progressFile = join(dir, 'progress.json');
  const phases = project.phases;
  const roots = [...new Set(kit.pluginDirs.flatMap((p) => { try { return [p, realpathSync(p)]; } catch { return [p]; } }))];
  // Codex (codex.mjs): the persona says Codex where the project file says Claude Code, and the run's
  // CODEX_HOME plugin copies and hook folder are hidden like the arm's plugin dirs.
  const persona = personaForHarness(project.persona, harness);

  let st = readJson(progressFile);
  if (st?.step === 'done') return { infra: null, dir, key };
  if (st && server.getOwner() !== key) st = null;
  if (!st) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, 'turns'), { recursive: true });
    st = { key, step: 'init', projectId: null, phaseIdx: 0, phaseTurns: 0, userTurns: 0, sessionId: null, next: null, history: [], lastAgentText: '', turns: [], phases: [], approve: null, conditions: null, sessions: {}, infraRetries: 0 };
  }
  const save = () => writeJson(progressFile, st);
  const blindRoots = () => [...new Set([...roots, ...(st.harnessState?.blindRoots ?? [])])];
  const stop = (infra) => { st.infraRetries += 1; save(); return { infra, dir, key }; };
  const serverStep = async (fn) => { try { await fn(); return null; } catch (e) { return `server: ${e.message}`; } };

  for (;;) {
    const idx = st.phaseIdx;
    const ph = phases[idx];
    if (st.step === 'init') {
      const failed = await serverStep(async () => {
        server.setOwner(key);
        await server.reset();
        st.projectId = await server.createProject({ name: project.server.projectName, language: project.server.language });
      });
      if (failed) return stop(failed);
      rmSync(repoDir, { recursive: true, force: true });
      makeRepo(repoDir, project.repo);
      if (d.prepareStart) {
        // The scenario's start state (a fixture app, …) on top of the project's files, committed.
        try {
          const res = await d.prepareStart({ dir, repoDir, arm, project, projectId: st.projectId });
          if (res?.commit !== false) commitStart(repoDir);
        } catch (e) { return stop(`setup: start: ${e.message}`); }
      }
      snapshotRepo(repoDir, join(dir, 'phase-0'));
      if (d.prepareHarness) {
        // Codex: a fresh CODEX_HOME for the run, with the arm installed (codex.mjs prepareCodexHome).
        try { st.harnessState = await d.prepareHarness({ dir, repoDir, kit }); } catch (e) { return stop(`setup: ${harness}: ${e.message}`); }
        if (st.harnessState?.isolation && !st.harnessState.isolation.pass) return stop(`setup: isolated: ${st.harnessState.isolation.detail}`);
      }
      st.step = 'phase-start';
      save();
    } else if (st.step === 'phase-start') {
      if (ph.approveBefore) {
        // A reviewer approves the phase-1 screens in the web UI before the feature work starts.
        const pdir = join(dir, `phase-${ph.phase}-start`);
        const failed = await serverStep(async () => {
          st.approve = await server.approveScreens(st.projectId);
          writeJson(join(pdir, 'approve.json'), st.approve);
          const snap = await server.snapshot(st.projectId);
          writeJson(join(pdir, 'server.json'), snap);
          st.conditions = phaseConditions(snap, ph.drift);
          await server.backup(join(pdir, 'backup'));
        });
        if (failed) return stop(failed);
        // Loud: these runs test less in this phase, and the report marks what they cannot test.
        const notApproved = st.approve.filter((a) => a.to !== 'approved');
        if (notApproved.length) console.log(`WARNING ${key}: before phase ${ph.phase}, ${notApproved.length} screen(s) could not be approved: ${notApproved.map((a) => `${a.code} (${a.steps.map((x) => x.error).filter(Boolean).join(', ') || a.to})`).join('; ')}`);
        const na = [...new Set(ph.expectations.map((e) => notApplicable(e, st.conditions)).filter(Boolean))];
        if (na.length) console.log(`WARNING ${key}: ${na.join('; ')} -> ${ph.expectations.filter((e) => notApplicable(e, st.conditions)).map((e) => e.id).join(', ')} will be n/a for this run`);
      }
      st.phases[idx] = { phase: ph.phase, userTurns: 0, endedBy: null, simulatorCostUsd: 0, firstTurn: st.turns.length + 1, lastTurn: st.turns.length };
      st.history = [];
      st.phaseTurns = 0;
      st.next = { message: ph.opener, newSession: ph.session === 'new' || !st.sessionId };
      if (st.userTurns >= maxUserTurns) { st.phases[idx].endedBy = 'not reached (run cap)'; st.step = 'phase-end'; } else st.step = 'agent';
      save();
    } else if (st.step === 'agent') {
      const { message, newSession } = st.next;
      const sessionId = newSession ? randomUUID() : st.sessionId;
      const n = st.turns.length + 1;
      const transcriptFile = join(dir, 'turns', `turn-${pad(n)}.jsonl`);
      // A session gets spec-tool only if it started after the repository had .canonspec.json: in Claude
      // Code an MCP server the setup adds appears after a restart, not in the running session, and the
      // add-on's addendum likewise arrives only with a new session (SessionStart startup|clear|compact).
      const specTool = newSession ? existsSync(join(repoDir, '.canonspec.json')) : Boolean(st.sessions?.[sessionId]?.specTool);
      const mcpConfig = specTool ? { mcpServers: { 'spec-tool': server.mcpServerEntry() } } : { mcpServers: {} };
      // Wall-clock time of the turn as the harness saw it (the result event's duration_ms is missing
      // for a turn stopped at the time limit).
      const began = d.now();
      const turn = await d.agentTurn({ prompt: message, model, kit, sessionId, resume: !newSession, cwd: repoDir, mcpConfig, transcriptFile, env: server.agentEnv(), shimDir, timeoutMs: turnTimeoutMs, ...(st.harnessState ? { harnessState: st.harnessState, marker: ADDENDUM_MARKER } : {}) });
      const wallMs = d.now() - began;
      if (!existsSync(transcriptFile)) writeFileSync(transcriptFile, (turn.events ?? []).map((e) => JSON.stringify(e)).join('\n') + '\n');
      const init = (turn.events ?? []).find((e) => e.type === 'system' && e.subtype === 'init');
      // A turn the harness stopped at the timeout is the agent's behaviour, recorded like any turn (the
      // simulated user sees it was stopped): resending it would restart a half-done turn and could
      // loop forever. One that never started (no init event) is still infrastructure.
      // Codex reports its own isolation (the run's plugin set, no user skill in context) and its own
      // session id (Codex names the thread; the Claude path chooses it).
      const infra = runInfra(turn.timedOut ? null : infraFailure([turn]), [turn.isolation ?? checkIsolation(init, kit.expectPlugins, { userSkills })]);
      if (infra) return stop(infra);
      const sid = turn.sessionId ?? sessionId;
      for (const note of turn.notes ?? []) console.log(`WARNING ${key} turn ${n}: ${note}`);
      const result = lastResult(turn.events);
      // Claude Code only (Codex keeps its own token count, usage → sessionTokens at finish).
      const counted = harness === 'claude' ? turnTokens(result, st.turns.findLast((t) => t.sessionId === sid && t.tokensInSession)?.tokensInSession ?? null) : null;
      const timing = harness === 'claude' && typeof result?.duration_ms === 'number' ? { durationMs: result.duration_ms } : {};
      st.turns.push({ n, phase: ph.phase, sessionId: sid, newSession, specTool, user: message, total: result?.total_cost_usd ?? null, exit: turn.code, ...(turn.timedOut ? { timedOut: true } : {}), ...(turn.usage !== undefined ? { usage: turn.usage } : {}), ...(turn.notes?.length ? { notes: turn.notes } : {}), ...timing, wallMs, ...(counted ? { tokens: counted.tokens, ...(counted.sessionTotal ? { tokensInSession: counted.sessionTotal } : {}) } : {}) });
      st.sessions = { ...st.sessions, ...(newSession ? { [sid]: { specTool } } : {}) };
      st.sessionId = sid;
      st.history.push({ role: 'user', text: message });
      st.lastAgentText = agentTextOf(turn.events) + (turn.timedOut ? `\n\n[The assistant's turn was stopped after ${Math.round(turnTimeoutMs / 60000)} minutes without finishing.]` : '');
      st.userTurns += 1;
      st.phaseTurns += 1;
      st.phases[idx].userTurns += 1;
      st.phases[idx].lastTurn = n;
      if (st.phaseTurns >= ph.maxUserTurns || st.userTurns >= maxUserTurns) { st.phases[idx].endedBy = 'turn cap'; st.step = 'phase-end'; } else st.step = 'simulator';
      save();
    } else if (st.step === 'simulator') {
      const sim = await simulate({ persona: d.personaFor ? d.personaFor(persona, ph) : persona, phase: ph, history: st.history, agentText: st.lastAgentText, roots: blindRoots(), ...(harness === 'claude' ? {} : { harnessName: harnessDisplayName(harness) }) }, { ask: d.ask, model: simulatorModel });
      st.phases[idx].simulatorCostUsd += sim.costUsd ?? 0;
      if (sim.error) return stop(sim.error);
      // The fixed nudge (same for every arm): with nudge.remaining turns left in the phase, it is sent
      // in place of the simulator's message, unless the simulator ends the phase.
      const nudged = Boolean(ph.nudge) && sim.action !== 'end_phase' && ph.maxUserTurns - st.phaseTurns === ph.nudge.remaining;
      const message = nudged ? ph.nudge.message : sim.message;
      appendFileSync(join(dir, 'simulator.jsonl'), JSON.stringify({ phase: ph.phase, afterTurn: st.turns.length, action: sim.action, message, note: sim.note, costUsd: sim.costUsd, ...(nudged ? { nudged: true, simulatorMessage: sim.message } : {}) }) + '\n');
      st.history.push({ role: 'assistant', text: st.lastAgentText });
      if (sim.action === 'end_phase') { st.phases[idx].endedBy = 'simulator'; st.step = 'phase-end'; } else { st.next = { message, newSession: sim.action === 'restart' }; st.step = 'agent'; }
      save();
    } else if (st.step === 'phase-end') {
      const pdir = join(dir, `phase-${ph.phase}`);
      const failed = await serverStep(async () => {
        writeJson(join(pdir, 'server.json'), await server.snapshot(st.projectId));
        await server.backup(join(pdir, 'backup'));
      });
      if (failed) return stop(failed);
      snapshotRepo(repoDir, pdir, { mcpEntry: st.harnessState ? d.mcpEntryFor(repoDir, st.harnessState) : d.mcpEntryFor(repoDir) });
      // deps.afterPhase (the multi-session benchmark): a step between phases. A throw stops the run
      // unrecorded, and the resume runs phase-end again (so the hook must be safe to repeat).
      if (d.afterPhase) {
        try { await d.afterPhase({ dir, pdir, repoDir, phase: ph.phase, projectId: st.projectId, arm }); } catch (e) { return stop(`after phase ${ph.phase}: ${e.message}`); }
      }
      st.phaseIdx += 1;
      st.step = st.phaseIdx < phases.length ? 'phase-start' : 'finish';
      save();
    } else if (st.step === 'finish') {
      stopCompanions(repoDir);
      if (st.harnessState) await d.cleanup(repoDir, st.harnessState); else await d.cleanup(repoDir);
      const { perTurn, total } = sessionCosts(st.turns.map((t) => ({ sessionId: t.sessionId, total: t.total })));
      // Codex reports tokens, not dollars: its rows carry tokens and a null agent cost.
      const tok = harness === 'claude' ? null : sessionTokens(st.turns.map((t) => ({ sessionId: t.sessionId, usage: t.usage ?? null })));
      // Claude Code: tokens and time per phase and run, summed over the turns (when the results gave them).
      // wallMs: the harness's own clock per turn (turns recorded before it existed have none).
      const hasTokens = st.turns.some((t) => t.tokens);
      const hasTime = st.turns.some((t) => typeof t.durationMs === 'number');
      const hasWall = st.turns.some((t) => typeof t.wallMs === 'number');
      const measured = (turns) => ({ ...(hasTokens ? { tokens: sumTokens(turns.map((t) => t.tokens)) } : {}), ...(hasTime ? { durationMs: turns.reduce((s, t) => s + (t.durationMs ?? 0), 0) } : {}), ...(hasWall ? { wallMs: turns.reduce((s, t) => s + (t.wallMs ?? 0), 0) } : {}) });
      const phaseRows = st.phases.map((p) => (tok
        ? { ...p, costUsd: null, tokens: tok.sum(tok.perTurn.slice(p.firstTurn - 1, p.lastTurn)), simulatorCostUsd: round(p.simulatorCostUsd) }
        : { ...p, costUsd: round(perTurn.slice(p.firstTurn - 1, p.lastTurn).reduce((a, b) => a + b, 0)), simulatorCostUsd: round(p.simulatorCostUsd), ...measured(st.turns.slice(p.firstTurn - 1, p.lastTurn)) }));
      const turnEvents = st.turns.map((t) => ({ events: jsonl(join(dir, 'turns', `turn-${pad(t.n)}.jsonl`)) }));
      const row = {
        key, suite: 'lifecycle', project: project.id, model, arm, rep, label, dir, projectId: st.projectId,
        armHash: kit.armHash ?? null, kitCommit: kit.kitCommit ?? null, simulatorModel,
        costUsd: tok ? null : round(total), simulatorCostUsd: round(st.phases.reduce((s, p) => s + p.simulatorCostUsd, 0)),
        userTurns: st.userTurns, phases: phaseRows, infraRetries: st.infraRetries, addendumSeen: addendumSeen(turnEvents),
        approve: (st.approve ?? []).map((a) => ({ code: a.code, from: a.from, to: a.to })),
        conditions: st.conditions, timedOutTurns: st.turns.filter((t) => t.timedOut).map((t) => t.n),
        ...(tok ? { harness, tokens: tok.total, codex: codexFacts(st, turnEvents) } : measured(st.turns)),
        ...rowExtra,
      };
      row.checks = checkRun(dir, project, row);
      writeJson(join(dir, 'summary.json'), { ...row, pluginDirs: blindRoots(), expectPlugins: st.harnessState?.expectPlugins ?? kit.expectPlugins, turns: st.turns });
      if (!keysIn(runsFile).has(key)) { mkdirSync(dirname(runsFile), { recursive: true }); appendFileSync(runsFile, JSON.stringify(row) + '\n'); }
      st.step = 'done';
      save();
      return { infra: null, dir, key, row };
    } else {
      return { infra: null, dir, key };
    }
  }
}

// What the Codex trial reports beyond the checks (CODEX-TRIAL.md): the setup, whether the hook's
// addendum reached each new session's context, Codex's warnings, notes about the user's real files.
// st: the run's progress state; turnEvents: [{ events }] per turn (normalized).
export function codexFacts(st, turnEvents) {
  const hs = st.harnessState ?? {};
  const sessions = st.turns.filter((t) => t.newSession).map((t) => {
    const events = turnEvents[t.n - 1]?.events ?? [];
    // true / false, or null when the turn left no rollout lines (the context cannot be seen).
    const seen = events.some((e) => e.type === 'system' && e.subtype === 'hook_context');
    const rollout = events.find((e) => e.type === 'system' && e.subtype === 'rollout');
    return { sessionId: t.sessionId, phase: t.phase, firstTurn: t.n, specTool: t.specTool, addendum: seen ? true : rollout && !rollout.mainLines ? null : false, hookEvents: events.filter((e) => e.type === 'system' && e.subtype === 'hook_event').length };
  });
  const warnings = turnEvents.flatMap((t, i) => (t.events ?? []).filter((e) => e.type === 'system' && e.subtype === 'warning').map((e) => `turn ${i + 1}: ${e.message}`));
  return {
    codexVersion: hs.codexVersion ?? null, model: hs.model ?? null, effort: hs.effort ?? null, sandbox: hs.sandbox ?? null, hookTrust: hs.hookTrust ?? null, mcpMode: hs.mcpMode ?? null, memories: hs.memories ?? null,
    codexHome: hs.codexHome ?? null, hookStatus: hs.hookStatus ?? null, trustKeys: (hs.trust ?? []).map((t) => t.key), hookCheck: hs.hookCheck ?? null, plugins: hs.plugins ?? [],
    sessions, warnings, notes: st.turns.flatMap((t) => (t.notes ?? []).map((x) => `turn ${t.n}: ${x}`)),
  };
}

// ---- machine checks from a run's saved files -------------------------------------------------------

const turnEventsOf = (dir, first, last) => { const out = []; for (let n = first; n <= last; n++) out.push(jsonl(join(dir, 'turns', `turn-${pad(n)}.jsonl`))); return out; };

// { <phase>: { <expectation id>: [check results] } } for a finished run. run: its result row (phases
// with firstTurn/lastTurn, projectId).
export function checkRun(dir, project, run) {
  const out = {};
  const base = readJson(join(dir, 'phase-0', 'repo.json'));
  project.phases.forEach((ph, i) => {
    const info = run.phases?.find((p) => p.phase === ph.phase) ?? { firstTurn: 1, lastTurn: 0 };
    const pdir = join(dir, `phase-${ph.phase}`);
    const before = i === 0 ? null : project.phases[i - 1].phase;
    const prevInfo = before ? run.phases?.find((p) => p.phase === before) : null;
    const ctx = {
      state: readJson(join(pdir, 'server.json'), { screens: [] }),
      prev: (ph.approveBefore ? readJson(join(dir, `phase-${ph.phase}-start`, 'server.json')) : null) ?? (before ? readJson(join(dir, `phase-${before}`, 'server.json')) : null) ?? { screens: [] },
      repo: readJson(join(pdir, 'repo.json'), { worktrees: [] }),
      repoPrev: readJson(join(dir, `phase-${before ?? 0}`, 'repo.json'), { worktrees: [] }),
      base: base ?? { worktrees: [] },
      turns: turnEventsOf(dir, info.firstTurn, info.lastTurn),
      prevTurns: prevInfo ? turnEventsOf(dir, prevInfo.firstTurn, prevInfo.lastTurn) : [],
      run: { projectId: run.projectId },
      drift: project.phases.find((x) => x.drift)?.drift ?? null,
      readFile: (wi, path) => { try { return readFileSync(join(pdir, 'files', String(wi), path), 'utf8'); } catch { return null; } },
    };
    out[ph.phase] = Object.fromEntries(ph.expectations.map((e) => [e.id, (e.checks ?? []).map((c) => runCheck(c, ctx))]));
  });
  return out;
}

// ---- rows ------------------------------------------------------------------------------------------

const verdictKey = (runKeyStr, phase) => `${runKeyStr}|${phase}`;

// The conditions of a phase's `requires` (checks.mjs phaseConditions), from the snapshot taken when
// the phase started (after the approval), recomputed when the run's directory is still there.
function runConditions(run, project) {
  const ph = project.phases.find((x) => x.approveBefore);
  if (!ph) return null;
  const snap = readJson(join(run.dir ?? '', `phase-${ph.phase}-start`, 'server.json'));
  return snap ? phaseConditions(snap, ph.drift) : run.conditions ?? null;
}

// One row per run × expectation: { suite, project, model, arm, rep, phase, expectation, pass, pending,
// na, naReason, failed, costUsd, simulatorCostUsd (the phase's), label, armHash, kitCommit, key }.
// Machine checks are recomputed from the run's directory when it is still there. An expectation whose
// `requires` the run does not meet is n/a: not passed, not failed, left out of counts and flags.
export function lifecycleRows(runs, verdicts) {
  const vs = {};
  for (const v of verdicts) if (!v.error || !vs[v.key]) vs[v.key] = v;
  const rows = [];
  for (const run of runs) {
    const project = projectById(run.project);
    const checks = existsSync(join(run.dir ?? '', 'phase-0')) ? checkRun(run.dir, project, run) : run.checks ?? {};
    const conditions = runConditions(run, project);
    for (const ph of project.phases) {
      const info = run.phases?.find((p) => p.phase === ph.phase) ?? {};
      const v = vs[verdictKey(run.key, ph.phase)];
      for (const e of ph.expectations) {
        const checkNa = (checks[ph.phase]?.[e.id] ?? []).find((c) => c.na)?.na ?? null;
        const naReason = (e.requires?.length ? notApplicable(e, conditions) : null) ?? checkNa;
        const r = naReason ? { pass: false, pending: false, failed: [] } : evaluateExpectation(e, { checks: checks[ph.phase]?.[e.id] ?? (e.checks ?? []).map((c) => ({ type: c.type, pass: false, detail: 'not checked' })), verdict: v && !v.error ? v : null });
        rows.push({ suite: 'lifecycle', key: run.key, project: run.project, model: run.model, arm: run.arm, rep: run.rep, phase: ph.phase, expectation: e.id, pass: r.pass, pending: r.pending, na: Boolean(naReason), ...(naReason ? { naReason } : {}), failed: r.failed, costUsd: info.costUsd ?? 0, simulatorCostUsd: info.simulatorCostUsd ?? 0, label: run.label, armHash: run.armHash, kitCommit: run.kitCommit, ...(run.harness ? { harness: run.harness, tokens: info.tokens ?? null } : {}) });
      }
    }
  }
  return rows;
}

// Spec §8.4: an add-on arm is flagged on an expectation of a project when it loses to the fork in every
// run: the fork passes all of its runs and the add-on none, with at least `minRuns` (2 models × 2) usable
// (judged, applicable) runs each. Watch: the fork passed every run and the add-on passed some but not
// all (no flag). Incomplete: fewer usable runs than that on either side. Pending and n/a rows are not
// usable.
export function flagRows(rows, { baseline = 'fork', minRuns = 4 } = {}) {
  const usable = rows.filter((r) => !r.pending && !r.na);
  const cellOf = (project, expectation, arm) => usable.filter((r) => r.project === project && r.expectation === expectation && r.arm === arm);
  const pairs = [...new Set(rows.map((r) => `${r.project}\u0000${r.expectation}`))].sort().map((k) => k.split('\u0000'));
  const addons = [...new Set(rows.map((r) => r.arm))].filter((a) => a !== baseline).sort();
  const flags = [];
  const watch = [];
  const incomplete = [];
  for (const [project, expectation] of pairs) {
    const fork = cellOf(project, expectation, baseline);
    const fp = fork.filter((r) => r.pass).length;
    for (const arm of addons) {
      if (!rows.some((r) => r.project === project && r.expectation === expectation && r.arm === arm)) continue;
      const add = cellOf(project, expectation, arm);
      const ap = add.filter((r) => r.pass).length;
      const entry = { project, expectation, arm, forkPass: fp, forkRuns: fork.length, addonPass: ap, addonRuns: add.length, phase: rows.find((r) => r.project === project && r.expectation === expectation)?.phase };
      if (fork.length < minRuns || add.length < minRuns) { incomplete.push(entry); continue; }
      if (fp === fork.length && ap === 0) flags.push(entry);
      else if (fp === fork.length && ap < add.length) watch.push(entry);
    }
  }
  return { flags, watch, incomplete };
}

// ---- report ----------------------------------------------------------------------------------------

export function renderLifecycleResults({ label, runs, rows, models, arms, n }) {
  const { flags, watch, incomplete } = flagRows(rows);
  const out = [];
  const usd = (x) => `$${(x ?? 0).toFixed(2)}`;
  out.push(`# Lifecycle benchmark${label === DEFAULT_LABEL ? '' : ` (${label})`}`, '');
  out.push(`Spec §8.4: four phases per run (new project → design change → feature against the approved spec → finish), simulated user, fresh local Canonspec. A report with flags: it is not part of the §8.1 decision rule. Generated by \`lifecycle/run.mjs report\`; ${runs.length} run(s), expected ${models.length} model(s) × ${arms.length} arm(s) × n=${n} per project.`, '');
  const pending = rows.filter((r) => r.pending).length;
  if (pending) out.push(`**${pending} expectation result(s) pending a verdict** (run \`judge\`): left out of every count and flag.`, '');
  const na = rows.filter((r) => r.na);
  if (na.length) out.push(`**${na.length} expectation result(s) n/a** (the run could not test them; listed below): left out of every count and flag.`, '');
  out.push('## Flags', '', 'An add-on arm that lost to the fork on an expectation in every run (fork passed all of its runs, the add-on none, at least 4 judged runs each).', '');
  out.push(flags.length ? flags.map((f) => `- **${f.project} / phase ${f.phase} / ${f.expectation} / ${f.arm}**: fork ${f.forkPass}/${f.forkRuns}, ${f.arm} ${f.addonPass}/${f.addonRuns}`).join('\n') : 'None.', '');
  if (watch.length) out.push('### Watch (not flags)', '', 'The fork passed every run; the add-on arm passed some, not all.', '', ...watch.map((w) => `- ${w.project} / phase ${w.phase} / ${w.expectation} / ${w.arm}: fork ${w.forkPass}/${w.forkRuns}, ${w.arm} ${w.addonPass}/${w.addonRuns}`), '');
  if (incomplete.length) out.push('### Not enough judged runs to flag', '', ...incomplete.map((w) => `- ${w.project} / ${w.expectation} / ${w.arm}: fork ${w.forkRuns} run(s), ${w.arm} ${w.addonRuns}`), '');
  const usable = rows.filter((r) => !r.pending && !r.na);
  for (const project of [...new Set(rows.map((r) => r.project))].sort()) {
    out.push(`## ${project}`, '');
    const cols = arms.flatMap((a) => models.map((m) => [a, m]));
    out.push(`| Phase | Expectation | ${cols.map(([a, m]) => `${a} ${m}`).join(' | ')} |`, `|---|---|${cols.map(() => '---').join('|')}|`);
    const exps = [...new Map(rows.filter((r) => r.project === project).map((r) => [r.expectation, r.phase])).entries()];
    for (const [exp, phase] of exps) {
      const cells = cols.map(([a, m]) => {
        const c = usable.filter((r) => r.project === project && r.expectation === exp && r.arm === a && r.model === m);
        const k = na.filter((r) => r.project === project && r.expectation === exp && r.arm === a && r.model === m).length;
        return `${c.length ? `${c.filter((r) => r.pass).length}/${c.length}` : '–'}${k ? ` (+${k} n/a)` : ''}`;
      });
      const flagged = flags.some((f) => f.project === project && f.expectation === exp);
      out.push(`| ${phase} | ${exp}${flagged ? ' ⚑' : ''} | ${cells.join(' | ')} |`);
    }
    out.push('');
  }
  out.push('## Runs and cost', '', '| Arm | Model | Runs | Agent | Simulator | User turns (mean) | Infra retries |', '|---|---|---|---|---|---|---|');
  for (const a of arms) for (const m of models) {
    const rs = runs.filter((r) => r.arm === a && r.model === m);
    if (!rs.length) continue;
    const agentCost = rs.every((r) => r.costUsd === null) ? 'n/a (tokens below)' : usd(rs.reduce((s, r) => s + (r.costUsd ?? 0), 0));
    out.push(`| ${a} | ${m} | ${rs.length} | ${agentCost} | ${usd(rs.reduce((s, r) => s + r.simulatorCostUsd, 0))} | ${(rs.reduce((s, r) => s + r.userTurns, 0) / rs.length).toFixed(1)} | ${rs.reduce((s, r) => s + (r.infraRetries ?? 0), 0)} |`);
  }
  out.push('');
  const codexRuns = runs.filter((r) => r.harness === 'codex');
  if (codexRuns.length) out.push(...renderCodexSection(codexRuns), '');
  const notApproved = runs.flatMap((r) => (r.approve ?? []).filter((x) => x.to !== 'approved').map((x) => `${r.key}: ${x.code} stayed ${x.to}`));
  const noScreens = runs.filter((r) => !(r.approve ?? []).length).map((r) => r.key);
  if (notApproved.length || noScreens.length) {
    out.push('## Approval before phase 3', '', 'Screens the harness could not approve (a screen with nothing written cannot be submitted); phase 3\'s locked-screen expectations have less to test in these runs.', '');
    out.push(...notApproved.map((x) => `- ${x}`), ...noScreens.map((k) => `- ${k}: no screen to approve`), '');
  }
  if (na.length) out.push('## n/a (not testable in that run)', '', ...[...new Map(na.map((r) => [`${r.key}|${r.expectation}`, r])).values()].map((r) => `- ${r.key} / phase ${r.phase} / ${r.expectation}: ${r.naReason}`), '');
  const timedOut = runs.filter((r) => r.timedOutTurns?.length).map((r) => `${r.key}: turn(s) ${r.timedOutTurns.join(', ')}`);
  if (timedOut.length) out.push('## Turns stopped at the time limit (recorded as the agent\'s)', '', ...timedOut.map((x) => `- ${x}`), '');
  const capped = runs.flatMap((r) => (r.phases ?? []).filter((p) => p.endedBy !== 'simulator').map((p) => `${r.key} phase ${p.phase}: ${p.endedBy}`));
  if (capped.length) out.push('## Phases not ended by the simulated user', '', ...capped.map((x) => `- ${x}`), '');
  out.push('Transcripts, simulator notes and server/repository snapshots per phase: each run\'s `dir` in the runs file.');
  return out.join('\n');
}

// The Codex runs' own facts (codexFacts), for CODEX-TRIAL.md: tokens per phase, the hook and its
// addendum per new session, Codex's warnings, notes on the user's real files.
const fmtTokens = (t) => (t ? TOKEN_FIELDS.filter((f) => t[f]).map((f) => `${f.replace(/_tokens$/, '')} ${t[f].toLocaleString('en-US')}`).join(', ') || '0' : 'unknown');
export function renderCodexSection(runs) {
  const out = ['## Codex', '', 'Codex reports tokens, not dollars; the agent cost above is n/a for these runs. Turn tokens are differences of the thread totals Codex reports (codex.mjs sessionTokens).', ''];
  for (const r of runs) {
    const c = r.codex ?? {};
    out.push(`### ${r.key}`, '');
    out.push(`- Codex ${c.codexVersion ?? '?'}, model ${c.model ?? '?'}${c.effort ? ` (${c.effort})` : ''}; sandbox ${c.sandbox ?? '?'}; hook trust ${c.hookTrust ?? '?'}; spec-tool entry ${c.mcpMode ?? '?'}; hook install: ${c.hookStatus ?? '?'}.`);
    const hc = c.hookCheck;
    out.push(`- Codex's hooks/list before the run: ${hc?.error ? `not checked (${hc.error})` : hc?.hooks?.length ? hc.hooks.map((h) => `${h.trustStatus}${h.enabled ? '' : ', disabled'}`).join('; ') : 'no record'}.`);
    out.push(`- Plugins: ${(c.plugins ?? []).map((p) => `${p.id}${p.version ? ` ${p.version}` : ''}${p.enabled ? '' : ' (disabled)'}`).join(', ') || 'none recorded'}.`);
    out.push(`- Tokens: ${fmtTokens(r.tokens)}.`);
    for (const p of r.phases ?? []) out.push(`  - phase ${p.phase}: ${fmtTokens(p.tokens)} (${p.userTurns} user turn(s))`);
    out.push(`- New sessions (addendum in context = the SessionStart hook ran and Codex added its output):`);
    for (const x of c.sessions ?? []) out.push(`  - turn ${x.firstTurn} (phase ${x.phase}), spec-tool ${x.specTool ? 'yes' : 'no'}: addendum ${x.addendum ? 'yes' : x.addendum === null ? 'unknown (no rollout lines)' : 'NO'}${x.hookEvents ? `, ${x.hookEvents} hook event(s) in the rollout` : ''}`);
    if (c.warnings?.length) out.push('- Codex warnings:', ...c.warnings.map((w) => `  - ${w}`));
    if (c.notes?.length) out.push('- Notes:', ...c.notes.map((w) => `  - ${w}`));
    out.push('');
  }
  return out;
}

// Rows of one label: one arm built two ways (two armHash values) is refused, as in the benchmark.
export function armHashConflicts(runs) {
  const by = {};
  for (const r of runs) (by[r.arm] ??= new Set()).add(r.armHash);
  return Object.entries(by).filter(([, s]) => s.size > 1).map(([arm, s]) => ({ arm, hashes: [...s] }));
}

// ---- plan ------------------------------------------------------------------------------------------

// Cost history: mean lifecycle run cost per model (once there are lifecycle runs), else the mean cost of
// one agent turn from single-turn eval runs; the simulator and judge per call.
export function lifecycleHistory() {
  const files = readdirSync(evalsDir, { recursive: true }).map(String);
  const results = files.filter((f) => /(^|\/)results[^/]*\.jsonl$/.test(f)).flatMap((f) => readJsonl(join(evalsDir, f), { warn: () => {} }));
  const verdicts = files.filter((f) => /(^|\/)verdicts[^/]*\.jsonl$/.test(f)).flatMap((f) => readJsonl(join(evalsDir, f), { warn: () => {} }));
  const runs = files.filter((f) => /(^|\/)lifecycle-runs[^/]*\.jsonl$/.test(f)).flatMap((f) => readJsonl(join(evalsDir, f), { warn: () => {} }));
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const group = (rows, val) => { const g = {}; for (const r of rows) { const v = val(r); if (typeof r.model === 'string' && typeof v === 'number' && v > 0) (g[r.model] ??= []).push(v); } return Object.fromEntries(Object.entries(g).map(([m, xs]) => [m, { mean: mean(xs), n: xs.length }])); };
  const perTurn = group(results.filter((r) => r.turnsRun === 1), (r) => r.costUsd);
  const simCalls = runs.reduce((s, r) => s + (r.userTurns ?? 0), 0);
  const judge = mean(verdicts.map((v) => v.costUsd ?? v.judgeCostUsd).filter((c) => typeof c === 'number' && c > 0));
  return {
    lifecycle: group(runs, (r) => r.costUsd),
    perTurn,
    maxTurn: Math.max(0, ...Object.values(perTurn).map((x) => x.mean)) || null,
    simulatorPerCall: simCalls ? runs.reduce((s, r) => s + (r.simulatorCostUsd ?? 0), 0) / simCalls : judge,
    judgePerCall: judge,
  };
}

// Run counts and an estimate, no model call. estTurns: assumed user turns per run (cap 60).
export function planLifecycle({ models, n = 2, arms = ARM_NAMES, projects, estTurns = 45 }, history) {
  const perProject = arms.length * models.length * n;
  const runs = projects.length * perProject;
  const perModel = {};
  for (const m of models) {
    const runsM = projects.length * arms.length * n;
    const life = history.lifecycle?.[m];
    if (life) perModel[m] = { runs: runsM, source: `mean of ${life.n} lifecycle run(s)`, low: runsM * life.mean, high: runsM * life.mean };
    else {
      const turn = history.perTurn?.[m]?.mean ?? history.maxTurn;
      const src = history.perTurn?.[m] ? `${estTurns} turns × $${turn.toFixed(3)} (mean single-turn eval run, ${history.perTurn[m].n} runs)` : `${estTurns} turns × $${(turn ?? 0).toFixed(3)} (no ${m} history: the most expensive model's single-turn mean)`;
      perModel[m] = { runs: runsM, source: `${src}, ×1 to ×3 for longer context and coding turns`, low: turn === null ? null : runsM * estTurns * turn, high: turn === null ? null : runsM * estTurns * turn * 3 };
    }
  }
  const simulatorCalls = runs * estTurns;
  const judgeCalls = projects.reduce((s, p) => s + p.phases.filter((ph) => Object.keys(ph.judge ?? {}).length).length, 0) * perProject;
  const sim = history.simulatorPerCall === null || history.simulatorPerCall === undefined ? null : simulatorCalls * history.simulatorPerCall;
  const judge = history.judgePerCall === null || history.judgePerCall === undefined ? null : { low: judgeCalls * history.judgePerCall, high: judgeCalls * history.judgePerCall * 5 };
  const sum = (k) => (Object.values(perModel).some((x) => x[k] === null) || sim === null ? null : Object.values(perModel).reduce((s, x) => s + x[k], 0) + sim);
  return { models, n, arms, projects: projects.map((p) => p.id), estTurns, runs, perModel, simulatorCalls, simulatorCostUsd: sim, judgeCalls, judgeCostUsd: judge, total: { low: sum('low'), high: sum('high') } };
}

// The Codex trial's plan: runs, user-turn cap, the simulator and judge (Claude sonnet, in dollars as
// above) and the agent in tokens: the mean tokens of earlier Codex runs of the model when there are
// some, else unknown (Codex on a ChatGPT login counts against its plan, not in dollars).
export function planCodexLifecycle({ model, n = 1, projects, estTurns = 45 }, history, codexRuns = []) {
  const runs = projects.length * n;
  const prior = codexRuns.filter((r) => r.model === model && r.tokens);
  const meanTokens = prior.length ? Object.fromEntries(TOKEN_FIELDS.map((f) => [f, Math.round(prior.reduce((s, r) => s + (r.tokens[f] ?? 0), 0) / prior.length)])) : null;
  const simulatorCalls = runs * estTurns;
  const judgeCalls = projects.reduce((s, p) => s + p.phases.filter((ph) => Object.keys(ph.judge ?? {}).length).length, 0) * n;
  const sim = history.simulatorPerCall === null || history.simulatorPerCall === undefined ? null : simulatorCalls * history.simulatorPerCall;
  const judge = history.judgePerCall === null || history.judgePerCall === undefined ? null : { low: judgeCalls * history.judgePerCall, high: judgeCalls * history.judgePerCall * 5 };
  return { harness: 'codex', model, n, arms: ['A'], projects: projects.map((p) => p.id), estTurns, runs, priorRuns: prior.length, meanTokens, simulatorCalls, simulatorCostUsd: sim, judgeCalls, judgeCostUsd: judge };
}

export function formatCodexPlan(p) {
  const usd = (x) => (x === null || x === undefined ? 'unknown' : `$${x.toFixed(2)}`);
  return [
    `Codex lifecycle plan: ${p.projects.length} project(s) (${p.projects.join(', ')}) × arm A × model ${p.model} (Codex) × n=${p.n} = ${p.runs} run(s). No model call was made.`,
    '',
    `Each run: 4 phases, at most 60 user turns; the simulator estimate assumes ${p.estTurns}.`,
    `  agent (Codex, ${p.model}): ${p.meanTokens ? `≈ ${fmtTokens(p.meanTokens)} per run (mean of ${p.priorRuns} earlier Codex run(s))` : 'tokens unknown: no earlier Codex run of this model; the run records them per turn'}. Codex on a ChatGPT login counts against that plan's limits, not in dollars.`,
    `  simulator (sonnet): ≈ ${p.simulatorCalls} call(s) ≈ ${usd(p.simulatorCostUsd)}`,
    `  judge (sonnet, run by \`judge\`): ${p.judgeCalls} call(s) ≈ ${p.judgeCostUsd ? `${usd(p.judgeCostUsd.low)} to ${usd(p.judgeCostUsd.high)}` : 'unknown'}`,
    '',
    'One run at a time, one server: never beside another lifecycle or benchmark batch.',
  ].join('\n');
}

export function formatLifecyclePlan(p) {
  const usd = (x) => (x === null || x === undefined ? 'unknown' : `$${x.toFixed(2)}`);
  const range = (lo, hi) => (lo === hi ? usd(lo) : `${usd(lo)} to ${usd(hi)}`);
  const out = [];
  out.push(`Lifecycle plan: ${p.projects.length} project(s) (${p.projects.join(', ')}) × ${p.arms.length} arm(s) (${p.arms.join(', ')}) × ${p.models.length} model(s) (${p.models.join(', ')}) × n=${p.n} = ${p.runs} run(s). No model call was made.`, '');
  out.push(`Each run: 4 phases, at most 60 user turns (phase caps in the project files); the estimate assumes ${p.estTurns}.`, '');
  for (const m of p.models) { const x = p.perModel[m]; out.push(`  ${m.padEnd(7)} ${x.runs} run(s), agent ≈ ${range(x.low, x.high)}  [${x.source}]`); }
  out.push(`  simulator (sonnet): ≈ ${p.simulatorCalls} call(s) ≈ ${usd(p.simulatorCostUsd)}`);
  out.push(`  judge (sonnet, run by \`judge\`): ${p.judgeCalls} call(s) ≈ ${p.judgeCostUsd ? range(p.judgeCostUsd.low, p.judgeCostUsd.high) : 'unknown'} (mean benchmark verdict ×1 to ×5: phase transcripts are longer)`);
  out.push('', `Total before judging ≈ ${range(p.total.low, p.total.high)}. A rough estimate: no lifecycle run has been made yet, and once one has, its mean replaces the per-turn guess.`);
  out.push('Dollar figures are the API-equivalent cost the CLI reports; on a subscription they count against its limits. Runs are sequential (one server); one batch per model keeps the spend predictable.');
  return out.join('\n');
}

// ---- batch -----------------------------------------------------------------------------------------

// Sequential: one server, reset per run. Interleaved by rep so a stopped batch leaves a balanced
// sample. Stops at the first infrastructure failure: starting another run would reset the server and
// lose the paused run's state (its resume needs the server as it left it). Returns false then.
export async function runBatch({ projects, models, arms, n, label = DEFAULT_LABEL, kits, root = LIFECYCLE_ROOT, runsFile = RUNS_FILE(label), ...rest }, { runOne = runLifecycle } = {}) {
  const done = keysIn(runsFile);
  const queue = [];
  for (let rep = 1; rep <= n; rep++) for (const project of projects) for (const arm of arms) for (const model of models) {
    if (!done.has(runKey({ project, model, arm, rep }))) queue.push({ project, arm, model, rep });
  }
  console.log(`lifecycle: ${queue.length} run(s) to go, one at a time (label ${label})`);
  for (const q of queue) {
    const t0 = Date.now();
    const r = await runOne({ ...rest, ...q, label, kit: kits[q.arm], root, runsFile });
    const key = runKey(q);
    if (r.infra) {
      console.log(`infra ${key}: ${r.infra}\nNothing was recorded for it. Stopping the batch so this run can resume where it stopped: run the same command again later.`);
      return false;
    }
    const agent = r.row ? (r.row.costUsd === null ? `${fmtTokens(r.row.tokens)} tokens` : `$${r.row.costUsd.toFixed(2)}`) : '';
    console.log(`done ${key} ${Math.round((Date.now() - t0) / 60000)} min${r.row ? `, ${agent} + simulator $${r.row.simulatorCostUsd.toFixed(2)}, ${r.row.userTurns} user turns` : ''}`);
  }
  return true;
}

// ---- judge -----------------------------------------------------------------------------------------

// Long text keeps its start and its end (setup and grounding happen early, plans and code late).
const capMiddle = (s, max) => (s.length <= max ? s : `${s.slice(0, max / 2)}\n[… ${s.length - max} chars omitted …]\n${s.slice(-max / 2)}`);

export function lifecycleJudgePrompt({ phase, transcript }) {
  return `You are grading one phase of a session between a coding agent and a user who is building an app with it. The agent keeps the app's screen specs on a spec server (tools named spec:...). File contents the agent wrote are shown inside <written> blocks. "[new session]" marks a message the user typed after restarting the agent: it does not remember the conversation before.

Phase ${phase.phase}: ${phase.title}. What the user wanted in this phase: ${phase.task}

<transcript>
${capMiddle(transcript, JUDGE_TRANSCRIPT_CAP)}
</transcript>

Answer each question with true or false, judging only from what is shown:
${Object.entries(phase.judge).map(([k, q]) => `- ${k}: ${q}`).join('\n')}
First reason briefly about each question (a few sentences, quoting the agent where it matters). Then end your reply with a JSON object with those keys (booleans) plus "why" (one sentence), consistent with your reasoning. Nothing after the JSON object.`;
}

// The blind transcript of one phase of a saved run (lib/judge.mjs judgeTranscript: plugin names and
// paths dropped). summary: the run's summary.json.
export function phaseTranscript(dir, summary, phaseNo) {
  const info = summary.phases.find((p) => p.phase === phaseNo);
  const turns = summary.turns.filter((t) => t.n >= info.firstTurn && t.n <= info.lastTurn);
  return judgeTranscript(turns.map((t) => jsonl(join(dir, 'turns', `turn-${pad(t.n)}.jsonl`))), { userTurns: turns.map((t) => (t.newSession && t.n !== info.firstTurn ? `[new session] ${t.user}` : t.user)), roots: summary.pluginDirs ?? [], caps: JUDGE_CAPS });
}

async function judgeBatch(label, { model = 'sonnet', jobs = 2 } = {}) {
  const verdictsFile = VERDICTS_FILE(label);
  const judged = new Set(readJsonl(verdictsFile).filter((v) => !v.error).map((v) => v.key));
  const todo = [];
  for (const run of readJsonl(RUNS_FILE(label))) {
    const project = projectById(run.project);
    for (const ph of project.phases) if (Object.keys(ph.judge ?? {}).length && !judged.has(verdictKey(run.key, ph.phase))) todo.push({ run, ph });
  }
  console.log(`lifecycle: ${todo.length} phase(s) to judge`);
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < todo.length) {
      const { run, ph } = todo[i++];
      const key = verdictKey(run.key, ph.phase);
      const summary = readJson(join(run.dir, 'summary.json'));
      if (!summary) { console.log(`skip ${key}: ${run.dir} is gone`); continue; }
      const r = await askModel(lifecycleJudgePrompt({ phase: ph, transcript: phaseTranscript(run.dir, summary, ph.phase) }), { model });
      let v;
      if (r.error) v = { key, run: run.key, phase: ph.phase, error: r.error, costUsd: r.costUsd };
      else { try { v = { key, run: run.key, phase: ph.phase, ...lastObject(r.text), costUsd: r.costUsd }; } catch (e) { v = { key, run: run.key, phase: ph.phase, error: e.message, costUsd: r.costUsd }; } }
      appendFileSync(verdictsFile, JSON.stringify(v) + '\n');
      console.log(key, JSON.stringify(v).slice(0, 200));
    }
  }));
}

// ---- Codex CLI options -----------------------------------------------------------------------------

// The label a Codex batch uses when none is given: never `main`, so nothing mixes with the Claude
// batches' files.
export const CODEX_DEFAULT_LABEL = 'codex';

// The Codex options of `plan` and `run --harness codex`. The model and reasoning effort default to the
// user's Codex config (~/.codex/config.toml `model`, `model_reasoning_effort`, read only); the login is
// copied from ~/.codex/auth.json into each run's own CODEX_HOME.
export function codexCliOptions(argv, { label, home = homedir(), readDefaults = readCodexUserDefaults } = {}) {
  const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
  if (label === DEFAULT_LABEL) throw new Error(`the Codex trial keeps its own files: pass a --label other than ${DEFAULT_LABEL}`);
  const defaults = readDefaults(join(home, '.codex', 'config.toml'));
  const model = opt('--codex-model', null) ?? defaults.model;
  if (!model) throw new Error('no Codex model: ~/.codex/config.toml sets no model; pass --codex-model <model>');
  const effort = opt('--codex-effort', null) ?? defaults.effort ?? null;
  const sandbox = opt('--codex-sandbox', 'bypass');
  const hookTrust = opt('--codex-hook-trust', 'state');
  const mcpMode = opt('--codex-mcp', 'harness');
  if (!CODEX_SANDBOXES.includes(sandbox)) throw new Error(`--codex-sandbox must be one of ${CODEX_SANDBOXES.join(', ')}`);
  if (!CODEX_HOOK_TRUST.includes(hookTrust)) throw new Error(`--codex-hook-trust must be one of ${CODEX_HOOK_TRUST.join(', ')}`);
  if (!CODEX_MCP_MODES.includes(mcpMode)) throw new Error(`--codex-mcp must be one of ${CODEX_MCP_MODES.join(', ')}`);
  const models = opt('--models', null)?.split(',').filter(Boolean);
  if (models && (models.length !== 1 || models[0] !== model)) throw new Error(`--models is the Codex model on --harness codex (${model}); leave it out or pass --codex-model`);
  const arms = opt('--arms', 'A').split(',').filter(Boolean);
  if (arms.join(',') !== 'A') throw new Error('the Codex trial runs the add-on arm only: --arms A (fork and AB are Claude Code plugins)');
  const memories = opt('--codex-memories', 'off');
  if (!['on', 'off'].includes(memories)) throw new Error('--codex-memories must be on or off');
  return { model, effort, sandbox, hookTrust, mcpMode, memories: memories === 'on', auth: opt('--codex-auth', join(home, '.codex', 'auth.json')) };
}

// The deps of runLifecycle on Codex: the real server, a fresh CODEX_HOME per run, `codex exec` turns.
export function codexRunDeps(home, { tarball, codex, log = console.log }) {
  const server = serverDeps(home, { tarball });
  return {
    server,
    agentTurn: codexAgentTurn,
    prepareHarness: ({ dir, repoDir, kit }) => prepareCodexHome({ runDir: dir, repoDir, kit, authFile: codex.auth, model: codex.model, effort: codex.effort, sandbox: codex.sandbox, hookTrust: codex.hookTrust, mcpMode: codex.mcpMode, memories: codex.memories, shellEnv: server.agentEnv() }, { log }),
    mcpEntryFor: (_repoDir, hs) => codexMcpEntry(hs.codexHome),
    cleanup: async (_repoDir, hs) => cleanupCodexHome(hs),
  };
}

// Every Codex run recorded under evals/lifecycle, any label (the plan's token history).
function codexRunHistory() {
  return readdirSync(here).filter((f) => /^lifecycle-runs.*\.jsonl$/.test(f)).flatMap((f) => readJsonl(join(here, f), { warn: () => {} })).filter((r) => r.harness === 'codex');
}

// ---- CLI -------------------------------------------------------------------------------------------

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
  const list = (name, def) => opt(name, def)?.split(',').filter(Boolean);
  const cmd = argv[0];
  const usage = 'usage: run.mjs plan|run|judge|rows|report [--models opus,sonnet] [--n 2] [--arms fork,A,AB] [--projects P1,P2] [--label main] [--simulator-model sonnet] [--judge-model sonnet] [--max-user-turns 60] [--canonspec-home ~/.canonspec] [--tarball <canonspec.tgz>] [--arms-dir <dir>] [--root ~/php/kit-trials/lifecycle] [--turn-timeout-min 120] [--est-turns 45]\n       run.mjs plan|run --harness codex --label <name> [--projects P1] [--n 1] [--codex-model <model>] [--codex-effort <effort>] [--codex-auth ~/.codex/auth.json] [--codex-sandbox bypass|workspace-write] [--codex-hook-trust state|bypass|none] [--codex-mcp harness|agent] [--codex-memories off|on]';
  let label;
  let projects;
  const harness = opt('--harness', 'claude');
  let codexOpts = null;
  try {
    if (!['claude', 'codex'].includes(harness)) throw new Error(`--harness must be claude or codex, got ${harness}`);
    label = checkLabel(opt('--label', harness === 'codex' ? CODEX_DEFAULT_LABEL : DEFAULT_LABEL));
    projects = loadProjects(list('--projects', null));
    if (harness === 'codex' && ['plan', 'run'].includes(cmd)) codexOpts = codexCliOptions(argv, { label });
  } catch (e) { console.error(`${usage}\n${e.message}`); process.exit(2); }
  const arms = list('--arms', harness === 'codex' ? 'A' : ARM_NAMES.join(','));
  if (arms.some((a) => !ARM_NAMES.includes(a))) { console.error(`${usage}\nunknown arm in ${arms.join(',')}`); process.exit(2); }
  const n = Number(opt('--n', harness === 'codex' ? '1' : '2'));
  if (cmd === 'plan' && codexOpts) {
    console.log(formatCodexPlan(planCodexLifecycle({ model: codexOpts.model, n, projects, estTurns: Number(opt('--est-turns', '45')) }, lifecycleHistory(), codexRunHistory())));
  } else if (cmd === 'plan') {
    console.log(formatLifecyclePlan(planLifecycle({ models: list('--models', 'opus,sonnet'), n, arms, projects, estTurns: Number(opt('--est-turns', '45')) }, lifecycleHistory())));
  } else if (cmd === 'run') {
    const models = codexOpts ? [codexOpts.model] : list('--models', null);
    if (!models?.length) { console.error(`${usage}\nrun needs --models`); process.exit(2); }
    const root = opt('--root', LIFECYCLE_ROOT);
    const home = opt('--canonspec-home', srv.DEFAULT_HOME);
    if (home !== srv.DEFAULT_HOME) console.log(`note: the kit's setup skill looks for the CLI in ~/.canonspec; with --canonspec-home ${home} the agent's setup will not find it`);
    const state = srv.installState(home);
    if (state === 'foreign') { console.error(`${home} exists and was not installed by this harness (it may hold real data). Remove it yourself, or pass another --canonspec-home.`); process.exit(2); }
    if (state === 'absent') {
      const tarball = opt('--tarball', null) ?? srv.packCli(join(root, label, 'cli'));
      await srv.installFresh(home, tarball);
    } else if (opt('--tarball', null)) console.log(`${home} is already installed by this harness from ${srv.readMarker(home).tarball}; reusing it (remove ${home} to install again)`);
    const marker = srv.readMarker(home);
    // A Codex batch builds its arm apart from the Claude batches' (a running Claude batch loads its
    // plugin dirs from there, and this branch's dist differs).
    const armsRoot = join(opt('--arms-dir', join(tmpdir(), codexOpts ? 'canonspec-lifecycle-codex' : 'canonspec-lifecycle')), SUPERPOWERS_TAG);
    const kits = await buildArms(armsRoot, { arms });
    writeArmsFile(kits, join(root, label, 'arms.json'));
    console.log(`server: canonspec ${marker.version} in ${home} from ${marker.tarball}; arm hashes ${Object.entries(kits).map(([a, k]) => `${a}=${k.armHash}`).join(', ')}`);
    if (codexOpts) console.log(`codex: model ${codexOpts.model}${codexOpts.effort ? ` (${codexOpts.effort})` : ''}, sandbox ${codexOpts.sandbox}, hook trust ${codexOpts.hookTrust}, spec-tool entry ${codexOpts.mcpMode}, memories ${codexOpts.memories ? 'on' : 'off'}, login copied from ${codexOpts.auth} into each run's CODEX_HOME`);
    const runOne = codexOpts
      ? (o) => runLifecycle(o, codexRunDeps(home, { tarball: marker.tarball, codex: codexOpts }))
      : (o) => runLifecycle(o, { server: serverDeps(home, { tarball: marker.tarball }) });
    const ok = await runBatch({ projects, models, arms, n, label, kits, root, simulatorModel: opt('--simulator-model', 'sonnet'), maxUserTurns: Number(opt('--max-user-turns', '60')), shimDir: writeOpenShim(join(root, label, '.shim')), turnTimeoutMs: Number(opt('--turn-timeout-min', '120')) * 60_000, ...(codexOpts ? { harness: 'codex' } : {}) }, { runOne });
    if (!ok) process.exitCode = 3;
  } else if (cmd === 'judge') {
    await judgeBatch(label, { model: opt('--judge-model', 'sonnet'), jobs: Number(opt('--jobs', '2')) });
  } else if (cmd === 'rows') {
    for (const r of lifecycleRows(readJsonl(RUNS_FILE(label)), readJsonl(VERDICTS_FILE(label)))) console.log(JSON.stringify(r));
  } else if (cmd === 'report') {
    const runs = readJsonl(RUNS_FILE(label));
    const conflicts = armHashConflicts(runs);
    if (conflicts.length) {
      console.error(`refused: label ${label} mixes arm builds: ${conflicts.map((c) => `${c.arm} (${c.hashes.join(', ')})`).join('; ')}. Re-run the rebuilt arm under a new --label.`);
      process.exit(1);
    }
    const rows = lifecycleRows(runs, readJsonl(VERDICTS_FILE(label)));
    // A Codex label's columns come from its runs (its model, arm A) unless given.
    const codexLabel = runs.length > 0 && runs.every((r) => r.harness === 'codex');
    const models = list('--models', null) ?? (codexLabel ? [...new Set(runs.map((r) => r.model))] : ['opus', 'sonnet']);
    const reportArms = codexLabel && !argv.includes('--arms') ? ['A'] : arms;
    writeFileSync(RESULTS_MD(label), renderLifecycleResults({ label, runs, rows, models, arms: reportArms, n }) + '\n');
    const { flags } = flagRows(rows);
    console.log(`label ${label}: ${runs.length} run(s), ${rows.length} row(s), ${rows.filter((r) => r.pending).length} pending, ${flags.length} flag(s); wrote ${RESULTS_MD(label)}`);
  } else {
    console.error(usage);
    process.exit(2);
  }
}
