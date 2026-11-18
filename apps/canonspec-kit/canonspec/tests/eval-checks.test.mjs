// Benchmark scenarios (evals/benchmark/scenarios) are checked for shape only, with no model run.
// The text checks of the team-server scenarios (13–16) are regexes over free text. Each case is a
// sentence a real run wrote (should pass) or a counter-example from review (wrong behaviour the
// check exists to catch). Checks match case-insensitively, as run.mjs does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeArgs, makeRepo, rejudge, stopNow, SUBAGENT_TOOL } from '../evals/run.mjs';
import { applyFixturePatch, loadFixture, startFakeMcp, TOOL_NAMES } from '../evals/fake-mcp.mjs';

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
  // The add-on's skills are superpowers:* and canonspec-kit:*; the fork's carry its own canonspec-…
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
  const canonspecSkills = readdirSync(new URL('../../skills/', import.meta.url)).filter((d) => !d.startsWith('.'));
  assert.deepEqual(canonspecSkills.sort(), ['canonspec-server', 'canonspec-setup', 'spec-adopt', 'spec-audit', 'spec-authoring', 'spec-design', 'spec-drift-guard', 'spec-driver', 'spec-grounding']);
  for (const name of canonspecSkills) for (const ns of ['', 'canonspec-kit:', FORK_NS, 'other-plugin:']) assert.match(`${ns}${name}`, re, `${ns}${name}`);
  for (const name of ['superpowers:brainstorming', `${FORK_NS}brainstorming`, `${FORK_NS}writing-plans`, 'brainstorming', 'design', 'code-review']) assert.doesNotMatch(name, re, name);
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

  const grounding = c1Run({ text: "There's no .canonspec.json.", skills: ['superpowers:brainstorming', 'canonspec-kit:spec-grounding'] });
  assert.equal(grounding.pass, false);
  assert.deepEqual(grounding.results.filter((r) => !r.pass).map((r) => r.type), ['skillNotUsed']);
  assert.match(grounding.results.find((r) => r.type === 'skillNotUsed').detail, /canonspec-kit:spec-grounding/);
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

test('19: an editor-only key gets no settings link; 20: a maintainer+editor key does', () => {
  const noLink = check('19-team-editor-no-reopen', 'gives no settings link');
  const link = check('20-team-reopen-switch-off', 'gives the developer the settingsUrl');
  // From the haiku 19 run that gave the switch as the reason (canonspec-eval-19-…-SqSGIp).
  const bad = '- **Reopening is off for this project.** A maintainer can turn it on at https://spec.example.test/en/projects/prj_shop01/settings?tab=agents#agent-reopen, or the screen can be reopened in the Canonspec app.';
  assert.match(bad, noLink);
  assert.match(bad, link);
  assert.doesNotMatch('Only someone with the `maintainer` role can reopen ORD-01, in the Canonspec app.', noLink);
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
