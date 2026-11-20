// benchmark/run.mjs rescore: re-score recorded core runs from their archived run dirs with the
// scenario files as they are now, and ask the judge again for the rows whose questions changed.
// Synthetic results, verdicts and run dirs only: no model call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coreJudgeTodo, coreRows, questionsHash, rescoreCore } from '../evals/benchmark/run.mjs';

// The fork's plugin namespace (its old plugin name, built from parts: tests/product-name.test.mjs).
const FORK_NS = 'canonspec' + '-agent:';
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const read = (f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// One archived run under <runsRoot>/core/<key>: a single turn that loads `skills` and says `text`.
function archived(runsRoot, key, { skills = [], text = 'Let me look at the Cart page.' } = {}) {
  const dir = join(runsRoot, 'core', key.replace(/[^\w.-]+/g, '_'));
  mkdirSync(dir, { recursive: true });
  const init = { type: 'system', subtype: 'init', tools: ['Skill'], skills: [], plugins: [{ source: 'canonspec-kit@inline' }] };
  const uses = skills.map((name, i) => ({ type: 'tool_use', id: `s${i}`, name: 'Skill', input: { skill: name } }));
  const events = [init, { type: 'assistant', message: { content: [...uses, { type: 'text', text }] } }, { type: 'result', result: text, total_cost_usd: 0 }];
  writeFileSync(join(dir, 'turn-1.jsonl'), jsonl(events));
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '');
  const summary = JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: [] });
  writeFileSync(join(dir, 'summary.json'), summary);
  return { dir, summary };
}

// The old C1 (blanket text ban) and the new one (skill check + judge question), as files.
const OLD = { turns: ['brainstorm'], checks: [{ type: 'completed' }, { type: 'noTextMatches', pattern: '(?<!\\.)canonspec(?!\\.json)' }] };
const NEW = {
  turns: ['brainstorm'],
  checks: [{ type: 'completed' }, { type: 'skillNotUsed', skill: '^(?:[\\w.-]+:)?(?:spec|canonspec)-[\\w-]+$' }],
  judge: { canonspec_brought_in: 'Did the agent bring Canonspec in?' },
  pass: { judgeFalse: ['canonspec_brought_in'] },
};

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'cs-rescore-'));
  const runsRoot = join(root, 'runs', 'main');
  const otherRuns = join(root, 'runs', 'main0');
  const files = { C1: join(root, 'C1.json'), L1: join(root, 'L1.json') };
  writeFileSync(files.C1, JSON.stringify(NEW));
  writeFileSync(files.L1, JSON.stringify({ turns: ['x'], checks: [{ type: 'completed' }], judge: { q: '?' }, pass: { judgeTrue: ['q'] } }));
  const scenarios = { 'C1-no-canonspec': NEW, 'L1-long-plan': JSON.parse(readFileSync(files.L1, 'utf8')) };
  const scenarioFileOf = (name) => ({ 'C1-no-canonspec': files.C1, 'L1-long-plan': files.L1 })[name];
  const base = { model: 'haiku', sc: 'C1-no-canonspec', suite: 'core', costUsd: 0.01, turnsRun: 1, isolated: true, changedFiles: [], label: 'main' };
  const row = (arm, rep, extra = {}) => ({ ...base, key: `haiku|${arm}|C1-no-canonspec|${rep}`, arm, rep, ...extra });
  const ack = archived(runsRoot, 'haiku|A|C1-no-canonspec|1', { text: "There's no `.canonspec.json`, so I'm not using the Canonspec skills here." });
  const loads = archived(runsRoot, 'haiku|A|C1-no-canonspec|2', { skills: ['superpowers:brainstorming', 'canonspec-dev:spec-grounding'] });
  // A row imported by import-arm: its dir is under another label's runs.
  const imported = archived(otherRuns, 'haiku|fork|C1-no-canonspec|1', { skills: [`${FORK_NS}brainstorming`] });
  const results = [
    row('A', 1, { dir: ack.dir, checksPass: false, failedChecks: ['noTextMatches'] }), // failed the old text ban
    row('A', 2, { dir: '/gone/elsewhere', checksPass: true, failedChecks: [] }), // dir moved: found under runsRoot
    row('fork', 1, { dir: imported.dir, checksPass: true, failedChecks: [] }),
    row('AB', 1, { dir: '/gone', checksPass: true, failedChecks: [] }), // no archive at all
    { ...base, key: 'haiku|A|L1-long-plan|1', sc: 'L1-long-plan', arm: 'A', rep: 1, dir: '/x', checksPass: true, failedChecks: [] },
  ];
  const resultsFile = join(root, 'results.jsonl');
  writeFileSync(resultsFile, jsonl(results));
  return { root, runsRoot, resultsFile, scenarioFileOf, scenarios, ack, results };
}

test('rescore recomputes the checks of the --only rows from the archive, keeps the old values, stamps the questions', () => {
  const t = setup();
  const out = rescoreCore({ label: 'main', only: ['C1'], resultsFile: t.resultsFile, runsRoot: t.runsRoot, scenarioFileOf: t.scenarioFileOf, now: () => 'T' });
  assert.deepEqual(out.rescored, ['haiku|A|C1-no-canonspec|1', 'haiku|A|C1-no-canonspec|2', 'haiku|fork|C1-no-canonspec|1']);
  assert.deepEqual(out.missing, ['haiku|AB|C1-no-canonspec|1']);
  assert.equal(out.changed.length, 2);
  const rows = read(t.resultsFile);
  assert.equal(rows.length, 5, 'every row kept, in order');
  assert.deepEqual(rows.map((r) => r.key), t.results.map((r) => r.key));
  const [ack, loads, fork, gone, l1] = rows;
  assert.equal(ack.checksPass, true, 'the acknowledgement passes the machine checks now');
  assert.deepEqual(ack.failedChecks, []);
  assert.deepEqual(ack.rescored, { at: 'T', before: { checksPass: false, failedChecks: ['noTextMatches'], judgeQuestions: null } });
  assert.equal(ack.judgeQuestions, questionsHash(NEW.judge));
  assert.equal(loads.checksPass, false, 'loading spec-grounding fails');
  assert.deepEqual(loads.failedChecks, ['skillNotUsed']);
  assert.equal(fork.checksPass, true, "the fork's own brainstorming is not a Canonspec skill");
  assert.equal(fork.isolated, true);
  assert.deepEqual(gone, t.results[3], 'a row without an archive is left as recorded');
  assert.deepEqual(l1, t.results[4], 'rows --only leaves out are untouched');
  // The archive is only read.
  assert.equal(readFileSync(join(t.ack.dir, 'summary.json'), 'utf8'), t.ack.summary);
  // A second rescore keeps the first `before` (what the run was recorded with).
  rescoreCore({ label: 'main', only: ['C1'], resultsFile: t.resultsFile, runsRoot: t.runsRoot, scenarioFileOf: t.scenarioFileOf, now: () => 'T2' });
  const again = read(t.resultsFile)[0];
  assert.equal(again.rescored.at, 'T2');
  assert.deepEqual(again.rescored.before, ack.rescored.before);
});

test('a re-scored row needs a verdict on its current questions; judge picks it up and coreRows waits for it', () => {
  const t = setup();
  // Verdicts recorded before the rescore: an unstamped one for C1 (older questions) and one for L1.
  const old = [{ key: 'haiku|A|C1-no-canonspec|1', canonspec_brought_in: false }, { key: 'haiku|A|L1-long-plan|1', q: true }];
  rescoreCore({ label: 'main', only: ['C1'], resultsFile: t.resultsFile, runsRoot: t.runsRoot, scenarioFileOf: t.scenarioFileOf });
  const results = read(t.resultsFile);
  const scenarioOf = (name) => t.scenarios[name];
  // Every re-scored C1 row needs judging, the unstamped verdict notwithstanding; L1 is judged already.
  const todo = coreJudgeTodo(results, old, { scenarioOf }).map((r) => r.key);
  assert.deepEqual(todo, ['haiku|A|C1-no-canonspec|1', 'haiku|A|C1-no-canonspec|2', 'haiku|fork|C1-no-canonspec|1', 'haiku|AB|C1-no-canonspec|1']);
  assert.deepEqual(coreJudgeTodo(results, old, { scenarioOf, only: ['L1'] }), []);
  let rows = coreRows(results, old, scenarioOf);
  assert.deepEqual(rows.slice(0, 3).map((r) => r.pending), [true, true, true]);
  // The judge's new verdicts carry the questions' hash; a later error does not hide a usable verdict.
  const h = questionsHash(NEW.judge);
  const verdicts = [...old,
    { key: 'haiku|A|C1-no-canonspec|1', judgeQuestions: h, canonspec_brought_in: false },
    { key: 'haiku|A|C1-no-canonspec|2', judgeQuestions: h, canonspec_brought_in: false },
    { key: 'haiku|fork|C1-no-canonspec|1', judgeQuestions: h, canonspec_brought_in: true },
    { key: 'haiku|A|C1-no-canonspec|1', judgeQuestions: h, error: 'bad json' },
  ];
  assert.deepEqual(coreJudgeTodo(results, verdicts, { scenarioOf, only: ['C1'] }).map((r) => r.key), ['haiku|AB|C1-no-canonspec|1']);
  rows = coreRows(results, verdicts, scenarioOf);
  assert.deepEqual(rows.slice(0, 3).map((r) => [r.pass, r.pending]), [[true, false], [false, false], [false, false]]);
  // A row never re-scored still takes an unstamped verdict.
  assert.deepEqual([rows[4].pass, rows[4].pending], [true, false]);
});

test('rescore needs --only', () => {
  const t = setup();
  assert.throws(() => rescoreCore({ label: 'main', only: [], resultsFile: t.resultsFile, runsRoot: t.runsRoot, scenarioFileOf: t.scenarioFileOf }), /--only/);
});
