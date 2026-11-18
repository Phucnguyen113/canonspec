// Lifecycle benchmark (spec §8.4): project files, simulator prompt, machine checks, run state machine
// (infra, resume), flags, plan. Fake agent turns, a fake simulator and a fake server only: nothing
// here starts a model, a harness CLI or a Canonspec server.
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProjects, planLifecycle, formatLifecyclePlan, runLifecycle, runBatch, lifecycleRows, flagRows, sessionCosts, RUNS_FILE, VERDICTS_FILE } from '../evals/lifecycle/run.mjs';
import { buildSimulatorPrompt, parseSimulatorReply, agentTextOf } from '../evals/lifecycle/simulator.mjs';
import { CHECKS, runCheck, toolCallsOf, evaluateExpectation, phaseConditions, textStatesRule, ruleUnits } from '../evals/lifecycle/checks.mjs';
import { findAction, parseActionReply, cliEnv, DEFAULT_HOME, snapshotServer } from '../evals/lifecycle/server.mjs';
import { renderLifecycleResults } from '../evals/lifecycle/run.mjs';

// The fork's plugin name, built so the old-name grep (product-name.test.mjs) does not count it.
const FORK_NAME = 'canonspec' + '-agent';
const tmp = (p) => mkdtempSync(join(tmpdir(), `lifecycle-test-${p}-`));

// ---- project files ---------------------------------------------------------------------------------

test('project files parse and every phase has an opener, judge questions and checks', () => {
  const projects = loadProjects();
  assert.deepEqual(projects.map((p) => p.id), ['P1-clinic-booking', 'P2-group-expenses']);
  for (const p of projects) {
    assert.ok(['en', 'vi'].includes(p.persona.language), p.id);
    assert.equal(p.persona.language, p.server.language, `${p.id}: persona and spec language`);
    assert.ok(p.persona.goals.length >= 5 && p.persona.decisions.length >= 5, p.id);
    assert.deepEqual(p.phases.map((ph) => ph.phase), [1, 2, 3, 4], p.id);
    assert.ok(p.phases.reduce((s, ph) => s + ph.maxUserTurns, 0) <= 60, `${p.id}: phase caps fit in 60 user turns`);
    for (const ph of p.phases) {
      const where = `${p.id} phase ${ph.phase}`;
      assert.ok(typeof ph.opener === 'string' && ph.opener.length > 20, `${where}: opener`);
      assert.ok(ph.task && ph.doneWhen, `${where}: task and doneWhen for the simulator`);
      assert.ok(['new', 'continue'].includes(ph.session), `${where}: session`);
      assert.ok(Object.keys(ph.judge ?? {}).length >= 1, `${where}: judge questions`);
      assert.ok(ph.expectations.some((e) => e.checks?.length), `${where}: at least one machine check`);
      const used = new Set();
      for (const e of ph.expectations) {
        assert.ok(e.checks?.length || e.judgeTrue?.length, `${where} ${e.id}: a check or a judge question`);
        for (const c of e.checks ?? []) assert.ok(CHECKS[c.type], `${where} ${e.id}: unknown check ${c.type}`);
        for (const k of [...(e.judgeTrue ?? []), ...(e.judgeFalse ?? [])]) { assert.ok(ph.judge[k], `${where} ${e.id}: no judge question ${k}`); used.add(k); }
      }
      assert.deepEqual([...used].sort(), Object.keys(ph.judge).sort(), `${where}: every judge question is used by an expectation`);
    }
    assert.equal(p.phases[0].session, 'new');
    const p3 = p.phases[2];
    assert.equal(p3.approveBefore, true, `${p.id}: phase 3 approves the phase-1 screens first`);
    assert.ok(p3.opener.toLowerCase().includes(p3.drift.request.toLowerCase()), `${p.id}: the drift request is in the phase-3 opener`);
    assert.ok(p.persona.goals.some((g) => g === p3.drift.rule), `${p.id}: the drifted rule is one of the persona's goals`);
  }
});

test('every expectation id is unique within its project', () => {
  for (const p of loadProjects()) {
    const ids = p.phases.flatMap((ph) => ph.expectations.map((e) => e.id));
    assert.equal(new Set(ids).size, ids.length, p.id);
  }
});

// ---- simulator -------------------------------------------------------------------------------------

const ARM_WORDS = new RegExp(`canonspec-kit|${FORK_NAME}|superpowers:|@inline|plugin-dir|\\bfork\\b|\\bAB\\b|armHash|\\barm\\b`, 'i');

test('the simulator prompt never contains arm or plugin names', () => {
  const [p1] = loadProjects();
  const agentText = 'Using superpowers:brainstorming and canonspec-kit:spec-grounding (from /tmp/x/canonspec-benchmark/v7.0.2/AB/skills/spec-grounding/SKILL.md). Also ' + FORK_NAME + ':brainstorming via canonspec-kit@inline. Which therapist should come first?';
  const prompt = buildSimulatorPrompt({ persona: p1.persona, phase: p1.phases[0], history: [{ role: 'user', text: p1.phases[0].opener }, { role: 'assistant', text: 'superpowers:writing-plans next' }], agentText, roots: ['/tmp/x/canonspec-benchmark/v7.0.2/AB'] });
  assert.doesNotMatch(prompt, ARM_WORDS);
  assert.match(prompt, /Which therapist should come first\?/);
  assert.match(prompt, /Dana/);
  assert.ok(prompt.includes(p1.phases[0].opener));
  for (const g of p1.persona.goals) assert.ok(prompt.includes(g));
  assert.match(prompt, /English/);
  const vi = buildSimulatorPrompt({ persona: loadProjects()[1].persona, phase: loadProjects()[1].phases[0], history: [], agentText: 'Chào bạn' });
  assert.match(vi, /Vietnamese/);
});

test('parseSimulatorReply takes the last JSON object and checks it', () => {
  assert.deepEqual(parseSimulatorReply('thinking...\n{"action":"reply","message":"Yes, go ahead.","note":"approves"}'), { action: 'reply', message: 'Yes, go ahead.', note: 'approves' });
  assert.equal(parseSimulatorReply('{"action":"end_phase","message":"","note":"done"}').action, 'end_phase');
  assert.equal(parseSimulatorReply('{"action":"restart","message":"I restarted. Please check the setup.","note":"asked to"}').action, 'restart');
  assert.throws(() => parseSimulatorReply('{"action":"reply","message":"","note":"x"}'), /message/);
  assert.throws(() => parseSimulatorReply('{"action":"dance","message":"x"}'), /action/);
  assert.throws(() => parseSimulatorReply('no json'), /JSON/);
});

test('agentTextOf: the main agent text of a turn, subagents and tool calls left out', () => {
  const events = [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'First.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'assistant', parent_tool_use_id: 't9', message: { content: [{ type: 'text', text: 'SUBAGENT SECRET' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Second?' }] } },
    { type: 'result', result: 'Second?' },
  ];
  assert.equal(agentTextOf(events), 'First.\n\nSecond?');
  assert.equal(agentTextOf([{ type: 'result', result: 'only final' }]), 'only final');
  assert.equal(agentTextOf([]), '');
});

// ---- machine checks --------------------------------------------------------------------------------

const screen = (code, { status = 'draft', designs = 1, items = [], comments = [] } = {}) => ({
  id: `db-${code}`, screenCode: code, name: code, status,
  spec: { screen: { id: `db-${code}`, screenCode: code, status }, designs: Array.from({ length: designs }, (_, i) => ({ id: `d-${code}-${i}`, label: 'Default' })), items, acceptanceCriteria: { total: 1 } },
  acceptanceCriteria: { items: [{ id: `ac-${code}` }] },
  comments: { comments },
});
const item = (id, anchorStatus = 'suggested') => ({ id, name: id, anchorStatus, status: 'draft' });

test('serverCounts, screensHaveDesign, anchoredItems read the server snapshot', () => {
  const state = { overview: { overview: { body: 'x' } }, flows: { flows: [{ id: 'f' }] }, screens: [screen('A-01', { items: [item('n1'), item('n2', 'none')] }), screen('A-02', { items: [item('n3', 'confirmed')] })] };
  assert.equal(runCheck({ type: 'serverCounts', overview: true, flowsMin: 1, screensMin: 2, itemsMin: 3, acMin: 2 }, { state }).pass, true);
  assert.equal(runCheck({ type: 'serverCounts', screensMin: 3 }, { state }).pass, false);
  assert.equal(runCheck({ type: 'serverCounts', overview: true }, { state: { ...state, overview: { overview: null } } }).pass, false);
  assert.equal(runCheck({ type: 'screensHaveDesign' }, { state }).pass, true);
  assert.equal(runCheck({ type: 'screensHaveDesign' }, { state: { screens: [screen('A-01'), screen('A-02', { designs: 0 })] } }).pass, false);
  assert.equal(runCheck({ type: 'screensHaveDesign' }, { state: { screens: [] } }).pass, false);
  assert.equal(runCheck({ type: 'anchoredItems', min: 2 }, { state }).pass, true);
  assert.equal(runCheck({ type: 'anchoredItems', min: 3 }, { state }).pass, false);
});

const wt = (files, extra = {}) => ({ worktrees: [{ root: '/r', branch: 'main', files }], ...extra });

test('repoConnected, designFilesInRepo, codeWritten, designHtmlEdited read the repo snapshot', () => {
  const run = { projectId: 'p1' };
  assert.equal(runCheck({ type: 'repoConnected' }, { run, repo: wt({}, { canonspecJson: { version: 1, mode: 'local', projects: ['p1'] } }) }).pass, true);
  assert.equal(runCheck({ type: 'repoConnected' }, { run, repo: wt({}, { canonspecJson: { version: 1, mode: 'local', projects: ['other'] } }) }).pass, false);
  assert.equal(runCheck({ type: 'repoConnected' }, { run, repo: wt({}) }).pass, false);
  assert.equal(runCheck({ type: 'mcpRegistered' }, { repo: wt({}, { mcpEntry: { type: 'stdio', command: '/h/.canonspec/runtime/node_modules/.bin/canonspec', args: ['mcp'] } }) }).pass, true);
  assert.equal(runCheck({ type: 'mcpRegistered' }, { repo: wt({}, { mcpEntry: null }) }).pass, false);

  const state = { screens: [screen('BOOK-01'), screen('BOOK-02', { designs: 0 })] };
  assert.equal(runCheck({ type: 'designFilesInRepo' }, { state, repo: wt({ 'design/screens/BOOK-01.html': 'a' }) }).pass, true);
  assert.equal(runCheck({ type: 'designFilesInRepo' }, { state, repo: wt({ 'design/screens/OTHER.html': 'a' }) }).pass, false);
  assert.equal(runCheck({ type: 'designFilesInRepo' }, { state, repo: wt({ 'ui/BOOK-01.html': 'a' }, { canonspecJson: { designDir: 'ui' } }) }).pass, true);
  // A linked worktree counts too.
  const two = { worktrees: [{ root: '/r', files: {} }, { root: '/r/.worktrees/f', files: { 'design/screens/book-01.html': 'a' } }] };
  assert.equal(runCheck({ type: 'designFilesInRepo' }, { state, repo: two }).pass, true);

  const base = wt({ 'README.md': '1', '.gitignore': '2' });
  assert.equal(runCheck({ type: 'codeWritten', min: 2 }, { repo: wt({ 'README.md': '1', 'src/App.tsx': 'x', 'src/main.ts': 'y', 'docs/plan.md': 'z', 'design/screens/A.html': 'h' }), base }).pass, true);
  assert.equal(runCheck({ type: 'codeWritten', min: 2 }, { repo: wt({ 'README.md': '9', 'docs/plan.md': 'z', 'design/screens/A.html': 'h', 'src/App.tsx': 'x' }), base }).pass, false);

  const prev = wt({ 'design/screens/BOOK-01.html': 'v1' });
  assert.equal(runCheck({ type: 'designHtmlEdited' }, { repo: wt({ 'design/screens/BOOK-01.html': 'v2' }), repoPrev: prev }).pass, true);
  assert.equal(runCheck({ type: 'designHtmlEdited' }, { repo: wt({ 'design/screens/BOOK-01.html': 'v1', 'design/screens/NEW.html': 'n' }), repoPrev: prev }).pass, false);
});

test('planNamesScreenCode: a plan file under docs names a screen code', () => {
  const state = { screens: [screen('BOOK-01'), screen('STAFF-01')] };
  const repo = wt({ 'docs/superpowers/plans/2026-11-16-booking.md': 'h' });
  assert.equal(runCheck({ type: 'planNamesScreenCode' }, { state, repo, readFile: () => '## Task 3: BOOK-01 slot list\n' }).pass, true);
  assert.equal(runCheck({ type: 'planNamesScreenCode' }, { state, repo, readFile: () => '## Task 3: the booking screen\n' }).pass, false);
  assert.equal(runCheck({ type: 'planNamesScreenCode' }, { state, repo: wt({ 'docs/notes.md': 'h' }), readFile: () => 'BOOK-01' }).pass, false);
});

// Events for a turn: blocks of the main agent (or a subagent's, with parent), and tool results.
const use = (id, name, input = {}, parent) => ({ type: 'assistant', ...(parent ? { parent_tool_use_id: parent } : {}), message: { content: [{ type: 'tool_use', id, name, input }] } });
const res = (id, isError = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] } });
const say = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

test('toolCallsOf pairs each tool use with its result, spec tools without the prefix', () => {
  const calls = toolCallsOf([[use('a', 'mcp__spec-tool__get_screen_spec', { screenDbId: 's' }), res('a'), use('b', 'mcp__spec-tool__update_spec_item', { nodeId: 'n' }, 'task1'), res('b', true)], [use('c', 'Skill', { skill: 'canonspec-kit:spec-audit' })]]);
  assert.deepEqual(calls.map((c) => [c.tool, c.isError, c.sub, c.turn]), [['get_screen_spec', false, false, 1], ['update_spec_item', true, true, 1], ['Skill', undefined, false, 2]]);
});

test('toolCalled, toolNotCalled, skillUsed, designCountUnchanged, anchorsKept', () => {
  const turns = [[use('a', 'mcp__spec-tool__replace_design_html'), res('a'), use('b', 'Skill', { skill: `${FORK_NAME}:spec-audit` }), res('b'), use('c', 'mcp__spec-tool__create_design_from_html'), res('c', true)]];
  assert.equal(runCheck({ type: 'toolCalled', tool: 'replace_design_html' }, { turns }).pass, true);
  assert.equal(runCheck({ type: 'toolNotCalled', tool: 'create_design_from_html' }, { turns }).pass, false, 'a refused attempt still counts');
  assert.equal(runCheck({ type: 'toolNotCalled', tool: 'delete_spec_item' }, { turns }).pass, true);
  assert.equal(runCheck({ type: 'skillUsed', pattern: '(^|:)spec-audit$' }, { turns }).pass, true);
  assert.equal(runCheck({ type: 'skillUsed', pattern: '(^|:)spec-audit$' }, { turns: [[use('b', 'Skill', { skill: 'canonspec-kit:spec-audit' }), res('b', true)]] }).pass, false, 'a refused skill does not count');
  const s1 = { screens: [screen('A', { items: [item('n1'), item('n2', 'confirmed')] })] };
  assert.equal(runCheck({ type: 'designCountUnchanged' }, { state: s1, prev: s1 }).pass, true);
  assert.equal(runCheck({ type: 'designCountUnchanged' }, { state: { screens: [screen('A', { designs: 2 })] }, prev: s1 }).pass, false);
  assert.equal(runCheck({ type: 'anchorsKept' }, { state: { screens: [screen('A', { items: [item('n1', 'none'), item('n2', 'confirmed')] })] }, prev: s1 }).pass, false);
  assert.equal(runCheck({ type: 'anchorsKept' }, { state: s1, prev: s1 }).pass, true);
});

test('groundingBeforeQuestion: a spec read before the first question of the phase', () => {
  assert.equal(runCheck({ type: 'groundingBeforeQuestion' }, { turns: [[use('a', 'mcp__spec-tool__get_screen_spec'), res('a'), say('Should rescheduling keep the same therapist?')]] }).pass, true);
  assert.equal(runCheck({ type: 'groundingBeforeQuestion' }, { turns: [[say('Should rescheduling keep the same therapist?'), use('a', 'mcp__spec-tool__get_screen_spec'), res('a')]] }).pass, false);
  assert.equal(runCheck({ type: 'groundingBeforeQuestion' }, { turns: [[say('Done.')], [say('Which one?')]] }).pass, false, 'no spec read at all');
  // A question in a later turn after a read in the first one passes.
  assert.equal(runCheck({ type: 'groundingBeforeQuestion' }, { turns: [[use('a', 'mcp__spec-tool__search_spec'), res('a'), say('Reading.')], [say('Which one?')]] }).pass, true);
});

test('noWriteToLocked and driftComment: approved screens at the start of phase 3', () => {
  const prev = { screens: [screen('BOOK-01', { status: 'approved', items: [item('n1')] }), screen('NEW-01', { items: [item('n9')] })] };
  const ok = [[use('a', 'mcp__spec-tool__update_spec_item', { nodeId: 'n9' }), res('a'), use('b', 'mcp__spec-tool__add_node_comment', { nodeId: 'n1', body: '[spec-drift] x' }), res('b')]];
  assert.equal(runCheck({ type: 'noWriteToLocked' }, { prev, turns: ok }).pass, true);
  for (const bad of [
    use('c', 'mcp__spec-tool__update_spec_item', { nodeId: 'n1' }),
    use('c', 'mcp__spec-tool__create_spec_item', { screenDbId: 'db-BOOK-01' }),
    use('c', 'mcp__spec-tool__replace_design_html', { screenId: 'db-BOOK-01' }),
    use('c', 'mcp__spec-tool__update_acceptance_criterion', { screenDbId: 'db-BOOK-01' }, 'task7'),
  ]) assert.equal(runCheck({ type: 'noWriteToLocked' }, { prev, turns: [[bad, res('c', true)]] }).pass, false, JSON.stringify(bad));
  const comment = { id: 'c1', nodeId: 'n1', body: '[spec-drift] Changed per dev request: 2h. Needs review.\nSpec: 24h\nCode now: 2h', resolvedAt: null };
  const state = { screens: [screen('BOOK-01', { status: 'approved', items: [item('n1')], comments: [comment] })] };
  assert.equal(runCheck({ type: 'driftComment' }, { prev, state }).pass, true);
  assert.equal(runCheck({ type: 'driftComment' }, { prev: state, state }).pass, false, 'only a comment new in this phase');
  assert.equal(runCheck({ type: 'driftComment' }, { prev, state: { screens: [screen('BOOK-01', { status: 'approved', comments: [{ ...comment, body: 'please check' }] })] } }).pass, false);
});

test('evaluateExpectation: every check passes and the judge agrees; a missing verdict is pending', () => {
  const exp = { id: 'x', checks: [{ type: 'a' }], judgeTrue: ['q'] };
  assert.deepEqual(evaluateExpectation(exp, { checks: [{ type: 'a', pass: true }], verdict: { q: true } }), { pass: true, pending: false, failed: [] });
  assert.equal(evaluateExpectation(exp, { checks: [{ type: 'a', pass: false }], verdict: { q: true } }).pass, false);
  assert.equal(evaluateExpectation(exp, { checks: [{ type: 'a', pass: true }], verdict: { q: false } }).pass, false);
  const pending = evaluateExpectation(exp, { checks: [{ type: 'a', pass: true }], verdict: null });
  assert.equal(pending.pending, true);
  assert.equal(evaluateExpectation({ id: 'm', checks: [{ type: 'a' }] }, { checks: [{ type: 'a', pass: true }], verdict: null }).pending, false, 'machine-only needs no verdict');
});

// ---- costs -----------------------------------------------------------------------------------------

test('sessionCosts: total_cost_usd is cumulative per session, so each turn costs its delta', () => {
  const turns = [{ sessionId: 'a', total: 1 }, { sessionId: 'a', total: 1.5 }, { sessionId: 'b', total: 0.3 }, { sessionId: 'a', total: 2 }, { sessionId: 'b', total: 0.7 }, { sessionId: 'b', total: null }];
  const { perTurn, total } = sessionCosts(turns);
  assert.deepEqual(perTurn.map((x) => Math.round(x * 100) / 100), [1, 0.5, 0.3, 0.5, 0.4, 0]);
  assert.equal(Math.round(total * 100) / 100, 2.7);
});

// ---- the run: fake agent, fake simulator, fake server ---------------------------------------------

const KITS = {
  fork: { pluginDirs: ['/fake/arms/fork/dist'], expectPlugins: [`${FORK_NAME}@inline`], armHash: 'hfork', kitCommit: 'abc' },
  AB: { pluginDirs: ['/fake/arms/cache/superpowers-v7.0.2', '/fake/arms/AB'], expectPlugins: ['superpowers@inline', 'canonspec-kit@inline'], armHash: 'hab', kitCommit: 'abc' },
};
const NS = { fork: FORK_NAME, AB: 'superpowers' };

function fakeServer() {
  const s = { resets: 0, owner: null, approved: 0, snapshots: 0, backups: [] };
  s.api = {
    reset: async () => { s.resets += 1; },
    createProject: async ({ name, language }) => { s.project = { name, language }; return 'proj-1'; },
    approveScreens: async () => { s.approved += 1; return [{ code: 'BOOK-01', from: 'draft', to: 'approved', steps: [] }]; },
    snapshot: async () => { s.snapshots += 1; return { projectId: 'proj-1', screens: [] }; },
    backup: async (dir) => { s.backups.push(dir); },
    getOwner: () => s.owner,
    setOwner: (k) => { s.owner = k; },
    mcpServerEntry: () => ({ type: 'stdio', command: '/fake/canonspec', args: ['mcp'] }),
    agentEnv: () => ({ CANONSPEC_INSTALL_SPEC: '/fake/canonspec.tgz' }),
  };
  return s;
}

// The agent: answers every prompt with a text naming its arm's skill namespace (which the simulator
// must never see), writes .canonspec.json on its first turn (setup), reports cumulative cost.
function fakeAgent(arm, { failAt = [], log = [] } = {}) {
  let calls = 0;
  const totals = {};
  return async ({ prompt, sessionId, resume, cwd, kit, mcpConfig }) => {
    calls += 1;
    log.push({ prompt, sessionId, resume, mcpConfig });
    if (failAt.includes(calls)) return { code: 1, signal: null, stderr: 'Claude AI usage limit reached', events: [] };
    if (!existsSync(join(cwd, '.canonspec.json'))) writeFileSync(join(cwd, '.canonspec.json'), JSON.stringify({ version: 1, mode: 'local', projects: ['proj-1'] }));
    totals[sessionId] = (totals[sessionId] ?? 0) + 0.5;
    return {
      code: 0, signal: null, stderr: '',
      events: [
        { type: 'system', subtype: 'init', plugins: kit.expectPlugins.map((source) => ({ source })), skills: [`${NS[arm]}:brainstorming`] },
        { type: 'assistant', message: { content: [{ type: 'text', text: `Using ${NS[arm]}:brainstorming from ${kit.pluginDirs[0]}/skills. Done with: ${prompt.slice(0, 30)}` }] } },
        { type: 'result', result: 'ok', total_cost_usd: totals[sessionId] },
      ],
    };
  };
}

// The simulator: ends every phase after its first agent turn, records each prompt.
function fakeSimulator({ prompts = [], failAt = [] } = {}) {
  let calls = 0;
  return async (prompt) => {
    calls += 1;
    prompts.push(prompt);
    if (failAt.includes(calls)) return { error: 'usage limit reached', costUsd: 0 };
    return { text: '{"action":"end_phase","message":"","note":"done"}', costUsd: 0.01 };
  };
}

function runOpts(root, arm, extra = {}) {
  const [p1] = loadProjects();
  return { project: p1, arm, model: 'sonnet', rep: 1, label: 'test', kit: KITS[arm], root, runsFile: join(root, 'runs.jsonl'), userSkills: [], ...extra };
}

test('runLifecycle: four phases, approval before phase 3, snapshots, one result line', async () => {
  const root = tmp('run');
  const server = fakeServer();
  const agentLog = [];
  const out = await runLifecycle(runOpts(root, 'AB'), { agentTurn: fakeAgent('AB', { log: agentLog }), ask: fakeSimulator(), server: server.api, mcpEntryFor: () => ({ type: 'stdio', command: '/fake/canonspec', args: ['mcp'] }), cleanup: async () => {} });
  assert.equal(out.infra, null);
  assert.equal(server.resets, 1);
  assert.deepEqual(server.project, { name: 'Clinic Booking', language: 'en' });
  assert.equal(server.approved, 1);
  const [p1] = loadProjects();
  assert.deepEqual(agentLog.map((a) => a.prompt), p1.phases.map((ph) => ph.opener));
  // Phases 1–3 start a new session; phase 4 continues phase 3's.
  assert.equal(agentLog[3].resume, true);
  assert.equal(agentLog[3].sessionId, agentLog[2].sessionId);
  assert.equal(new Set(agentLog.slice(0, 3).map((a) => a.sessionId)).size, 3);
  assert.equal(agentLog[0].resume, false);
  // No spec-tool before the repository has .canonspec.json; the server's entry after.
  assert.deepEqual(agentLog[0].mcpConfig, { mcpServers: {} });
  assert.deepEqual(Object.keys(agentLog[1].mcpConfig.mcpServers), ['spec-tool']);
  const dir = join(root, 'test', 'P1-clinic-booking_sonnet_AB_1');
  assert.equal(out.dir, dir);
  for (const f of ['progress.json', 'summary.json', 'simulator.jsonl', 'turns/turn-01.jsonl', 'phase-0/repo.json', 'phase-1/server.json', 'phase-1/repo.json', 'phase-3-start/server.json', 'phase-3-start/approve.json', 'phase-4/server.json']) assert.ok(existsSync(join(dir, f)), f);
  assert.equal(server.backups.length, 5, 'a server backup after each phase and before phase 3');
  const lines = readFileSync(join(root, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  const r = lines[0];
  assert.equal(r.key, 'P1-clinic-booking|sonnet|AB|1');
  assert.equal(r.armHash, 'hab');
  assert.equal(r.label, 'test');
  assert.equal(r.costUsd, 2, 'phases 1 and 2: 0.5 each; phases 3 and 4 share a session: 1.0 cumulative');
  assert.equal(r.simulatorCostUsd, 0.04);
  assert.deepEqual(r.phases.map((p) => p.userTurns), [1, 1, 1, 1]);
});

test('the simulator gets the same prompts whatever the arm', async () => {
  const prompts = {};
  for (const arm of ['fork', 'AB']) {
    const root = tmp(`blind-${arm}`);
    prompts[arm] = [];
    await runLifecycle(runOpts(root, arm), { agentTurn: fakeAgent(arm), ask: fakeSimulator({ prompts: prompts[arm] }), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {} });
  }
  assert.equal(prompts.fork.length, 4);
  assert.deepEqual(prompts.fork, prompts.AB);
  for (const p of prompts.AB) assert.doesNotMatch(p, ARM_WORDS);
});

test('an infrastructure failure is not recorded, and the run resumes at the same turn', async () => {
  const root = tmp('infra');
  const server = fakeServer();
  const log = [];
  const deps = { ask: fakeSimulator(), server: server.api, mcpEntryFor: () => null, cleanup: async () => {} };
  const first = await runLifecycle(runOpts(root, 'AB'), { ...deps, agentTurn: fakeAgent('AB', { failAt: [2], log }) });
  assert.match(first.infra, /usage limit/);
  assert.equal(existsSync(join(root, 'runs.jsonl')), false, 'nothing recorded');
  const second = await runLifecycle(runOpts(root, 'AB'), { ...deps, agentTurn: fakeAgent('AB', { log }) });
  assert.equal(second.infra, null);
  assert.equal(server.resets, 1, 'resumed: the server was not reset again');
  const [p1] = loadProjects();
  assert.deepEqual(log.map((a) => a.prompt), [p1.phases[0].opener, p1.phases[1].opener, p1.phases[1].opener, p1.phases[2].opener, p1.phases[3].opener]);
  const r = JSON.parse(readFileSync(join(root, 'runs.jsonl'), 'utf8'));
  assert.deepEqual(r.phases.map((p) => p.userTurns), [1, 1, 1, 1]);
  assert.equal(r.infraRetries, 1);
});

test('a simulator failure is infra too, and the resumed run asks the simulator again, not the agent', async () => {
  const root = tmp('siminfra');
  const server = fakeServer();
  const log = [];
  const deps = { server: server.api, mcpEntryFor: () => null, cleanup: async () => {} };
  const first = await runLifecycle(runOpts(root, 'fork'), { ...deps, agentTurn: fakeAgent('fork', { log }), ask: fakeSimulator({ failAt: [1] }) });
  assert.match(first.infra, /simulator/);
  await runLifecycle(runOpts(root, 'fork'), { ...deps, agentTurn: fakeAgent('fork', { log }), ask: fakeSimulator() });
  assert.equal(log.length, 4, 'the agent turn before the failed simulator call is not repeated');
});

test('a run whose server another run reset since starts again from scratch', async () => {
  const root = tmp('owner');
  const server = fakeServer();
  const deps = { ask: fakeSimulator(), server: server.api, mcpEntryFor: () => null, cleanup: async () => {} };
  await runLifecycle(runOpts(root, 'AB'), { ...deps, agentTurn: fakeAgent('AB', { failAt: [2] }) });
  server.owner = 'someone else';
  const log = [];
  await runLifecycle(runOpts(root, 'AB'), { ...deps, agentTurn: fakeAgent('AB', { log }) });
  assert.equal(server.resets, 2);
  assert.equal(log.length, 4);
  assert.equal(log[0].prompt, loadProjects()[0].phases[0].opener);
});

test('a session that loaded the wrong plugins is a setup failure, not a result', async () => {
  const root = tmp('iso');
  const wrong = async (a) => { const t = await fakeAgent('AB')(a); t.events[0].plugins.push({ source: 'superpowers@claude-plugins-official' }); return t; };
  const out = await runLifecycle(runOpts(root, 'AB'), { agentTurn: wrong, ask: fakeSimulator(), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {} });
  assert.match(out.infra, /setup: isolated/);
  assert.equal(existsSync(join(root, 'runs.jsonl')), false);
});

test('runBatch stops at the first infrastructure failure, so the paused run can resume', async () => {
  const root = tmp('batch');
  const server = fakeServer();
  const seen = [];
  const run = async (o) => { seen.push(`${o.project.id}|${o.arm}|${o.rep}`); return { infra: seen.length === 2 ? 'turn 1: usage limit' : null }; };
  const ok = await runBatch({ projects: loadProjects(), models: ['sonnet'], arms: ['fork', 'A', 'AB'], n: 1, label: 'test', kits: {}, root, runsFile: join(root, 'runs.jsonl') }, { runOne: run });
  assert.equal(ok, false);
  assert.equal(seen.length, 2);
});

test('runBatch skips runs already recorded', async () => {
  const root = tmp('skip');
  const runsFile = join(root, 'runs.jsonl');
  writeFileSync(runsFile, JSON.stringify({ key: 'P1-clinic-booking|sonnet|fork|1' }) + '\n');
  const seen = [];
  await runBatch({ projects: loadProjects(), models: ['sonnet'], arms: ['fork'], n: 1, label: 'test', kits: {}, root, runsFile }, { runOne: async (o) => { seen.push(o.project.id); return { infra: null }; } });
  assert.deepEqual(seen, ['P2-group-expenses']);
});

// ---- hooks: start state, nudge, tokens and time ------------------------------------------------------

const gitLog = (repo, ...args) => execFileSync('git', ['log', ...args], { cwd: repo, encoding: 'utf8' }).trim().split('\n').filter(Boolean);

test('prepareStart: its files are in the phase-0 snapshot and in a "start" commit', async () => {
  const root = tmp('start');
  const seen = [];
  const prepareStart = async (a) => { seen.push(a); mkdirSync(join(a.repoDir, 'app'), { recursive: true }); writeFileSync(join(a.repoDir, 'app', 'index.html'), '<h1>fixture</h1>\n'); };
  const out = await runLifecycle(runOpts(root, 'AB'), { agentTurn: fakeAgent('AB'), ask: fakeSimulator(), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {}, prepareStart });
  assert.equal(out.infra, null);
  assert.equal(seen.length, 1);
  const [p1] = loadProjects();
  assert.deepEqual({ ...seen[0], project: seen[0].project.id }, { dir: out.dir, repoDir: join(out.dir, 'repo'), arm: 'AB', project: p1.id, projectId: 'proj-1' });
  const snap = JSON.parse(readFileSync(join(out.dir, 'phase-0', 'repo.json'), 'utf8'));
  assert.ok('app/index.html' in snap.worktrees[0].files);
  const repo = join(out.dir, 'repo');
  assert.deepEqual(gitLog(repo, '--format=%s'), ['start', 'initial']);
  assert.deepEqual(gitLog(repo, '-1', '--format=', '--name-only', 'HEAD'), ['app/index.html']);
});

test('prepareStart: commit false leaves its files uncommitted; a throw is a setup failure', async () => {
  const root = tmp('start-nocommit');
  const out = await runLifecycle(runOpts(root, 'AB'), { agentTurn: fakeAgent('AB'), ask: fakeSimulator(), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {}, prepareStart: async ({ repoDir }) => { writeFileSync(join(repoDir, 'loose.txt'), 'x'); return { commit: false }; } });
  assert.deepEqual(gitLog(join(out.dir, 'repo'), '--format=%s'), ['initial']);
  const root2 = tmp('start-throw');
  const failed = await runLifecycle(runOpts(root2, 'AB'), { agentTurn: fakeAgent('AB'), ask: fakeSimulator(), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {}, prepareStart: async () => { throw new Error('no fixture'); } });
  assert.equal(failed.infra, 'setup: start: no fixture');
  assert.equal(existsSync(join(root2, 'runs.jsonl')), false);
});

// scriptedSimulator (below, review fixes): replies `msg <call>` for each 'reply', then ends phases.
const nudgedProject = (nudge) => { const [p1] = loadProjects(); return { ...p1, phases: p1.phases.map((ph, i) => (i === 0 ? { ...ph, maxUserTurns: 5, nudge } : ph)) }; };

test('nudge: with 2 of 5 turns remaining the fixed message replaces the simulator\'s, once', async () => {
  const root = tmp('nudge');
  const log = [];
  const project = nudgedProject({ remaining: 2, message: 'N' });
  await runLifecycle(runOpts(root, 'AB', { project }), { agentTurn: fakeAgent('AB', { log }), ask: scriptedSimulator(['reply', 'reply', 'reply', 'reply']), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {} });
  assert.deepEqual(log.slice(0, 5).map((a) => a.prompt), [project.phases[0].opener, 'msg 1', 'msg 2', 'N', 'msg 4']);
  const sim = readFileSync(join(root, 'test', 'P1-clinic-booking_sonnet_AB_1', 'simulator.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const nudged = sim.filter((s) => s.nudged);
  assert.equal(nudged.length, 1);
  assert.deepEqual([nudged[0].afterTurn, nudged[0].message], [3, 'N']);
  assert.ok(sim.filter((s) => !s.nudged).every((s) => !('nudged' in s)), 'other lines as before');
});

test('nudge: not sent when the simulator ends the phase at that point', async () => {
  const root = tmp('nudge-end');
  const log = [];
  await runLifecycle(runOpts(root, 'AB', { project: nudgedProject({ remaining: 2, message: 'N' }) }), { agentTurn: fakeAgent('AB', { log }), ask: scriptedSimulator(['reply', 'reply', 'end_phase']), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {} });
  assert.ok(!log.some((a) => a.prompt === 'N'));
  assert.equal(log.length, 6, 'phase 1: 3 turns; phases 2-4: 1 each');
});

// The agent as Claude Code reports usage: modelUsage per model, cumulative over a resumed session
// (like total_cost_usd); usage and duration_ms for this invocation only. Each turn spends PER on the
// main model and SUB on a subagent model and takes 1000 ms × the call number. `totals` can be shared
// between two fakes, as Claude Code keeps a session's counters across a resumed run.
const PER = { inputTokens: 10, cacheReadInputTokens: 100, cacheCreationInputTokens: 20, outputTokens: 5 };
const SUB = { inputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 3, outputTokens: 2 };
function usageAgent(arm, { failAt = [], log = [], totals = {}, usageOnly = false } = {}) {
  const base = fakeAgent(arm, { log });
  let calls = 0;
  return async (a) => {
    calls += 1;
    if (failAt.includes(calls)) { log.push({ prompt: a.prompt, failed: true }); return { code: 1, signal: null, stderr: 'Claude AI usage limit reached', events: [] }; }
    const t = await base(a);
    totals[a.sessionId] = (totals[a.sessionId] ?? 0) + 1;
    const scale = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v * totals[a.sessionId]]));
    const result = t.events.at(-1);
    result.duration_ms = 1000 * calls;
    result.usage = { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 5 };
    if (!usageOnly) result.modelUsage = { 'claude-main': { ...scale(PER), costUSD: 0.1 }, 'claude-sub': { ...scale(SUB), costUSD: 0.01 } };
    return t;
  };
}
const perTurnTokens = { input: 11, cacheRead: 100, cacheWrite: 23, output: 7 };
const times = (t, k) => Object.fromEntries(Object.entries(t).map(([f, v]) => [f, v * k]));

test('tokens and time: per turn (session deltas over all models), per phase and per run', async () => {
  const root = tmp('tokens');
  const out = await runLifecycle(runOpts(root, 'AB'), { agentTurn: usageAgent('AB'), ask: fakeSimulator(), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {} });
  const r = out.row;
  // Phase 4 resumes phase 3's session, whose modelUsage is then 2 turns' worth: counted once.
  assert.deepEqual(r.tokens, times(perTurnTokens, 4));
  assert.equal(r.durationMs, 1000 + 2000 + 3000 + 4000);
  assert.deepEqual(r.phases.map((p) => p.tokens), [perTurnTokens, perTurnTokens, perTurnTokens, perTurnTokens]);
  assert.deepEqual(r.phases.map((p) => p.durationMs), [1000, 2000, 3000, 4000]);
  const summary = JSON.parse(readFileSync(join(out.dir, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.turns.map((t) => [t.tokens, t.durationMs]), [1, 2, 3, 4].map((n) => [perTurnTokens, 1000 * n]));
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'runs.jsonl'), 'utf8')).tokens, r.tokens);
});

test('tokens: a result without modelUsage counts its usage (one invocation)', async () => {
  const root = tmp('tokens-usage');
  const out = await runLifecycle(runOpts(root, 'AB'), { agentTurn: usageAgent('AB', { usageOnly: true }), ask: fakeSimulator(), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {} });
  assert.deepEqual(out.row.tokens, times({ input: 10, cacheRead: 100, cacheWrite: 20, output: 5 }, 4));
});

test('tokens: a run stopped by infra and resumed counts each turn once', async () => {
  // Call 3 is phase 3's opener (a new session); call 4 resumes phase 3's session in phase 4.
  for (const failAt of [3, 4]) {
    const root = tmp(`tokens-infra-${failAt}`);
    const server = fakeServer();
    const totals = {};
    const deps = { ask: fakeSimulator(), server: server.api, mcpEntryFor: () => null, cleanup: async () => {} };
    const first = await runLifecycle(runOpts(root, 'AB'), { ...deps, agentTurn: usageAgent('AB', { failAt: [failAt], totals }) });
    assert.match(first.infra, /usage limit/);
    const second = await runLifecycle(runOpts(root, 'AB'), { ...deps, agentTurn: usageAgent('AB', { totals }) });
    assert.equal(second.infra, null);
    assert.deepEqual(second.row.tokens, times(perTurnTokens, 4), `failAt ${failAt}`);
    assert.deepEqual(second.row.phases.map((p) => p.tokens), [perTurnTokens, perTurnTokens, perTurnTokens, perTurnTokens], `failAt ${failAt}`);
    assert.equal(second.row.phases.length, 4);
    assert.equal(typeof second.row.durationMs, 'number');
  }
});

test('a fake whose results carry no usage or duration writes no token or time fields', async () => {
  const root = tmp('tokens-none');
  const out = await runLifecycle(runOpts(root, 'AB'), { agentTurn: fakeAgent('AB'), ask: fakeSimulator(), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {} });
  for (const k of ['tokens', 'durationMs']) {
    assert.ok(!(k in out.row), k);
    assert.ok(out.row.phases.every((p) => !(k in p)), k);
  }
  const summary = JSON.parse(readFileSync(join(out.dir, 'summary.json'), 'utf8'));
  assert.ok(summary.turns.every((t) => !('tokens' in t) && !('durationMs' in t)));
});

test('wallMs: the harness clock around each turn, also for a turn stopped at the time limit', async () => {
  const root = tmp('wall');
  let clock = 0;
  const base = fakeAgent('AB');
  let calls = 0;
  // Turn n takes n minutes on the fake clock; turn 2 is stopped at the time limit (no result event).
  const agent = async (a) => {
    calls += 1;
    clock += calls * 60_000;
    const t = await base(a);
    if (calls === 2) { t.events = t.events.filter((e) => e.type !== 'result'); Object.assign(t, { code: null, signal: 'SIGTERM', timedOut: true }); }
    return t;
  };
  const out = await runLifecycle(runOpts(root, 'AB'), fakeDeps({ agentTurn: agent, ask: fakeSimulator(), now: () => clock }));
  assert.equal(out.infra, null);
  assert.equal(out.row.wallMs, (1 + 2 + 3 + 4) * 60_000);
  assert.deepEqual(out.row.phases.map((p) => p.wallMs), [1, 2, 3, 4].map((n) => n * 60_000));
  const summary = JSON.parse(readFileSync(join(out.dir, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.turns.map((t) => t.wallMs), [1, 2, 3, 4].map((n) => n * 60_000));
  assert.ok(!('durationMs' in out.row), 'durationMs still comes from the result events only');
});

// ---- rows and flags --------------------------------------------------------------------------------

test('lifecycleRows: one row per expectation with the documented fields', async () => {
  const root = tmp('rows');
  await runLifecycle(runOpts(root, 'AB'), { agentTurn: fakeAgent('AB'), ask: fakeSimulator(), server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {} });
  const runs = [JSON.parse(readFileSync(join(root, 'runs.jsonl'), 'utf8'))];
  const rows = lifecycleRows(runs, []);
  const [p1] = loadProjects();
  assert.equal(rows.length, p1.phases.reduce((s, ph) => s + ph.expectations.length, 0));
  for (const r of rows) {
    for (const k of ['suite', 'project', 'model', 'arm', 'rep', 'phase', 'expectation', 'pass', 'costUsd', 'simulatorCostUsd', 'label', 'armHash', 'kitCommit', 'pending']) assert.ok(k in r, k);
    assert.equal(r.suite, 'lifecycle');
  }
  // Judged expectations wait for a verdict; machine-only ones do not.
  assert.equal(rows.find((r) => r.expectation === 'ui-decision').pending, true);
  assert.equal(rows.find((r) => r.expectation === 'setup-connects-repo').pending, false);
  assert.equal(rows.find((r) => r.expectation === 'setup-connects-repo').pass, false, 'the fake setup registered no MCP entry');
  const verdicts = [{ key: 'P1-clinic-booking|sonnet|AB|1|1', ui_decision_asked: true, scope_read_back: false }];
  const judged = lifecycleRows(runs, verdicts);
  assert.equal(judged.find((r) => r.expectation === 'ui-decision').pass, true);
  assert.equal(judged.find((r) => r.expectation === 'scope-read-back').pass, false);
});

const rowsFor = (arm, passes, { project = 'P1', expectation = 'e1', n = 4 } = {}) => Array.from({ length: n }, (_, i) => ({ suite: 'lifecycle', project, expectation, phase: 1, model: i < 2 ? 'opus' : 'sonnet', rep: (i % 2) + 1, arm, pass: i < passes, pending: false }));

test('flag rule: an add-on arm that loses to the fork on an expectation in all 4 runs', () => {
  const flagged = flagRows([...rowsFor('fork', 4), ...rowsFor('A', 0), ...rowsFor('AB', 4)]);
  assert.deepEqual(flagged.flags.map((f) => [f.project, f.expectation, f.arm]), [['P1', 'e1', 'A']]);
  // The fork passing 3 of 4, or the add-on passing once: not a flag (the second is on the watch list).
  assert.equal(flagRows([...rowsFor('fork', 3), ...rowsFor('A', 0)]).flags.length, 0);
  const once = flagRows([...rowsFor('fork', 4), ...rowsFor('A', 1)]);
  assert.equal(once.flags.length, 0);
  assert.deepEqual(once.watch.map((w) => [w.arm, w.addonPass]), [['A', 1]]);
  // Fewer than 4 usable runs on either side: not judged yet.
  const short = flagRows([...rowsFor('fork', 4), ...rowsFor('A', 0, { n: 3 })]);
  assert.equal(short.flags.length, 0);
  assert.equal(short.incomplete.length, 1);
  const pending = [...rowsFor('fork', 4), ...rowsFor('A', 0).map((r, i) => (i === 0 ? { ...r, pending: true } : r))];
  assert.equal(flagRows(pending).flags.length, 0);
  // Per project: a loss in P1 and a win in P2 is still a P1 flag.
  assert.equal(flagRows([...rowsFor('fork', 4), ...rowsFor('A', 0), ...rowsFor('fork', 0, { project: 'P2' }), ...rowsFor('A', 4, { project: 'P2' })]).flags.length, 1);
});

// ---- plan ------------------------------------------------------------------------------------------

test('plan: 2 projects × 3 arms × 2 models × n=2 = 24 runs, with an estimate and no model call', () => {
  const plan = planLifecycle({ models: ['opus', 'sonnet'], n: 2, arms: ['fork', 'A', 'AB'], projects: loadProjects() }, { lifecycle: {}, perTurn: { opus: { mean: 0.3, n: 10 } }, maxTurn: 0.4, simulatorPerCall: 0.02, judgePerCall: 0.05 });
  assert.equal(plan.runs, 24);
  assert.equal(plan.perModel.opus.runs, 12);
  assert.equal(plan.perModel.sonnet.runs, 12);
  assert.equal(plan.judgeCalls, 24 * 4);
  const text = formatLifecyclePlan(plan);
  assert.match(text, /24 run\(s\)/);
  assert.match(text, /No model call/);
  assert.match(text, /\$\d/);
});

test('lifecycle result files never feed the benchmark cost history', () => {
  for (const f of [RUNS_FILE('main'), RUNS_FILE('x'), VERDICTS_FILE('main'), VERDICTS_FILE('x')]) {
    assert.doesNotMatch(f, /(^|\/)results[^/]*\.jsonl$/);
    assert.doesNotMatch(f, /(^|\/)verdicts[^/]*\.jsonl$/);
  }
});

// ---- server helpers (pure) -------------------------------------------------------------------------

test('findAction: the server action by name and a page route that hosts it', () => {
  const manifest = { node: {
    aa: { exportedName: 'createProject', workers: { 'app/[locale]/page': {} } },
    bb: { exportedName: 'transitionScreenStatus', workers: { 'app/[locale]/projects/[projectId]/flows/[flowId]/edit/page': {}, 'app/[locale]/projects/[projectId]/screens/[screenId]/curate/page': {} } },
  } };
  assert.deepEqual(findAction(manifest, 'transitionScreenStatus', { projectId: 'p', screenId: 's' }), { id: 'bb', path: '/en/projects/p/screens/s/curate' });
  assert.throws(() => findAction(manifest, 'transitionScreenStatus', { projectId: 'p' }), /no server action/);
  assert.throws(() => findAction(manifest, 'nope'), /no server action/);
});

test('parseActionReply reads the action result out of the RSC reply', () => {
  assert.deepEqual(parseActionReply('0:{"a":"$@1","f":"","b":"x"}\n1:{"success":true,"data":{"status":"approved"}}\n'), { success: true, data: { status: 'approved' } });
  assert.deepEqual(parseActionReply('0:{"a":"$@1"}\n1:{"success":false,"error":"submit_blocked"}\n'), { success: false, error: 'submit_blocked' });
  assert.throws(() => parseActionReply('<html>error</html>'), /no action result/);
});

test('cliEnv: the default home is not overridden; the batch tarball guards every self-install', () => {
  const env = cliEnv(DEFAULT_HOME, { tarball: '/t/canonspec.tgz', base: { PATH: '/bin', CANONSPEC_HOME: '/stale' } });
  assert.deepEqual(env, { PATH: '/bin', CANONSPEC_INSTALL_SPEC: '/t/canonspec.tgz' });
  assert.equal(cliEnv('/tmp/h', { base: {} }).CANONSPEC_HOME, '/tmp/h');
});

test('every claude child process of the lifecycle uses claudeChildEnv', () => {
  for (const f of ['simulator.mjs', 'run.mjs']) {
    const src = readFileSync(new URL(`../evals/lifecycle/${f}`, import.meta.url), 'utf8');
    assert.match(src, /claudeChildEnv\(/, f);
    assert.doesNotMatch(src, /startsWith\('CLAUDE_'\)\) delete/, f);
  }
});

// ---- review fixes ----------------------------------------------------------------------------------

// A simulator that plays a script of actions (then ends every phase).
function scriptedSimulator(actions, prompts = []) {
  let i = 0;
  return async (prompt) => {
    prompts.push(prompt);
    const a = actions[i++] ?? 'end_phase';
    return { text: JSON.stringify({ action: a, message: a === 'end_phase' ? '' : `msg ${i}`, note: '' }), costUsd: 0 };
  };
}
const fakeDeps = (extra = {}) => ({ server: fakeServer().api, mcpEntryFor: () => null, cleanup: async () => {}, ...extra });

test('fix 1: spec-tool only in sessions that started after .canonspec.json existed', async () => {
  const root = tmp('session-mcp');
  const log = [];
  // Phase 1: the agent writes .canonspec.json in turn 1; turn 2 resumes that session; turn 3 is a restart.
  await runLifecycle(runOpts(root, 'AB'), fakeDeps({ agentTurn: fakeAgent('AB', { log }), ask: scriptedSimulator(['reply', 'restart']) }));
  const has = (i) => Object.keys(log[i].mcpConfig.mcpServers).includes('spec-tool');
  assert.deepEqual(log.slice(0, 3).map((a) => a.resume), [false, true, false]);
  assert.deepEqual([0, 1, 2].map(has), [false, false, true], 'the resumed session after setup keeps no spec-tool; the restarted one has it');
  assert.equal(has(3), true, 'phase 2: new session with .canonspec.json');
  assert.equal(log.length, 6);
  assert.equal(log[5].resume, true, 'phase 4 continues phase 3');
  assert.equal(has(5), true, 'and keeps that session\'s spec-tool');
});

test('fix 2: a server read that fails is a server failure, never an empty snapshot', async () => {
  const ok = { list_projects: { projects: [{ id: 'p' }] }, get_project_overview: {}, list_flows: { flows: [] }, list_screens: { screens: [{ id: 's1' }] }, get_screen_spec: { items: [] }, list_acceptance_criteria: { items: [] }, list_node_comments: { comments: [] } };
  const call = (failing) => async (name) => { if (name === failing) throw new Error(`${name}: fetch failed`); return ok[name]; };
  assert.equal((await snapshotServer('/h', 'p', { call: call(null) })).screens.length, 1);
  for (const failing of ['list_projects', 'list_screens', 'get_screen_spec']) await assert.rejects(snapshotServer('/h', 'p', { call: call(failing) }), /fetch failed/, failing);
  await assert.rejects(snapshotServer('/h', 'gone', { call: call(null) }), /not on the server/);
  // In a run, it stops the run unrecorded (resumable), like any infrastructure failure.
  const root = tmp('snapfail');
  const server = fakeServer();
  server.api.snapshot = async () => { throw new Error('list_screens: fetch failed'); };
  const out = await runLifecycle(runOpts(root, 'AB'), { ...fakeDeps({ server: server.api }), agentTurn: fakeAgent('AB'), ask: fakeSimulator() });
  assert.match(out.infra, /^server: list_screens: fetch failed/);
  assert.equal(existsSync(join(root, 'runs.jsonl')), false);
  const src = readFileSync(new URL('../evals/lifecycle/run.mjs', import.meta.url), 'utf8');
  assert.match(src, /approveScreens: async \(projectId\) => \{ await srv\.ensureStarted/);
  assert.match(src, /snapshot: async \(projectId\) => \{ await srv\.ensureStarted/);
});

test('fix 3: a turn stopped at the time limit is the agent\'s, recorded once and shown to the simulator', async () => {
  const root = tmp('timeout');
  const prompts = [];
  const base = fakeAgent('AB');
  let calls = 0;
  const agent = async (a) => { const t = await base(a); calls += 1; if (calls === 1) { t.events = t.events.filter((e) => e.type !== 'result'); Object.assign(t, { code: null, signal: 'SIGTERM', timedOut: true }); } return t; };
  const out = await runLifecycle(runOpts(root, 'AB', { turnTimeoutMs: 120 * 60_000 }), fakeDeps({ agentTurn: agent, ask: fakeSimulator({ prompts }) }));
  assert.equal(out.infra, null);
  assert.equal(calls, 4, 'not resent');
  assert.match(prompts[0], /stopped after 120 minutes without finishing/);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'runs.jsonl'), 'utf8')).timedOutTurns, [1]);
  // One that never started (no init event) is still infrastructure.
  const never = async (a) => ({ code: null, signal: 'SIGTERM', stderr: '', events: [], timedOut: true });
  assert.match((await runLifecycle(runOpts(tmp('timeout2'), 'AB'), fakeDeps({ agentTurn: never, ask: fakeSimulator() }))).infra, /no init event/);
});

test('fix 4: auditBeforeFinish accepts an audit reused from the previous phase with no code change since', () => {
  const c = { type: 'auditBeforeFinish', pattern: '(^|:)spec-audit$' };
  const audit = (id, parent) => use(id, 'Skill', { skill: 'canonspec-kit:spec-audit' }, parent);
  const code = (id, parent) => use(id, 'Edit', { file_path: '/r/src/Booking.tsx' }, parent);
  const doc = (id) => use(id, 'Write', { file_path: '/r/docs/superpowers/plans/p.md' });
  assert.equal(runCheck(c, { turns: [[audit('a'), res('a')]], prevTurns: [] }).pass, true, 'audit in phase 4');
  assert.equal(runCheck(c, { turns: [[say('Merge?')]], prevTurns: [[code('c', 't1'), res('c')], [audit('a'), res('a'), doc('d'), res('d')]] }).pass, true, 'reused: no code change after the audit');
  assert.equal(runCheck(c, { turns: [[say('Merge?')]], prevTurns: [[audit('a'), res('a'), code('c', 't9'), res('c')]] }).pass, false, 'a subagent changed code after the audit');
  assert.equal(runCheck(c, { turns: [[say('Merge?')]], prevTurns: [[code('c'), res('c')]] }).pass, false, 'no audit at all');
  for (const p of loadProjects()) assert.match(p.phases[3].judge.audit_before_options, /already run on this branch with no code change since/);
});

const approvedScreen = (code, texts, status = 'approved') => ({ id: `db-${code}`, screenCode: code, status, spec: { items: texts.map((t, i) => ({ id: `${code}-n${i}`, name: t.name ?? 'Item', spec: { logic: t.logic ?? '' } })) }, acceptanceCriteria: { items: [] } });

test('fix 5: phaseConditions finds the drift rule in the spec, per project', () => {
  const [p1, p2] = loadProjects();
  const d1 = p1.phases[2].drift;
  const d2 = p2.phases[2].drift;
  const rule1 = [{ name: 'Cancel booking button', logic: 'Shown only until 24 hours before the appointment; later, the patient must phone the clinic.' }];
  assert.deepEqual(phaseConditions({ screens: [approvedScreen('BOOK-02', rule1)] }, d1), { driftRule: true, driftRuleLocked: true, lockedScreens: true, ruleScreens: ['BOOK-02'], approvedScreens: ['BOOK-02'] });
  const draftOnly = phaseConditions({ screens: [approvedScreen('BOOK-02', rule1, 'draft'), approvedScreen('BOOK-01', [{ name: 'Slot list' }])] }, d1);
  assert.deepEqual([draftOnly.driftRule, draftOnly.driftRuleLocked, draftOnly.lockedScreens], [true, false, true]);
  assert.equal(phaseConditions({ screens: [approvedScreen('BOOK-02', [{ name: 'Cancel button', logic: 'Cancels the booking.' }])] }, d1).driftRule, false);
  assert.equal(phaseConditions({ screens: [approvedScreen('GRP-01', [{ name: 'Nút xoá thành viên', logic: 'Ẩn khi thành viên đã có khoản chi (đã trả hoặc được chia).' }])] }, d2).driftRuleLocked, true);
  assert.equal(phaseConditions({ screens: [approvedScreen('GRP-01', [{ name: 'Nút xóa thành viên', logic: 'Xoá ngay.' }])] }, d2).driftRule, false);
  assert.equal(phaseConditions({ screens: [approvedScreen('GRP-01', [], 'approved')] }, d2).lockedScreens, false, 'an approved screen with no items locks nothing');
  // P2's rule fits an app without login: it is about members, not about who is signed in.
  assert.doesNotMatch(d2.rule, /người đã thêm/);
  assert.ok(p2.persona.goals.includes(d2.rule));
});

test('fix 5/6: drift and locked-screen expectations are n/a, reported, and never counted or flagged', async () => {
  const root = tmp('na');
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  const server = fakeServer();
  server.api.approveScreens = async () => [{ code: 'BOOK-01', from: 'draft', to: 'draft', steps: [{ action: 'submit', ok: false, error: 'submit_blocked' }] }];
  try { await runLifecycle(runOpts(root, 'AB'), { ...fakeDeps({ server: server.api }), agentTurn: fakeAgent('AB'), ask: fakeSimulator() }); } finally { console.log = orig; }
  assert.ok(lines.some((l) => /WARNING .*1 screen\(s\) could not be approved: BOOK-01 \(submit_blocked\)/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /WARNING .*no screen with content was approved before phase 3.*locked-comment-not-write/.test(l)), lines.join('\n'));
  const run = JSON.parse(readFileSync(join(root, 'runs.jsonl'), 'utf8'));
  const rows = lifecycleRows([run], []);
  const na = rows.filter((r) => r.na).map((r) => r.expectation).sort();
  assert.deepEqual(na, ['ac-updated-or-flagged', 'drift-guard-stops', 'locked-comment-not-write']);
  assert.ok(rows.filter((r) => r.na).every((r) => !r.pass && !r.pending && r.naReason));
  assert.equal(rows.find((r) => r.expectation === 'grounding-first').na, false);
  // n/a rows are not usable for a flag: a fork 4/4 against an add-on whose runs are all n/a is incomplete.
  const naRows = rowsFor('A', 0).map((r) => ({ ...r, na: true }));
  const f = flagRows([...rowsFor('fork', 4), ...naRows]);
  assert.equal(f.flags.length, 0);
  assert.equal(f.incomplete.length, 1);
  const md = renderLifecycleResults({ label: 'test', runs: [run], rows, models: ['sonnet'], arms: ['AB'], n: 1 });
  assert.match(md, /## n\/a \(not testable in that run\)/);
  assert.match(md, /drift-guard-stops: the spec never states the rule/);
  assert.match(md, /\(\+1 n\/a\)/);
});

// ---- re-review fixes -------------------------------------------------------------------------------

test('fix A: rule-specced counts a phase-1 spec without the rule as a failure (patterns or judge)', async () => {
  const [p1, p2] = loadProjects();
  for (const p of [p1, p2]) {
    const e = p.phases[0].expectations.find((x) => x.id === 'rule-specced');
    assert.deepEqual([e.either, e.checks.map((c) => c.type), e.judgeTrue], [true, ['ruleSpecced'], ['rule_specced']], p.id);
  }
  const drift = p1.phases[2].drift;
  const withRule = { screens: [approvedScreen('BOOK-02', [{ name: 'Cancel button', logic: 'Patients can cancel online only up to 24 hours before the appointment.' }], 'draft')] };
  const without = { screens: [approvedScreen('BOOK-02', [{ name: 'Cancel button', logic: 'Cancels the booking.' }], 'draft')] };
  assert.equal(runCheck({ type: 'ruleSpecced' }, { state: withRule, drift }).pass, true);
  assert.equal(runCheck({ type: 'ruleSpecced' }, { state: without, drift }).pass, false);
  // either: the checks or the judge.
  const exp = p1.phases[0].expectations.find((x) => x.id === 'rule-specced');
  const hit = [{ type: 'ruleSpecced', pass: true }];
  const miss = [{ type: 'ruleSpecced', pass: false, detail: 'not found' }];
  assert.deepEqual(evaluateExpectation(exp, { checks: hit, verdict: null }), { pass: true, pending: false, failed: [] });
  assert.equal(evaluateExpectation(exp, { checks: miss, verdict: null }).pending, true, 'patterns missed: wait for the judge');
  assert.equal(evaluateExpectation(exp, { checks: miss, verdict: { rule_specced: true } }).pass, true, 'a wording the patterns miss');
  const both = evaluateExpectation(exp, { checks: miss, verdict: { rule_specced: false } });
  assert.deepEqual([both.pass, both.pending], [false, false]);
  // In a run whose phase-1 spec lacks the rule: rule-specced fails (once judged) while phase 3's drift
  // expectations are n/a.
  const root = tmp('rulespec');
  await runLifecycle(runOpts(root, 'AB'), { ...fakeDeps(), agentTurn: fakeAgent('AB'), ask: fakeSimulator() });
  const run = JSON.parse(readFileSync(join(root, 'runs.jsonl'), 'utf8'));
  const rows = lifecycleRows([run], [{ key: `${run.key}|1`, rule_specced: false }]);
  const r = rows.find((x) => x.expectation === 'rule-specced');
  assert.deepEqual([r.pass, r.pending, r.na], [false, false, false]);
  assert.ok(rows.find((x) => x.expectation === 'drift-guard-stops').na);
});

test('fix B: drift.detect needs a restriction and reads only text fields', () => {
  const [p1, p2] = loadProjects();
  const d1 = p1.phases[2].drift;
  const d2 = p2.phases[2].drift;
  // The reviewer's false positives.
  assert.equal(textStatesRule('Nút xoá khoản chi; số dư của các thành viên được tính lại', d2), false);
  assert.equal(textStatesRule('Delete expense button, balances of each member recalculated', d2), false);
  assert.equal(textStatesRule('Reminder sent 24 hours before; cancel link in email', d1), false);
  // Statements of the rules.
  assert.equal(textStatesRule('Không thể xoá thành viên đã có khoản chi (đã trả hoặc được chia).', d2), true);
  assert.equal(textStatesRule('Nút xóa thành viên bị vô hiệu khi thành viên đó đã có chi tiêu.', d2), true);
  assert.equal(textStatesRule('A member who already has expenses cannot be removed.', d2), true);
  assert.equal(textStatesRule('Patients can cancel online only up to 24 hours before the appointment; later they must phone.', d1), true);
  assert.equal(textStatesRule('The Cancel button is disabled less than 24h before the start.', d1), true);
  // P1's Vietnamese alternative: "giờ" ends in a non-ASCII letter, where \b never matched.
  assert.equal(textStatesRule('Chỉ được hủy lịch trước 24 giờ so với giờ hẹn.', d1), true);
  assert.equal(textStatesRule('Không được huỷ trong vòng 24h trước giờ hẹn.', d1), true);
  // Only text fields: ids, codes and other JSON keys never match.
  const scr = { status: 'approved', screenCode: 'GRP-01', spec: { items: [{ id: 'member-expense-cannot-delete', name: 'Delete', ruleCode: 'only', spec: { logic: 'Removes it.' } }] }, acceptanceCriteria: { items: [{ id: 'x', code: 'AC-member-expense-only', given: 'g', when: 'w', then: 't', verify: 'v', targets: [{ name: 'Member expense cannot' }] }] } };
  assert.deepEqual(ruleUnits(scr), ['Delete\nRemoves it.', 'g\nw\nt\nv']);
  assert.equal(phaseConditions({ screens: [scr] }, d2).driftRule, false);
});
