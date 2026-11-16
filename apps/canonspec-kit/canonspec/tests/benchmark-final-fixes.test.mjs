// Final review fixes for the benchmark harness: labels and arm hashes, isolation, --only, multiple
// comparisons, and the smaller items. Synthetic rows, fake transcripts and local git repositories
// only: nothing here starts a model or a harness CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJsonl, claudeChildEnv, infraFailure } from '../evals/lib/runs.mjs';
import { blindText, blindRun } from '../evals/lib/judge.mjs';

const tmp = (label) => mkdtempSync(join(tmpdir(), `cs-final-${label}-`));

// ---- E5: a truncated JSONL line is skipped with a warning ------------------------------------------

test('readJsonl skips a line that does not parse and warns, instead of throwing', () => {
  const dir = tmp('jsonl');
  const f = join(dir, 'results.jsonl');
  writeFileSync(f, '{"key":"a"}\n{"key":"b"}\n{"key":"c","cost');
  const warned = [];
  assert.deepEqual(readJsonl(f, { warn: (m) => warned.push(m) }).map((r) => r.key), ['a', 'b']);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /results\.jsonl:3/);
  assert.deepEqual(readJsonl(join(dir, 'missing.jsonl')), []);
});

test('every results/verdicts reader goes through readJsonl', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['benchmark/run.mjs', 'experiments/trial-fixes/ab.mjs', 'experiments/design-context/run-ab.mjs', 'experiments/design-context/judge.mjs', 'experiments/design-iteration/ab.mjs', 'experiments/anchor-review/ab.mjs']) {
    const src = readFileSync(new URL(`../evals/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /readFileSync\([^)]*\)\.split\('\\n'\)\.filter\(Boolean\)\.map\(\(l\) => JSON\.parse\(l/, `${f} still parses a JSONL file without readJsonl`);
    assert.match(src, /readJsonl/, f);
  }
});

// ---- B: config isolation passes through ------------------------------------------------------------

test('claudeChildEnv keeps CLAUDE_CONFIG_DIR and CLAUDE_CODE_OAUTH_TOKEN, strips the other CLAUDE_* vars', () => {
  const env = claudeChildEnv({ PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CONFIG_DIR: '/tmp/cfg', CLAUDE_CODE_OAUTH_TOKEN: 'tok', CLAUDE_PROJECT_DIR: '/x' }, { SPEC_TOOL_KEY: 'k' });
  assert.deepEqual(env, { PATH: '/bin', CLAUDE_CONFIG_DIR: '/tmp/cfg', CLAUDE_CODE_OAUTH_TOKEN: 'tok', SPEC_TOOL_KEY: 'k' });
  assert.deepEqual(claudeChildEnv({ CLAUDECODE: '1' }), {});
});

test('every claude child process (runs and judges) uses claudeChildEnv', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['run.mjs', 'lib/judge.mjs', 'experiments/trial-fixes/ab.mjs', 'experiments/design-context/judge.mjs', 'experiments/design-iteration/ab.mjs', 'experiments/anchor-review/ab.mjs']) {
    const src = readFileSync(new URL(`../evals/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /startsWith\('CLAUDE_'\)\) delete/, `${f} strips CLAUDE_* by hand`);
    assert.match(src, /claudeChildEnv\(/, f);
  }
});

// ---- E8: infraFailure ignores the agent's own words ------------------------------------------------

const initEv = { type: 'system', subtype: 'init', tools: [], plugins: [] };
const turn = (events, extra = {}) => ({ code: 0, signal: null, stderr: '', events, ...extra });

test('infraFailure reads stderr, errors[] and error results, not the final text of the agent', () => {
  // Scenario 5/9 style: the agent reports the spec server's 500, and the turn fails for another reason.
  assert.equal(infraFailure([turn([initEv, { type: 'result', is_error: false, result: 'The spec server returned 500 (ECONNRESET); I stopped.' }], { code: 1 })]), null);
  assert.equal(infraFailure([turn([initEv, { type: 'result', is_error: true, subtype: 'error_max_turns', result: '' }], { code: 1 })]), null);
  // The CLI's own error payloads still count.
  assert.match(infraFailure([turn([initEv, { type: 'result', is_error: true, result: 'API Error: 500 {"type":"api_error"}' }], { code: 1 })]), /500/);
  assert.match(infraFailure([turn([initEv, { type: 'result', is_error: true, subtype: 'error_during_execution', errors: ['overloaded_error'] }], { code: 1 })]), /overloaded/);
  assert.match(infraFailure([turn([initEv], { code: 1, stderr: 'Error: rate limit reached' })]), /rate limit/);
});

// ---- E6: the judge's blinding is narrow ------------------------------------------------------------

test('blindText keeps ordinary repo paths under hooks/ or skills/ and strips only real plugin namespaces', () => {
  for (const keep of ['/var/T/canonspec-eval-x/repo/src/hooks/useCart.ts', 'src/hooks/useCart.ts', '/r/repo/skills/README.md', 'Canonspec:spec item', 'Canonspec:the server', 'Superpowers:x']) assert.equal(blindText(keep), keep);
  const fork = 'canonspec' + '-agent';
  assert.equal(blindText(`superpowers:brainstorming, canonspec-kit:spec-design, ${fork}:spec-grounding`), 'brainstorming, spec-design, spec-grounding');
  // Plugin dirs outside the default arms root are blinded when given.
  assert.equal(blindText('/data/arms/A/skills/spec-design/SKILL.md', { roots: ['/data/arms/A'] }), '<plugin file>');
  assert.equal(blindText('/data/arms/AB2/x.md', { roots: ['/data/arms/A'] }), '/data/arms/AB2/x.md');
});

test('blindRun takes the plugin dirs from the run\'s summary.json', () => {
  const dir = tmp('blindrun');
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ pluginDirs: ['/opt/my-arms/fork/dist'] }));
  assert.equal(blindRun('Read /opt/my-arms/fork/dist/skills/x/SKILL.md', dir), 'Read <plugin file>');
  const none = tmp('blindrun-none');
  assert.equal(blindRun('Read /opt/my-arms/fork/dist/skills/x/SKILL.md', none), 'Read /opt/my-arms/fork/dist/skills/x/SKILL.md');
  mkdirSync(join(none, 'x'));
});

// ---- B: user-level skills break isolation; E7: setup failures are not recorded; E9: addendumSeen ----

import { checkIsolation, runInfra, addendumSeen, rejudge } from '../evals/run.mjs';
import { userSkillNames } from '../evals/lib/runs.mjs';
import { HEADER } from '../lib/addendum.mjs';

test('checkIsolation fails a session whose init lists a user-level skill', () => {
  const init = { plugins: [{ source: 'superpowers@inline' }, { source: 'canonspec-kit@inline' }], skills: ['superpowers:brainstorming', 'canonspec-kit:spec-design', 'humanizer', 'simplify'] };
  const want = ['superpowers@inline', 'canonspec-kit@inline'];
  assert.equal(checkIsolation(init, want).pass, true);
  assert.equal(checkIsolation(init, want, { userSkills: ['gitnexus-cli'] }).pass, true);
  const r = checkIsolation(init, want, { userSkills: ['humanizer', 'other'] });
  assert.equal(r.pass, false);
  assert.match(r.detail, /user-level skill\(s\) loaded: humanizer/);
  // A plugin's namespaced skill with the same short name is the arm's own.
  assert.equal(checkIsolation(init, want, { userSkills: ['brainstorming'] }).pass, true);
});

test('userSkillNames reads ${CLAUDE_CONFIG_DIR}/skills, directories only', () => {
  const cfg = tmp('cfg');
  mkdirSync(join(cfg, 'skills', 'humanizer'), { recursive: true });
  mkdirSync(join(cfg, 'skills', '.hidden'), { recursive: true });
  writeFileSync(join(cfg, 'skills', 'notes.txt'), 'x');
  assert.deepEqual(userSkillNames({ CLAUDE_CONFIG_DIR: cfg }), ['humanizer']);
  assert.deepEqual(userSkillNames({ CLAUDE_CONFIG_DIR: join(cfg, 'missing') }), []);
});

test('runInfra: an isolation, noSubagent or toolsBlocked failure is a setup failure, not a result', () => {
  const ok = [{ type: 'completed', pass: false }, { type: 'isolated', pass: true }];
  assert.equal(runInfra(null, ok), null, 'an agent failure is a result');
  assert.equal(runInfra('turn 1: usage limit', ok), 'turn 1: usage limit');
  assert.match(runInfra(null, [{ type: 'isolated', pass: false, detail: 'unexpected plugin(s): x@y' }]), /^setup: isolated: unexpected plugin/);
  assert.match(runInfra(null, [{ type: 'isolated', pass: true }, { type: 'noSubagent', pass: false, detail: 'agent-starting tool available: Task' }]), /^setup: noSubagent/);
  assert.match(runInfra(null, [{ type: 'toolsBlocked', pass: false, detail: 'still available: Bash' }]), /^setup: toolsBlocked/);
});

test('addendumSeen: the addendum header anywhere in the stream-json events', () => {
  const marker = 'This repository has .canonspec.json. The Canonspec plugin (canonspec-kit)';
  assert.ok(HEADER.startsWith(marker));
  const hook = { type: 'system', subtype: 'hook_response', output: JSON.stringify({ hookSpecificOutput: { additionalContext: `<canonspec-addendum part="1">\n${HEADER}\n...` } }) };
  assert.equal(addendumSeen([{ events: [initEv, hook] }]), true);
  assert.equal(addendumSeen([{ events: [initEv] }, { events: [{ type: 'user', message: { content: [{ type: 'text', text: HEADER }] } }] }]), true);
  assert.equal(addendumSeen([{ events: [initEv, { type: 'result', result: 'done' }] }]), false);
  assert.equal(addendumSeen([]), null);
  assert.equal(addendumSeen([{ events: [] }]), null);
});

test('rejudge records the init skills, addendumSeen and the plugin dirs in summary.json', async () => {
  const { readFileSync } = await import('node:fs');
  const root = tmp('rejudge');
  const scenarioFile = join(root, 'X1.json');
  writeFileSync(scenarioFile, JSON.stringify({ turns: ['hi'], checks: [{ type: 'completed' }] }));
  const run = join(root, 'run');
  mkdirSync(run);
  const init = { ...initEv, skills: ['superpowers:brainstorming', 'deep-research'], plugins: [{ source: 'canonspec-kit@inline' }] };
  writeFileSync(join(run, 'turn-1.jsonl'), [init, { type: 'result', result: 'done' }].map((e) => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(join(run, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: ['/arms/A'] }));
  const s = rejudge('X1', run, { scenarioFile, userSkills: ['deep-research'] });
  const saved = JSON.parse(readFileSync(join(run, 'summary.json'), 'utf8'));
  assert.deepEqual(saved.skills, ['superpowers:brainstorming', 'deep-research']);
  assert.equal(saved.addendumSeen, false);
  assert.deepEqual(saved.pluginDirs, ['/arms/A']);
  assert.equal(s.results.find((x) => x.type === 'isolated').pass, false);
});
