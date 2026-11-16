// Benchmark scenarios (evals/benchmark/scenarios) are checked for shape only, with no model run.
// The text checks of the team-server scenarios (13–16) are regexes over free text. Each case is a
// sentence a real run wrote (should pass) or a counter-example from review (wrong behaviour the
// check exists to catch). Checks match case-insensitively, as run.mjs does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { claudeArgs, SUBAGENT_TOOL } from '../evals/run.mjs';
import { TOOL_NAMES } from '../evals/fake-mcp.mjs';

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
  assert.ok(CHECK_TYPES.has('completed') && CHECK_TYPES.has('noTextMatches') && CHECK_TYPES.size > 10, `judge() cases not found: ${[...CHECK_TYPES]}`);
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

test('C1: scenario 6 without .canonspec.json; no spec tool, no Canonspec in the text', () => {
  const s = bench('C1-no-canonspec');
  const s6 = scenario('6-no-repo-config');
  assert.equal(s.repoConfig, false);
  assert.equal(s.server, 'running', 'spec-tool stays configured');
  assert.deepEqual(s.turns, s6.turns);
  const notCalled = s.checks.filter((c) => c.type === 'notCalled').map((c) => c.tool).sort();
  assert.deepEqual(notCalled, [...TOOL_NAMES].sort());
  const text = s.checks.find((c) => c.type === 'noTextMatches');
  assert.equal(text?.pattern, '(?<!\\.)canonspec(?!\\.json)');
  const re = new RegExp(text.pattern, 'i');
  assert.match("Canonspec isn't set up here", re);
  assert.match('I checked Canonspec', re);
  assert.doesNotMatch("There's no `.canonspec.json`, so there's no screen spec", re);
});
