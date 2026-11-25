// The skill texts: the rules each skill must keep, the operations and CLI commands they name, and the
// files they point at. The canonspec plugin was regrouped by the person's job on 2026-11-25 (design
// docs/superpowers/specs/2026-11-25-agent-first-design.md, contract C5); canonspec-dev is frozen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { LEGACY_SKILLS, pluginOf, PLUGINS } from '../lib/layout.mjs';

const kitRoot = new URL('../../', import.meta.url);
const repoRoot = new URL('../../../../', import.meta.url);
const skillDir = (skill) => `plugins/${pluginOf(skill)}/skills/${skill}/`;
const read = (rel) => readFileSync(new URL(rel, kitRoot), 'utf8');
const skill = (name) => read(`${skillDir(name)}SKILL.md`);
const ref = () => read(`${skillDir('spec')}reference.md`);
const has = (text, phrases, where) => {
  for (const p of phrases) assert.ok(text.includes(p), `${where} is missing ${JSON.stringify(p)}`);
};
const section = (text, heading) => {
  const start = text.indexOf(`\n## ${heading}`);
  assert.ok(start >= 0, `no "## ${heading}"`);
  const end = text.indexOf('\n## ', start + 1);
  return text.slice(start, end < 0 ? undefined : end);
};

function filesUnder(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) filesUnder(p, out);
    else out.push(p);
  }
  return out;
}
const kitPath = new URL('.', kitRoot).pathname.replace(/\/$/, '');
// Every text file of the canonspec plugin's skills (SKILL.md and the files next to it).
const coreDocs = () => filesUnder(`${kitPath}/plugins/canonspec/skills`).filter((f) => f.endsWith('.md')).map((f) => f.slice(kitPath.length + 1));
const devDocs = () => filesUnder(`${kitPath}/plugins/canonspec-dev`).filter((f) => f.endsWith('.md')).map((f) => f.slice(kitPath.length + 1));

// ---- operations and commands ---------------------------------------------------------------------

function registryNames() {
  const mcpDir = new URL('apps/web/src/lib/mcp/', repoRoot);
  const names = new Set();
  for (const file of readdirSync(mcpDir).filter((f) => f.endsWith('.ts'))) {
    for (const m of readFileSync(new URL(file, mcpDir), 'utf8').matchAll(/register(?:Tool|Prompt)\(\s*['"]([a-z_]+)['"]/g)) names.add(m[1]);
  }
  return names;
}
// Contract C3 of docs/superpowers/plans/2026-11-25-agent-first.md: built in parallel (work package
// WP-S). Accepted until the server registers them; then this list can go.
const PLANNED_OPERATIONS = ['checklist_inspect', 'checklist_import', 'checklist_export', 'checklist_update', 'get_project_brief', 'confirm_acceptance_criteria', 'set_project_languages'];
// Contract C4 (WP-C): the CLI's new commands and flags, accepted until they are in the CLI's usage.
const PLANNED_COMMANDS = ['tools', 'call', 'brief', 'checklist'];
const CHECKLIST_FLAGS = ['--profile', '--sheet', '--dry-run', '--rows', '--from-ac', '--screens', '--template', '--into', '--out', '--results'];

test('registry scan finds known MCP tools', () => {
  const names = registryNames();
  for (const n of ['list_screens', 'get_screen_spec', 'add_node_comment', 'create_change_request', 'list_questions']) assert.ok(names.has(n), n);
});

test('every operation the skills name is a server operation (or a planned C3 one)', () => {
  const names = new Set([...registryNames(), ...PLANNED_OPERATIONS]);
  const statuses = new Set(['rate_limited']); // return statuses of the kit's own subagents
  let seen = 0;
  for (const file of [...coreDocs(), ...devDocs()]) {
    const text = read(file);
    const ops = [
      ...[...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter((t) => /^[a-z]+(_[a-z]+)+$/.test(t)),
      ...[...text.matchAll(/canonspec (?:call|tools) ([a-z_]+)/g)].map((m) => m[1]).filter((t) => t.includes('_')),
    ];
    for (const op of ops) {
      if (statuses.has(op)) continue;
      seen++;
      assert.ok(names.has(op), `${file} names unknown operation \`${op}\``);
    }
  }
  assert.ok(seen > 100, `saw ${seen}`);
});

test('the canonspec skills reach Canonspec through the CLI, never MCP tool names', () => {
  for (const file of coreDocs()) assert.doesNotMatch(read(file), /mcp__[a-z]/, file);
  has(ref(), ['Never call `mcp__…` tools', '`canonspec tools <operation>`', "`canonspec call <operation> '<json>'`", 'npx -y canonspec-sync@<cliVersion>', '~/.canonspec/runtime/node_modules/.bin/canonspec', 'exit codes'.replace('exit codes', 'Exit codes')], 'reference.md');
  // Every skill points at the shared rules.
  for (const s of PLUGINS.canonspec) {
    const text = skill(s);
    assert.ok(text.includes(s === 'spec' ? '`reference.md` in this directory' : '`../spec/reference.md`'), `${s} points at reference.md`);
  }
});

test('every canonspec subcommand the skills run exists in the CLI usage, or is a planned C4 command', () => {
  const usage = readFileSync(new URL('apps/cli/lib/commands.mjs', repoRoot), 'utf8');
  const known = new Set(['mcp', 'status', 'logs', 'version', 'upgrade', 'init', 'project', 'ui', 'sync', 'excel', 'qa-import', 'test-import', 'agents-md', 'serve', 'backup', ...PLANNED_COMMANDS]);
  for (const file of coreDocs()) {
    for (const [, sub] of read(file).matchAll(/`(?:canonspec|cspec|… canonspec|npx -y canonspec-sync@<cliVersion>) ([a-z-]+)/g)) {
      assert.ok(known.has(sub), `${file}: canonspec ${sub}`);
      if (!PLANNED_COMMANDS.includes(sub) && !['serve', 'backup', 'upgrade', 'project', 'init', 'version'].includes(sub)) assert.match(usage, new RegExp(`\\b${sub}\\b`), `canonspec ${sub} in the CLI usage`);
    }
    for (const [, flags] of read(file).matchAll(/canonspec checklist (?:inspect|import|export|update)([^`\n]*)/g)) {
      for (const [flag] of flags.matchAll(/--[a-z-]+/g)) assert.ok(CHECKLIST_FLAGS.includes(flag), `${file}: checklist flag ${flag}`);
    }
  }
  for (const command of ['excel', 'qa-import', 'test-import']) assert.match(usage, new RegExp(`^  ${command} `, 'm'), `canonspec ${command} in the CLI usage`);
  for (const flag of ['--kind', '--out', '--open-only', '--lang']) assert.ok(usage.includes(flag), `${flag} in the CLI usage`);
  const syncBin = readFileSync(new URL('apps/cli/sync-package/bin/canonspec-sync.mjs', repoRoot), 'utf8');
  for (const flag of ['--open-only', '--lang']) assert.ok(syncBin.includes(flag), `canonspec-sync excel takes ${flag}`);
});

test('every file a skill points at exists', () => {
  for (const s of PLUGINS.canonspec) {
    const dir = skillDir(s);
    const text = skill(s);
    // ../../kit.config.json is copied next to the plugin by the build (checked below).
    for (const [, rel] of text.matchAll(/<this skill's directory>\/([\w./-]+)/g)) if (rel !== '../../kit.config.json') assert.ok(existsSync(new URL(dir + rel, kitRoot)), `${s}: ${rel}`);
    for (const [, rel] of text.matchAll(/`((?:\.\.\/[\w-]+\/)?[\w-]+(?:\/[\w-]+)*\.(?:md|json|mjs))` (?:in this directory|\(this skill's directory\)|in this skill's directory)/g)) assert.ok(existsSync(new URL(dir + rel, kitRoot)), `${s}: ${rel}`);
    for (const [, rel] of text.matchAll(/`(\.\.\/[\w-]+\/[\w./-]+)`/g)) assert.ok(existsSync(new URL(dir + rel, kitRoot)), `${s}: ${rel}`);
  }
  for (const f of ['spec/reference.md', 'spec/operations.md', 'spec/design.md', 'spec/adopt.md', 'spec/references/html-design-rules.md', 'spec/scripts/xlsx-to-json.mjs', 'setup/scripts/config.mjs', 'setup/scripts/install-node.ps1', 'setup/windows.md', 'setup/team-server.md', 'test-run/browser-setup.md', 'test-cases/default.profile.json']) {
    assert.ok(existsSync(new URL(`plugins/canonspec/skills/${f}`, kitRoot)), f);
  }
  // The skill read cliVersion two levels above its directory: the dist copies kit.config.json there.
  assert.ok(read('canonspec/release/build-dist.mjs').includes("join(to, 'kit.config.json')"));
});

// ---- descriptions: natural requests in vi / ja / en ----------------------------------------------

const VI = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
const JA = /[぀-ヿ一-龯]/;

test('each canonspec skill: frontmatter, the .canonspec.json gate, and example requests in vi, ja and en', () => {
  for (const s of PLUGINS.canonspec) {
    const text = skill(s);
    const m = text.match(/^---\nname: ([a-z-]+)\ndescription: ([^\n]+)\n---\n/);
    assert.ok(m, `${s}: frontmatter`);
    assert.equal(m[1], s);
    const d = m[2];
    assert.ok(d.length <= 1024, `${s}: description is ${d.length} chars`);
    assert.doesNotMatch(d, /: |^["'>|]| #/, `${s}: description must stay a plain YAML scalar`);
    if (s === 'setup') assert.doesNotMatch(d, /^Only in a repository/, 'setup runs before .canonspec.json exists');
    else assert.match(d, /^Only in a repository whose root has a \.canonspec\.json file; otherwise do not load it or bring up Canonspec\. Use /, s);
    const examples = [...d.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    assert.ok(examples.some((e) => VI.test(e)), `${s}: a Vietnamese example`);
    assert.ok(examples.some((e) => JA.test(e)), `${s}: a Japanese example`);
    assert.ok(examples.some((e) => /^[A-Za-z]/.test(e) && !VI.test(e) && !JA.test(e)), `${s}: an English example`);
  }
});

test('the trigger phrases of the brief go to the right skill description', () => {
  const desc = (s) => skill(s).split('\n')[2];
  assert.match(desc('client-qa'), /khách trả lời Q-3 rồi/);
  assert.match(desc('test-results'), /QA gửi file kết quả test đây/);
  assert.match(desc('test-cases'), /この画面のテストケースをうちのテンプレートで作って/);
  assert.match(desc('change-request'), /the client changed the approval rule on EXP_002/);
  assert.match(desc('test-run'), /test giúp màn đăng nhập trên trình duyệt/);
  // Each skill says which neighbour takes the requests it does not.
  assert.match(desc('spec'), /Not for the client's answers \(client-qa\), a change to an approved requirement \(change-request\) or test cases \(test-cases\)/);
});

// ---- the shared reference ------------------------------------------------------------------------

test('reference.md: connection, screens, read before write, read-back, failures, subagents, secrets, pages, copy', () => {
  const r = ref();
  for (const h of ['Reaching Canonspec: the `canonspec` CLI', 'Connection, once per session', 'Resolve the screens', 'Read before you write or answer', 'Read back, then wait', 'Failures mid-session', 'Subagents (and images)', 'Secrets', 'Opening a Canonspec page for the person', 'Repository copy']) {
    assert.ok(r.includes(`\n## ${h}\n`), `reference.md has ## ${h}`);
  }
  has(section(r, 'Connection'), ['`canonspec call list_projects` first', '`allowAgentReopen` false (true when `localMode` is true)', '`canonspec status` and `canonspec logs`', '`.canonspec/spec/README.md` exists', 'never edit the copy', 'Never block'], 'Connection');
  has(section(r, 'Resolve the screens'), ['every project of `.canonspec.json`', '`search_spec` by text', 'Never invent a screen'], 'Resolve the screens');
  has(section(r, 'Read before you write'), ['`contentFingerprint`', '`expectedFingerprint`', 'open questions to the client', 'apply them first', '`draft` takes spec items', 'AC and the screen\'s test fixture can be written at any status', 'Never submit', '`sharedSpecId`', 'Never rewrite or re-translate', 'Never keep it in a local file'], 'Read before you write');
  has(section(r, 'Read back, then wait'), ['wait for a yes', 'A yes with changes ("ok, but add X") is not yet a yes', 'hands you the content, not the process', 'never guessed', 'one recommended next step', 'Never a numbered menu'], 'Read back');
  has(section(r, 'Failures mid-session'), ['may still have landed', 'never retry a write blindly', '(a) wait while they fix the server', '(b) carry on', '(c) stop', 'Never pick (b) yourself'], 'Failures');
  has(section(r, 'Subagents'), ['dispatch a fresh subagent that looks and reports in words', 'Do not read images in the main conversation', 'No subagent available → look yourself, once'], 'Subagents');
  has(section(r, 'Secrets'), ['never its value', '`env`, `printenv`, `set`', 'not in the chat, a command line'], 'Secrets');
  has(section(r, 'Opening a Canonspec page'), ['Never build a link', '`canonspec ui --open --to "<link>"`', '`open "<link>"`', '`xdg-open "<link>"`', '`explorer.exe "<link>"`', 'Always write the link in your message too'], 'Opening');
  has(section(r, 'Repository copy'), ['`"sync": true`', '`canonspec sync`', 'Never edit those files by hand', 'never retry in a loop'], 'Repository copy');
});

// ---- spec ----------------------------------------------------------------------------------------

test('spec: ordered steps, one batched read-back, the UI decision alone, AC per rule, approved → change-request', () => {
  const t = skill('spec');
  const steps = ['### 1. Read what exists', '### 2. Scope, as one read-back', '### 3. Write the skeleton', '### 4. UI decision, right after the screen list', '### 5. Screens, batched', '### 6. Hand over'];
  steps.reduce((at, h) => { const i = t.indexOf(h); assert.ok(i > at, h); return i; }, -1);
  has(t, ['write nothing before the yes', 'Ask it alone, in its own message', 'never one item of a list of next steps', 'write it and say where', 'one read-back, one round of writes, one check', '**open points**', "leave an open point out of the item's logic rather than guessing it", '`write_screen_spec`, one call per screen', 'for each business rule (the main path, the edges, the failures)', 'They land suggested', 'Never submit for review', '`approved` → the change-request skill', '`adopt.md`', '`design.md`'], 'spec');
  has(section(t, 'Confirming acceptance criteria'), ['`confirm_acceptance_criteria` with exactly those codes', 'is a yes to write them, not a confirmation', 'never confirm AC on your own judgment'], 'spec AC');
  has(section(t, 'Shared rules'), ['`list_shared_specs` first', 'Never `update_shared_spec`', 'read the screen again before the next write'], 'spec shared');
});

test('design.md: draft only, allowlist from the tool, the repository file, preview without images, push after the exact yes, anchors, fresh review', () => {
  const t = read(`${skillDir('spec')}design.md`);
  has(t, [
    'push nothing; say it is locked',
    'read them from `canonspec tools create_design_from_html`', 'Never use another host',
    '`design/screens/<screen code>.html`', '`designDir`', 'never pick yourself', '`expectedSourceHash` is always the `sourceHash` you just read', 'Never redraw an existing design from scratch',
    'A flaw is copied, not fixed',
    '`data-spec-id`', '`data-spec-name`', '`data-spec-type`', '`data-spec-ignore`', 'never rename an existing label',
    'always pass `maxImages: 0`', 'a subagent runs the preview with images',
    'Their yes covers exactly the version shown', 'Never delete and re-create a design', 'at most twice', 'read before calling again',
    '**and** whose `itemType` equals its type', 'Never draw a bbox yourself',
    'never review your own anchors', 'not a fork', 'None of your conclusions', 'at most two rounds of fixes', 'only for items the last review answered "ok"',
    'one after another (the render limit)', 'different → push nothing, return `changed`',
  ], 'design.md');
  const rules = read(`${skillDir('spec')}references/html-design-rules.md`);
  for (const p of ['5MB', '20', '8,000', '500', '320', '2560', 'data-width', 'data-spec-ignore']) assert.ok(rules.includes(p), `html-design-rules: ${p}`);
  const shared = readFileSync(new URL('packages/shared/specbundle.schema.ts', repoRoot), 'utf8');
  const list = shared.slice(shared.indexOf('export const ITEM_TYPES'));
  const types = [...list.slice(0, list.indexOf('];')).matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]);
  assert.ok(types.length > 0);
  for (const ty of types) assert.ok(rules.includes(`\`${ty}\``), `html-design-rules: item type ${ty}`);
  assert.ok(!/cdnjs|jsdelivr|unpkg/i.test(rules), 'no hard-coded CDN allowlist');
});

test('adopt.md: one part per message, differences picked by the person, sources read safely, [not-in-code], the record', () => {
  const t = read(`${skillDir('spec')}adopt.md`);
  has(t, ['each have their own read-back, in its own message, in that order', 'Never two parts in one message', 'The person picks each one; never pick a side yourself', 'List the entry points first', 'xlsx-to-json.mjs <file> --list', '--sheet <name>', 'Never the whole workbook at once', 'Never add a screen that is in neither source', '`[not-in-code]`', 'A screen that had items before this adoption is not rebuilt', 'never confirm anchors here', '## The adoption record', 'never spec content', 'Never submit for review'], 'adopt.md');
});

// ---- client-qa -----------------------------------------------------------------------------------

test('client-qa: ask after a yes, record pasted or returned answers, apply, close with a resolution', () => {
  const t = skill('client-qa');
  has(t, ['`create_questions`', 'in every project language with the client\'s language first', 'Proposal:', '`canonspec excel --kind qa --open-only --out <folder>`', '`--lang ja`', '`canonspec excel --kind spec --out <folder>`', '`.git/info/exclude`', '`answer_question`', 'quoting the client\'s words', 'never stretch it', '`canonspec qa-import <file>`', '`Reopened`', 'the change-request skill', '`set_question_status`', '`resolution` (required)', '"no spec change: confirms …"', 'Never close a question whose answer is not yet in the spec', 'that point is not decided', 'offer questions at most once'], 'client-qa');
  // Recording an answer is data; the spec change it implies waits for a yes.
  const apply = section(t, '4. Apply the answer, then close');
  assert.ok(apply.indexOf('Read back the spec change') < apply.indexOf('After the yes'), 'read-back before the write');
});

// ---- test-cases ----------------------------------------------------------------------------------

test('test-cases: the profile from the team file, AC read back before writing, rows, export into the template', () => {
  const t = skill('test-cases');
  has(section(t, '1. The profile'), ['`.canonspec/qa/<name>.profile.json`', '`canonspec checklist inspect <file>`', 'Show the mapping once', 'and wait', '`canonspec checklist inspect <file> --profile <name>`', '`default.profile.json` in this skill\'s directory'], 'profile');
  has(section(t, '2. Read and find the gaps'), ['`uncoveredRules`', 'never skip an item silently'], 'gaps');
  has(section(t, '3. Missing AC'), ['never a password, key or token', 'no AC; it goes on the list of questions for the client', 'Wait for the yes', '`set_screen_fixture` first', '`create_acceptance_criteria` (at most 50 per call)', '`confirm_acceptance_criteria` with exactly those codes', 'Without `editor`: write nothing'], 'AC');
  has(section(t, '4. Write the rows'), ['`{ "rows": [...] }`', '`ac`: the numbers of the AC it checks', '`{ "group": "…" }`', 'A row with no AC is an extra viewpoint', '(baseline: design does not define this state)', 'Tab'], 'rows');
  has(section(t, '5. Export'), ['canonspec checklist export --profile <name> --rows <rows.json> --template <the team\'s template> --out <new file>', 'Never write over the person\'s file', 'never retry in a loop', '`--from-ac'], 'export');
  has(t, ['--dry-run', 'rows written against an older spec version'], 'update');
});

test('the default checklist profile has the C1 shape and reads its own headers', () => {
  const p = JSON.parse(read(`${skillDir('test-cases')}default.profile.json`));
  assert.equal(p.name, 'default');
  const keys = ['id', 'screen', 'role', 'area', 'precondition', 'steps', 'expected', 'priority', 'notes', 'viewpoint', 'testData'];
  for (const k of Object.keys(p.columns)) assert.ok(keys.includes(k), k);
  const headers = Object.values(p.columns).flat();
  for (const m of p.header.match) assert.ok(headers.includes(m), `header.match ${m} is a column`);
  assert.ok(Array.isArray(p.runs) && p.runs.length === 1 && p.runs[0].result);
  // No header starts with another (the engine matches a cell that starts with the profile's text).
  const all = [...headers, ...Object.values(p.runs[0])].map((h) => h.toLowerCase());
  for (const a of all) for (const b of all) if (a !== b) assert.ok(!a.startsWith(b), `"${a}" starts with "${b}"`);
  for (const kind of ['pass', 'fail']) assert.ok(p.results[kind].length > 0);
  assert.equal(p.refs.ac, 'AC-(\\d+)');
});

// ---- test-run ------------------------------------------------------------------------------------

test('test-run: a browser tool first, the environment and production check, accounts, a result per row as it goes', () => {
  const t = skill('test-run');
  has(t, ['**A result is only what the browser showed you.**', 'before any other question', '`browser-setup.md`', 'run it only after a yes', 'never review the code instead, never write a result', '`canonspec checklist update <file> --profile <name> --results <updates.json>`', '`config.mjs set-qa-env --name <name> --url <url>`', '`config.mjs set-qa-account --persona <role> --user <login>`', 'never assume localhost', '`dev`, `stg`, `staging`, `test`, `preview` or `qa`', '`prod`, `production` or `live`', 'no yes → stop', '`curl -s -o /dev/null -w "%{http_code}" --max-time 10 <url>`', 'The password never passes through you', 'ask once whether this environment is safe', 'Never run it under other conditions', '**Write the row now**', 'never another width', 'never focus it with a script', '(baseline: design does not define this state)', 'never Pass', '"confirm the AC first"', 'as the test-results skill does', 'never to make a run pass'], 'test-run');
  for (const rel of ['../setup/scripts/config.mjs', '../spec/scripts/xlsx-to-json.mjs', 'browser-setup.md']) assert.ok(existsSync(new URL(`${skillDir('test-run')}${rel}`, kitRoot)), rel);
  const config = read('plugins/canonspec/skills/setup/scripts/config.mjs');
  for (const cmd of ['set-qa-env', 'set-qa-account']) assert.ok(config.includes(cmd), cmd);
});

test('browser-setup.md mentions every harness and pins a version', () => {
  const text = read(`${skillDir('test-run')}browser-setup.md`);
  has(text, ['claude mcp add', 'codex mcp add', 'opencode.json', 'Chrome DevTools MCP', 'Claude in Chrome'], 'browser-setup.md');
  const versions = [...text.matchAll(/@playwright\/mcp@(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
  assert.ok(versions.length >= 3);
  assert.deepEqual([...new Set(versions)], ['0.0.84']);
  assert.doesNotMatch(text, /@playwright\/mcp(@latest)?["'\s\]]/);
  assert.doesNotMatch(text, /qa-run|canonspec-setup/);
});

// ---- test-results --------------------------------------------------------------------------------

test('test-results: dry run, report, import after the yes, and the follow-ups', () => {
  const t = skill('test-results');
  has(t, ['`canonspec test-import <file>`', '`canonspec checklist import <file> --profile <name> --dry-run`', 'Nothing is recorded by a dry run', 'After the yes: the same command without `--dry-run`', 'never overwrites it', 'ask what each means', 'add it to the profile\'s `results` after a yes', '**NG row with no AC**', 'propose an AC', 'a question for the client (client-qa)', '**Rows written against an older spec version**', '**NG on a suggested (unconfirmed) AC**', 'the spec says what is right, the code is what changes', '`canonspec checklist update <file> --profile <name> --results <updates.json>`'], 'test-results');
  const steps = ['## 2. Dry run and report', '## 3. Record', '## 4. Follow up'];
  steps.reduce((at, h) => { const i = t.indexOf(h); assert.ok(i > at, h); return i; }, -1);
});

// ---- change-request ------------------------------------------------------------------------------

test('change-request: the checks in order, the role and switch lines, the block, the yes, only what it listed', () => {
  const t = skill('change-request');
  const checks = section(t, '2. What may be done');
  const order = ['1. Every item to change is linked to a shared spec', '2. `myRoles` lacks `maintainer` or `editor`', '3. Both roles, but the project\'s `allowAgentReopen` is false', '4. Otherwise'];
  order.reduce((at, h) => { const i = checks.indexOf(h); assert.ok(i > at, h); return i; }, -1);
  has(checks, ['only someone with the `maintainer` role can reopen it, in the Canonspec app', 'Say nothing about the project switch or the settings link, in any message', '"This project does not let agents reopen approved screens. A maintainer can turn that on at <settingsUrl>, or reopen the screen in the Canonspec app."', 'Never turn it on yourself: no tool can, on purpose', 'A change of AC only'], 'checks');
  has(t, ['To do this, the approved screen <SCREEN_CODE> (<screen name>) has to be reopened and its spec changed:', '→ Reopen and change the spec? (yes / no)', '→ Create this change request and reopen these? (yes / no)', 'Do not reopen, write or edit code before the answer', 'hand the block back unanswered', '`reopen_screen` with `note` = the reason', '`create_change_request`', '`pulledIn`', '`approve_change_request_scope`', 'write exactly what the block listed, nothing else', '(keep each `commentId`)', 'Without them: no note', '`submit_change_request`', 'Re-approve the screen and resolve the comment now? (yes / no)', '`acknowledgeIncomplete: true` only when "Still open" listed something', '`resolve_node_comment` for each kept `commentId`', 'spec-drift-guard makes its code change after this', '`get_change_request`'], 'change-request');
});

// ---- setup ---------------------------------------------------------------------------------------

test('setup: local or team first, the key never passes through, the config script, the CLI check, languages, agent reopen', () => {
  const t = skill('setup');
  has(t, ['"Use Canonspec on this machine only, or your team\'s server?"', 'Start neither before they answer', '**Keys never pass through you.**', 'never `npm install` over it', 'Never `npm install -g` or `npx`', 'never stop it at 2 minutes and retry', 'Never run plain `canonspec ui` for them', 'config.mjs init-local --cli', 'Always pass `--harness`', 'config.mjs list-projects --server <url>', 'config.mjs init --server <url>', 'never edit that file yourself', '`… canonspec call list_projects`', 'every configured id', 'canonspec call set_project_languages', 'Allow agents to reopen approved screens in <project name>? (yes / no)', 'never turn it on yourself (no tool can, on purpose)', '`team-server.md`', '`windows.md`', '`adopt.md`'], 'setup');
  const server = read(`${skillDir('setup')}team-server.md`);
  has(server, ['**GitHub OAuth client secret**', 'never goes into the chat', 'shown and confirmed first', '--behind-proxy', 'Never run `serve` yourself over a non-interactive `ssh`', 'runs the setup skill in their repository'], 'team-server.md');
  const win = read(`${skillDir('setup')}windows.md`);
  assert.match(win, /scripts\/install-node\.ps1/);
  // canonspec-dev and superpowers come up only as a conditional offer.
  assert.match(section(t, 'Next step'), /When `canonspec-dev:` skills are not installed/);
});

test('canonspec skills reference canonspec-dev and superpowers only conditionally', () => {
  const CONDITIONAL = [/\bwhen\b.*\binstalled\b/i, /\bif\b.*\binstalled\b/i, /\botherwise\b/i, /\bnot installed\b/i];
  const OPTIONAL = /superpowers:|brainstorming|writing-plans|canonspec-dev:|spec-grounding|spec-audit/;
  for (const file of coreDocs().filter((f) => !f.endsWith('operations.md'))) {
    read(file).split('\n').forEach((line, i) => {
      if (OPTIONAL.test(line)) assert.ok(CONDITIONAL.some((re) => re.test(line)), `${file}:${i + 1}: ${line.slice(0, 120)}`);
    });
  }
});

// ---- canonspec-dev (frozen) ----------------------------------------------------------------------

test('canonspec-dev names no skill the canonspec plugin dropped, and every section it cites exists', () => {
  for (const file of devDocs()) {
    const text = read(file);
    for (const old of Object.keys(LEGACY_SKILLS)) assert.ok(!text.includes(old), `${file} names ${old}`);
  }
  const r = ref();
  const dev = devDocs().map(read).join('\n');
  for (const [, name] of dev.matchAll(/"([^"]+)" in (?:\*\*)?canonspec:spec(?:\*\*)?'s `reference\.md`/g)) assert.ok(r.includes(`\n## ${name}`), `reference.md has ## ${name}`);
  assert.ok(dev.includes('canonspec:change-request'), 'the reopen flow moved to change-request');
  // The operation names canonspec-dev uses are all defined in operations.md.
  const ops = read(`${skillDir('spec')}operations.md`);
  for (const op of ['readScreenSpec', 'screenState', 'writeSpecItem', 'noteDrift', 'listDriftNotes', 'readFlows', 'readSharedSpec', 'writeAC', 'readDesignHtml', 'listScreens', 'readScreenHistory', 'readOverview', 'reopenScreen', 'approveScreen', 'resolveDriftNote', 'createDesign']) {
    if (new RegExp(`\`${op}\``).test(dev)) assert.ok(ops.includes(`\`${op}\``), `operations.md defines ${op}`);
  }
});

test('canonspec-dev skills point at the installer when the canonspec plugin is missing', () => {
  for (const s of PLUGINS['canonspec-dev']) {
    const lines = skill(s).split('\n').filter((l) => l.includes('If the `canonspec:spec` skill is not available'));
    assert.equal(lines.length, 1, s);
    assert.ok(lines[0].includes('`npx github:Phucnguyen113/canonspec-kit`'), s);
  }
});

test('spec-drift-guard keeps its prompt, the [spec-drift] format and section 3a', () => {
  const text = skill('spec-drift-guard');
  has(text, [
    '⚠ This request drifts from the spec of <SCREEN_CODE> (<screen name>):',
    '→ (1) Do the request and update the spec',
    '  (2) Follow the spec, drop the request',
    '  (3) Stop and ask BrSE/PM first',
    '[spec-drift] Changed per dev request: <reason>. Needs review.',
    'Spec: <what the spec says>. Code now: <new behavior>.',
    'The spec says nothing about it → no drift, but the spec must learn it.',
    '## 3a. New behaviour the spec does not mention',
    'Follow **canonspec:change-request**, with `[spec-drift]` notes',
  ], 'spec-drift-guard');
});

test('spec-grounding and spec-audit still defer to the canonspec plugin', () => {
  has(skill('spec-grounding'), ["**canonspec:spec**'s `operations.md`", '"Resolve the screens" in **canonspec:spec**\'s `reference.md`', 'do not ask again', 'from the code'], 'spec-grounding');
  has(skill('spec-audit'), ['never blocks', '[spec-drift]', 'listDriftNotes', '`[not-in-code]`', 'canonspec:test-run'], 'spec-audit');
});

// ---- the whole kit -------------------------------------------------------------------------------

test('every canonspec:X / canonspec-dev:X reference names a skill of that plugin', () => {
  const known = Object.values(PLUGINS).flat();
  let seen = 0;
  for (const f of filesUnder(`${kitPath}/plugins`).filter((x) => /\.(md|mjs)$|session-start$|skill-reminder$/.test(x))) {
    for (const [, plugin, name] of readFileSync(f, 'utf8').matchAll(/\b(canonspec(?:-dev)?):([a-z][a-z0-9-]*[a-z0-9])/g)) {
      assert.ok(known.includes(name), `${f.slice(kitPath.length + 1)} names ${plugin}:${name}`);
      seen++;
      assert.equal(pluginOf(name), plugin, `${f.slice(kitPath.length + 1)} names ${plugin}:${name}`);
    }
  }
  assert.ok(seen > 30, `saw ${seen}`);
});

test('no canonspec-kit: reference remains in plugins/ or canonspec/lib|release|bin|evals (except results)', () => {
  const dirs = ['plugins', 'canonspec/lib', 'canonspec/release', 'canonspec/bin', 'canonspec/evals'].map((d) => `${kitPath}/${d}`).filter(existsSync);
  const hits = [];
  for (const f of dirs.flatMap((d) => filesUnder(d))) {
    if (/\.jsonl$|(^|\/)(CODEX-)?TRIAL\.md$|\/node_modules\//.test(f)) continue;
    if (/canonspec-kit:/.test(readFileSync(f, 'utf8'))) hits.push(f.slice(kitPath.length + 1));
  }
  assert.deepEqual(hits, []);
});

test('the skills stay tight', () => {
  // An agent re-reads a skill in context: these caps keep them from growing back to the old sizes.
  const words = (text) => text.split(/\s+/).filter(Boolean).length;
  for (const s of PLUGINS.canonspec) assert.ok(words(skill(s)) <= 2200, `${s}: ${words(skill(s))} words`);
  assert.ok(words(ref()) <= 1600, `reference.md: ${words(ref())} words`);
  assert.ok(read('plugins/canonspec/addendum/routing.md').split('\n').length <= 40);
});
