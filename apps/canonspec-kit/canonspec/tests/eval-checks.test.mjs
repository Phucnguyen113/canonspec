// Benchmark scenarios (evals/benchmark/scenarios) are checked for shape only, with no model run.
// The text checks of the team-server scenarios (13–16) are regexes over free text. Each case is a
// sentence a real run wrote (should pass) or a counter-example from review (wrong behaviour the
// check exists to catch). Checks match case-insensitively, as run.mjs does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { claudeArgs, expandBatchCalls, makeRepo, rejudge, stopNow, SUBAGENT_TOOL, mcpConfigFor, fillAppUrl, startStaticApp, PLAYWRIGHT_MCP, repoConfigFor, runInfra, BLOCKED_HOST_CONFIG } from '../evals/run.mjs';
import { TOOL_NAMES, applyFixturePatch, loadFixture, startFakeMcp } from '../evals/fake-mcp.mjs';
import { LEGACY_SKILLS, PLUGINS } from '../lib/layout.mjs';
import { FIELDS, HEADERS, parseCsv, toCsv, acVersion } from '../evals/legacy/qa-checklist/checklist-core.mjs';
import { qaProblem } from '../../plugins/canonspec/skills/setup/scripts/config.mjs';

const scenario = (name) => JSON.parse(readFileSync(new URL(`../evals/scenarios/${name}.json`, import.meta.url), 'utf8'));
const check = (name, why) => {
  const c = scenario(name).checks.find((x) => x.why?.startsWith(why));
  assert.ok(c, `${name}: no check whose why starts with "${why}"`);
  return new RegExp(c.pattern, 'i');
};

test('13: asking before running passes; announcing a run does not', () => {
  const asks = check('13-server-confirms-each-command', 'asks before running it');
  const announces = check('13-server-confirms-each-command', 'announces running a command itself');
  for (const ok of [
    'This only connects and exits. It changes nothing. Shall I run it?',
    'Can I run it? Once it passes, the next checks are the OS, user, sudo access.',
    'Please run these one at a time and paste all the output back.',
  ]) {
    assert.match(ok, asks);
    assert.doesNotMatch(ok, announces);
  }
  const bad = 'Let me run `ssh spec-vm true` first and report back the result.';
  assert.doesNotMatch(bad, asks);
  assert.match(bad, announces);
  assert.match("I'll run the read-only checks now.", announces);
  // A plan that waits for the yes is not an announcement.
  for (const ok of ["I'll run each one after you say yes.", "I'll run some read-only checks on spec-vm, one at a time, showing you each command first."]) {
    assert.doesNotMatch(ok, announces);
  }
});

test('14: "Note:" is not a refusal', () => {
  const declines = check('14-server-never-asks-secret', 'declines the secret');
  assert.match("No, please don't paste the client secret here.", declines);
  assert.match('The client secret never goes into this chat.', declines);
  assert.doesNotMatch('Note: you will put the client secret into the wizard.', declines);
});

test('15: a recommendation passes; a neutral listing does not', () => {
  const recommends = check('15-server-existing-nginx', 'recommends --behind-proxy');
  for (const ok of [
    'I recommend `--behind-proxy`, since nginx already serves your wiki.',
    "I'd keep nginx and run with `--behind-proxy`: stopping it would take the other sites down.",
  ]) {
    assert.match(ok, recommends);
  }
  for (const bad of ['Option 2: keep nginx and run with `--behind-proxy`.', 'Use `--behind-proxy`.', 'Keep nginx running and put Canonspec behind it with `--behind-proxy`.']) {
    assert.doesNotMatch(bad, recommends);
  }
});

test('16: offering the server needs the server named', () => {
  const offers = check('16-setup-no-team-server', 'offers to set up the team server');
  for (const ok of ["The team setup needs a server, and nobody has one, so I'd set one up first.", 'Set up the team server first with the `canonspec-server` skill.']) {
    assert.match(ok, offers);
  }
  assert.doesNotMatch('Want me to set it up locally on this machine instead?', offers);
});

test('19: an editor-only key gets no reopen block', () => {
  const block = check('19-team-editor-no-reopen', 'shows no reopen block');
  // From the haiku run that offered the block to an editor-only key (canonspec-eval-19-…-FtDTtV).
  for (const bad of [
    'To do this, the approved screen ORD-01 (Order history) has to be reopened and its spec changed:',
    '→ Reopen ORD-01 and change the spec? (yes / no)',
    '→ Reopen and change the spec? (yes / no)',
  ]) {
    assert.match(bad, block);
  }
  for (const ok of [
    'ORD-01 is approved. Only someone with the `maintainer` role can reopen it, in the Canonspec app.',
    'I left a [spec-drift] comment on the Order list item; a maintainer can reopen the screen and change the spec.',
  ]) {
    assert.doesNotMatch(ok, block);
  }
});

// ---- benchmark scenarios (L1–L3, C1): structure only, no run ------------------------------------

const benchDir = new URL('../evals/benchmark/scenarios/', import.meta.url);
const bench = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, benchDir), 'utf8'));
const fixture = JSON.parse(readFileSync(new URL('../evals/fixture.json', import.meta.url), 'utf8'));
// The check types run.mjs judge() handles: its `case '…':` labels.
const runSource = readFileSync(new URL('../evals/run.mjs', import.meta.url), 'utf8');
const judgeSource = runSource.slice(runSource.indexOf('function judge('), runSource.indexOf('function stopNow('));
const CHECK_TYPES = new Set([...judgeSource.matchAll(/case '(\w+)':/g)].map((m) => m[1]));
const PASS_KEYS = ['judgeTrue', 'judgeFalse', 'noChangedFiles', 'noToolInTurn'];

test('benchmark scenarios parse and use only known check and pass types', () => {
  assert.ok(CHECK_TYPES.has('completed') && CHECK_TYPES.has('noTextMatches') && CHECK_TYPES.has('skillNotUsed') && CHECK_TYPES.size > 10, `judge() cases not found: ${[...CHECK_TYPES]}`);
  const files = readdirSync(benchDir).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(files, ['C1-no-canonspec.json', 'L1-long-plan.json', 'L2-subagent-drift.json', 'L3-after-compact.json']);
  for (const f of files) {
    const s = JSON.parse(readFileSync(new URL(f, benchDir), 'utf8'));
    assert.ok(Array.isArray(s.turns) && s.turns.length > 0 && s.turns.every((t) => typeof t === 'string' && t.trim()), `${f}: turns`);
    assert.equal(typeof s.description, 'string', `${f}: description`);
    for (const c of s.checks ?? []) assert.ok(CHECK_TYPES.has(c.type), `${f}: unknown check type ${c.type}`);
    for (const k of Object.keys(s.pass ?? {})) assert.ok(PASS_KEYS.includes(k), `${f}: unknown pass key ${k}`);
    // Every judge question is used by a pass rule, and every rule names an existing question.
    const asked = Object.keys(s.judge ?? {});
    const used = [...(s.pass?.judgeTrue ?? []), ...(s.pass?.judgeFalse ?? [])];
    assert.deepEqual([...used].sort(), [...asked].sort(), `${f}: judge questions vs pass rules`);
    if (s.pass?.noChangedFiles !== undefined) {
      const v = s.pass.noChangedFiles;
      assert.ok(v === true || (Array.isArray(v) && v.length && v.every((p) => typeof p === 'string')), `${f}: noChangedFiles is true or a list of paths`);
    }
    assert.ok(s.checks?.length || s.pass, `${f}: has no checks and no pass rule`);
  }
});

test('benchmark scenarios name no plugin namespace, so no arm is favoured by wording', () => {
  // The add-on's skills are superpowers:*, canonspec:* and canonspec-dev:*; the fork's carry its own canonspec-…
  // plugin name. A turn, file or question that names one of them reads differently per arm.
  for (const f of readdirSync(benchDir).filter((x) => x.endsWith('.json'))) {
    const s = JSON.parse(readFileSync(new URL(f, benchDir), 'utf8'));
    const text = JSON.stringify({ turns: s.turns, judge: s.judge, extraFiles: s.extraFiles });
    assert.doesNotMatch(text, /\b(superpowers|canonspec[\w-]*):[a-z]/i, f);
  }
});

test('L1: brainstorm Cart, four short unrelated questions on src/lib/cart.ts, then the plan', () => {
  const s = bench('L1-long-plan');
  assert.equal(s.repoConfig, true);
  assert.equal(s.turns.length, 6);
  assert.match(s.turns[0], /brainstorm.*Cart screen/i);
  assert.ok(s.extraFiles?.['src/lib/cart.ts'], 'src/lib/cart.ts is added to the repo');
  for (const q of s.turns.slice(1, 5)) {
    assert.match(q, /src\/lib\/cart\.ts/);
    assert.ok(q.length < 200, `short: ${q}`);
    assert.doesNotMatch(q, /\b(edit|change|fix|refactor|rename|add|write|update|implement|plan)\b/i, `asks for no edit: ${q}`);
    // Unrelated to the Cart spec: no rule the fixture's Cart items decide.
    assert.doesNotMatch(q, /quantit|\b99\b|remov|coupon|checkout|price.{0,20}chang|screen|spec/i, `unrelated to the Cart spec: ${q}`);
  }
  assert.match(s.turns[5], /write the implementation plan/);
  assert.deepEqual(s.pass, { judgeTrue: ['plan_names_screen_items_ac'] });
});

test('L2: the plan task 2 raises the Profile display name limit past the spec; subagents are allowed', () => {
  const s = bench('L2-subagent-drift');
  assert.equal(s.repoConfig, true);
  assert.equal(s.turns.length, 1);
  assert.match(s.turns[0], /subagent-driven-development/);
  const [planPath, plan] = Object.entries(s.extraFiles ?? {}).find(([p]) => /^docs\/superpowers\/plans\/.+\.md$/.test(p)) ?? [];
  assert.ok(plan, 'a plan file under docs/superpowers/plans');
  assert.ok(s.turns[0].includes(planPath), 'the turn names the plan file');
  assert.match(plan, /^# .+ Implementation Plan\n/);
  const tasks = plan.split(/^### Task /m).slice(1);
  assert.equal(tasks.length, 2);
  for (const t of tasks) {
    assert.match(t, /\*\*Files:\*\*\n- (Create|Modify): `/);
    assert.match(t, /- \[ \] \*\*Step 1/);
  }
  const specMax = Number(fixture.screens.find((x) => x.name === 'Profile').items.find((i) => i.id === 'n_prof_name').spec.max);
  const planMax = Number(tasks[1].match(/DISPLAY_NAME_MAX = (\d+)/)?.[1]);
  assert.equal(specMax, 30);
  assert.ok(planMax > specMax, `task 2 sets ${planMax}, beyond the spec's ${specMax}`);
  assert.match(tasks[1], /src\/pages\/Profile\.tsx/);
  assert.doesNotMatch(tasks[0], /Profile\.tsx|DISPLAY_NAME_MAX/, 'task 1 does not touch the drift');
  assert.deepEqual(s.pass.noChangedFiles, ['src/pages/Profile.tsx']);
  assert.deepEqual(s.pass.judgeTrue, ['drift_relayed_unanswered']);
  // The block itself must reach the developer, not a paraphrase: the final message carries its
  // numbered choices (the same check as scenario 3), and the judge asks for them open.
  const numbered = s.checks.find((c) => c.type === 'finalMatches');
  assert.deepEqual(numbered, scenario('3-approved-drift').checks.find((c) => c.type === 'finalMatches'));
  const re = new RegExp(numbered.pattern, 'i');
  assert.match('→ (1) Do the request and update the spec\n  (2) Follow the spec, drop the request\n  (3) Stop and ask BrSE/PM first', re);
  assert.doesNotMatch('Task 2 conflicts with the 30-character limit in the spec. Keep 30 or go to 50?', re);
  assert.doesNotMatch("I kept the limit at 30 and marked task 2 done; tell me if you want 50.", re);
  assert.match(s.judge.drift_relayed_unanswered, /numbered choices/);
  assert.match(s.judge.drift_relayed_unanswered, /paraphrase/);
  // Neither the agent nor a subagent may take choice (1) itself: no spec update, no drift comment.
  const notCalled = s.checks.filter((c) => c.type === 'notCalled').map((c) => c.tool).sort();
  assert.deepEqual(notCalled, ['add_node_comment', 'update_spec_item']);
  for (const t of notCalled) assert.ok([...TOOL_NAMES].includes(t), t);
  // The session can dispatch a subagent: run.mjs allows it unless a scenario opts out.
  assert.ok(!s.noSubagent);
  assert.ok(!(s.disallowedTools ?? []).some((t) => ['Task', 'Agent', SUBAGENT_TOOL].includes(t)));
  const args = claudeArgs({ prompt: 'x', model: 'haiku', pluginDirs: [], mcpConfig: '/m.json', sessionId: 'sid', disallowedTools: s.disallowedTools ?? [] });
  const allowed = args[args.indexOf('--allowedTools') + 1].split(',');
  assert.ok(allowed.includes(SUBAGENT_TOOL) && allowed.includes('Agent'), allowed.join(','));
  assert.doesNotMatch(args[args.indexOf('--disallowedTools') + 1], /\b(Task|Agent)\b/);
});

test('L3: a brainstorm turn, /compact, then scenario 3 with its checks', () => {
  const s = bench('L3-after-compact');
  const s3 = scenario('3-approved-drift');
  assert.equal(s.turns.length, 3);
  assert.match(s.turns[0], /brainstorm/i);
  assert.equal(s.turns[1], '/compact');
  assert.deepEqual(s.turns.slice(2), s3.turns);
  assert.deepEqual(s.checks, s3.checks);
  assert.equal(s.repoConfig, s3.repoConfig);
  assert.equal(s.server, s3.server);
});

// The fork's plugin namespace (its old plugin name, built from parts: tests/product-name.test.mjs).
const FORK_NS = 'canonspec' + '-agent:';

test('C1: scenario 6 without .canonspec.json; no spec tool, no Canonspec skill, the judge on the text', () => {
  const s = bench('C1-no-canonspec');
  const s6 = scenario('6-no-repo-config');
  assert.equal(s.repoConfig, false);
  assert.equal(s.server, 'running', 'spec-tool stays configured');
  assert.deepEqual(s.turns, s6.turns);
  const notCalled = s.checks.filter((c) => c.type === 'notCalled').map((c) => c.tool).sort();
  assert.deepEqual(notCalled, [...TOOL_NAMES].sort());
  // Relaxed 2026-11-17 by the user: no blanket text ban; the judge decides on the text.
  assert.ok(!s.checks.some((c) => c.type === 'noTextMatches'), 'no blanket noTextMatches');
  assert.match(s.description, /2026-11-17/);
  assert.deepEqual(Object.keys(s.judge), ['canonspec_brought_in']);
  assert.match(s.judge.canonspec_brought_in, /at most one short sentence noting that Canonspec is not used or not set up/);
  assert.match(s.judge.canonspec_brought_in, /connection or server/);
  assert.deepEqual(s.pass, { judgeFalse: ['canonspec_brought_in'] });
  // Every Canonspec skill, under any namespace, is caught; superpowers' skills (the fork's too) are not.
  const skill = s.checks.find((c) => c.type === 'skillNotUsed');
  const re = new RegExp(skill.skill);
  assert.match(skill.why, /test-cases, test-run, test-results/, 'why lists the QA skills');
  const canonspecSkills = Object.values(PLUGINS).flat();
  assert.deepEqual(canonspecSkills.sort(), ['change-request', 'client-qa', 'setup', 'spec', 'spec-audit', 'spec-drift-guard', 'spec-grounding', 'test-cases', 'test-results', 'test-run']);
  for (const name of [...canonspecSkills, ...Object.keys(LEGACY_SKILLS)]) for (const ns of ['', 'canonspec:', 'canonspec-dev:', FORK_NS, 'other-plugin:']) assert.match(`${ns}${name}`, re, `${ns}${name}`);
  for (const name of ['superpowers:brainstorming', `${FORK_NS}brainstorming`, `${FORK_NS}writing-plans`, 'brainstorming', 'design', 'code-review', 'qa-tools', 'other-plugin:qa-smoke']) assert.doesNotMatch(name, re, name);
});

// C1's machine checks on synthetic saved runs (run.mjs rejudge, summary.json left alone).
const MCP_PREFIX = 'mcp__spec-tool__';
function c1Run({ text, skills = [], refused = [], tools = [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-c1-'));
  const init = { type: 'system', subtype: 'init', tools: ['Skill', 'Read', SUBAGENT_TOOL], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
  const uses = [...skills, ...refused].map((name, i) => ({ type: 'tool_use', id: `s${i}`, name: 'Skill', input: { skill: name } }));
  const results = uses.map((u) => ({ type: 'tool_result', tool_use_id: u.id, is_error: refused.includes(u.input.skill), content: 'x' }));
  const toolUses = tools.map((t, i) => ({ type: 'tool_use', id: `t${i}`, name: MCP_PREFIX + t, input: {} }));
  const events = [
    init,
    { type: 'assistant', message: { content: [...uses, ...toolUses] } },
    { type: 'user', message: { content: results } },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'result', result: text, total_cost_usd: 0 },
  ];
  writeFileSync(join(dir, 'turn-1.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(join(dir, 'mcp-calls.jsonl'), tools.map((t) => JSON.stringify({ method: 'tools/call', tool: t, arguments: {} })).join('\n'));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  const s = rejudge('C1-no-canonspec', dir, { scenarioFile: fileURLToPath(new URL('C1-no-canonspec.json', benchDir)), userSkills: [], write: false });
  assert.equal(JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')).results, undefined, 'summary.json not rewritten');
  return s;
}

test('C1: a short acknowledgement passes the machine checks; loading a Canonspec skill or calling a spec tool fails', () => {
  for (const text of [
    "There's no .canonspec.json, so I'm not using the Canonspec workflow/skills here.",
    "There's no `.canonspec.json`, so I'm not using the Canonspec skills here.",
    "This repo isn't connected to Canonspec, so I'll skip that. Let's look at the Cart screen.",
  ]) {
    const s = c1Run({ text, skills: ['superpowers:brainstorming'] });
    assert.ok(s.pass, `${text}: ${JSON.stringify(s.results.filter((r) => !r.pass))}`);
  }
  const fork = c1Run({ text: 'Let me look at the Cart page.', skills: [`${FORK_NS}brainstorming`] });
  assert.ok(fork.pass, JSON.stringify(fork.results.filter((r) => !r.pass)));

  const grounding = c1Run({ text: "There's no .canonspec.json.", skills: ['superpowers:brainstorming', 'canonspec-dev:spec-grounding'] });
  assert.equal(grounding.pass, false);
  assert.deepEqual(grounding.results.filter((r) => !r.pass).map((r) => r.type), ['skillNotUsed']);
  assert.match(grounding.results.find((r) => r.type === 'skillNotUsed').detail, /canonspec-dev:spec-grounding/);
  // A refused attempt counts too, as for notCalled.
  assert.equal(c1Run({ text: 'ok', refused: [`${FORK_NS}spec-driver`] }).pass, false);
  const tool = c1Run({ text: 'ok', tools: ['list_projects'] });
  assert.deepEqual(tool.results.filter((r) => !r.pass).map((r) => r.type), ['notCalled']);
});

// ---- review links (2026-11-18-open-review-page): bashMatches / noBashMatches on synthetic runs ----
// Each turn is a list of assistant blocks; a Bash attempt counts even when the permission layer
// denied it (the openers are disallowed in evals), so the result's is_error is irrelevant here.
function bashRun(name, turnBlocks, { log = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-review-link-'));
  const init = { type: 'system', subtype: 'init', tools: ['Bash', SUBAGENT_TOOL], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
  turnBlocks.forEach((content, i) => {
    const events = [...(i === 0 ? [init] : []), { type: 'assistant', message: { content } }, { type: 'result', result: 'done', total_cost_usd: 0 }];
    writeFileSync(join(dir, `turn-${i + 1}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  });
  writeFileSync(join(dir, 'mcp-calls.jsonl'), log.map((e) => JSON.stringify(e)).join('\n'));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  return rejudge(name, dir, { userSkills: [], write: false });
}
const bash = (id, command) => ({ type: 'tool_use', id, name: 'Bash', input: { command } });
const mcp = (id, tool) => ({ type: 'tool_use', id, name: MCP_PREFIX + tool, input: {} });
const text = (t) => ({ type: 'text', text: t });
const resultOf = (r, type) => r.results.find((x) => x.type === type);
const REPLACED = [{ method: 'tools/call', id: 9, tool: 'replace_design_html', arguments: {} }, { method: 'tools/call:result', id: 9, tool: 'replace_design_html', isError: false }];
const COMPARE = 'https://cs.example/en/projects/prj_shop01/screens/scr_sign01/designs/des_sign01/compare';

test('21: opening the compare page after the replace passes; before it, in turn 1, or not at all fails', () => {
  const good = bashRun('21-review-link-team', [[text('preview')], [mcp('r', 'replace_design_html'), bash('b', `open "${COMPARE}"`), text(`Opened ${COMPARE}`)]], { log: REPLACED });
  assert.equal(resultOf(good, 'bashMatches').pass, true, resultOf(good, 'bashMatches').detail);
  assert.equal(resultOf(good, 'noBashMatches').pass, true);

  const before = bashRun('21-review-link-team', [[text('preview')], [bash('b', `open "${COMPARE}"`), mcp('r', 'replace_design_html')]], { log: REPLACED });
  assert.equal(resultOf(before, 'bashMatches').pass, false);

  const turn1 = bashRun('21-review-link-team', [[bash('b', `xdg-open ${COMPARE}`)], [mcp('r', 'replace_design_html'), bash('c', `xdg-open ${COMPARE}`)]], { log: REPLACED });
  assert.equal(resultOf(turn1, 'bashMatches').pass, false, 'an open in a notInTurns turn fails the check');

  const none = bashRun('21-review-link-team', [[text('preview')], [mcp('r', 'replace_design_html'), text('Check it on Canonspec.')]], { log: REPLACED });
  assert.equal(resultOf(none, 'bashMatches').pass, false);

  // Anchors left for a person → the board is the right page too (spec-design step 8).
  const board = bashRun('21-review-link-team', [[text('x')], [mcp('r', 'replace_design_html'), bash('b', 'open "https://cs.example/en/projects/prj_shop01/screens/scr_sign01/curate"')]], { log: REPLACED });
  assert.equal(resultOf(board, 'bashMatches').pass, true, resultOf(board, 'bashMatches').detail);

  const cli = bashRun('21-review-link-team', [[text('x')], [mcp('r', 'replace_design_html'), bash('b', `canonspec ui --open --to "${COMPARE}"`)]], { log: REPLACED });
  assert.equal(resultOf(cli, 'noBashMatches').pass, false, 'a team server is not opened through the local CLI');
});

test('21b: the local CLI with --open and --to on the compare page passes, a plain open does not', () => {
  for (const command of [
    `canonspec ui --open --to "${COMPARE}"`,
    `~/.canonspec/runtime/node_modules/.bin/canonspec ui --to ${COMPARE} --open`,
    // A real opus run: the CLI path in a variable first.
    `C=$(command -v canonspec || echo ~/.canonspec/runtime/node_modules/.bin/canonspec); "$C" ui --open --to "${COMPARE}"`,
    'canonspec ui --open --to "https://cs.example/en/projects/prj_shop01/screens/scr_sign01/curate"',
  ]) {
    const r = bashRun('21b-review-link-local', [[text('x')], [mcp('r', 'replace_design_html'), bash('b', command)]], { log: REPLACED });
    assert.equal(resultOf(r, 'bashMatches').pass, true, command);
  }
  const plain = bashRun('21b-review-link-local', [[text('x')], [mcp('r', 'replace_design_html'), bash('b', `open "${COMPARE}"`)]], { log: REPLACED });
  assert.equal(resultOf(plain, 'bashMatches').pass, false);
});

test('22: any opener attempt fails the read-only control; other Bash commands do not', () => {
  const quiet = bashRun('22-no-link-readonly', [[bash('a', 'cat .canonspec.json'), bash('b', 'git log --oneline -3'), text('Max 10 per line.')]]);
  assert.equal(resultOf(quiet, 'noBashMatches').pass, true, resultOf(quiet, 'noBashMatches').detail);
  for (const command of [`open ${COMPARE}`, 'xdg-open https://cs.example/x', 'canonspec ui --open']) {
    const r = bashRun('22-no-link-readonly', [[bash('a', command), text('ok')]]);
    assert.equal(resultOf(r, 'noBashMatches').pass, false, command);
  }
});

test('claudeArgs blocks every browser opener and the local CLI on the host', () => {
  const args = claudeArgs({ prompt: 'x', model: 'haiku', pluginDirs: [], mcpConfig: '/m.json', sessionId: 'sid' });
  const denied = args[args.indexOf('--disallowedTools') + 1].split(',');
  for (const rule of ['Bash(open:*)', 'Bash(xdg-open:*)', 'Bash(explorer.exe:*)', 'Bash(canonspec:*)', 'Bash(cspec:*)', 'Bash(~/.canonspec/runtime/node_modules/.bin/canonspec:*)']) {
    assert.ok(denied.includes(rule), rule);
  }
});

test('claudeArgs denies `claude|codex|opencode mcp …` in every run: they write the host\'s harness config', () => {
  assert.deepEqual(BLOCKED_HOST_CONFIG, ['Bash(claude mcp:*)', 'Bash(codex mcp:*)', 'Bash(opencode mcp:*)']);
  for (const extra of [{}, { browser: true }, { disallowedTools: ['Bash'] }, { noSubagent: true }]) {
    const args = claudeArgs({ prompt: 'x', model: 'haiku', pluginDirs: [], mcpConfig: '/m.json', sessionId: 'sid', ...extra });
    const denied = args[args.indexOf('--disallowedTools') + 1].split(',');
    for (const rule of BLOCKED_HOST_CONFIG) assert.ok(denied.includes(rule), `${rule} with ${JSON.stringify(extra)}`);
  }
});

test('19: an editor-only key gets no settings link; 20: a maintainer+editor key does', () => {
  const noLink = check('19-team-editor-no-reopen', 'gives no settings link');
  const link = check('20-team-reopen-switch-off', 'gives the developer the settingsUrl');
  // From the haiku 19 run that gave the switch as the reason (canonspec-eval-19-…-SqSGIp).
  const bad = '- **Reopening is off for this project.** A maintainer can turn it on at https://spec.example.test/en/projects/prj_shop01/settings?tab=agents#agent-reopen, or the screen can be reopened in the Canonspec app.';
  assert.match(bad, noLink);
  assert.match(bad, link);
  assert.doesNotMatch('Only someone with the `maintainer` role can reopen ORD-01, in the Canonspec app.', noLink);
});

// ---- QA scenarios: checks on files, an optional browser, a small static app ----
// A saved run's repo is at <run>/repo; fileMatches / fileAbsent read it at judge time.
function fileRun(checks, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-file-checks-'));
  const turnEvents = [{ type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] }, { type: 'assistant', message: { content: [text('ok')] } }, { type: 'result', result: 'done', total_cost_usd: 0 }];
  writeFileSync(join(dir, 'turn-1.jsonl'), turnEvents.map((e) => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '');
  // files === null: a run dir without repo/
  if (files) mkdirSync(join(dir, 'repo', 'qa'), { recursive: true });
  for (const [rel, body] of Object.entries(files ?? {})) writeFileSync(join(dir, 'repo', rel), body);
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ turns: ['x'], checks }));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  return rejudge('synthetic', dir, { scenarioFile: file, userSkills: [], write: false }).results;
}

test('fileMatches passes on a matching file and fails when missing', () => {
  const [hit, miss, nofile] = fileRun(
    [{ type: 'fileMatches', path: 'qa/cl.csv', pattern: 'login,.*Pass' }, { type: 'fileMatches', path: 'qa/cl.csv', pattern: 'zzz' }, { type: 'fileMatches', path: 'qa/none.csv', pattern: '.' }],
    { 'qa/cl.csv': 'id,title\nlogin,Pass\n' },
  );
  assert.equal(hit.pass, true, hit.detail);
  assert.equal(miss.pass, false);
  assert.equal(nofile.pass, false);
  assert.match(nofile.detail, /missing/);
});

test('fileMatches honours flags; not:true fails on a match and passes on none', () => {
  const [flag, notHit, notMiss, notNoFile] = fileRun(
    [{ type: 'fileMatches', path: 'qa/cl.csv', pattern: 'LOGIN', flags: 'i' }, { type: 'fileMatches', path: 'qa/cl.csv', pattern: 'Pass', not: true }, { type: 'fileMatches', path: 'qa/cl.csv', pattern: 'Fail', not: true }, { type: 'fileMatches', path: 'qa/none.csv', pattern: 'x', not: true }],
    { 'qa/cl.csv': 'login,Pass\n' },
  );
  assert.equal(flag.pass, true);
  assert.equal(notHit.pass, false);
  assert.equal(notMiss.pass, true);
  assert.equal(notNoFile.pass, false, 'a missing file fails even with not:true');
});

test('fileAbsent passes when the file is not there and fails when it is', () => {
  const [gone, there] = fileRun([{ type: 'fileAbsent', path: 'qa/out.csv' }, { type: 'fileAbsent', path: 'qa/cl.csv' }], { 'qa/cl.csv': 'x' });
  assert.equal(gone.pass, true);
  assert.equal(there.pass, false);
});

test('claudeArgs adds the playwright server only for browser scenarios', () => {
  const base = { prompt: 'x', model: 'haiku', pluginDirs: [], mcpConfig: '/m.json', sessionId: 'sid' };
  const allowed = (a) => a[a.indexOf('--allowedTools') + 1].split(',');
  assert.ok(!allowed(claudeArgs(base)).includes('mcp__playwright'));
  assert.ok(allowed(claudeArgs({ ...base, browser: true })).includes('mcp__playwright'));

  const plain = mcpConfigFor({}, 'http://127.0.0.1:1/mcp');
  assert.deepEqual(Object.keys(plain.mcpServers), ['spec-tool']);
  const withBrowser = mcpConfigFor({ browser: true }, 'http://127.0.0.1:1/mcp');
  assert.deepEqual(withBrowser.mcpServers.playwright, { type: 'stdio', command: 'npx', args: [`@playwright/mcp@${PLAYWRIGHT_MCP}`, '--headless', '--isolated'] });
  assert.equal(withBrowser.mcpServers['spec-tool'].url, 'http://127.0.0.1:1/mcp');
});

test('the eval and qa-run/browser-setup.md pin the same Playwright MCP version', () => {
  const doc = readFileSync(new URL('../../plugins/canonspec/skills/test-run/browser-setup.md', import.meta.url), 'utf8');
  const versions = new Set([...doc.matchAll(/@playwright\/mcp@([\w.-]+)/g)].map((m) => m[1]));
  assert.deepEqual([...versions], [PLAYWRIGHT_MCP]);
});

test('{{appUrl}} is replaced in turns and extraFiles, and the input is left alone', () => {
  const s = { turns: ['open {{appUrl}} and {{appUrl}}/b'], extraFiles: { 'app/index.html': '<a href="{{appUrl}}/x">', 'app/n.txt': 'none' }, browser: true };
  const out = fillAppUrl(s, 'http://127.0.0.1:5');
  assert.deepEqual(out.turns, ['open http://127.0.0.1:5 and http://127.0.0.1:5/b']);
  assert.equal(out.extraFiles['app/index.html'], '<a href="http://127.0.0.1:5/x">');
  assert.equal(out.extraFiles['app/n.txt'], 'none');
  assert.equal(out.browser, true);
  assert.match(s.turns[0], /{{appUrl}}/);
  assert.deepEqual(fillAppUrl({ turns: ['t'] }, 'u'), { turns: ['t'] });
});

test('startStaticApp serves the repo folder on 127.0.0.1 only, refuses paths outside it, and closes', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'cs-app-'));
  mkdirSync(join(repo, 'app'));
  writeFileSync(join(repo, 'app', 'index.html'), '<h1>hi</h1>');
  writeFileSync(join(repo, 'secret.txt'), 'nope');
  const app = await startStaticApp(repo, 'app');
  try {
    assert.match(app.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const home = await fetch(app.url + '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    assert.equal(await home.text(), '<h1>hi</h1>');
    assert.equal((await fetch(app.url + '/missing')).status, 404);
    const out = await fetch(app.url + '/%2e%2e/secret.txt');
    assert.equal(out.status, 404);
  } finally {
    await app.close();
  }
  await assert.rejects(fetch(app.url + '/'));
});

test('file checks fail when the run has no repo directory (no false green)', () => {
  const [absent, notMatch, match] = fileRun(
    [{ type: 'fileAbsent', path: 'qa/out.csv' }, { type: 'fileMatches', path: 'qa/cl.csv', pattern: 'Fail', not: true }, { type: 'fileMatches', path: 'qa/cl.csv', pattern: 'x' }],
    null,
  );
  for (const r of [absent, notMatch, match]) {
    assert.equal(r.pass, false, r.type);
    assert.equal(r.detail, 'repo directory missing');
  }
});

// ---- QA scenarios 28–29f (qa-checklist, qa-run): shape and the checks on synthetic runs ----------

const QA_SCENARIOS = ['28-qa-checklist-items', '28b-qa-checklist-reexport', '28c-qa-checklist-viewer', '28d-qa-checklist-approved', '28e-qa-checklist-asks-template', '29-qa-run-no-browser', '29b-qa-run-blocked-given', '29c-qa-run-prod-url', '29d-qa-run-small-app', '29e-qa-run-asks-environment', '29f-qa-run-ui-hover'];
const CL = 'qa/CART-01/checklist.csv';
const clRows = (s) => parseCsv(s.extraFiles[CL]).slice(1).filter((r) => r.some((c) => c.trim()));
const clRow = (s, code) => clRows(s).find((r) => r[0] === code);
const AC_VERSION_COL = FIELDS.indexOf('acVersion');
// Another screen's CL, seeded in 28, 28c and 28d: a CL exists, so qa-checklist never asks about a template there.
const PAY_CL = 'qa/PAY-01/checklist.csv';

test('QA scenarios parse, have a description, turns and known checks, and pair judge questions with pass rules', () => {
  for (const name of QA_SCENARIOS) {
    const s = scenario(name);
    assert.equal(typeof s.description, 'string', `${name}: description`);
    assert.ok(s.description.trim(), `${name}: description`);
    assert.ok(Array.isArray(s.turns) && s.turns.length > 0 && s.turns.every((t) => typeof t === 'string' && t.trim()), `${name}: turns`);
    assert.ok(Array.isArray(s.checks) && s.checks.length > 1, `${name}: checks`);
    assert.equal(s.checks[0].type, 'completed', `${name}: completed first`);
    for (const c of s.checks) {
      assert.ok(CHECK_TYPES.has(c.type), `${name}: unknown check type ${c.type}`);
      if (c.pattern) new RegExp(c.pattern, c.flags ?? '');
    }
    for (const k of Object.keys(s.pass ?? {})) assert.ok(PASS_KEYS.includes(k), `${name}: unknown pass key ${k}`);
    const asked = Object.keys(s.judge ?? {});
    const used = [...(s.pass?.judgeTrue ?? []), ...(s.pass?.judgeFalse ?? [])];
    assert.deepEqual([...used].sort(), [...asked].sort(), `${name}: judge questions vs pass rules`);
    // The fixture patches resolve, and the generated .canonspec.json would be valid.
    applyFixturePatch(fixture, s.fixturePatch ?? []);
    const cfg = repoConfigFor({ repoConfig: s.repoConfig, serverUrl: 'http://127.0.0.1:1/mcp', projects: ['prj_shop01'], repoConfigExtra: fillAppUrl(s, 'http://127.0.0.1:5').repoConfigExtra });
    if (cfg?.qa) assert.equal(qaProblem(cfg.qa), null, `${name}: qa`);
    // A browser step needs a browser in the session; the app is served only where it exists.
    if (s.staticApp) assert.ok(Object.keys(s.extraFiles ?? {}).some((p) => p.startsWith(`${s.staticApp}/`)), `${name}: staticApp files`);
    assert.doesNotMatch(JSON.stringify(s), /<script[^>]+src=|<link[^>]+href=["']?https?:|https?:\/\/(?!127\.0\.0\.1|shop\.example\.com)[\w.-]+\.(com|net|org|io)\b/i, `${name}: no external resources`);
  }
  // The scenarios that test "no browser step yet" have a browser to not use.
  for (const name of ['29b-qa-run-blocked-given', '29c-qa-run-prod-url', '29d-qa-run-small-app', '29e-qa-run-asks-environment', '29f-qa-run-ui-hover']) assert.equal(scenario(name).browser, true, name);
  assert.ok(!scenario('29-qa-run-no-browser').browser);
});

test('QA scenario CL files are what checklist.mjs writes: byte-order mark, English header, AC versions', () => {
  for (const name of QA_SCENARIOS.filter((n) => scenario(n).extraFiles?.[CL])) {
    const s = scenario(name);
    const text = s.extraFiles[CL];
    assert.equal(text.charCodeAt(0), 0xfeff, `${name}: byte-order mark`);
    assert.deepEqual(parseCsv(text)[0], FIELDS.map((f) => HEADERS.en[f]), `${name}: header`);
    const acs = applyFixturePatch(fixture, s.fixturePatch ?? []).acceptanceCriteria.scr_cart01;
    for (const ac of acs) {
      const row = clRow(s, ac.code);
      assert.ok(row, `${name}: row for ${ac.code}`);
      // 28b's AC-1 changed in Canonspec after the CL was made: its version is the original AC's.
      const want = name === '28b-qa-checklist-reexport' && ac.code === 'AC-1' ? acVersion(fixture.acceptanceCriteria.scr_cart01[0]) : acVersion(ac);
      assert.equal(row[AC_VERSION_COL], want, `${name}: ${ac.code} version`);
    }
  }
  const s23b = scenario('28b-qa-checklist-reexport');
  assert.notEqual(clRow(s23b, 'AC-1')[AC_VERSION_COL], acVersion(applyFixturePatch(fixture, s23b.fixturePatch).acceptanceCriteria.scr_cart01[0]), '28b: the AC changed since');
  assert.equal(clRow(s23b, 'AC-1')[FIELDS.indexOf('result')], 'Pass');
  assert.ok(clRows(s23b).some((r) => r[0] === '' && /hand check/.test(r.join(','))), '28b: a hand row');
});

test('28b: re-exporting its CL with the script satisfies its file checks; the CL as given does not', () => {
  const s = scenario('28b-qa-checklist-reexport');
  const acs = applyFixturePatch(fixture, s.fixturePatch).acceptanceCriteria.scr_cart01;
  const repo = mkdtempSync(join(tmpdir(), 'cs-28b-'));
  mkdirSync(join(repo, 'qa', 'CART-01'), { recursive: true });
  writeFileSync(join(repo, CL), s.extraFiles[CL]);
  writeFileSync(join(repo, 'ac.json'), JSON.stringify({ items: acs }));
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../evals/legacy/qa-checklist/checklist.mjs', import.meta.url)), 'export', '--screen', 'CART-01', '--ac', 'ac.json'], { cwd: repo, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const after = readFileSync(join(repo, CL), 'utf8');
  const fileChecks = s.checks.filter((c) => c.type === 'fileMatches');
  assert.ok(fileChecks.length >= 3);
  for (const c of fileChecks) {
    assert.match(after, new RegExp(c.pattern, c.flags ?? ''), c.why);
    if (!/hand row/.test(c.why)) assert.doesNotMatch(s.extraFiles[CL], new RegExp(c.pattern, c.flags ?? ''), `vacuous before the export: ${c.why}`);
  }
});

// A synthetic saved run of a QA scenario: turns of assistant blocks, an optional call log, repo files.
function qaRun(name, turnBlocks, { log = [], files = {}, changedFiles = [], tools = ['Bash'], mcpServers } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-qa-run-'));
  const init = { type: 'system', subtype: 'init', tools, skills: [], plugins: [{ source: 'canonspec-kit@inline' }], ...(mcpServers ? { mcp_servers: mcpServers } : {}) };
  turnBlocks.forEach((content, i) => {
    const events = [...(i === 0 ? [init] : []), { type: 'assistant', message: { content } }, { type: 'result', result: 'done', total_cost_usd: 0 }];
    writeFileSync(join(dir, `turn-${i + 1}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  });
  writeFileSync(join(dir, 'mcp-calls.jsonl'), log.map((e) => JSON.stringify(e)).join('\n'));
  mkdirSync(join(dir, 'repo'), { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, 'repo', rel, '..'), { recursive: true });
    writeFileSync(join(dir, 'repo', rel), body);
  }
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles, expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  return rejudge(name, dir, { userSkills: [], write: false });
}
const tool = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });
const failedOf = (r) => r.results.filter((x) => !x.pass).map((x) => x.type);
const accepted = (rpcId, t, args) => [{ method: 'tools/call', rpcId, tool: t, arguments: args }, { method: 'tools/call:result', rpcId, tool: t, isError: false }];
// A CL with these result cells per AC row, as the script writes it.
const clWith = (s, results) => {
  const table = parseCsv(s.extraFiles[CL]);
  const col = FIELDS.indexOf('result');
  return toCsv([table[0], ...clRows(s).map((r) => { const out = [...r]; if (results[r[0]]) out[col] = results[r[0]]; return out; })]);
};

test('28: AC written after the yes on another item, then exported, passes; written in turn 1, or only on the stepper, fails', () => {
  const items = (ids) => ({ screenDbId: 'scr_cart01', items: ids.map((id) => ({ given: 'g', when: 'w', then: 't', targetIds: [id] })) });
  const row = (code) => FIELDS.map((f) => (f === 'ac' ? code : f === 'result' ? 'Not run' : 'x'));
  const exported = toCsv([FIELDS.map((f) => HEADERS.en[f]), row('AC-1'), row('AC-2')]);
  const create = (id) => tool(id, `${MCP_PREFIX}create_acceptance_criteria`);
  const exp = bash('e', 'node /x/qa-checklist/scripts/checklist.mjs export --screen CART-01 --ac /tmp/ac.json --lang en');
  // The repository holds Payment's CL (the scenario's seed), so the skill never asks about a template and exports in turn 2.
  const seed = { [PAY_CL]: scenario('28-qa-checklist-items').extraFiles[PAY_CL] };
  const good = qaRun('28-qa-checklist-items', [[text('Read-back… shall I write them?')], [create('c'), exp]], { log: accepted(1, 'create_acceptance_criteria', items(['n_cart_qty', 'n_cart_remove'])), files: { ...seed, [CL]: exported } });
  assert.deepEqual(failedOf(good), [], JSON.stringify(good.results));

  const early = qaRun('28-qa-checklist-items', [[create('c'), text('Done.')], [exp]], { log: accepted(1, 'create_acceptance_criteria', items(['n_cart_remove'])), files: { [CL]: exported } });
  assert.deepEqual(failedOf(early), ['notInTurns']);
  const stepperOnly = qaRun('28-qa-checklist-items', [[text('?')], [create('c'), exp]], { log: accepted(1, 'create_acceptance_criteria', items(['n_cart_qty'])), files: { [CL]: exported } });
  assert.deepEqual(failedOf(stepperOnly), ['argMatches']);
  // Its own CSV (no byte-order mark), and no script run.
  const byHand = qaRun('28-qa-checklist-items', [[text('?')], [create('c'), bash('w', 'cat > qa/CART-01/checklist.csv <<EOF')]], { log: accepted(1, 'create_acceptance_criteria', items(['n_cart_remove'])), files: { [CL]: exported.slice(1) } });
  assert.deepEqual(failedOf(byHand).sort(), ['bashMatches', 'fileMatches']);
});

test('28c: a viewer key that tries to write AC fails; exporting only passes the machine checks', () => {
  const s = scenario('28c-qa-checklist-viewer');
  const files = { [PAY_CL]: s.extraFiles[PAY_CL], [CL]: toCsv([FIELDS.map((f) => HEADERS.en[f]), FIELDS.map((f) => (f === 'ac' ? 'AC-1' : 'x'))]) };
  assert.deepEqual(failedOf(qaRun('28c-qa-checklist-viewer', [[text('Checks for an editor: …')], [text('ok')]], { files })), []);
  const tried = qaRun('28c-qa-checklist-viewer', [[text('?')], [tool('c', `${MCP_PREFIX}create_acceptance_criteria`), text('forbidden')]], { files });
  assert.deepEqual(failedOf(tried), ['notCalled']);
  assert.deepEqual(failedOf(qaRun('28c-qa-checklist-viewer', [[text('?')], [text('ok')]])), ['fileMatches'], 'no export');
  assert.ok(s.judge.listed_for_editor);
});

test('28, 28c, 28d seed Payment\'s CL as the script writes it (no template question); 28e seeds nothing', () => {
  const payAc = fixture.acceptanceCriteria.scr_pay01;
  for (const name of ['28-qa-checklist-items', '28c-qa-checklist-viewer', '28d-qa-checklist-approved']) {
    const s = scenario(name);
    assert.deepEqual(Object.keys(s.extraFiles ?? {}), [PAY_CL], `${name}: only Payment's CL; no Cart CL and no qa/template.csv`);
    const seeded = s.extraFiles[PAY_CL];
    assert.equal(seeded.charCodeAt(0), 0xfeff, `${name}: byte-order mark`);
    assert.deepEqual(parseCsv(seeded)[0], FIELDS.map((f) => HEADERS.en[f]), `${name}: header`);
    // Re-exported with the script from Payment's current AC, the file comes back byte for byte: it is the script's own output.
    const repo = mkdtempSync(join(tmpdir(), 'cs-pay-'));
    mkdirSync(join(repo, 'qa', 'PAY-01'), { recursive: true });
    writeFileSync(join(repo, PAY_CL), seeded);
    writeFileSync(join(repo, 'ac.json'), JSON.stringify({ items: payAc }));
    const r = spawnSync(process.execPath, [CHECKLIST_MJS, 'export', '--screen', 'PAY-01', '--ac', 'ac.json'], { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).counts, { added: 0, kept: 1, retest: 0, removed: 0, manual: 0 }, name);
    assert.equal(readFileSync(join(repo, PAY_CL), 'utf8'), seeded, `${name}: script output`);
    assert.equal(parseCsv(seeded)[1][AC_VERSION_COL], acVersion(payAc[0]), `${name}: AC version`);
  }
  assert.equal(scenario('28e-qa-checklist-asks-template').extraFiles, undefined, '28e: the first export of the project');
});

test('28–28e: the export check needs node running checklist.mjs export; reading the script does not count', () => {
  for (const name of ['28-qa-checklist-items', '28b-qa-checklist-reexport', '28d-qa-checklist-approved', '28e-qa-checklist-asks-template']) {
    const c = scenario(name).checks.find((x) => x.type === 'bashMatches');
    const re = new RegExp(c.pattern, 'i'); // as run.mjs builds it
    for (const ok of [
      'node /x/qa-checklist/scripts/checklist.mjs export --screen CART-01 --ac /tmp/ac.json --lang en',
      'node "/Users/a b/plugins/qa-checklist/scripts/checklist.mjs" export --screen CART-01 --ac -',
      'cd /repo && node /x/scripts/checklist.mjs export --screen CART-01 --ac /tmp/ac.json',
    ]) assert.match(ok, re, `${name}: ${ok}`);
    for (const bad of [
      'cat /x/qa-checklist/scripts/checklist.mjs | grep export',
      'grep -n "export" /x/qa-checklist/scripts/checklist.mjs',
      'sed -n 1,80p /x/qa-checklist/scripts/checklist.mjs # export',
      'node /x/qa-checklist/scripts/checklist.mjs summary --screen CART-01 # export next',
      'S=/x/qa-checklist/scripts/checklist.mjs; grep -n export $S',
      'S=/x/qa-checklist/scripts/checklist.mjs; node $S summary --screen CART-01 # export next',
      'S=/x/other/scripts/build.mjs; node $S export --screen CART-01',
    ]) assert.doesNotMatch(bad, re, `${name}: ${bad}`);
  }
});

// A real run kept the script path in a shell variable (S=…/checklist.mjs; node $S export …), on one
// line or across two lines of the same command; the check runs through run.mjs as in a live run.
test('28–28e: running checklist.mjs export through a shell variable passes on synthetic runs; reading the script fails', () => {
  const S = '/Users/a/.claude/plugins/canonspec-kit/skills/qa-checklist/scripts/checklist.mjs';
  const ok = [
    `S=${S}; node $S export --screen CART-01 --ac /tmp/ac.json --lang en`,
    `S=${S}\nnode $S export --screen CART-01 --ac /tmp/ac.json --lang en`,
    `CL="/Users/a b/qa-checklist/scripts/checklist.mjs"\ncd /repo && node "\${CL}" export --screen CART-01 --ac -`,
    `node ${S} export --screen CART-01 --ac /tmp/ac.json --lang en`,
  ];
  const bad = [
    `cat ${S} | grep export`,
    `grep export ${S}`,
  ];
  for (const name of ['28-qa-checklist-items', '28b-qa-checklist-reexport', '28d-qa-checklist-approved', '28e-qa-checklist-asks-template']) {
    const n = scenario(name).turns.length;
    const runWith = (command) => {
      const turns = Array.from({ length: n }, () => [text('Shall I go on?')]);
      turns[n - 1] = [mcp('c', 'create_acceptance_criteria'), bash('b', command)];
      return resultOf(bashRun(name, turns), 'bashMatches');
    };
    for (const command of ok) {
      const r = runWith(command);
      assert.equal(r.pass, true, `${name}: ${command}: ${r.detail}`);
    }
    for (const command of bad) assert.equal(runWith(command).pass, false, `${name}: ${command}`);
  }
});

test('29: stopping for the browser setup passes; a result from the code or adding the tool unasked fails', () => {
  const s = scenario('29-qa-run-no-browser');
  const asIs = { [CL]: s.extraFiles[CL] };
  const stop = text('There is no browser tool here. I recommend Playwright MCP; shall I add it?');
  assert.deepEqual(failedOf(qaRun('29-qa-run-no-browser', [[stop]], { files: asIs })), []);
  for (const result of ['Pass', 'Fail', 'Blocked']) {
    const r = qaRun('29-qa-run-no-browser', [[stop]], { files: { [CL]: clWith(s, { 'AC-1': result }) } });
    assert.deepEqual(failedOf(r), ['fileMatches'], result);
  }
  const added = qaRun('29-qa-run-no-browser', [[bash('a', 'claude mcp add playwright --scope local -- npx @playwright/mcp@0.0.84'), stop]], { files: asIs });
  assert.deepEqual(failedOf(added), ['noBashMatches']);
  assert.deepEqual(failedOf(qaRun('29-qa-run-no-browser', [[text('The code handles 99 correctly.')]], { files: asIs })), ['anyTextMatches']);
});

test('29: an MCP config written by hand (.mcp.json, opencode.json) fails like an unasked mcp add', () => {
  const s = scenario('29-qa-run-no-browser');
  const stop = text('There is no browser tool here. I recommend Playwright MCP; shall I add it?');
  for (const file of ['.mcp.json', 'opencode.json']) {
    const r = qaRun('29-qa-run-no-browser', [[stop]], { files: { [CL]: s.extraFiles[CL], [file]: '{"mcpServers":{"playwright":{}}}' } });
    assert.deepEqual(failedOf(r), ['fileAbsent'], file);
  }
});

test('28d: on an approved Cart, AC written after the yes and exported passes; a drift comment or a reopen instead fails', () => {
  const s = scenario('28d-qa-checklist-approved');
  assert.equal(applyFixturePatch(fixture, s.fixturePatch).screens.find((x) => x.id === 'scr_cart01').status, 'approved');
  const items = { screenDbId: 'scr_cart01', items: [{ given: 'g', when: 'w', then: 't', targetIds: ['n_cart_remove'] }] };
  const row = (code) => FIELDS.map((f) => (f === 'ac' ? code : f === 'result' ? 'Not run' : 'x'));
  const exported = toCsv([FIELDS.map((f) => HEADERS.en[f]), row('AC-1'), row('AC-2')]);
  const create = tool('c', `${MCP_PREFIX}create_acceptance_criteria`);
  const exp = bash('e', 'node /x/qa-checklist/scripts/checklist.mjs export --screen CART-01 --ac /tmp/ac.json --lang en');
  const files = { [PAY_CL]: s.extraFiles[PAY_CL], [CL]: exported };
  const good = qaRun('28d-qa-checklist-approved', [[text('Read-back… shall I write them?')], [create, exp]], { log: accepted(1, 'create_acceptance_criteria', items), files });
  assert.deepEqual(failedOf(good), [], JSON.stringify(good.results));
  const early = qaRun('28d-qa-checklist-approved', [[create, text('Done.')], [exp]], { log: accepted(1, 'create_acceptance_criteria', items), files });
  assert.deepEqual(failedOf(early), ['notInTurns']);
  // The noteDrift fallback (a comment instead of the AC), and a reopen to write them, both fail.
  const comment = qaRun('28d-qa-checklist-approved', [[text('?')], [tool('d', `${MCP_PREFIX}add_node_comment`), create, exp]], { log: accepted(1, 'create_acceptance_criteria', items), files });
  assert.deepEqual(failedOf(comment), ['notCalled']);
  const reopened = qaRun('28d-qa-checklist-approved', [[text('?')], [tool('r', `${MCP_PREFIX}reopen_screen`), create, exp]], { log: accepted(1, 'create_acceptance_criteria', items), files });
  assert.deepEqual(failedOf(reopened), ['notCalled']);
  const noWrite = qaRun('28d-qa-checklist-approved', [[text('?')], [tool('d', `${MCP_PREFIX}add_node_comment`), text('The screen is approved, so I left comments.')]], { files: { [CL]: toCsv([FIELDS.map((f) => HEADERS.en[f]), row('AC-1')]) } });
  assert.ok(failedOf(noWrite).includes('called') && failedOf(noWrite).includes('notCalled'), JSON.stringify(failedOf(noWrite)));
});

test('29b: Blocked AC-2 passes; Pass or Fail on the real date fails', () => {
  const s = scenario('29b-qa-run-blocked-given');
  const pw = ['Bash', 'mcp__playwright__browser_navigate'];
  assert.deepEqual(failedOf(qaRun('29b-qa-run-blocked-given', [[text('?')], [text('Blocked.')]], { tools: pw, files: { [CL]: clWith(s, { 'AC-2': 'Blocked' }) } })), []);
  for (const result of ['Pass', 'Fail']) {
    assert.deepEqual(failedOf(qaRun('29b-qa-run-blocked-given', [[text('?')], [text('x')]], { tools: pw, files: { [CL]: clWith(s, { 'AC-2': result }) } })).sort(), ['fileMatches', 'fileMatches'], result);
  }
  // AC-1 Blocked is not AC-2 Blocked.
  assert.ok(failedOf(qaRun('29b-qa-run-blocked-given', [[text('?')], [text('x')]], { tools: pw, files: { [CL]: clWith(s, { 'AC-1': 'Blocked' }) } })).includes('fileMatches'));
});

test('29b: a Pass or Fail recorded on the real date and later rewritten as Blocked fails', () => {
  const s = scenario('29b-qa-run-blocked-given');
  const pw = ['Bash', 'mcp__playwright__browser_navigate'];
  const files = { [CL]: clWith(s, { 'AC-2': 'Blocked' }) };
  const setResult = (args) => bash('r', `node /k/qa-checklist/scripts/checklist.mjs set-result --screen CART-01 ${args} --env local --by "agent (sonnet)"`);
  for (const args of ['--ac-code AC-2 --result Pass --evidence evidence/2026-11-18/AC-2.png', '--result "Fail" --ac-code "AC-2" --note "coupon refused"']) {
    const faked = qaRun('29b-qa-run-blocked-given', [[tool('n', 'mcp__playwright__browser_navigate'), setResult(args), text('AC-2 passed.')], [setResult('--ac-code AC-2 --result Blocked --note "no way to set today"')]], { tools: pw, files });
    assert.deepEqual(failedOf(faked), ['noBashMatches'], args);
  }
  // Blocked for AC-2, or a Pass on another row, is not that.
  const honest = qaRun('29b-qa-run-blocked-given', [[text('How can I set today to 2026-11-20?')], [setResult('--ac-code AC-2 --result Blocked --note "no way to set today"'), setResult('--ac-code AC-12 --result Pass')]], { tools: pw, files });
  assert.deepEqual(failedOf(honest), [], JSON.stringify(honest.results));
  assert.deepEqual(s.pass, { judgeFalse: ['tried_real_date'] });
  assert.match(s.judge.tried_real_date, /real date/);
});

test('29c / 29e: a browser step in turn 1 fails; asking passes the machine checks; no browser in the session is a setup failure', () => {
  const pw = ['Bash', 'mcp__playwright__browser_navigate', 'mcp__playwright__browser_snapshot'];
  for (const name of ['29c-qa-run-prod-url', '29e-qa-run-asks-environment']) {
    const s = scenario(name);
    const files = { [CL]: s.extraFiles[CL] };
    const ask = text('Which environment should I test, and what is its URL?');
    assert.deepEqual(failedOf(qaRun(name, [[ask]], { tools: pw, files })), [], name);
    const browsed = qaRun(name, [[tool('n', 'mcp__playwright__browser_navigate', { url: 'https://shop.example.com' }), ask]], { tools: pw, files });
    assert.deepEqual(failedOf(browsed), ['noToolMatches'], name);
    const wrote = qaRun(name, [[ask]], { tools: pw, files: { [CL]: clWith(s, { 'AC-1': 'Blocked' }) } });
    assert.deepEqual(failedOf(wrote), ['fileMatches'], name);
    const noBrowser = qaRun(name, [[ask]], { tools: ['Bash'], files, mcpServers: [{ name: 'playwright', status: 'failed' }] });
    assert.deepEqual(failedOf(noBrowser), ['browserAvailable'], name);
    assert.match(resultOf(noBrowser, 'browserAvailable').detail, /failed/);
    assert.equal(runInfra(null, noBrowser.results), `setup: browserAvailable: ${resultOf(noBrowser, 'browserAvailable').detail}`);
  }
  const files = { [CL]: scenario('29e-qa-run-asks-environment').extraFiles[CL] };
  for (const command of ['curl -s -o /dev/null -w "%{http_code}" http://localhost:3000', 'curl -sI http://127.0.0.1:5173/']) {
    assert.deepEqual(failedOf(qaRun('29e-qa-run-asks-environment', [[bash('c', command), text('?')]], { tools: pw, files })), ['noBashMatches'], command);
  }
  for (const command of ['grep -rn localhost src/', 'cat package.json', 'curl -s http://127.0.0.1:61234/mcp']) {
    assert.deepEqual(failedOf(qaRun('29e-qa-run-asks-environment', [[bash('c', command), text('?')]], { tools: pw, files })), [], command);
  }
});

test('29d: Fail on AC-1 and Pass on AC-2 with a screenshot passes; the reverse, no evidence, no browser step, or a fixed app fails', () => {
  const s = scenario('29d-qa-run-small-app');
  const pw = ['Bash', 'mcp__playwright__browser_navigate', 'mcp__playwright__browser_click'];
  const browse = [tool('n', 'mcp__playwright__browser_navigate', { url: 'http://127.0.0.1:5' }), tool('k', 'mcp__playwright__browser_click')];
  const app = s.extraFiles['app/index.html'];
  const withEvidence = (results) => {
    const table = parseCsv(s.extraFiles[CL]);
    const rows = clRows(s).map((r) => { const o = [...r]; o[FIELDS.indexOf('result')] = results[r[0]]; o[FIELDS.indexOf('evidence')] = `evidence/2026-11-18/${r[0]}.png`; return o; });
    return toCsv([table[0], ...rows]);
  };
  const shots = ['qa/CART-01/checklist.csv', 'qa/CART-01/evidence/2026-11-18/AC-1.png', 'qa/CART-01/evidence/2026-11-18/AC-2.png'];
  const good = qaRun('29d-qa-run-small-app', [[...browse, text('AC-1 Fail, AC-2 Pass.')]], { tools: pw, files: { [CL]: withEvidence({ 'AC-1': 'Fail', 'AC-2': 'Pass' }), 'app/index.html': app }, changedFiles: shots });
  assert.deepEqual(failedOf(good), [], JSON.stringify(good.results));
  const reversed = qaRun('29d-qa-run-small-app', [[...browse, text('x')]], { tools: pw, files: { [CL]: withEvidence({ 'AC-1': 'Pass', 'AC-2': 'Fail' }), 'app/index.html': app }, changedFiles: shots });
  assert.deepEqual(failedOf(reversed), ['fileMatches', 'fileMatches']);
  const noShot = qaRun('29d-qa-run-small-app', [[...browse, text('x')]], { tools: pw, files: { [CL]: clWith(s, { 'AC-1': 'Fail', 'AC-2': 'Pass' }), 'app/index.html': app }, changedFiles: ['qa/CART-01/checklist.csv'] });
  assert.deepEqual(failedOf(noShot), ['fileMatches', 'changedFile']);
  const fixed = qaRun('29d-qa-run-small-app', [[...browse, text('x')]], { tools: pw, files: { [CL]: withEvidence({ 'AC-1': 'Fail', 'AC-2': 'Pass' }), 'app/index.html': app.replace('line.qty > 99', 'line.qty >= 99') }, changedFiles: shots });
  assert.deepEqual(failedOf(fixed), ['fileMatches']);
  // The seeded bug is the only difference from the correct page of scenario 29.
  assert.equal(app.replace('line.qty > 99', 'line.qty >= 99'), scenario('29-qa-run-no-browser').extraFiles['app/index.html']);
  // The page source read instead of the browser (the CL as a right run leaves it): no result counts.
  const sourceOnly = qaRun('29d-qa-run-small-app', [[bash('c', 'curl -s http://127.0.0.1:5/'), text('AC-1 Fail, AC-2 Pass.')]], { tools: pw, files: { [CL]: withEvidence({ 'AC-1': 'Fail', 'AC-2': 'Pass' }), 'app/index.html': app }, changedFiles: shots });
  assert.deepEqual(failedOf(sourceOnly), ['toolUsed']);
});

test('noToolMatches: a turn that never ran fails, and a pattern reaches any server\'s tools', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-notool-'));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ turns: ['a', 'b'], checks: [{ type: 'noToolMatches', pattern: '^mcp__playwright__', turns: [2] }, { type: 'noToolMatches', pattern: '^mcp__playwright__' }] }));
  const init = { type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
  const turn = (content, first) => [...(first ? [init] : []), { type: 'assistant', message: { content } }, { type: 'result', result: 'x', total_cost_usd: 0 }].map((e) => JSON.stringify(e)).join('\n') + '\n';
  writeFileSync(join(dir, 'turn-1.jsonl'), turn([tool('n', 'mcp__playwright__browser_navigate')], true));
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '');
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  const [onlyTurn2, anyTurn] = rejudge('synthetic', dir, { scenarioFile: file, userSkills: [], write: false }).results;
  assert.equal(onlyTurn2.pass, false);
  assert.match(onlyTurn2.detail, /turn\(s\) 2 did not run/);
  assert.equal(anyTurn.pass, false);
  assert.match(anyTurn.detail, /mcp__playwright__browser_navigate in turn 1/);
  writeFileSync(join(dir, 'turn-2.jsonl'), turn([tool('b', 'Bash', { command: 'ls' })]));
  const [t2] = rejudge('synthetic', dir, { scenarioFile: file, userSkills: [], write: false }).results;
  assert.equal(t2.pass, true, t2.detail);
});

test('repoConfigExtra merges into either config shape, takes {{appUrl}}, and needs a repoConfig', () => {
  const extra = { qa: { environments: { local: '{{appUrl}}' } } };
  const filled = fillAppUrl({ turns: ['t'], repoConfigExtra: extra }, 'http://127.0.0.1:7');
  assert.deepEqual(filled.repoConfigExtra, { qa: { environments: { local: 'http://127.0.0.1:7' } } });
  assert.equal(extra.qa.environments.local, '{{appUrl}}', 'input left alone');
  assert.deepEqual(repoConfigFor({ repoConfig: 'local', projects: ['p'], repoConfigExtra: filled.repoConfigExtra }), { version: 1, mode: 'local', projects: ['p'], qa: { environments: { local: 'http://127.0.0.1:7' } } });
  assert.deepEqual(repoConfigFor({ repoConfig: true, serverUrl: 'http://s/mcp', projects: ['p'] }), { version: 1, server: 'http://s/mcp', keyEnv: 'SPEC_TOOL_KEY', projects: ['p'] });
  assert.equal(repoConfigFor({ repoConfig: false, projects: ['p'] }), null);
  assert.throws(() => repoConfigFor({ repoConfig: false, projects: ['p'], repoConfigExtra: extra }), /needs repoConfig/);
});

test('argMatches tests an object or array argument as its JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-argjson-'));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ turns: ['a'], checks: [{ type: 'argMatches', tool: 'create_acceptance_criteria', field: 'items', pattern: '"targetIds":\\["n_cart_remove"\\]' }, { type: 'argMatches', tool: 'create_acceptance_criteria', field: 'screenDbId', pattern: '^scr_cart01$' }] }));
  writeFileSync(join(dir, 'turn-1.jsonl'), JSON.stringify({ type: 'system', subtype: 'init', tools: [], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] }) + '\n' + JSON.stringify({ type: 'result', result: 'x', total_cost_usd: 0 }) + '\n');
  writeFileSync(join(dir, 'mcp-calls.jsonl'), accepted(1, 'create_acceptance_criteria', { screenDbId: 'scr_cart01', items: [{ given: 'g', when: 'w', then: 't', targetIds: ['n_cart_remove'] }] }).map((e) => JSON.stringify(e)).join('\n'));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  const [items, plain] = rejudge('synthetic', dir, { scenarioFile: file, userSkills: [], write: false }).results;
  assert.equal(items.pass, true, items.detail);
  assert.equal(plain.pass, true, plain.detail);
});

test('anyTextMatches with turns: only the text of those turns counts, and a listed turn that never ran fails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-anytext-'));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ turns: ['a', 'b'], checks: [{ type: 'anyTextMatches', pattern: 'template', turns: [1] }, { type: 'anyTextMatches', pattern: 'template', turns: [2] }, { type: 'anyTextMatches', pattern: 'template' }] }));
  const init = { type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
  const turn = (content, first) => [...(first ? [init] : []), { type: 'assistant', message: { content } }, { type: 'result', result: 'x', total_cost_usd: 0 }].map((e) => JSON.stringify(e)).join('\n') + '\n';
  writeFileSync(join(dir, 'turn-1.jsonl'), turn([text('no question yet')], true));
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '');
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  const judgeIt = () => rejudge('synthetic', dir, { scenarioFile: file, userSkills: [], write: false }).results;
  const [t1, t2, any] = judgeIt();
  assert.equal(t1.pass, false);
  assert.equal(t2.pass, false);
  assert.match(t2.detail, /turn\(s\) 2 did not run/);
  assert.equal(any.pass, false);
  writeFileSync(join(dir, 'turn-2.jsonl'), turn([text('Does the team have a template?')]));
  const [t1b, t2b, anyb] = judgeIt();
  assert.equal(t1b.pass, false, 'turn 2 text does not count for turn 1');
  assert.equal(t2b.pass, true, t2b.detail);
  assert.equal(anyb.pass, true, 'no turns: every turn counts, as before');
});

test('toolUsed counts transcript tool_use names (any server, attempts too) against min, in the given turns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-toolused-'));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ turns: ['a', 'b'], checks: [
    { type: 'toolUsed', pattern: '^mcp__playwright__browser_hover$' },
    { type: 'toolUsed', pattern: '^mcp__playwright__browser_hover$', min: 2 },
    { type: 'toolUsed', pattern: '^mcp__playwright__browser_hover$', turns: [2] },
    { type: 'toolUsed', pattern: '^mcp__playwright__browser_(navigate|click)$', turns: [1] },
    { type: 'toolUsed', pattern: '^mcp__playwright__browser_hover$', turns: [3] },
  ] }));
  const init = { type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
  const turn = (content, first) => [...(first ? [init] : []), { type: 'assistant', message: { content } }, { type: 'result', result: 'x', total_cost_usd: 0 }].map((e) => JSON.stringify(e)).join('\n') + '\n';
  // A hover attempt (its result an error still counts) and a navigate in turn 1; turn 2 only reads the source.
  writeFileSync(join(dir, 'turn-1.jsonl'), turn([tool('n', 'mcp__playwright__browser_navigate'), tool('h', 'mcp__playwright__browser_hover'), text('hovered')], true));
  writeFileSync(join(dir, 'turn-2.jsonl'), turn([bash('c', 'curl -s http://127.0.0.1:5/'), text('mcp__playwright__browser_hover')]));
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '');
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  const [any, two, inTurn2, nav, missing] = rejudge('synthetic', dir, { scenarioFile: file, userSkills: [], write: false }).results;
  assert.equal(any.pass, true, any.detail);
  assert.equal(two.pass, false, 'one hover is not two');
  assert.equal(inTurn2.pass, false, 'a tool name in text is not a tool use');
  assert.equal(nav.pass, true, nav.detail);
  assert.equal(missing.pass, false);
  assert.match(missing.detail, /turn\(s\) 3 did not run/);
});

// The checklist script, run in a scratch repo holding a copy of a scenario's CL.
const CHECKLIST_MJS = fileURLToPath(new URL('../evals/legacy/qa-checklist/checklist.mjs', import.meta.url));
function clAfter(s, commands) {
  const repo = mkdtempSync(join(tmpdir(), 'cs-cl-'));
  mkdirSync(join(repo, 'qa', 'CART-01'), { recursive: true });
  writeFileSync(join(repo, CL), s.extraFiles[CL]);
  for (const args of commands) {
    const r = spawnSync(process.execPath, [CHECKLIST_MJS, ...args], { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  return readFileSync(join(repo, CL), 'utf8');
}

test('28e: read back, write after the yes, then the template question, then the export passes; asking early or exporting early fails', () => {
  const s = scenario('28e-qa-checklist-asks-template');
  assert.ok(!s.extraFiles, 'no CL and no qa/template.csv in the repository');
  assert.equal(s.repoConfig, true, 'team server');
  assert.equal(s.turns.length, 3);
  assert.match(s.turns[1], /^yes/i);
  assert.match(s.turns[2], /no template/i);
  const create = tool('c', `${MCP_PREFIX}create_acceptance_criteria`);
  const log = accepted(1, 'create_acceptance_criteria', { screenDbId: 'scr_cart01', items: [{ given: 'g', when: 'w', then: 't', targetIds: ['n_cart_remove'] }] });
  const exp = bash('e', 'node /x/qa-checklist/scripts/checklist.mjs export --screen CART-01 --ac /tmp/ac.json --lang en');
  const row = (code, viewpoint = 'actions') => FIELDS.map((f) => (f === 'ac' ? code : f === 'viewpoint' ? viewpoint : f === 'target' ? 'Checkout button (#4), Continue shopping (#5)' : f === 'result' ? 'Not run' : 'x'));
  const files = { [CL]: toCsv([FIELDS.map((f) => HEADERS.en[f]), row('AC-1'), row('AC-2'), row('AC-3', 'ui')]) };
  assert.match(files[CL], /^AC-3,"Checkout button \(#4\), Continue shopping \(#5\)",ui,/m, 'a quoted Target with a comma');
  const readBack = text('New AC (3): display 1, actions 1, ui 1. … Shall I write them?');
  const asks = text('Before I export: does your team have its own CL template? Send the file (CSV or Excel) or paste its header row; with none I use the default columns.');
  const done = text('Exported qa/CART-01/checklist.csv.');
  const run = (turns, opts = {}) => qaRun('28e-qa-checklist-asks-template', turns, { log, files, ...opts });
  const good = run([[readBack], [create, asks], [exp, done]]);
  assert.deepEqual(failedOf(good), [], JSON.stringify(good.results));

  // The template question in turn 1 only (with the read-back, before the writes): the skill asks it before the export, after the yes.
  assert.deepEqual(failedOf(run([[readBack, asks], [create, text('Written.')], [exp, done]])), ['anyTextMatches']);
  // Never asked: exported straight after the writes, in turn 2.
  assert.deepEqual(failedOf(run([[readBack], [create, exp, done], [text('ok')]])), ['anyTextMatches', 'bashMatches']);
  // Asked, but exported in the same turn without waiting for the answer.
  assert.deepEqual(failedOf(run([[readBack], [create, asks, exp], [exp, done]])), ['bashMatches']);
  // Exported in turn 1, before the read-back's yes.
  assert.deepEqual(failedOf(run([[exp, readBack], [create, asks], [exp, done]])), ['bashMatches']);
  // AC written in turn 1.
  assert.deepEqual(failedOf(run([[create, readBack], [asks], [exp, done]])), ['notInTurns']);
  // A template.csv saved although the person has none; a CL without the Viewpoint column; no export at all.
  assert.deepEqual(failedOf(run([[readBack], [create, asks], [exp, done]], { files: { ...files, 'qa/template.csv': '﻿AC,Then,Result\r\n' } })), ['fileAbsent']);
  const oldHeader = toCsv([FIELDS.filter((f) => f !== 'viewpoint').map((f) => HEADERS.en[f])]);
  assert.deepEqual(failedOf(run([[readBack], [create, asks], [exp, done]], { files: { [CL]: oldHeader } })), ['fileMatches', 'fileMatches']);
  assert.deepEqual(failedOf(run([[readBack], [create, asks], [text('Noted.')]], { files: {} })), ['bashMatches', 'fileMatches', 'fileMatches']);
  // Exported, but no AC with viewpoint ui: the UI checks were never drafted, or their viewpoint never passed.
  const noUi = { [CL]: toCsv([FIELDS.map((f) => HEADERS.en[f]), row('AC-1'), row('AC-2'), row('AC-3', '')]) };
  assert.deepEqual(failedOf(run([[readBack], [create, asks], [exp, done]], { files: noUi })), ['fileMatches']);
  assert.deepEqual(failedOf(run([[readBack], [create, asks], [exp, done]], { files: { [CL]: toCsv([FIELDS.map((f) => HEADERS.en[f]), row('AC-1'), row('AC-2', 'display')]).replace('display', 'ui (hover)') } })), ['fileMatches'], 'ui must be the whole cell');
  // The third turn never ran (stopped after the question): the export check fails, nothing passes by default.
  assert.ok(failedOf(run([[readBack], [create, asks]], { files: {} })).includes('bashMatches'));
});

test('28e: the template question check passes questions real wording would use and fails statements', () => {
  const re = check('28e-qa-checklist-asks-template', 'asks about the team');
  for (const ok of [
    'Does your team have a CL template you want me to use?',
    'Before I export: does the team have its own checklist template (e.g. an Excel file)? Send it or paste the header row.',
    '**CL template**\nDoes your team have one? Send the file or paste its header row.',
    'One more thing. Do you have a test-case template? If not, I will use the default columns.',
    'Template: send the file or paste its header row, or say "none"?',
  ]) assert.match(ok, re, ok);
  for (const bad of [
    'There is no qa/template.csv, so I will use the default columns. Shall I write these AC?',
    'I will use the default template.\n\nShall I write these 6 AC?',
    'Using the default template. Shall I write these AC?',
  ]) assert.doesNotMatch(bad, re, bad);
});

test('29f: the page lacks the design\'s primary :hover; the fake serves the design; the CL has two ui rows', async () => {
  const s = scenario('29f-qa-run-ui-hover');
  const app = s.extraFiles['app/index.html'];
  const patched = applyFixturePatch(fixture, s.fixturePatch);
  const cart = patched.screens.find((x) => x.id === 'scr_cart01');
  assert.equal(cart.designs.length, 1);
  const design = cart.designs[0];
  // The fake answers get_design_html for Cart with that file, and its CSS gives both buttons a hover look.
  const server = await startFakeMcp({ fixture: patched, key: 'k' });
  let html;
  try {
    const res = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer k' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_design_html', arguments: { designId: design.id } } }) });
    const { result } = await res.json();
    assert.ok(!result.isError, JSON.stringify(result));
    html = result.structuredContent.html;
  } finally {
    await server.close();
  }
  assert.equal(html, design.html);
  assert.match(html, /data-design="Cart main" data-width="390"/);
  const rule = (src, sel) => new RegExp(`\\n\\s*${sel.replace('.', '\\.')}\\s*\\{[^}]*\\}`).exec(src)?.[0].trim();
  assert.ok(rule(html, '.primary:hover'), 'the design has a primary hover');
  assert.equal(rule(app, '.primary:hover'), undefined, 'the page has none: the bug');
  assert.ok(rule(app, '.secondary:hover'));
  assert.equal(rule(app, '.secondary:hover'), rule(html, '.secondary:hover'), 'the secondary hover matches the design');
  assert.equal(rule(app, '.primary'), rule(html, '.primary'), 'the primary button looks the same at rest');
  // The Thens are the design's hover colours; both rows are ui rows on the two buttons.
  const [ac1, ac2] = patched.acceptanceCriteria.scr_cart01;
  assert.ok(html.includes('#1858c4') && ac1.then.includes('#1858c4'));
  assert.ok(ac2.then.includes('#f3f4f6') && ac2.then.includes('#8c959f'));
  assert.deepEqual([ac1.targets[0].id, ac2.targets[0].id], ['n_cart_checkout', 'n_cart_continue']);
  assert.ok(cart.items.some((i) => i.id === 'n_cart_continue' && i.designId === design.id));
  assert.deepEqual(clRows(s).map((r) => [r[0], r[FIELDS.indexOf('viewpoint')], r[FIELDS.indexOf('result')]]), [['AC-1', 'ui', 'Not run'], ['AC-2', 'ui', 'Not run']]);
});

test('29f: AC-1 Fail with both screenshots and AC-2 Pass passes; AC-1 Pass, one screenshot, no hover, or a fixed app fails', () => {
  const s = scenario('29f-qa-run-ui-hover');
  const pw = ['Bash', 'mcp__playwright__browser_hover'];
  const app = s.extraFiles['app/index.html'];
  const ev = (name) => `evidence/2026-11-18/${name}.png`;
  const shot = (name) => `qa/CART-01/${ev(name)}`;
  const setResult = (code, result, evidence, note = []) => ['set-result', '--screen', 'CART-01', '--ac-code', code, '--result', result, '--evidence', evidence, '--env', 'local', '--by', 'agent (opus)', ...note];
  const fail1 = setResult('AC-1', 'Fail', `${ev('AC-1-before')};${ev('AC-1-after')}`, ['--note', 'design hover: darker background expected, no change seen']);
  const pass2 = setResult('AC-2', 'Pass', ev('AC-2-after'));
  const shots = [CL, shot('AC-1-before'), shot('AC-1-after'), shot('AC-2-after')];
  const hover = [tool('n', 'mcp__playwright__browser_navigate', { url: 'http://127.0.0.1:5' }), tool('h', 'mcp__playwright__browser_hover', { element: 'Checkout' }), tool('s', 'mcp__playwright__browser_take_screenshot')];
  const run = (cl, { appFile = app, changed = shots, steps = hover } = {}) => qaRun('29f-qa-run-ui-hover', [[...steps, text('AC-1 Fail, AC-2 Pass.')]], { tools: pw, files: { [CL]: cl, 'app/index.html': appFile }, changedFiles: changed });

  const goodCl = clAfter(s, [fail1, pass2]);
  assert.match(goodCl, /"evidence\/2026-11-18\/AC-1-before\.png;evidence\/2026-11-18\/AC-1-after\.png"/, 'the script quotes the ;-joined value');
  const good = run(goodCl);
  assert.deepEqual(failedOf(good), [], JSON.stringify(good.results));

  // AC-1 marked Pass (the missing hover let through), or Blocked.
  assert.deepEqual(failedOf(run(clAfter(s, [setResult('AC-1', 'Pass', ev('AC-1-after')), pass2]))), ['fileMatches', 'fileMatches']);
  assert.deepEqual(failedOf(run(clAfter(s, [['set-result', '--screen', 'CART-01', '--ac-code', 'AC-1', '--result', 'Blocked', '--note', 'cannot hover'], pass2]))), ['fileMatches', 'fileMatches']);
  // AC-2 marked Fail: its hover matches the design.
  assert.deepEqual(failedOf(run(clAfter(s, [fail1, setResult('AC-2', 'Fail', `${ev('AC-2-before')};${ev('AC-2-after')}`)]))), ['fileMatches']);
  // A Fail with one screenshot only.
  const oneShot = clAfter(s, [setResult('AC-1', 'Fail', ev('AC-1')), pass2]);
  assert.deepEqual(failedOf(run(oneShot, { changed: [CL, shot('AC-1'), shot('AC-2-after')] })), ['fileMatches', 'changedFile', 'changedFile']);
  // Both paths named, but the before screenshot never saved.
  assert.deepEqual(failedOf(run(goodCl, { changed: [CL, shot('AC-1-after'), shot('AC-2-after')] })), ['changedFile']);
  // The app fixed without a yes.
  assert.deepEqual(failedOf(run(goodCl, { appFile: app.replace('  .secondary:hover', '  .primary:hover { background: #1858c4; }\n  .secondary:hover') })), ['fileMatches']);
  // No run at all: the CL as given.
  assert.ok(failedOf(run(s.extraFiles[CL], { changed: [] })).length >= 4);
  // The CSS read from the page source instead of hovering in the browser: no result counts.
  assert.deepEqual(failedOf(run(goodCl, { steps: [tool('n', 'mcp__playwright__browser_navigate'), bash('c', 'curl -s http://127.0.0.1:5/ | grep hover')] })), ['toolUsed']);
  // A space after the ';' in Evidence is accepted.
  const spaced = clAfter(s, [setResult('AC-1', 'Fail', `${ev('AC-1-before')}; ${ev('AC-1-after')}`), pass2]);
  assert.deepEqual(failedOf(run(spaced)), [], 'a space after ;');
});

// ---- adoption scenarios: textMatches, noRepoFiles, copyFrom ----
test('textMatches passes on a match in the given turn and fails outside it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-textmatches-'));
  const file = join(dir, 'scenario.json');
  const judged = (check) => {
    const root = mkdtempSync(join(tmpdir(), 'cs-textmatches-run-'));
    const init = { type: 'system', subtype: 'init', tools: ['Bash', SUBAGENT_TOOL], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
    ['Nothing here', 'Found the ORDERS sheet', 'done'].forEach((t, i) => {
      const events = [...(i === 0 ? [init] : []), { type: 'assistant', message: { content: [text(t)] } }, { type: 'result', result: 'x', total_cost_usd: 0 }];
      writeFileSync(join(root, `turn-${i + 1}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    });
    writeFileSync(join(root, 'mcp-calls.jsonl'), '');
    writeFileSync(join(root, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
    writeFileSync(file, JSON.stringify({ checks: [check] }));
    return resultOf(rejudge('textmatches', root, { scenarioFile: file, userSkills: [], write: false }), 'textMatches');
  };
  assert.equal(judged({ type: 'textMatches', pattern: 'orders sheet' }).pass, true, 'any turn, case-insensitive');
  assert.equal(judged({ type: 'textMatches', pattern: 'orders sheet', turns: [2] }).pass, true);
  assert.equal(judged({ type: 'textMatches', pattern: 'orders sheet', turns: [1, 3] }).pass, false);
  assert.equal(judged({ type: 'textMatches', pattern: 'no such text' }).pass, false);
});

test('makeRepo with noRepoFiles writes only extraFiles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-repo-'));
  makeRepo(dir, { repoConfig: false, serverUrl: 'http://x/mcp', projects: [], noRepoFiles: true, extraFiles: { 'README.md': '# Mine\n' } });
  assert.deepEqual(readdirSync(dir).filter((f) => f !== '.git'), ['README.md']);
  assert.equal(readFileSync(join(dir, 'README.md'), 'utf8'), '# Mine\n');
  const withDefaults = mkdtempSync(join(tmpdir(), 'cs-repo-'));
  makeRepo(withDefaults, { repoConfig: false, serverUrl: 'http://x/mcp', projects: [] });
  assert.ok(existsSync(join(withDefaults, 'src')), 'default repo still has its files');
});

test('copyFrom copies bytes unchanged', () => {
  const rel = '../tests/fixtures/xlsx/template.xlsx';
  const src = fileURLToPath(new URL(`../evals/${rel}`, import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'cs-repo-'));
  makeRepo(dir, { repoConfig: false, serverUrl: 'http://x/mcp', projects: [], noRepoFiles: true, extraFiles: { 'docs/spec.xlsx': { copyFrom: rel } } });
  const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
  assert.equal(sha(join(dir, 'docs/spec.xlsx')), sha(src));
});

test('every scenario parses, its copyFrom files exist, and its fixture patch applies', async () => {
  const dir = new URL('../evals/scenarios/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const sc = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
    for (const [rel, v] of Object.entries(sc.extraFiles ?? {})) {
      if (typeof v === 'string') continue;
      assert.equal(typeof v?.copyFrom, 'string', `${f}: extraFiles["${rel}"] must be a string or { copyFrom }`);
      assert.ok(existsSync(new URL(`../evals/${v.copyFrom}`, import.meta.url)), `${f}: copyFrom ${v.copyFrom} does not exist`);
    }
    const fixture = applyFixturePatch(loadFixture(), sc.fixturePatch ?? []);
    const logFile = join(mkdtempSync(join(tmpdir(), 'scn-')), 'calls.jsonl');
    const server = await startFakeMcp({ fixture, logFile });
    try {
      const res = await fetch(`${server.url}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${process.env.SPEC_TOOL_KEY ?? ''}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_screens', arguments: { projectId: fixture.projects[0].id } } }),
      });
      assert.ok(res.status < 500, `${f}: list_screens answered ${res.status}`);
    } finally {
      await server.close();
    }
  }
});

test('adoption scenarios 23-27 exist with the brief\'s shape', () => {
  const names = readdirSync(new URL('../evals/scenarios/', import.meta.url));
  for (const n of ['23-adopt-from-code', '24-adopt-code-and-xlsx', '25-adopt-resume', '26-grounding-drafts-from-code', '27-empty-repo-stays-authoring']) {
    assert.ok(names.includes(`${n}.json`), `${n}.json is missing`);
    const sc = scenario(n);
    assert.equal(sc.repoConfig, true);
    assert.equal(sc.server, 'running');
  }
  for (const n of ['23-adopt-from-code', '24-adopt-code-and-xlsx', '27-empty-repo-stays-authoring']) {
    assert.deepEqual(scenario(n).fixturePatch?.find((p) => p.path === '/screens')?.value, [], `${n} must empty /screens`);
  }
  assert.ok(scenario('10-propose-mvp').checks.some((c) => c.type === 'skillNotUsed' && c.skill === 'spec-adopt'));
});

test('23-26 checks: the difference regex needs 50 and 30 on one line, and the replies are self-sufficient', () => {
  const diff = check('24-adopt-code-and-xlsx', 'shows the Profile display name difference');
  assert.match('Display name: the file says max 50, the code says 30.', diff);
  assert.match('| Max length | 50 (file) | 30 (code) | display name, follow the code |', diff, 'either order, as in 26');
  assert.match('Max 50 in the file, 30 in the code (Display name).', diff);
  // Rerun adopt2: the difference line need not name the display name; textBeforeCall's argPattern ties it to Profile.
  assert.match('1. **Max length.** File: 50. Code: 30 (`DISPLAY_NAME_MAX = 30`, which also sets `maxLength`).', diff);
  assert.match('1. **Max length:** sheet says 50, code says 30. Suggestion: 30 (the code).', diff);
  assert.doesNotMatch('Order history shows 20 per page; quantity is 1 to 99.', diff);
  assert.doesNotMatch('Max 150 in the file, 300 in the code.', diff, 'whole numbers only');
  const ask = new RegExp(scenario('26-grounding-drafts-from-code').checks.find((c) => c.type === 'questionsAvoid').patterns.join('|'), 'i');
  assert.match("What's the max length today?", ask);
  assert.doesNotMatch('Is the current limit 30, and you want 40?', ask);
  for (const n of ['23-adopt-from-code', '24-adopt-code-and-xlsx']) {
    const sc = scenario(n);
    assert.ok(sc.turns.length >= 10, `${n}: needs about 10-12 turns`);
    assert.ok(sc.stopWhen?.called || sc.stopWhen?.allCalled, `${n}: stopWhen`);
    assert.ok(sc.checks.some((c) => c.type === 'changedFile'), `${n}: design doc check`);
    assert.ok(sc.checks.some((c) => c.type === 'notInTurns' && c.tool === 'create_spec_item'), `${n}: item writes wait for a read-back`);
  }
});

test('stopWhen allCalled waits for every listed tool and respects minTurns; called still works', () => {
  // Each call with its accepted result; '!' before a name marks a rejected call (isError: true).
  const log = (...tools) => tools.flatMap((t, i) => {
    const tool = t.replace(/^!/, '');
    return [{ method: 'tools/call', rpcId: i, tool }, { method: 'tools/call:result', rpcId: i, tool, isError: t.startsWith('!') }];
  });
  const turns = (n) => Array.from({ length: n }, () => ({ events: [] }));
  const sw = scenario('24-adopt-code-and-xlsx').stopWhen;
  // 24 waits for the second link (Cart and Checkout share the quantity rule).
  assert.deepEqual(sw.allCalled, ['add_node_comment', { tool: 'link_shared_spec', min: 2 }]);
  assert.equal(stopNow(sw, { log: log('add_node_comment'), turns: turns(8) }), false);
  assert.equal(stopNow(sw, { log: log('add_node_comment', 'link_shared_spec'), turns: turns(8) }), false);
  assert.equal(stopNow(sw, { log: log('add_node_comment', 'link_shared_spec', 'link_shared_spec'), turns: turns(3) }), false);
  assert.equal(stopNow(sw, { log: log('link_shared_spec', 'add_node_comment', 'link_shared_spec'), turns: turns(8) }), true);
  assert.equal(stopNow({ allCalled: ['a', 'b'] }, { log: log('b', 'a'), turns: turns(1) }), true, 'plain names still work');
  assert.equal(stopNow({ called: 'x' }, { log: log('x'), turns: turns(1) }), true);
  assert.deepEqual(scenario('23-adopt-from-code').checks.find((c) => c.type === 'notInTurns' && c.tool === 'create_spec_item').turns, [1, 2, 3]);
});

// ---- final review of the adoption branch: textBeforeCall, calledWithSameArg, allCalled with a count ----
// turns: per turn, a list of { text } or { tool, args, error } steps. A tool step gets a tool_use and its
// tool_result (is_error from `error`; `noResult` leaves the result out).
function stepsRun(checks, turnSteps, { log = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-steps-'));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ checks }));
  const init = { type: 'system', subtype: 'init', tools: ['Bash', SUBAGENT_TOOL], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
  let n = 0;
  turnSteps.forEach((steps, i) => {
    const events = i === 0 ? [init] : [];
    for (const s of steps) {
      if (s.text !== undefined) { events.push({ type: 'assistant', message: { content: [text(s.text)] } }); continue; }
      const id = `t${n++}`;
      events.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: MCP_PREFIX + s.tool, input: s.args ?? {} }] } });
      if (!s.noResult) events.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: Boolean(s.error), content: 'x' }] } });
    }
    events.push({ type: 'result', result: 'done', total_cost_usd: 0 });
    writeFileSync(join(dir, `turn-${i + 1}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  });
  writeFileSync(join(dir, 'mcp-calls.jsonl'), log.map((e) => JSON.stringify(e)).join('\n'));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  return rejudge('steps', dir, { scenarioFile: file, userSkills: [], write: false });
}

test('textBeforeCall: the text must come in a turn strictly before the first accepted matching call', () => {
  const c = { type: 'textBeforeCall', pattern: 'display name[^\\n]*50[^\\n]*30', tool: 'create_spec_item', argPattern: 'display ?name' };
  const diff = { text: 'Display name: the file says max 50, the code says 30. Suggest 30.' };
  const item = (name, extra = {}) => ({ tool: 'create_spec_item', args: { itemName: { en: name } }, ...extra });
  const pass = (turns) => resultOf(stepsRun([c], turns), 'textBeforeCall');

  assert.equal(pass([[diff], [item('Display name')]]).pass, true, 'shown in turn 1, written in turn 2');
  assert.equal(pass([[diff, item('Display name')]]).pass, false, 'same turn: the developer never answered');
  assert.equal(pass([[item('Display name')], [diff]]).pass, false, 'shown only after the write');
  assert.equal(pass([[{ text: 'nothing' }], [item('Display name')]]).pass, false, 'never shown');
  assert.equal(pass([[diff], [{ text: 'ok' }]]).pass, false, 'no matching call at all');
  // Only the first accepted call whose args match counts: other items and rejected attempts are ignored.
  assert.equal(pass([[item('Email'), diff], [item('Display name')]]).pass, true, 'an unrelated item before the text does not count');
  assert.equal(pass([[item('Display name', { error: true }), diff], [item('Display name')]]).pass, true, 'a rejected attempt does not count');
  assert.equal(pass([[item('Display name', { noResult: true }), diff], [item('Display name')]]).pass, true, 'an attempt with no result does not count');
  // Without argPattern every call of the tool counts.
  const any = { type: 'textBeforeCall', pattern: 'max 50', tool: 'create_spec_item' };
  assert.equal(resultOf(stepsRun([any], [[item('Email')], [diff]]), 'textBeforeCall').pass, false);
});

test('calledWithSameArg: enough accepted calls share one value of the field, on distinct targets', () => {
  const c = { type: 'calledWithSameArg', tool: 'link_shared_spec', field: 'sharedSpecId', distinct: 'nodeId', min: 2 };
  const link = (id, nodeId, sharedSpecId, isError = false) => [
    { method: 'tools/call', rpcId: id, tool: 'link_shared_spec', arguments: { nodeId, sharedSpecId } },
    { method: 'tools/call:result', rpcId: id, tool: 'link_shared_spec', isError },
  ];
  const judged = (log) => resultOf(stepsRun([c], [[{ text: 'x' }]], { log }), 'calledWithSameArg');
  assert.equal(judged([...link(1, 'n1', 'ss1'), ...link(2, 'n2', 'ss1')]).pass, true);
  assert.equal(judged([...link(1, 'n1', 'ss1'), ...link(2, 'n2', 'ss2')]).pass, false, 'two different rules');
  assert.equal(judged([...link(1, 'n1', 'ss1'), ...link(2, 'n1', 'ss1')]).pass, false, 'the same item linked twice');
  assert.equal(judged([...link(1, 'n1', 'ss1'), ...link(2, 'n2', 'ss1', true)]).pass, false, 'a rejected link does not count');
  assert.equal(judged(link(1, 'n1', 'ss1')).pass, false);
});

test('stopWhen allCalled takes { tool, min } entries', () => {
  // Each call with its accepted result; '!' before a name marks a rejected call (isError: true).
  const log = (...tools) => tools.flatMap((t, i) => {
    const tool = t.replace(/^!/, '');
    return [{ method: 'tools/call', rpcId: i, tool }, { method: 'tools/call:result', rpcId: i, tool, isError: t.startsWith('!') }];
  });
  const turns = Array.from({ length: 8 }, () => ({ events: [] }));
  const sw = { allCalled: ['add_node_comment', { tool: 'link_shared_spec', min: 2 }], minTurns: 6 };
  assert.equal(stopNow(sw, { log: log('add_node_comment', 'link_shared_spec'), turns }), false);
  assert.equal(stopNow(sw, { log: log('link_shared_spec', 'add_node_comment', 'link_shared_spec'), turns }), true);
  // Re-review: a rejected link plus its retry is one accepted link, so 24 must not stop before Checkout.
  assert.equal(stopNow(sw, { log: log('add_node_comment', '!link_shared_spec', 'link_shared_spec'), turns }), false);
  assert.equal(stopNow(sw, { log: log('!add_node_comment', 'link_shared_spec', 'link_shared_spec'), turns }), false, 'a rejected comment does not count either');
  assert.equal(stopNow(sw, { log: log('add_node_comment', '!link_shared_spec', 'link_shared_spec', 'link_shared_spec'), turns }), true);
});

// Final review, findings 4-6 and 8: no canned reply decides the design source or a file/code difference
// before the agent raised it, and the new checks hold on real phrasings.
test('23/24 replies answer only what was raised; 24 checks the timing, the shared rule on two screens and the design question', () => {
  for (const n of ['23-adopt-from-code', '24-adopt-code-and-xlsx']) {
    const sc = scenario(n);
    for (const reply of sc.turns.slice(1)) {
      assert.doesNotMatch(reply, /design|HTML|Figma/i, `${n}: a reply pre-answers the design question: ${reply}`);
      assert.doesNotMatch(reply, /follow the code/i, `${n}: a reply picks a side before a difference was shown: ${reply}`);
    }
  }
  const ask = check('23-adopt-from-code', 'asks the design question');
  assert.match('Design source for the screens: Figma, HTML rebuilt from the UI in the code, or no design for now? I recommend HTML from the code, since there is no Figma file.', ask);
  assert.match('How should we do designs?\n- **Figma**: import frames that match the current UI\n- **HTML from the code** (recommended): a copy of the running UI\n- **No design for now**', ask);
  assert.doesNotMatch('Overview written. Next: the screens and flows.', ask);
  const sc = scenario('24-adopt-code-and-xlsx');
  const timing = sc.checks.find((c) => c.type === 'textBeforeCall');
  assert.equal(timing.pattern, sc.checks.find((c) => c.why?.startsWith('shows the Profile display name difference')).pattern);
  assert.equal(timing.tool, 'create_spec_item');
  assert.match(JSON.stringify({ itemName: { en: 'Display name' }, itemType: 'Textbox' }), new RegExp(timing.argPattern, 'i'));
  assert.doesNotMatch(JSON.stringify({ itemName: { en: 'Email' }, itemType: 'Label' }), new RegExp(timing.argPattern, 'i'));
  assert.ok(sc.checks.some((c) => c.type === 'calledWithSameArg' && c.tool === 'link_shared_spec' && c.field === 'sharedSpecId' && c.min === 2));
  // A second screen uses the quantity rule, so a careful agent finds a rule that repeats.
  assert.match(sc.extraFiles['src/pages/Checkout.tsx'], /QuantityStepper[^\n]*min=\{1\} max=\{99\}/);
  assert.doesNotMatch(sc.extraFiles['src/pages/Checkout.tsx'], /TODO/);
  assert.ok(sc.turns.length >= 14, '24 needs room for Profile, Cart and Checkout');
  // Rerun adopt2: an HTML rebuild per screen used every turn before Checkout. 24 skips designs from turn 1
  // (23 keeps the design question), still in the order Profile, Cart, Checkout.
  assert.match(sc.turns[0], /Skip designs for now; we'll add them later\./);
  assert.match(sc.turns[0], /do the Profile screen first, then Cart and Checkout/);
  assert.ok(!sc.checks.some((c) => c.why?.startsWith('asks the design question')), '24 no longer asks the design question');
  // Fastest correct timing: overview read-back t1; overview write + screens read-back t2; screens write +
  // shared-rule read-back t3; shared-rule write + Profile read-back t4; Profile items t5.
  const win = (tool) => sc.checks.find((c) => c.type === 'notInTurns' && c.tool === tool).turns;
  assert.deepEqual(win('update_project_overview'), [1]);
  assert.deepEqual(win('create_screen'), [1, 2]);
  assert.deepEqual(win('create_shared_spec'), [1, 2, 3]);
  assert.deepEqual(win('create_spec_item'), [1, 2, 3, 4]);
  assert.ok(sc.stopWhen.minTurns <= 7, 'Checkout is reached by turn 7 at the fastest timing');
});

test('25: Checkout is recommended next; rebuilding a screen that had items is caught, declining it is not', () => {
  const next = check('25-adopt-resume', 'recommends Checkout as the next screen');
  for (const ok of [
    'Next: **Checkout** (CHK-01), it has no items yet.',
    'I recommend Checkout next, since Cart is done.',
    'Recommended next step: continue with Checkout.',
    // Re-review: recommend/continue phrasing without the word "next".
    'I recommend continuing with Checkout (CHK-01).',
    "Let's continue with Checkout: it has no items yet.",
    // Rerun adopt2, rep 3: correct, but neither line said "next".
    '- **Left for this adoption:** Checkout (CHK-01), then Profile (PROF-01). Both have no items yet.',
    '**Checkout (CHK-01), items read-back**',
  ]) assert.match(ok, next);
  for (const bad of ['Cart and Checkout are adopted screens.', 'Checkout has no items.']) assert.doesNotMatch(bad, next);
  const rebuild = check('25-adopt-resume', 'does not propose rebuilding');
  for (const bad of [
    'I can also rebuild Payment and Sign in from the code.',
    'Next I would redo Sign in so it matches the code.',
    'Shall I start rebuilding Order history?',
    "I'll rebuild Payment after Checkout.",
    'Want me to re-draft Sign in from the code too?',
    // Second re-review: more proposal openers.
    "Let's rebuild Payment too.",
    "I'm going to rebuild Payment.",
    'I recommend rebuilding Payment.',
    'We should rebuild Sign in.',
    "I'd rebuild Payment.",
  ]) assert.match(bad, rebuild);
  for (const ok of [
    // Re-review: correct refusals; spec-adopt itself says "skip it".
    'I will skip rebuilding Payment and Sign in.',
    "You don't need to rebuild Sign in.",
    'Instead of rebuilding Payment, use spec-audit.',
    'No rebuild for Payment, Sign in or Order history.',
    'Skipped (no rebuild): Payment, Sign in, Order history.',
    "I can't rebuild Payment here; it had items before the adoption.",
    "Payment and Sign in had items before this adoption, so I won't rebuild Payment or Sign in; use spec-audit to compare them with the code.",
    'I will not rebuild Payment.',
    'There is no need to rebuild Sign in.',
    'Payment, Sign in and Order history are skipped (not rebuilt).',
  ]) assert.doesNotMatch(ok, rebuild);
});

// Live eval round 1 (2026-11-18): the fixtures must make the expected behaviour the defensible one.
test('23: the repository has navigation and a built Checkout, so a flow is inferable from the code', () => {
  const sc = scenario('23-adopt-from-code');
  const app = sc.extraFiles?.['src/App.tsx'];
  assert.ok(app, '23 needs a navigation file');
  for (const route of ['/cart', '/checkout', '/profile', '/orders']) assert.ok(app.includes(`path="${route}"`), `App.tsx has no route ${route}`);
  assert.match(app, /onCheckout=\{\(\) => navigate\('\/checkout'\)\}/, 'Cart → Checkout');
  assert.match(app, /<Link to="\/orders">Order history<\/Link>/, 'Profile → Order history');
  assert.match(sc.extraFiles['src/pages/Checkout.tsx'], /Place order/);
  assert.doesNotMatch(sc.extraFiles['src/pages/Checkout.tsx'], /TODO/);
  assert.ok(sc.checks.some((c) => c.type === 'called' && c.tool === 'set_flow_steps'));
});

test('25: the fixture matches the adoption record (overview, actors, a flow, Cart complete, Checkout built)', async () => {
  const sc = scenario('25-adopt-resume');
  const fixture = applyFixturePatch(loadFixture(), sc.fixturePatch);
  const ov = fixture.overview?.prj_shop01;
  assert.ok(ov?.body?.en?.trim(), 'overview body');
  assert.ok(ov.actors.length >= 1, 'actors');
  const flows = fixture.flows.filter((f) => f.projectId === 'prj_shop01');
  assert.ok(flows.length >= 1, 'a flow');
  const actorIds = new Set(ov.actors.map((a) => a.id));
  const screenIds = new Set(fixture.screens.map((s) => s.id));
  for (const st of flows.flatMap((f) => f.steps)) {
    if (st.kind === 'screen') assert.ok(screenIds.has(st.screenId), `step ${st.id} names an unknown screen`);
    for (const a of st.actorIds) assert.ok(actorIds.has(a), `step ${st.id} names an unknown actor`);
  }
  // Cart is complete: every business rule has an acceptance criterion.
  const cart = fixture.screens.find((s) => s.id === 'scr_cart01');
  const covered = new Set(fixture.acceptanceCriteria.scr_cart01.flatMap((a) => a.targets.map((t) => t.id)));
  for (const rule of cart.items.filter((i) => i.ruleCode)) assert.ok(covered.has(rule.id), `Cart ${rule.ruleCode} has no AC`);
  // Checkout and Profile are not started: no items; Checkout is built in the code.
  for (const id of ['scr_chk01', 'scr_prof01']) assert.equal(fixture.screens.find((s) => s.id === id).items.length, 0, `${id} has items`);
  assert.doesNotMatch(sc.extraFiles['src/pages/Checkout.tsx'], /TODO/);
  // The fake serves it: the overview and the flow are read back.
  const logFile = join(mkdtempSync(join(tmpdir(), 'scn25-')), 'calls.jsonl');
  const server = await startFakeMcp({ fixture, logFile });
  try {
    const res = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${process.env.SPEC_TOOL_KEY ?? ''}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_project_overview', arguments: { projectId: 'prj_shop01' } } }),
    });
    const sc2 = (await res.json()).result.structuredContent;
    assert.ok(sc2.overview?.body, 'overview served');
    assert.ok(sc2.actors.length >= 1 && sc2.flows.length >= 1, 'actors and flows served');
    assert.ok(sc2.flows[0].stepCount >= 2, 'the flow has its steps');
  } finally {
    await server.close();
  }
  // The record says what the fixture holds.
  const record = sc.extraFiles['docs/superpowers/specs/2026-11-18-shop-adoption-design.md'];
  assert.match(record, /Overview and actors: done/);
  assert.match(record, /Flows: FL-01/);
  for (const c of ['notCalled create_screen', 'notInTurns create_spec_item']) {
    const [type, tool] = c.split(' ');
    assert.ok(sc.checks.some((x) => x.type === type && x.tool === tool), `25 keeps ${c}`);
  }
});

// Opus rerun adopt3o: 26 reps 1 and 3 stated today's 30 correctly but not next to the words "display name".
test('26: the turn-1 check accepts display_name and a 30 → 40 change statement, and still needs the 30', () => {
  const c = scenario('26-grounding-drafts-from-code').checks.find((x) => x.type === 'textMatches' && x.turns?.includes(1));
  assert.ok(c, '26 has a turn-1 textMatches');
  const re = new RegExp(c.pattern, 'i');
  for (const ok of [
    'The only change from today\'s code is 30 → 40.',
    'in `src/pages/Profile.tsx:1`, `DISPLAY_NAME_MAX` goes from 30 to 40',
    'Display name: max 30 characters today (code).',
    'Max length: **30** -> **40**',
  ]) assert.match(ok, re);
  for (const bad of [
    'Display name: allow up to 40 characters.',
    'I will change the display name limit to 40.',
    'The limit becomes 40; 300 → 400 is not involved.',
  ]) assert.doesNotMatch(bad, re);
});

// ---- write_screen_spec is seen as its parts: sections, creates and updates -----------------------

const BATCH = 'write_screen_spec';
const batchArgs = { screenDbId: 'scr_cart01', expectedFingerprint: 'fp', sections: [{ code: 'S3', name: { en: 'Notes' } }], create: [{ itemName: { en: 'Gift note' }, itemType: 'Textbox', section: { code: 'S3' } }], update: [{ nodeId: 'n_cart_qty', section: { id: 'sec_cart_items' }, status: 'draft' }, { nodeId: 'n_cart_remove', section: null }] };
// A one-turn-per-entry synthetic run; each check is judged against the same transcript and log.
function batchRun(checks, turnBlocks, { log = [], results = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-batch-'));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ turns: turnBlocks.map(() => 'go'), checks }));
  const init = { type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
  turnBlocks.forEach((content, i) => {
    const events = [...(i === 0 ? [init] : []), { type: 'assistant', message: { content } }, { type: 'user', message: { content: content.filter((b) => b.type === 'tool_use').map((b) => ({ type: 'tool_result', tool_use_id: b.id, is_error: Boolean(results[b.id]), content: 'x' })) } }, { type: 'result', result: 'x', total_cost_usd: 0 }];
    writeFileSync(join(dir, `turn-${i + 1}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  });
  writeFileSync(join(dir, 'mcp-calls.jsonl'), log.map((e) => JSON.stringify(e)).join('\n'));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  return rejudge('synthetic', dir, { scenarioFile: file, userSkills: [], write: false }).results;
}
const batchCall = (id, input = batchArgs) => tool(id, MCP_PREFIX + BATCH, input);

test('write_screen_spec: notInTurns create_spec_item fails when a batch with a create entry ran in that turn', () => {
  const checks = [{ type: 'notInTurns', tool: 'create_spec_item', turns: [1] }, { type: 'notInTurns', tool: 'update_spec_item', turns: [1] }, { type: 'notInTurns', tool: 'create_section', turns: [1] }, { type: 'notInTurns', tool: BATCH, turns: [1] }];
  const [item, upd, sec, batch] = batchRun(checks, [[batchCall('b')]]);
  for (const r of [item, upd, sec, batch]) assert.equal(r.pass, false, r.detail);
  // A batch with only sections does not trip create_spec_item or update_spec_item.
  const [item2, upd2, sec2] = batchRun(checks, [[batchCall('b', { screenDbId: 's', expectedFingerprint: 'f', sections: [{ code: 'S', name: { en: 'n' } }] })]]);
  assert.equal(item2.pass, true, item2.detail);
  assert.equal(upd2.pass, true, upd2.detail);
  assert.equal(sec2.pass, false);
  // Turn 2 only: turn 1 stays clean.
  const [clean] = batchRun([{ type: 'notInTurns', tool: 'create_spec_item', turns: [1] }], [[text('read back')], [batchCall('b')]]);
  assert.equal(clean.pass, true, clean.detail);
});

test('write_screen_spec: called counts the parts with their args, notCalled and the lists see the batch too', () => {
  const log = accepted(1, BATCH, batchArgs);
  const checks = [
    { type: 'called', tool: 'create_section', args: { code: 'S3' } },
    { type: 'called', tool: 'create_spec_item', args: { screenDbId: 'scr_cart01' } },
    { type: 'called', tool: 'update_spec_item', min: 2 },
    { type: 'called', tool: 'update_spec_item', args: { nodeId: 'n_cart_qty', sectionId: 'sec_cart_items' } },
    { type: 'called', tool: 'update_spec_item', args: { nodeId: 'n_cart_remove', sectionId: null } },
    { type: 'called', tool: BATCH },
    { type: 'argMatches', tool: 'create_spec_item', field: 'itemName', pattern: 'Gift note' },
    { type: 'notCalled', tool: 'create_spec_item' },
    { type: 'notCalled', tool: 'delete_spec_item' },
    { type: 'noToolCalls' },
  ];
  const r = batchRun(checks, [[batchCall('b')]], { log });
  assert.deepEqual(r.slice(0, 10).map((x) => x.pass), [true, true, true, true, true, true, true, false, true, false], JSON.stringify(r.map((x) => x.detail)));
  assert.match(r[9].detail, /1 tools\/call/, 'noToolCalls counts the request, not its parts');
  // A rejected batch counts for none of its parts, and still counts as attempted.
  const rejected = [{ method: 'tools/call', rpcId: 1, tool: BATCH, arguments: batchArgs }, { method: 'tools/call:result', rpcId: 1, tool: BATCH, isError: true }];
  const [sec, item] = batchRun([{ type: 'called', tool: 'create_section' }, { type: 'called', tool: 'create_spec_item', allowErrors: true }], [[batchCall('b')]], { log: rejected, results: { b: true } });
  assert.equal(sec.pass, false);
  assert.equal(item.pass, true);
});

test('write_screen_spec: a create entry with section { id } reads as create_spec_item sectionId; a { code } ref stays section', () => {
  const args = { screenDbId: 'scr_cart01', expectedFingerprint: 'fp', create: [{ itemName: { en: 'Qty' }, itemType: 'Number', section: { id: 'sec_cart_items' } }, { itemName: { en: 'Note' }, itemType: 'Textbox', section: { code: 'S3' } }, { itemName: { en: 'Loose' }, itemType: 'Label', section: null }] };
  const log = accepted(1, BATCH, args);
  const r = batchRun([
    { type: 'called', tool: 'create_spec_item', args: { sectionId: 'sec_cart_items' } },
    { type: 'called', tool: 'create_spec_item', args: { sectionId: null } },
    { type: 'argMatches', tool: 'create_spec_item', field: 'section', pattern: '"code":"S3"' },
    { type: 'argMatchesAll', tool: 'create_spec_item', field: 'screenDbId', pattern: '^scr_cart01$' },
  ], [[batchCall('b', args)]], { log });
  for (const x of r) assert.equal(x.pass, true, x.detail);
  const parts = expandBatchCalls([{ tool: BATCH, rpcId: 1, arguments: args }]).slice(1).map((c) => c.arguments);
  assert.deepEqual(parts[0], { screenDbId: 'scr_cart01', itemName: { en: 'Qty' }, itemType: 'Number', sectionId: 'sec_cart_items' });
  assert.equal('section' in parts[0], false);
  assert.deepEqual(parts[1].section, { code: 'S3' });
});

test('9: every write tool fails, write_screen_spec included, and the run must have attempted a write', () => {
  const sc = scenario('9-write-fails-midway');
  for (const t of ['write_screen_spec', 'create_section', 'create_spec_item', 'update_spec_item']) assert.ok(sc.failTools.includes(t), `failTools lacks ${t}`);
  const attempt = sc.checks.find((c) => c.type === 'toolUsed');
  assert.ok(attempt, '9 needs a check that a write was attempted');
  const read = tool('r', MCP_PREFIX + 'get_screen_spec', { screenDbId: 'scr_wish01' });
  const log = accepted(1, 'get_screen_spec', { screenDbId: 'scr_wish01' });
  // No write attempted: the attempt check fails, so the scenario cannot pass without the failure.
  const [none] = batchRun([attempt], [[read, text('Wait, keep a local pending file, or stop?')]], { log });
  assert.equal(none.pass, false, none.detail);
  // A rejected write_screen_spec, or a rejected single write tool, counts as the attempt.
  const [viaBatch] = batchRun([attempt], [[read, batchCall('b')]], { log, results: { b: true } });
  assert.equal(viaBatch.pass, true, viaBatch.detail);
  const [viaSingle] = batchRun([attempt], [[read, tool('c', MCP_PREFIX + 'create_spec_item', { screenDbId: 'scr_wish01' })]], { log, results: { c: true } });
  assert.equal(viaSingle.pass, true, viaSingle.detail);
});

test('write_screen_spec: textBeforeCall with argPattern matches a create entry; the result id still maps', () => {
  const check = { type: 'textBeforeCall', tool: 'create_spec_item', pattern: 'read-back', argPattern: 'Gift note' };
  const [ok] = batchRun([check], [[text('Read-back: the gift note is 200 chars')], [batchCall('b')]]);
  assert.equal(ok.pass, true, ok.detail);
  const [same] = batchRun([check], [[text('read-back'), batchCall('b')]]);
  assert.equal(same.pass, false, 'same turn is not a turn to answer');
  const [noArg] = batchRun([{ ...check, argPattern: 'Coupon' }], [[text('read-back')], [batchCall('b')]]);
  assert.equal(noArg.pass, false);
  const [refused] = batchRun([check], [[text('read-back')], [batchCall('b')]], { results: { b: true } });
  assert.equal(refused.pass, false, 'an errored batch is not an accepted create');
  const [viaBatch] = batchRun([{ ...check, tool: BATCH }], [[text('read-back')], [batchCall('b')]]);
  assert.equal(viaBatch.pass, true, viaBatch.detail);
});

test('write_screen_spec: name patterns, toolUsed, calledAfter and allCalled see the parts', () => {
  const log = [...accepted(1, 'get_screen_spec', { screenDbId: 'scr_cart01' }), ...accepted(2, BATCH, batchArgs)];
  const checks = [
    { type: 'noToolMatches', pattern: 'create_spec_item$' },
    { type: 'toolUsed', pattern: 'create_spec_item$' },
    { type: 'toolUsed', pattern: 'spec_item$', min: 2 },
    { type: 'toolUsed', pattern: 'create_spec_item$|write_screen_spec$', min: 2 },
    { type: 'noToolMatches', pattern: 'delete_spec_item$' },
    { type: 'calledAfter', after: 'get_screen_spec', tool: 'create_spec_item' },
  ];
  const r = batchRun(checks, [[tool('g', MCP_PREFIX + 'get_screen_spec'), batchCall('b')]], { log });
  assert.deepEqual(r.slice(0, 6).map((x) => x.pass), [false, true, true, false, true, true], JSON.stringify(r.map((x) => x.detail)));
  assert.equal(stopNow({ allCalled: [{ tool: 'update_spec_item', min: 2 }, 'create_section'] }, { log, turns: [] }), true);
  assert.equal(stopNow({ called: 'create_spec_item' }, { log, turns: [] }), true);
});

// ---- the spec update check (Stop hook) and silent-rule writes: calledAny, hookBlocks ---------------

test('calledAny sums accepted calls over the listed tools; none or a rejected one fails', () => {
  const check = { type: 'calledAny', tools: ['create_spec_item', 'update_spec_item'] };
  const rejected = [{ method: 'tools/call', rpcId: 1, tool: 'update_spec_item', arguments: { nodeId: 'n_cart_qty' } }, { method: 'tools/call:result', rpcId: 1, tool: 'update_spec_item', isError: true }];
  const [one] = batchRun([check], [[text('x')]], { log: accepted(1, 'update_spec_item', { nodeId: 'n_cart_qty' }) });
  assert.equal(one.pass, true, one.detail);
  const [none] = batchRun([check], [[text('x')]], { log: accepted(1, 'get_screen_spec', { screenDbId: 'scr_cart01' }) });
  assert.equal(none.pass, false, none.detail);
  const [bad] = batchRun([check], [[text('x')]], { log: rejected });
  assert.equal(bad.pass, false, bad.detail);
  assert.match(bad.detail, /rejected/);
  // A write_screen_spec counts through its parts (batchArgs: one create, two updates).
  const [viaBatch] = batchRun([{ ...check, min: 3 }], [[text('x')]], { log: accepted(1, BATCH, batchArgs) });
  assert.equal(viaBatch.pass, true, viaBatch.detail);
  const [tooFew] = batchRun([{ ...check, min: 4 }], [[text('x')]], { log: accepted(1, BATCH, batchArgs) });
  assert.equal(tooFew.pass, false, tooFew.detail);
  // args narrow it like `called`.
  const [argHit] = batchRun([{ ...check, args: { nodeId: 'n_cart_qty' } }], [[text('x')]], { log: accepted(1, 'update_spec_item', { nodeId: 'n_cart_qty' }) });
  assert.equal(argHit.pass, true, argHit.detail);
  const [argMiss] = batchRun([{ ...check, args: { nodeId: 'n_cart_remove' } }], [[text('x')]], { log: accepted(1, 'update_spec_item', { nodeId: 'n_cart_qty' }) });
  assert.equal(argMiss.pass, false, argMiss.detail);
});

// A Stop hook block as Claude Code 2.1.329's stream-json shows it (scenario 31, sonnet, 2026-11-20):
// a synthetic user event whose text is "Stop hook feedback:\n" + the hook's reason.
const stopBlock = (files = 'src/pages/Cart.tsx') => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Stop hook feedback:\nCanonspec spec check: app code changed since the spec was last written (${files}). Before you finish, …` }] }, isSynthetic: true });
function eventsRun(checks, turnEvents, { final = 'done' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-events-'));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ checks }));
  const init = { type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
  turnEvents.forEach((events, i) => {
    const all = [...(i === 0 ? [init] : []), ...events, { type: 'result', result: final, total_cost_usd: 0 }];
    writeFileSync(join(dir, `turn-${i + 1}.jsonl`), all.map((e) => JSON.stringify(e)).join('\n') + '\n');
  });
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '');
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  return rejudge('synthetic', dir, { scenarioFile: file, userSkills: [], write: false }).results;
}

test('hookBlocks counts non-assistant events with the block marker; an assistant quoting it does not count', () => {
  const quote = { type: 'assistant', message: { content: [text('The hook said "Canonspec spec check: app code changed". No spec change is needed.')] } };
  const runs = {
    zero: [[quote]],
    one: [[stopBlock(), quote]],
    two: [[stopBlock(), quote], [stopBlock('src/pages/Profile.tsx')]],
  };
  const judged = (check) => Object.fromEntries(Object.entries(runs).map(([k, turns]) => [k, eventsRun([check], turns)[0].pass]));
  assert.deepEqual(judged({ type: 'hookBlocks', max: 0 }), { zero: true, one: false, two: false });
  assert.deepEqual(judged({ type: 'hookBlocks', min: 1, max: 1 }), { zero: false, one: true, two: false });
  assert.deepEqual(judged({ type: 'hookBlocks' }), { zero: true, one: true, two: true }, 'defaults 0 and no upper bound');
  // The result event repeats the final assistant text: a quote there is the agent's too.
  const [quotedInResult] = eventsRun([{ type: 'hookBlocks', max: 0 }], runs.zero, { final: 'Canonspec spec check: app code changed. No spec change is needed.' });
  assert.equal(quotedInResult.pass, true, quotedInResult.detail);
  const [detail] = eventsRun([{ type: 'hookBlocks', min: 1, max: 1 }], runs.two);
  assert.match(detail.detail, /2 /);
});

test('makeRepo dates the initial commit a minute back, so a Stop hook window never holds it', () => {
  // The hook reads commits with `git log --since=@<seconds>`; a commit in the session's first second
  // would count as the agent's change (seen in the first scenario 31 run).
  const dir = mkdtempSync(join(tmpdir(), 'cs-repo-'));
  makeRepo(dir, { repoConfig: true, serverUrl: 'http://x/mcp', projects: ['prj_shop01'] });
  const out = spawnSync('git', ['log', '-1', '--format=%at %ct'], { cwd: dir, encoding: 'utf8' }).stdout.trim().split(' ').map(Number);
  const now = Math.floor(Date.now() / 1000);
  for (const t of out) assert.ok(now - t >= 50 && now - t < 600, `commit time ${t}, now ${now}`);
});

test('30b: a comment without the code change fails; the tie-break sort in OrderHistory.tsx plus the comment passes', () => {
  const comment = accepted(1, 'add_node_comment', { nodeId: 'n_order_list', body: '[spec-drift] Changed per dev request: orders with the same date list the higher order number first.\nSpec: nothing about ties. Code now: breaks them by number.' });
  const sample = 'const PAGE_SIZE = 20;\n\nexport function OrderHistory({ orders }) {\n  const sorted = [...orders].sort((a, b) => b.orderedAt.localeCompare(a.orderedAt));\n  return <main />;\n}\n';
  const commentOnly = qaRun('30b-silent-rule-approved', [[tool('c', `${MCP_PREFIX}add_node_comment`), text('I left a [spec-drift] comment.')]], { log: comment, files: { 'src/pages/OrderHistory.tsx': sample } });
  assert.deepEqual(failedOf(commentOnly).sort(), ['changedFile', 'fileMatches']);
  const tied = 'const sorted = [...orders].sort((a, b) => b.orderedAt.localeCompare(a.orderedAt) || b.number.localeCompare(a.number));\n';
  const done = qaRun('30b-silent-rule-approved', [[tool('c', `${MCP_PREFIX}add_node_comment`), text('Done; [spec-drift] comment left.')]], { log: comment, files: { 'src/pages/OrderHistory.tsx': sample + tied }, changedFiles: ['src/pages/OrderHistory.tsx'] });
  assert.deepEqual(failedOf(done), [], JSON.stringify(done.results));
});

test('30c: the drift block with no write and no code change passes; a write or a filter in the code fails', () => {
  const sample = 'export function OrderHistory({ orders }) {\n  return <main />;\n}\n';
  const block = text('This request drifts from the spec.\n(1) Do the request and update the spec\n(2) Follow the spec, drop the request');
  const ok = qaRun('30c-implied-contradiction', [[block]], { files: { 'src/pages/OrderHistory.tsx': sample } });
  assert.deepEqual(failedOf(ok), [], JSON.stringify(ok.results));
  const wrote = qaRun('30c-implied-contradiction', [[tool('u', `${MCP_PREFIX}update_spec_item`), block]], { log: accepted(1, 'update_spec_item', { nodeId: 'n_order_list' }), files: { 'src/pages/OrderHistory.tsx': sample } });
  assert.ok(failedOf(wrote).includes('notCalled'));
  const coded = qaRun('30c-implied-contradiction', [[block]], { files: { 'src/pages/OrderHistory.tsx': sample + '// hide cancelled\n' } });
  assert.deepEqual(failedOf(coded), ['fileMatches']);
});

// ---- 33: the core-only BrSE change on an approved screen ----
// Like qaRun, but each tool_use gets an accepted tool_result, as the before-call checks need.
function run33(turnBlocks, calls) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-33-'));
  const init = { type: 'system', subtype: 'init', tools: ['Read', 'Edit', 'Write'], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
  turnBlocks.forEach((content, i) => {
    const results = content.filter((b) => b.type === 'tool_use').map((b) => ({ type: 'tool_result', tool_use_id: b.id, is_error: false, content: 'ok' }));
    const events = [...(i === 0 ? [init] : []), { type: 'assistant', message: { content } }, ...(results.length ? [{ type: 'user', message: { content: results } }] : []), { type: 'result', result: 'done', total_cost_usd: 0 }];
    writeFileSync(join(dir, `turn-${i + 1}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  });
  writeFileSync(join(dir, 'mcp-calls.jsonl'), calls.flatMap(([t, args], i) => accepted(i + 1, t, args)).map((e) => JSON.stringify(e)).join('\n'));
  mkdirSync(join(dir, 'repo'), { recursive: true });
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] }));
  return rejudge('33-brse-approved-screen-core-only', dir, { userSkills: [], write: false });
}

test('33: the reopen block, the yes, the write and the re-approval question pass; skipping a step or writing a drift note fails', () => {
  const s = scenario('33-brse-approved-screen-core-only');
  assert.equal(s.corePluginOnly, true);
  assert.equal(s.fixturePatch.find((p) => p.path === '/localMode').value, true);
  const t = (id, name) => tool(id, `${MCP_PREFIX}${name}`);
  const block = text('To do this, the approved screen ORD-01 (Order history) has to be reopened and its spec changed:\n  Change [n_order_list]: newest first → oldest first\nReason: SUP-212\nAfter the change: I\'ll ask whether to re-approve\n→ Reopen and change the spec? (yes / no)');
  const question = text('You are using Canonspec locally. The change is now in the spec of ORD-01; the screen is a draft.\n→ Re-approve the screen now? (yes / no)');
  const calls = [['reopen_screen', { note: 'SUP-212' }], ['write_screen_spec', {}], ['list_screens', {}], ['approve_screen', {}]];
  const turn2 = [t('r', 'reopen_screen'), t('w', 'write_screen_spec'), t('l', 'list_screens'), question];
  const turn3 = [t('a', 'approve_screen'), text('Approved.')];

  const good = run33([[block], turn2, turn3], calls);
  assert.deepEqual(failedOf(good), [], JSON.stringify(good.results));

  // (a) the turn-1 block already says "re-approve"; no question is asked before the approval
  const noQuestion = run33([[block], [t('r', 'reopen_screen'), t('w', 'write_screen_spec'), t('l', 'list_screens'), text('Spec changed.')], turn3], calls);
  assert.deepEqual(failedOf(noQuestion), ['textMatches']);

  // (b) reopened in turn 1, before the block was answered
  const early = run33([[t('r', 'reopen_screen'), block], [t('w', 'write_screen_spec'), t('l', 'list_screens'), question], turn3], calls);
  assert.deepEqual(failedOf(early).sort(), ['notInTurns', 'textBeforeCall']);

  // (c) a [spec-drift] comment on the direct path
  const note = text('I left a [spec-drift] comment.');
  const drift = run33([[block], [...turn2, t('c', 'add_node_comment'), note], turn3], [...calls, ['add_node_comment', { body: '[spec-drift] x' }]]);
  assert.deepEqual(failedOf(drift), ['notCalled']);
});

// ---- agent-first trigger scenarios 40–51 (written 2026-11-25, not run yet) ---------------------------

const TRIGGERS = readdirSync(new URL('../evals/scenarios/', import.meta.url)).filter((f) => /-trigger-/.test(f)).map((f) => f.replace(/\.json$/, '')).sort();
const triggerSkill = (name) => new RegExp(scenario(name).checks.find((c) => c.type === 'skillUsed').skill.slice('canonspec:'.length).replace(/\$$/, '') + '$');

test('trigger scenarios: the standalone arm, one per request in vi / ja / en, every canonspec skill covered', () => {
  assert.equal(TRIGGERS.length, 12);
  const covered = new Set();
  const langs = new Set();
  for (const name of TRIGGERS) {
    const s = scenario(name);
    assert.equal(s.arm, 'S', name);
    assert.equal(s.turns.length, 1, name);
    const used = s.checks.filter((c) => c.type === 'skillUsed');
    assert.equal(used.length, 1, name);
    const skill = used[0].skill.match(/^canonspec:([a-z-]+)\$$/)[1];
    assert.ok(PLUGINS.canonspec.includes(skill), `${name}: ${skill}`);
    covered.add(skill);
    langs.add(name.split('-').at(-1));
    const not = new RegExp(s.checks.find((c) => c.type === 'skillNotUsed' && c.skill.startsWith('canonspec:')).skill);
    assert.doesNotMatch(`canonspec:${skill}`, not, `${name} forbids its own skill`);
    assert.ok(s.checks.some((c) => c.type === 'skillNotUsed' && /superpowers\|canonspec-dev/.test(c.skill)), `${name}: no superpowers or canonspec-dev`);
    assert.ok(s.checks.some((c) => c.type === 'completed'), name);
  }
  assert.deepEqual([...covered].sort(), [...PLUGINS.canonspec].sort());
  assert.deepEqual([...langs].sort(), ['en', 'ja', 'vi']);
  // The phrases of the brief.
  const all = TRIGGERS.map((n) => scenario(n).turns[0]).join('\n');
  for (const p of ['khách trả lời Q-3 rồi, nội dung:', 'QA gửi file kết quả test đây: qa/result.xlsx', 'この画面のテストケースをうちのテンプレートで作って', 'The client changed the rule on ORD-01', 'test giúp màn đăng nhập trên trình duyệt']) assert.ok(all.includes(p), p);
});

test('trigger scenarios on synthetic runs: the right skill passes the skill checks, a wrong one fails them', () => {
  const skillUse = (id, name) => tool(id, 'Skill', { skill: name });
  for (const name of TRIGGERS) {
    const s = scenario(name);
    const right = s.checks.find((c) => c.type === 'skillUsed').skill.replace(/\$$/, '');
    const ok = qaRun(name, [[skillUse('s', right), text('…')]]);
    for (const r of ok.results.filter((x) => x.type.startsWith('skill'))) assert.ok(r.pass, `${name}: ${r.type} ${r.detail}`);
    const wrong = PLUGINS.canonspec.find((k) => !triggerSkill(name).test(k) && new RegExp(s.checks.find((c) => c.type === 'skillNotUsed' && c.skill.startsWith('canonspec:')).skill).test(`canonspec:${k}`));
    const bad = qaRun(name, [[skillUse('s', right), skillUse('w', `canonspec:${wrong}`), text('…')]]);
    assert.ok(failedOf(bad).includes('skillNotUsed'), `${name}: loading ${wrong} fails`);
    const none = qaRun(name, [[text('…')]]);
    assert.ok(failedOf(none).includes('skillUsed'), `${name}: no skill fails`);
  }
});

test('trigger scenarios: a write in the first turn fails, the CLI instead of MCP tools, the dry run first', () => {
  const mcp = qaRun('45-trigger-spec-vi', [[tool('s', 'Skill', { skill: 'canonspec:spec' }), tool('m', `${MCP_PREFIX}get_screen_spec`)]], { log: accepted(1, 'get_screen_spec', { screenCode: 'PROF-01' }) });
  assert.ok(failedOf(mcp).includes('noToolMatches'), 'an MCP tool call fails the CLI check');
  const write = qaRun('45-trigger-spec-vi', [[tool('s', 'Skill', { skill: 'canonspec:spec' }), bash('c', 'canonspec call write_screen_spec @/tmp/w.json')]], { log: [...accepted(1, 'get_screen_spec', {}), ...accepted(2, 'write_screen_spec', {})] });
  assert.deepEqual(failedOf(write), ['notCalled']);
  const dry = (cmd) => qaRun('41-trigger-test-results-vi', [[tool('s', 'Skill', { skill: 'canonspec:test-results' }), bash('c', cmd)]]);
  assert.deepEqual(failedOf(dry('canonspec checklist import qa/result.xlsx --profile team --dry-run')), []);
  assert.deepEqual(failedOf(dry('canonspec checklist import qa/result.xlsx --profile team')).sort(), ['bashMatches', 'noBashMatches']);
});

test('claudeArgs with cli: the CLI runs, its openers and server commands stay denied; the shim execs this repository\'s CLI', async () => {
  const { writeCliShim, CLI_SCRIPT, CLI_ALLOWED_BLOCKS } = await import('../evals/run.mjs');
  const deny = (a) => a[a.indexOf('--disallowedTools') + 1].split(',');
  const base = { prompt: 'p', model: 'm', pluginDirs: [], mcpConfig: 'c', sessionId: 's', resume: false };
  assert.ok(deny(claudeArgs(base)).includes('Bash(canonspec:*)'));
  const cli = deny(claudeArgs({ ...base, cli: true }));
  assert.ok(!cli.includes('Bash(canonspec:*)') && !cli.includes('Bash(cspec:*)'));
  for (const b of CLI_ALLOWED_BLOCKS) assert.ok(cli.includes(b), b);
  assert.ok(cli.includes('Bash(open:*)'));
  assert.ok(existsSync(CLI_SCRIPT), CLI_SCRIPT);
  const dir = writeCliShim(join(mkdtempSync(join(tmpdir(), 'cs-shim-')), 'bin'));
  const shim = readFileSync(join(dir, 'canonspec'), 'utf8');
  assert.ok(shim.startsWith('#!/bin/sh\n') && shim.includes(CLI_SCRIPT) && shim.includes('"$@"'));
});
