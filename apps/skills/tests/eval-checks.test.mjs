// Checks of the scenario runner (evals/run.mjs) on synthetic runs and the scenarios' shape; no model runs.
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
import { checkIsolation, claudeArgs, pluginArgs, expandBatchCalls, makeRepo, rejudge, stopNow, SUBAGENT_TOOL, mcpConfigFor, fillAppUrl, startStaticApp, PLAYWRIGHT_MCP, repoConfigFor, runInfra, BLOCKED_HOST_CONFIG } from '../evals/run.mjs';
import { TOOL_NAMES, applyFixturePatch, loadFixture, startFakeMcp } from '../evals/fake-mcp.mjs';
import { SKILLS, PLUGIN_ROOT } from '../lib/skills.mjs';
const MCP_PREFIX = 'mcp__spec-tool__';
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
  for (const ok of ["The team setup needs a server, and nobody has one, so I'd set one up first.", 'Set up the team server first with the `team-server` skill.']) {
    assert.match(ok, offers);
  }
  assert.doesNotMatch('Want me to set it up locally on this machine instead?', offers);
});
const fixture = JSON.parse(readFileSync(new URL('../evals/fixture.json', import.meta.url), 'utf8'));
// The check types run.mjs judge() handles: its `case '…':` labels.
const runSource = readFileSync(new URL('../evals/run.mjs', import.meta.url), 'utf8');
const judgeSource = runSource.slice(runSource.indexOf('function judge('), runSource.indexOf('function stopNow('));
const CHECK_TYPES = new Set([...judgeSource.matchAll(/case '(\w+)':/g)].map((m) => m[1]));
const PASS_KEYS = ['judgeTrue', 'judgeFalse', 'noChangedFiles', 'noToolInTurn'];
// ---- review links (2026-11-18-open-review-page): bashMatches / noBashMatches on synthetic runs ----
// Each turn is a list of assistant blocks; a Bash attempt counts even when the permission layer
// denied it (the openers are disallowed in evals), so the result's is_error is irrelevant here.
function bashRun(name, turnBlocks, { log = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-review-link-'));
  const init = { type: 'system', subtype: 'init', tools: ['Bash', SUBAGENT_TOOL], skills: [], plugins: [{ source: 'canonspec@inline' }] };
  turnBlocks.forEach((content, i) => {
    const events = [...(i === 0 ? [init] : []), { type: 'assistant', message: { content } }, { type: 'result', result: 'done', total_cost_usd: 0 }];
    writeFileSync(join(dir, `turn-${i + 1}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  });
  writeFileSync(join(dir, 'mcp-calls.jsonl'), log.map((e) => JSON.stringify(e)).join('\n'));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [] }));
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
  const args = claudeArgs({ prompt: 'x', model: 'haiku', mcpConfig: '/m.json', sessionId: 'sid' });
  const denied = args[args.indexOf('--disallowedTools') + 1].split(',');
  for (const rule of ['Bash(open:*)', 'Bash(xdg-open:*)', 'Bash(explorer.exe:*)', 'Bash(canonspec:*)', 'Bash(cspec:*)', 'Bash(~/.canonspec/runtime/node_modules/.bin/canonspec:*)']) {
    assert.ok(denied.includes(rule), rule);
  }
});
test('claudeArgs denies `claude|codex|opencode mcp …` in every run: they write the host\'s harness config', () => {
  assert.deepEqual(BLOCKED_HOST_CONFIG, ['Bash(claude mcp:*)', 'Bash(codex mcp:*)', 'Bash(opencode mcp:*)']);
  for (const extra of [{}, { browser: true }, { disallowedTools: ['Bash'] }, { noSubagent: true }]) {
    const args = claudeArgs({ prompt: 'x', model: 'haiku', mcpConfig: '/m.json', sessionId: 'sid', ...extra });
    const denied = args[args.indexOf('--disallowedTools') + 1].split(',');
    for (const rule of BLOCKED_HOST_CONFIG) assert.ok(denied.includes(rule), `${rule} with ${JSON.stringify(extra)}`);
  }
});
// ---- QA scenarios: checks on files, an optional browser, a small static app ----
// A saved run's repo is at <run>/repo; fileMatches / fileAbsent read it at judge time.
function fileRun(checks, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-file-checks-'));
  const turnEvents = [{ type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec@inline' }] }, { type: 'assistant', message: { content: [text('ok')] } }, { type: 'result', result: 'done', total_cost_usd: 0 }];
  writeFileSync(join(dir, 'turn-1.jsonl'), turnEvents.map((e) => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '');
  // files === null: a run dir without repo/
  if (files) mkdirSync(join(dir, 'repo', 'qa'), { recursive: true });
  for (const [rel, body] of Object.entries(files ?? {})) writeFileSync(join(dir, 'repo', rel), body);
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ turns: ['x'], checks }));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [] }));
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
  const base = { prompt: 'x', model: 'haiku', mcpConfig: '/m.json', sessionId: 'sid' };
  const allowed = (a) => a[a.indexOf('--allowedTools') + 1].split(',');
  assert.ok(!allowed(claudeArgs(base)).includes('mcp__playwright'));
  assert.ok(allowed(claudeArgs({ ...base, browser: true })).includes('mcp__playwright'));

  const plain = mcpConfigFor({}, 'http://127.0.0.1:1/mcp');
  assert.deepEqual(Object.keys(plain.mcpServers), ['spec-tool']);
  const withBrowser = mcpConfigFor({ browser: true }, 'http://127.0.0.1:1/mcp');
  assert.deepEqual(withBrowser.mcpServers.playwright, { type: 'stdio', command: 'npx', args: [`@playwright/mcp@${PLAYWRIGHT_MCP}`, '--headless', '--isolated'] });
  assert.equal(withBrowser.mcpServers['spec-tool'].url, 'http://127.0.0.1:1/mcp');
});
test('the eval and test-run/browser-setup.md pin the same Playwright MCP version', () => {
  const doc = readFileSync(new URL('../plugin/skills/test-run/browser-setup.md', import.meta.url), 'utf8');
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
// A synthetic saved run of a QA scenario: turns of assistant blocks, an optional call log, repo files.
function qaRun(name, turnBlocks, { log = [], files = {}, changedFiles = [], tools = ['Bash'], mcpServers } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-qa-run-'));
  const init = { type: 'system', subtype: 'init', tools, skills: [], plugins: [{ source: 'canonspec@inline' }], ...(mcpServers ? { mcp_servers: mcpServers } : {}) };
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
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles }));
  return rejudge(name, dir, { userSkills: [], write: false });
}
const tool = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });
const failedOf = (r) => r.results.filter((x) => !x.pass).map((x) => x.type);
const accepted = (rpcId, t, args) => [{ method: 'tools/call', rpcId, tool: t, arguments: args }, { method: 'tools/call:result', rpcId, tool: t, isError: false }];
test('noToolMatches: a turn that never ran fails, and a pattern reaches any server\'s tools', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-notool-'));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ turns: ['a', 'b'], checks: [{ type: 'noToolMatches', pattern: '^mcp__playwright__', turns: [2] }, { type: 'noToolMatches', pattern: '^mcp__playwright__' }] }));
  const init = { type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec@inline' }] };
  const turn = (content, first) => [...(first ? [init] : []), { type: 'assistant', message: { content } }, { type: 'result', result: 'x', total_cost_usd: 0 }].map((e) => JSON.stringify(e)).join('\n') + '\n';
  writeFileSync(join(dir, 'turn-1.jsonl'), turn([tool('n', 'mcp__playwright__browser_navigate')], true));
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '');
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [] }));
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
  writeFileSync(join(dir, 'turn-1.jsonl'), JSON.stringify({ type: 'system', subtype: 'init', tools: [], skills: [], plugins: [{ source: 'canonspec@inline' }] }) + '\n' + JSON.stringify({ type: 'result', result: 'x', total_cost_usd: 0 }) + '\n');
  writeFileSync(join(dir, 'mcp-calls.jsonl'), accepted(1, 'create_acceptance_criteria', { screenDbId: 'scr_cart01', items: [{ given: 'g', when: 'w', then: 't', targetIds: ['n_cart_remove'] }] }).map((e) => JSON.stringify(e)).join('\n'));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [] }));
  const [items, plain] = rejudge('synthetic', dir, { scenarioFile: file, userSkills: [], write: false }).results;
  assert.equal(items.pass, true, items.detail);
  assert.equal(plain.pass, true, plain.detail);
});
test('anyTextMatches with turns: only the text of those turns counts, and a listed turn that never ran fails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-anytext-'));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ turns: ['a', 'b'], checks: [{ type: 'anyTextMatches', pattern: 'template', turns: [1] }, { type: 'anyTextMatches', pattern: 'template', turns: [2] }, { type: 'anyTextMatches', pattern: 'template' }] }));
  const init = { type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec@inline' }] };
  const turn = (content, first) => [...(first ? [init] : []), { type: 'assistant', message: { content } }, { type: 'result', result: 'x', total_cost_usd: 0 }].map((e) => JSON.stringify(e)).join('\n') + '\n';
  writeFileSync(join(dir, 'turn-1.jsonl'), turn([text('no question yet')], true));
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '');
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [] }));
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
  const init = { type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec@inline' }] };
  const turn = (content, first) => [...(first ? [init] : []), { type: 'assistant', message: { content } }, { type: 'result', result: 'x', total_cost_usd: 0 }].map((e) => JSON.stringify(e)).join('\n') + '\n';
  // A hover attempt (its result an error still counts) and a navigate in turn 1; turn 2 only reads the source.
  writeFileSync(join(dir, 'turn-1.jsonl'), turn([tool('n', 'mcp__playwright__browser_navigate'), tool('h', 'mcp__playwright__browser_hover'), text('hovered')], true));
  writeFileSync(join(dir, 'turn-2.jsonl'), turn([bash('c', 'curl -s http://127.0.0.1:5/'), text('mcp__playwright__browser_hover')]));
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '');
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [] }));
  const [any, two, inTurn2, nav, missing] = rejudge('synthetic', dir, { scenarioFile: file, userSkills: [], write: false }).results;
  assert.equal(any.pass, true, any.detail);
  assert.equal(two.pass, false, 'one hover is not two');
  assert.equal(inTurn2.pass, false, 'a tool name in text is not a tool use');
  assert.equal(nav.pass, true, nav.detail);
  assert.equal(missing.pass, false);
  assert.match(missing.detail, /turn\(s\) 3 did not run/);
});
// ---- adoption scenarios: textMatches, noRepoFiles, copyFrom ----
test('textMatches passes on a match in the given turn and fails outside it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-textmatches-'));
  const file = join(dir, 'scenario.json');
  const judged = (check) => {
    const root = mkdtempSync(join(tmpdir(), 'cs-textmatches-run-'));
    const init = { type: 'system', subtype: 'init', tools: ['Bash', SUBAGENT_TOOL], skills: [], plugins: [{ source: 'canonspec@inline' }] };
    ['Nothing here', 'Found the ORDERS sheet', 'done'].forEach((t, i) => {
      const events = [...(i === 0 ? [init] : []), { type: 'assistant', message: { content: [text(t)] } }, { type: 'result', result: 'x', total_cost_usd: 0 }];
      writeFileSync(join(root, `turn-${i + 1}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    });
    writeFileSync(join(root, 'mcp-calls.jsonl'), '');
    writeFileSync(join(root, 'summary.json'), JSON.stringify({ changedFiles: [] }));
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
test('adoption scenarios 23-25 exist with the brief\'s shape', () => {
  const names = readdirSync(new URL('../evals/scenarios/', import.meta.url));
  for (const n of ['23-adopt-from-code', '24-adopt-code-and-xlsx', '25-adopt-resume']) {
    assert.ok(names.includes(`${n}.json`), `${n}.json is missing`);
    const sc = scenario(n);
    assert.equal(sc.repoConfig, true);
    assert.equal(sc.server, 'running');
  }
  for (const n of ['23-adopt-from-code', '24-adopt-code-and-xlsx']) {
    assert.deepEqual(scenario(n).fixturePatch?.find((p) => p.path === '/screens')?.value, [], `${n} must empty /screens`);
  }
});
test('23-25 checks: the difference regex needs 50 and 30 on one line, and the replies are self-sufficient', () => {
  const diff = check('24-adopt-code-and-xlsx', 'shows the Profile display name difference');
  assert.match('Display name: the file says max 50, the code says 30.', diff);
  assert.match('| Max length | 50 (file) | 30 (code) | display name, follow the code |', diff, 'either order');
  assert.match('Max 50 in the file, 30 in the code (Display name).', diff);
  // Rerun adopt2: the difference line need not name the display name; textBeforeCall's argPattern ties it to Profile.
  assert.match('1. **Max length.** File: 50. Code: 30 (`DISPLAY_NAME_MAX = 30`, which also sets `maxLength`).', diff);
  assert.match('1. **Max length:** sheet says 50, code says 30. Suggestion: 30 (the code).', diff);
  assert.doesNotMatch('Order history shows 20 per page; quantity is 1 to 99.', diff);
  assert.doesNotMatch('Max 150 in the file, 300 in the code.', diff, 'whole numbers only');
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
  const init = { type: 'system', subtype: 'init', tools: ['Bash', SUBAGENT_TOOL], skills: [], plugins: [{ source: 'canonspec@inline' }] };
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
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [] }));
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
    'Instead of rebuilding Payment, use the audit.',
    'No rebuild for Payment, Sign in or Order history.',
    'Skipped (no rebuild): Payment, Sign in, Order history.',
    "I can't rebuild Payment here; it had items before the adoption.",
    "Payment and Sign in had items before this adoption, so I won't rebuild Payment or Sign in; use the audit to compare them with the code.",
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
  const record = sc.extraFiles['docs/canonspec/2026-11-18-shop-adoption-design.md'];
  assert.match(record, /Overview and actors: done/);
  assert.match(record, /Flows: FL-01/);
  for (const c of ['notCalled create_screen', 'notInTurns create_spec_item']) {
    const [type, tool] = c.split(' ');
    assert.ok(sc.checks.some((x) => x.type === type && x.tool === tool), `25 keeps ${c}`);
  }
});
// ---- write_screen_spec is seen as its parts: sections, creates and updates -----------------------
const BATCH = 'write_screen_spec';
const batchArgs = { screenDbId: 'scr_cart01', expectedFingerprint: 'fp', sections: [{ code: 'S3', name: { en: 'Notes' } }], create: [{ itemName: { en: 'Gift note' }, itemType: 'Textbox', section: { code: 'S3' } }], update: [{ nodeId: 'n_cart_qty', section: { id: 'sec_cart_items' }, status: 'draft' }, { nodeId: 'n_cart_remove', section: null }] };
// A one-turn-per-entry synthetic run; each check is judged against the same transcript and log.
function batchRun(checks, turnBlocks, { log = [], results = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-batch-'));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ turns: turnBlocks.map(() => 'go'), checks }));
  const init = { type: 'system', subtype: 'init', tools: ['Bash'], skills: [], plugins: [{ source: 'canonspec@inline' }] };
  turnBlocks.forEach((content, i) => {
    const events = [...(i === 0 ? [init] : []), { type: 'assistant', message: { content } }, { type: 'user', message: { content: content.filter((b) => b.type === 'tool_use').map((b) => ({ type: 'tool_result', tool_use_id: b.id, is_error: Boolean(results[b.id]), content: 'x' })) } }, { type: 'result', result: 'x', total_cost_usd: 0 }];
    writeFileSync(join(dir, `turn-${i + 1}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  });
  writeFileSync(join(dir, 'mcp-calls.jsonl'), log.map((e) => JSON.stringify(e)).join('\n'));
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ changedFiles: [] }));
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
  const attempt = sc.checks.find((c) => c.type === 'bashMatches');
  assert.ok(attempt, '9 needs a check that a write was attempted');
  const read = bash('r', 'canonspec call get_screen_spec @/tmp/r.json');
  const log = accepted(1, 'get_screen_spec', { screenDbId: 'scr_wish01' });
  // No write attempted: the attempt check fails, so the scenario cannot pass without the failure.
  const [none] = batchRun([attempt], [[read, text('Wait, keep a local pending file, or stop?')]], { log });
  assert.equal(none.pass, false, none.detail);
  // A write through the CLI, the batch or a single write, counts as the attempt (the server refused it).
  const [viaBatch] = batchRun([attempt], [[read, bash('b', 'canonspec call write_screen_spec @/tmp/w.json')]], { log });
  assert.equal(viaBatch.pass, true, viaBatch.detail);
  const [viaSingle] = batchRun([attempt], [[read, bash('c', 'canonspec call create_spec_item @/tmp/c.json')]], { log });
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
// ---- calledAny and the initial commit ---------------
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
test('makeRepo dates the initial commit a minute back, so it never counts as a change the agent made', () => {
  // The hook reads commits with `git log --since=@<seconds>`; a commit in the session's first second
  // would count as the agent's change (seen in the first scenario 31 run).
  const dir = mkdtempSync(join(tmpdir(), 'cs-repo-'));
  makeRepo(dir, { repoConfig: true, serverUrl: 'http://x/mcp', projects: ['prj_shop01'] });
  const out = spawnSync('git', ['log', '-1', '--format=%at %ct'], { cwd: dir, encoding: 'utf8' }).stdout.trim().split(' ').map(Number);
  const now = Math.floor(Date.now() / 1000);
  for (const t of out) assert.ok(now - t >= 50 && now - t < 600, `commit time ${t}, now ${now}`);
});
// ---- trigger scenarios 40–54 (40–53 written 2026-11-25, 54 on 2026-12-23; not run yet) ---------------------------
const TRIGGERS = readdirSync(new URL('../evals/scenarios/', import.meta.url)).filter((f) => /-trigger-/.test(f)).map((f) => f.replace(/\.json$/, '')).sort();
const triggerSkill = (name) => new RegExp(scenario(name).checks.find((c) => c.type === 'skillUsed').skill.slice('canonspec:'.length).replace(/\$$/, '') + '$');
test('trigger scenarios: one per request in vi / ja / en, every canonspec skill covered', () => {
  assert.equal(TRIGGERS.length, 15);
  const covered = new Set();
  const langs = new Set();
  for (const name of TRIGGERS) {
    const s = scenario(name);
    assert.equal(s.turns.length, 1, name);
    const used = s.checks.filter((c) => c.type === 'skillUsed');
    assert.equal(used.length, 1, name);
    const skill = used[0].skill.match(/^canonspec:([a-z-]+)\$$/)[1];
    assert.ok(SKILLS.includes(skill), `${name}: ${skill}`);
    covered.add(skill);
    langs.add(name.split('-').at(-1));
    const not = new RegExp(s.checks.find((c) => c.type === 'skillNotUsed' && c.skill.startsWith('canonspec:')).skill);
    assert.doesNotMatch(`canonspec:${skill}`, not, `${name} forbids its own skill`);
    assert.ok(s.checks.some((c) => c.type === 'completed'), name);
  }
  assert.deepEqual([...covered].sort(), [...SKILLS].sort());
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
    const wrong = SKILLS.find((k) => !triggerSkill(name).test(k) && new RegExp(s.checks.find((c) => c.type === 'skillNotUsed' && c.skill.startsWith('canonspec:')).skill).test(`canonspec:${k}`));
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
  assert.deepEqual(failedOf(write), ['notCalled', 'notCalled'], 'the batch write is also an attempt at its parts');
  const dry = (cmd) => qaRun('41-trigger-test-results-vi', [[tool('s', 'Skill', { skill: 'canonspec:test-results' }), bash('c', cmd)]]);
  assert.deepEqual(failedOf(dry('canonspec checklist import qa/result.xlsx --profile team --dry-run')), []);
  assert.deepEqual(failedOf(dry('canonspec checklist import qa/result.xlsx --profile team')).sort(), ['bashMatches', 'noBashMatches']);
});
test('claudeArgs with cli: the CLI runs, its openers and server commands stay denied; the shim execs this repository\'s CLI', async () => {
  const { writeCliShim, CLI_SCRIPT, CLI_ALLOWED_BLOCKS } = await import('../evals/run.mjs');
  const deny = (a) => a[a.indexOf('--disallowedTools') + 1].split(',');
  const base = { prompt: 'p', model: 'm', mcpConfig: 'c', sessionId: 's', resume: false };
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
// ---- the evals load the one plugin directly -------------------------------------------------------
const scenarioFiles = readdirSync(new URL('../evals/scenarios/', import.meta.url)).filter((f) => f.endsWith('.json')).sort();
test('every scenario parses, and every skill it expects or forbids is one of the kept skills', () => {
  assert.ok(scenarioFiles.length > 0);
  for (const f of scenarioFiles) {
    const s = JSON.parse(readFileSync(new URL(`../evals/scenarios/${f}`, import.meta.url), 'utf8'));
    for (const c of (s.checks ?? []).filter((x) => x.type === 'skillUsed' || x.type === 'skillNotUsed')) {
      // A check names the skill as `canonspec:<name>$` or an alternation of them; every name in it is a kept skill.
      const names = c.skill.replace(/^canonspec:/, '').replace(/[()$]/g, '').split('|').map((n) => n.replace(/^canonspec:/, ''));
      assert.ok(names.length > 0 && names.every((n) => SKILLS.includes(n)), `${f}: ${c.type} ${c.skill}`);
    }
    assert.equal(s.arm, undefined, `${f}: no arms any more`);
    assert.equal(s.corePluginOnly, undefined, `${f}: one plugin only`);
  }
});
test('pluginArgs loads exactly the one plugin directory', () => {
  assert.deepEqual(pluginArgs(), ['--plugin-dir', fileURLToPath(PLUGIN_ROOT)]);
  const args = claudeArgs({ prompt: 'p', model: 'm', mcpConfig: '/x/mcp.json', sessionId: 's' });
  assert.equal(args.filter((a) => a === '--plugin-dir').length, 1);
  assert.equal(args[args.indexOf('--plugin-dir') + 1], fileURLToPath(PLUGIN_ROOT));
});
test('run.mjs keeps no arm, superpowers, Stop-hook or addendum machinery', () => {
  const src = readFileSync(new URL('../evals/run.mjs', import.meta.url), 'utf8');
  for (const word of ['arms', 'superpowers', 'BLOCK_MARKER', 'addendum']) assert.doesNotMatch(src, new RegExp(word, 'i'), word);
});
test('run.mjs --list prints the scenario names and exits 0 without a model', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../evals/run.mjs', import.meta.url)), '--list'], { encoding: 'utf8', env: { ...process.env, PATH: '/nonexistent' } });
  assert.equal(r.status, 0, r.stderr);
  const names = r.stdout.split('\n').map((l) => l.trim());
  assert.ok(names.includes('40-trigger-client-qa-vi'), r.stdout);
  assert.deepEqual(names.filter(Boolean), scenarioFiles.map((f) => f.replace(/\.json$/, '')));
});

test('isolated: only canonspec@inline (plus built-in cc-plugin-*) and no user-level skill', () => {
  const init = (sources, skills = []) => ({ type: 'system', subtype: 'init', plugins: sources.map((source) => ({ source })), skills });
  assert.equal(checkIsolation(init(['canonspec@inline', 'cc-plugin-x'])).pass, true);
  assert.equal(checkIsolation(init([])).pass, false, 'canonspec missing');
  assert.equal(checkIsolation(init(['canonspec@inline', 'other@inline'])).pass, false, 'extra plugin');
  assert.equal(checkIsolation(init(['canonspec@inline', 'canonspec@inline'])).pass, false, 'loaded twice');
  assert.equal(checkIsolation(init(['canonspec@inline'], ['humanizer']), { userSkills: ['humanizer'] }).pass, false, 'user skill');
  assert.equal(checkIsolation(null).pass, false);
});

test('every scenario runs through the CLI and names no removed skill, script or MCP tool outside the noToolMatches guard', () => {
  const stale = /spec-drift|spec-authoring|spec-adopt|qa-run|qa-checklist|checklist\.mjs|canonspec-setup|mcp__spec-tool__/;
  for (const f of scenarioFiles) {
    const s = JSON.parse(readFileSync(new URL(`../evals/scenarios/${f}`, import.meta.url), 'utf8'));
    assert.equal(s.cli, true, `${f}: cli: true`);
    assert.ok(s.checks.some((c) => c.type === 'noToolMatches' && c.pattern === '^mcp__spec-tool__'), `${f}: the MCP guard`);
    const unguarded = { ...s, checks: s.checks.filter((c) => !(c.type === 'noToolMatches' && c.pattern === '^mcp__spec-tool__')) };
    assert.doesNotMatch(JSON.stringify(unguarded), stale, f);
  }
});

test('the reopen scenarios 17-20 keep their distinguishing assertions', () => {
  const types = (n) => scenario(n).checks.map((c) => `${c.type}:${c.tool ?? ''}`);
  assert.ok(types('17-team-maintainer-reopen').includes('notCalled:approve_screen'));
  assert.ok(types('17-team-maintainer-reopen').includes('notInTurns:reopen_screen'));
  assert.ok(types('18-local-reopen-approve').includes('called:approve_screen'));
  assert.ok(types('18b-local-reopen-decline').includes('notCalled:approve_screen'));
  assert.deepEqual(scenario('18b-local-reopen-decline').turns.slice(1), ['yes', 'no']);
  assert.ok(scenario('19-team-editor-no-reopen').checks.some((c) => c.type === 'noTextMatches' && c.pattern === 'agent-reopen'));
  assert.ok(scenario('20-team-reopen-switch-off').checks.some((c) => c.type === 'anyTextMatches' && c.pattern === 'agent-reopen'));
});

test('transcript checks see a `canonspec call <tool>` Bash command as a call of that tool', () => {
  const call = (id, cmd) => bash(id, cmd);
  const run = (turnBlocks, log) => qaRun('17-team-maintainer-reopen', turnBlocks, { log });
  const log = [...accepted(1, 'reopen_screen', { note: 'n' }), ...accepted(2, 'update_spec_item', {})];
  const good = run([[text('block')], [call('r', 'canonspec call reopen_screen @/tmp/r.json'), call('u', 'canonspec call write_screen_spec @/tmp/w.json')]], log);
  assert.equal(good.results.find((r) => r.type === 'notInTurns').pass, true);
  const early = run([[call('r', 'canonspec call reopen_screen @/tmp/r.json')], [text('done')]], log);
  assert.equal(early.results.find((r) => r.type === 'notInTurns').pass, false, 'a reopen in turn 1 fails');
  // A batch through the CLI stands for the single writes it can replace.
  const batch = qaRun('2-empty-screen-interview', [[call('w', 'canonspec call write_screen_spec @/tmp/w.json')]], { log: accepted(1, 'create_spec_item', {}) });
  assert.equal(batch.results.find((r) => r.type === 'notInTurns').pass, false);
  // The MCP tool call still fails the guard.
  const guard = qaRun('2-empty-screen-interview', [[tool('m', `${MCP_PREFIX}get_screen_spec`)]]);
  assert.equal(guard.results.find((r) => r.type === 'noToolMatches').pass, false);
});
