import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { pluginOf, PLUGINS } from '../lib/layout.mjs';
import { superpowersInstallCommand, superpowersFallbackCommands } from '../bin/install.mjs';

const kitRoot = new URL('../../', import.meta.url);
const repoRoot = new URL('../../../../', import.meta.url);
// Tests name a file as skills/<skill>/..., addendum/... (canonspec-dev's addendum) or core-addendum/...
// (the canonspec plugin's core routing); the source tree keeps each under its plugin.
const at = (p) => p.replace(/^skills\/([^/]+)/, (_, skill) => `plugins/${pluginOf(skill)}/skills/${skill}`).replace(/^addendum\//, 'plugins/canonspec-dev/addendum/').replace(/^core-addendum\//, 'plugins/canonspec/addendum/');
const read = (p) => readFileSync(new URL(at(p), kitRoot), 'utf8');

function registryNames() {
  const mcpDir = new URL('apps/web/src/lib/mcp/', repoRoot);
  const names = new Set();
  for (const file of readdirSync(mcpDir).filter((f) => f.endsWith('.ts'))) {
    const src = readFileSync(new URL(file, mcpDir), 'utf8');
    for (const m of src.matchAll(/register(?:Tool|Prompt)\(\s*['"]([a-z_]+)['"]/g)) {
      names.add(m[1]);
    }
  }
  return names;
}

function ourSkillFiles() {
  return Object.values(PLUGINS)
    .flat()
    .map((d) => `skills/${d}/SKILL.md`)
    .filter((p) => existsSync(new URL(at(p), kitRoot)));
}

test('registry scan finds known MCP tools and prompts', () => {
  const names = registryNames();
  for (const n of ['list_screens', 'get_screen_spec', 'add_node_comment', 'audit_spec']) {
    assert.ok(names.has(n), `registry is missing ${n}`);
  }
});

test('every backticked MCP name in our skills exists in the server registry', () => {
  const names = registryNames();
  // Return statuses of the kit's own subagents, not MCP tools.
  const subagentStatuses = new Set(['rate_limited']);
  const files = ourSkillFiles();
  assert.ok(files.includes('skills/spec-driver/SKILL.md'), 'spec-driver skill missing');
  for (const file of files) {
    for (const [, token] of read(file).matchAll(/`([^`\n]+)`/g)) {
      if (!/^[a-z]+(_[a-z]+)+$/.test(token) || subagentStatuses.has(token)) continue;
      assert.ok(names.has(token), `${file} names unknown MCP tool \`${token}\``);
    }
  }
});

test('spec-driver defines every operation and the drift marker', () => {
  const text = read('skills/spec-driver/SKILL.md');
  assert.match(text, /^---\nname: spec-driver\ndescription: Only in a repository whose root has a \.canonspec\.json file, or during canonspec-setup; otherwise, do not load this skill or bring up Canonspec yourself\. Use when a canonspec skill needs to read or write spec data/);
  for (const op of [
    'listScreens',
    'readScreenSpec',
    'screenState',
    'writeSpecItem',
    'noteDrift',
    'listDriftNotes',
    'createDesign',
    'listDesignCandidates',
    'anchorItem',
    'listProjects',
    'readFlows',
    'readSharedSpec',
    'writeSharedSpec',
  ]) {
    assert.ok(text.includes(op), `spec-driver does not define ${op}`);
  }
  assert.ok(text.includes('[spec-drift]'), 'spec-driver does not state the [spec-drift] marker');
  assert.ok(text.includes('`[not-in-code]`'), 'spec-driver does not state the [not-in-code] marker');
  assert.ok(text.split('\n').find((l) => l.startsWith('| `writeSpecItem`'))?.includes('`reason`'), 'spec-driver writeSpecItem row must mention `reason`');
  assert.match(text, /never[^\n]*`update_shared_spec`/i);
});

test('spec-driver mentions submit_screen_for_review only to forbid it', () => {
  const lines = read('skills/spec-driver/SKILL.md')
    .split('\n')
    .filter((l) => l.includes('submit_screen_for_review'));
  assert.ok(lines.length > 0, 'spec-driver should forbid submit_screen_for_review');
  for (const line of lines) assert.match(line, /never/i, `not a "never call" line: ${line}`);
});

test('spec-grounding uses spec-driver and encodes the grounding rules', () => {
  const path = 'skills/spec-grounding/SKILL.md';
  assert.ok(existsSync(new URL(at(path), kitRoot)), 'spec-grounding skill missing');
  const text = read(path);
  assert.match(text, /^---\nname: spec-grounding\ndescription: Only in a repository whose root has a \.canonspec\.json file; without that file, do not load this skill or bring up Canonspec yourself\. Use when/);
  assert.ok(text.includes('spec-driver'), 'spec-grounding must defer to spec-driver');
  for (const phrase of ['do not ask again', 'shared spec', '`review`', '`approved`', 'create_screen', 'specScope', 'from the code', 'canonspec:spec-adopt']) {
    assert.ok(text.includes(phrase), `spec-grounding is missing "${phrase}"`);
  }
});

test('spec-drift-guard stops before code, asks with the three options, marks drift', () => {
  const path = 'skills/spec-drift-guard/SKILL.md';
  assert.ok(existsSync(new URL(at(path), kitRoot)), 'spec-drift-guard skill missing');
  const text = read(path);
  assert.match(text, /^---\nname: spec-drift-guard\ndescription: Only in a repository whose root has a \.canonspec\.json file; without that file, do not load this skill or bring up Canonspec yourself\. Use when/);
  assert.ok(text.includes('spec-driver'), 'spec-drift-guard must defer to spec-driver');
  assert.ok(text.includes('spec-grounding'), 'spec-drift-guard must reuse spec-grounding screen resolution');
  for (const line of [
    '⚠ This request drifts from the spec of <SCREEN_CODE> (<screen name>):',
    '  Spec [<item ref>]: <what the spec says>',
    '  Request         : <what was asked>',
    '→ (1) Do the request and update the spec',
    '  (2) Follow the spec, drop the request',
    '  (3) Stop and ask BrSE/PM first',
  ]) {
    assert.ok(text.includes(line), `spec-drift-guard is missing the prompt line "${line}"`);
  }
  for (const phrase of [
    '[spec-drift] Changed per dev request: <reason>. Needs review.',
    'Spec: <what the spec says>. Code now: <new behavior>.',
    'before editing code',
    'writeSpecItem',
    'noteDrift',
    '`suggested`',
    '`stale`',
  ]) {
    assert.ok(text.includes(phrase), `spec-drift-guard is missing "${phrase}"`);
  }
  assert.ok(text.includes('The spec says nothing about it → no drift, but the spec must learn it.'), 'spec-drift-guard must write behaviour the spec never mentioned');
  assert.ok(text.includes('## 3a. New behaviour the spec does not mention'), 'spec-drift-guard is missing section 3a');
  for (const phrase of ['Never reopen for this', "| \"It's only an addition\" |", 'no part of the change contradicts']) {
    assert.ok(text.includes(phrase), `spec-drift-guard is missing "${phrase}"`);
  }
  assert.ok(text.indexOf('- Contradicts any item') < text.indexOf('- The spec says nothing about it'), 'the contradiction bullet must come before the says-nothing bullet');
  assert.ok(!text.includes('or the spec says nothing about it → go ahead'), 'spec-drift-guard still lets unmentioned behaviour go unwritten');
});

test('spec-audit is advisory, skips accepted drift, routes findings through spec-drift-guard', () => {
  const path = 'skills/spec-audit/SKILL.md';
  assert.ok(existsSync(new URL(at(path), kitRoot)), 'spec-audit skill missing');
  const text = read(path);
  assert.match(text, /^---\nname: spec-audit\ndescription: Only in a repository whose root has a \.canonspec\.json file; without that file, do not load this skill or bring up Canonspec yourself\. Use when/);
  for (const phrase of [
    'never blocks',
    '[spec-drift]',
    'spec-drift-guard',
    'spec-driver',
    'spec-grounding',
    'listDriftNotes',
    'readFlows',
    'readSharedSpec',
    'audit_spec',
    '`[not-in-code]`',
    'not built yet',
  ]) {
    assert.ok(text.includes(phrase), `spec-audit is missing "${phrase}"`);
  }
});

test('canonspec-setup runs the config script, has a local branch, verifies with list_projects, never handles the key', () => {
  const path = 'skills/canonspec-setup/SKILL.md';
  assert.ok(existsSync(new URL(at(path), kitRoot)), 'canonspec-setup skill missing');
  const text = read(path);
  assert.match(text, /^---\nname: canonspec-setup\ndescription: Use when/);
  for (const phrase of [
    'scripts/config.mjs',
    'list_projects',
    'listProjects',
    '--harness',
    'never write the key',
    'Settings → API Keys',
    'written',
    'skipped',
    'init-local',
    'canonspec init --json',
    'mode": "local"',
    'canonspec ui --open',
    'never put that link in the chat',
    'canonspec needs Node 22.12 or newer',
  ]) {
    assert.ok(text.includes(phrase), `canonspec-setup is missing "${phrase}"`);
  }
});

// An older install is upgraded by `canonspec upgrade`, which stops a running server before npm
// writes on Windows; `npm install` over it would hit files the server holds open.
test('canonspec-setup upgrades an older install with canonspec upgrade, npm install only when missing', () => {
  const text = read('skills/canonspec-setup/SKILL.md');
  assert.ok(text.includes('~/.canonspec/runtime/node_modules/.bin/canonspec upgrade'));
  assert.match(text, /Command not found → install it there/);
  assert.match(text, /do not run `npm install` over it/);
  const win = read('skills/canonspec-setup/windows.md');
  assert.match(win, /canonspec\.mjs" upgrade/);
  assert.doesNotMatch(win, /There is no `\.bin\/canonspec`/);
});

test('canonspec-server confirms every server command, leaves the secret to the wizard, offers --behind-proxy', () => {
  const path = 'skills/canonspec-server/SKILL.md';
  assert.ok(existsSync(new URL(at(path), kitRoot)), 'canonspec-server skill missing');
  const text = read(path);
  assert.match(text, /^---\nname: canonspec-server\ndescription: Use when/);
  for (const phrase of [
    '**Every command that touches the server is shown and confirmed first.**',
    "ssh <host> '<command>'",
    'client secret never goes into the chat',
    'hidden prompt',
    "ssh -t <host> '~/.canonspec/runtime/node_modules/.bin/canonspec serve --domain <domain> --admin <login> --github-client-id <id>'",
    'npm install --prefix ~/.canonspec/runtime canonspec@latest',
    '--github-client-secret-file <path>',
    '--behind-proxy',
    'https://<domain>/api/auth/callback/github',
    'https://<domain>/__canonspec/health',
    'checkip.amazonaws.com',
    'dig +short <domain>',
    'aws ec2 authorize-security-group-ingress',
    'canonspec backup --out',
    'canonspec upgrade',
    'canonspec:canonspec-setup',
    'cliVersion',
  ]) {
    assert.ok(text.includes(phrase), `canonspec-server is missing "${phrase}"`);
  }
  // The secret is never a command-line argument: only the file flag may appear.
  assert.doesNotMatch(text, /--github-client-secret(?!-file)/);
  // canonspec-setup sends a team without a server here.
  assert.ok(read('skills/canonspec-setup/SKILL.md').includes('canonspec:canonspec-server'));
});

test('spec-driver understands the local config and points local failures at the CLI', () => {
  const text = read('skills/spec-driver/SKILL.md');
  for (const phrase of ['"mode": "local"', 'canonspec status', 'canonspec logs']) {
    assert.ok(text.includes(phrase), `spec-driver is missing "${phrase}"`);
  }
});

test('spec-design writes annotated HTML, pushes only after approval to draft, anchors stay suggested', () => {
  const path = 'skills/spec-design/SKILL.md';
  assert.ok(existsSync(new URL(at(path), kitRoot)), 'spec-design skill missing');
  const text = read(path);
  assert.match(text, /^---\nname: spec-design\ndescription: Only in a repository whose root has a \.canonspec\.json file; without that file, do not load this skill or bring up Canonspec yourself\. Use when/);
  for (const phrase of [
    'spec-driver',
    'data-design',
    'data-spec-name',
    'data-spec-type',
    'data-spec-ignore',
    'only after the dev',
    '`draft`',
    '`suggested`',
    'create_design_from_html',
    'list_design_candidates',
    'anchor_spec_item',
    'createDesign',
    'listDesignCandidates',
    'anchorItem',
    'figmaName',
    'references/html-design-rules.md',
    'Rebuilding a screen that already has UI',
    'match the UI the code renders',
    'do not add or improve',
    'canonspec:spec-adopt',
  ]) {
    assert.ok(text.includes(phrase), `spec-design is missing "${phrase}"`);
  }
  assert.ok(!/cdnjs|jsdelivr|unpkg/i.test(text), 'spec-design must read the CDN allowlist at runtime, not hard-code it');
});

test('spec-design html-design-rules reference holds the server limits and item types', () => {
  const path = 'skills/spec-design/references/html-design-rules.md';
  assert.ok(existsSync(new URL(at(path), kitRoot)), 'html-design-rules reference missing');
  const text = read(path);
  for (const phrase of ['5MB', '20', '8,000', '500', '320', '2560', 'data-width', 'data-spec-ignore']) {
    assert.ok(text.includes(phrase), `html-design-rules is missing "${phrase}"`);
  }
  const shared = readFileSync(new URL('packages/shared/specbundle.schema.ts', repoRoot), 'utf8');
  const list = shared.slice(shared.indexOf('export const ITEM_TYPES'));
  const types = [...list.slice(0, list.indexOf('];')).matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]);
  assert.ok(types.length > 0, 'could not read ITEM_TYPES');
  for (const t of types) assert.ok(text.includes(`\`${t}\``), `html-design-rules is missing item type ${t}`);
  assert.ok(!/cdnjs|jsdelivr|unpkg/i.test(text), 'html-design-rules must not hard-code the CDN allowlist');
});

// The fork carried these as canonspec blocks inside the upstream skills; the add-on carries the same
// text as addendum sections (addendum.test.mjs proves it equals the fork blocks).
test('each addendum section names the right canonspec-kit skill', () => {
  const expected = {
    brainstorming: ['canonspec:spec-adopt', 'canonspec-dev:spec-grounding', 'canonspec:spec-design', '`createDesign`'],
    'writing-plans': ['canonspec:spec-driver', '`readScreenSpec`', 'spec items', 'AC', 'canonspec:spec-design'],
    'executing-plans': ['canonspec-dev:spec-drift-guard', 'canonspec:spec-design'],
    'subagent-driven-development': ['canonspec-dev:spec-drift-guard', 'unanswered'],
    'systematic-debugging': ['canonspec-dev:spec-drift-guard'],
    'verification-before-completion': ['canonspec-dev:spec-audit'],
    'requesting-code-review': ['canonspec-dev:spec-audit'],
    'finishing-a-development-branch': ['canonspec-dev:spec-audit'],
    routing: ['canonspec-dev:spec-grounding', 'canonspec-dev:spec-drift-guard', 'canonspec-dev:spec-audit'],
  };
  for (const [skill, names] of Object.entries(expected)) {
    const text = read(`addendum/${skill}.md`);
    for (const name of names) assert.ok(text.includes(name), `addendum/${skill}.md does not name ${name}`);
  }
  for (const name of ['canonspec:qa-checklist', 'canonspec:qa-run']) assert.ok(read('core-addendum/routing.md').includes(name), `core-addendum/routing.md does not name ${name}`);
});

test('existing projects are routed to spec-adopt', () => {
  for (const f of ['skills/canonspec-setup/SKILL.md', 'skills/spec-authoring/SKILL.md', 'core-addendum/routing.md', 'addendum/brainstorming.md']) {
    assert.ok(read(f).includes('canonspec:spec-adopt'), `${f} does not route to spec-adopt`);
  }
  const setup = read('skills/canonspec-setup/SKILL.md');
  assert.equal(setup.split('recommend `canonspec:spec-adopt`').length - 1, 2, 'both setup endings recommend spec-adopt');
  assert.match(read('addendum/brainstorming.md'), /hand off to canonspec:spec-authoring before writing anything to Canonspec/);
});

test('final-review rules: key never shown, opt-out still serves direct requests, drift fallbacks', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  assert.match(driver, /Never echo, print or log the key/);
  assert.match(driver, /never dump the environment/);
  assert.doesNotMatch(driver, /echo "?\$\{?SPEC_TOOL_KEY\}?"?(?!:)/);
  assert.match(driver, /asks directly to use the spec tools/);
  assert.match(driver, /no item at all/);
  assert.match(driver, /record it as a risk/);

  const guard = read('skills/spec-drift-guard/SKILL.md');
  assert.match(guard, /`Changed per dev request:`, `Needs review\.`, `Spec:` and `Code now:` stay verbatim, in English/);

  const design = read('skills/spec-design/SKILL.md');
  assert.match(design, /`listDesignCandidates` with `designDbId` = the design's `id`/);
  assert.match(design, /different `itemType` is not that element/);
  assert.match(design, /\(even just one\) → ambiguous/);

  const setup = read('skills/canonspec-setup/SKILL.md');
  assert.match(setup, /approve the servers in a project `\.mcp\.json`/);
  assert.match(setup, /`\.codex\/config\.toml` only for a trusted project/);

  assert.match(read('addendum/finishing-a-development-branch.md'), /Skip it if spec-audit already ran on this branch/);
  assert.match(read('skills/spec-audit/SKILL.md'), /do not run it again; reuse that result/);
});

test('design is a step: UI decision asked, design before UI code, built to and audited against', () => {
  const brain = read('addendum/brainstorming.md');
  assert.match(brain, /\*\*UI decision\.\*\*/);
  assert.match(brain, /"Only code is delivered", "the tech doesn't matter" or a vague scope do not answer it/);
  assert.match(brain, /visual system \(palette, type, spacing, components\)/);
  assert.match(brain, /including screens created later in the plan/);

  const plans = read('addendum/writing-plans.md');
  assert.match(plans, /design task \(canonspec:spec-design\) comes after its spec is written and before any task that codes its UI/);
  assert.match(plans, /every screen in scope has a design task or already has a design/);

  const exec = read('addendum/executing-plans.md');
  assert.match(exec, /Before coding a screen's UI, read its design/);
  assert.match(exec, /approved HTML file/);
  assert.match(exec, /a subagent looks at the design image/);
  const sdd = read('addendum/subagent-driven-development.md');
  assert.match(sdd, /Design tasks run in the main session/);
  assert.match(sdd, /may hand drafting and pushing a screen to subagents of its own/);
  assert.match(sdd, /build from the approved HTML file \(`design\/screens\/<screen code>\.html` or `designDir`\); an HTML design whose file is not in this repository → `readDesignHtml` gives the markup; read the design image \(`get_design_image`, its design id from `readScreenSpec`\) only when the design has no HTML/);

  const grounding = read('skills/spec-grounding/SKILL.md');
  assert.match(grounding, /including screens you create with `create_screen` during the session/);

  const design = read('skills/spec-design/SKILL.md');
  assert.match(design, /### Visual quality/);
  assert.match(design, /One visual system for the whole project/);
  assert.match(design, /make it a real design, not a wireframe/);

  const audit = read('skills/spec-audit/SKILL.md');
  assert.match(audit, /\*\*UI differs from the design\*\* → finding/);

  assert.match(read('addendum/routing.md'), /ask the UI decision \(brainstorming\), then canonspec:spec-design before UI code/);
});

test('mid-session spec failures stop and ask; spec never moves to a local file silently', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  assert.match(driver, /## Failures mid-session/);
  assert.match(driver, /never retry a write blindly/);
  assert.match(driver, /Never pick \(b\) yourself/);
  assert.match(driver, /list every pending write in each handoff/);
  assert.match(read('addendum/executing-plans.md'), /Never move confirmed spec content into a local file on your own/);
  assert.match(read('addendum/verification-before-completion.md'), /Never call the spec side done while any are pending/);
});

test('spec-authoring: ordered steps, read-back before writes, UI decision alone, one recommendation', () => {
  const text = read('skills/spec-authoring/SKILL.md');
  assert.match(text, /^---\nname: spec-authoring\ndescription: Only in a repository whose root has a \.canonspec\.json file; without that file, do not load this skill or bring up Canonspec yourself\. Use when building or extending the spec itself/);
  for (const phrase of [
    'canonspec:spec-driver',
    'canonspec:spec-design',
    '"Just propose it yourself" hands you the content, not the process.',
    'Write nothing to Canonspec before their yes.',
    '### 4. UI decision, right after the screen list is written',
    'Never put it into a list of next steps',
    'Write with `writeSpecItem` only after their yes.',
    '`writeAC`',
    'Never a numbered menu of next steps',
    'do not ask for permission to write it',
  ]) {
    assert.ok(text.includes(phrase), `spec-authoring is missing "${phrase}"`);
  }
  const driver = read('skills/spec-driver/SKILL.md');
  for (const op of ['readOverview', 'writeOverview', 'writeFlow', 'writeAC']) assert.ok(driver.includes(`\`${op}\``), `spec-driver does not define ${op}`);
  assert.match(read('addendum/brainstorming.md'), /hand off to canonspec:spec-authoring before writing anything to Canonspec/);
  assert.match(read('addendum/brainstorming.md'), /never fold it into a list of next steps/);
  assert.match(read('core-addendum/routing.md'), /canonspec:spec-authoring/);
});

// Kit step B (2026-11-19): one read-back per screen cost ~6 of 20 user turns in S2; batched by default now.
test('spec-authoring reads back every screen at once and writes without a turn per screen', () => {
  const text = read('skills/spec-authoring/SKILL.md');
  assert.doesNotMatch(text, /go one screen at a time unless the developer asks for a batch/);
  assert.doesNotMatch(text, /A batch of screens gets one read-back per screen/);
  assert.match(text, /one read-back for all screens/);
  assert.match(text, /may answer per screen/);
  assert.match(text, /the other screens' yes stands/);
  assert.match(text, /grouped by screen/);
  assert.match(text, /read back only (?:those|their) (?:screens'? )?changes/);
  assert.match(text, /no user turn between screens/);
  assert.match(text, /one screen at a time/, 'the developer may still ask for one screen at a time');
  assert.match(text, /write the accepted screens now; the changed ones after their yes/);
  const check = text.slice(text.indexOf('4. **Check'), text.indexOf('### 6.'));
  assert.match(check, /loads canonspec:spec-driver first/, 'the check subagent brief names the skill it loads');
  assert.match(check, /only reads/);
  assert.match(check, /never build a link yourself/i);
  assert.doesNotMatch(check, /board when the result gives one/);
  assert.match(text, /business rule added during design[^\n]*`writeAC`/i);
});

test('qa-checklist: read-back before writeAC, script export, editor fallback, open questions', () => {
  const file = 'skills/qa-checklist/SKILL.md';
  assert.ok(existsSync(new URL(at(file), kitRoot)), 'qa-checklist skill missing');
  const text = read(file);
  assert.match(text, /^---\nname: qa-checklist\ndescription: Only in a repository whose root has a \.canonspec\.json file; without that file, do not load this skill or bring up Canonspec yourself\. Use when writing, updating or exporting a test checklist \(CL\) or test cases for one or more screens, or when asked what QA should test on a screen/);
  const readBack = text.indexOf('### 5. Read back');
  assert.ok(readBack > 0, 'qa-checklist has a step-5 read-back heading');
  assert.doesNotMatch(text.slice(0, readBack), /`writeAC`/, 'writeAC is not called before the read-back');
  const write = text.indexOf('`writeAC`', readBack);
  assert.ok(write > readBack, 'writeAC comes after the read-back');
  // Step 6: the fixture is written first, then the AC.
  const step6 = text.slice(text.indexOf('### 6. Write'), text.indexOf('### 7.'));
  assert.ok(step6.indexOf('`set_screen_fixture`') >= 0 && step6.indexOf('`set_screen_fixture`') < step6.indexOf('`writeAC`'), `step 6 writes the fixture before the AC: ${step6}`);
  // Step 4: new AC go in the section of what they check.
  assert.match(text.slice(text.indexOf('### 4.'), readBack), /`sectionId`/);
  // Step 7: a template sends the agent to the template section before export.
  const step7 = text.slice(text.indexOf('### 7.'), text.indexOf('### 8.'));
  assert.match(step7, /template\.csv[^\n]*QA's own column template/);
  // Hand-off: screenUrl only after a write; the next step is qa-run or testing by hand.
  const handoff = text.slice(text.indexOf('### 8.'), text.indexOf('## QA\'s own column template'));
  assert.match(handoff, /screenUrl[^\n]*only when[^\n]*(wrote|written)/);
  assert.match(handoff, /canonspec:qa-run/);
  assert.match(handoff, /by hand/);
  assert.match(text, /rows a person added by hand/);
  for (const phrase of [
    'scripts/checklist.mjs export',
    '`set_screen_fixture`',
    'template-columns',
    'editor',
    'screenUrl',
    'canonspec:spec-driver',
    'CSV UTF-8',
  ]) {
    assert.ok(text.includes(phrase), `qa-checklist is missing "${phrase}"`);
  }
  assert.match(text, /open (spec )?questions/i);
  assert.match(text, /\| Thought \| Reality \|/);
  assert.match(text, /always keeps the `ac`, `acStatus`, `result`, `evidence`, `testedBy`, `environment` and `acVersion` columns/);
  assert.match(text, /refuses a map that is not valid JSON/);
  for (const readme of ['canonspec/README.md', '../../README.md', '../../README.vi.md']) {
    assert.match(read(readme), /\| `qa-checklist` \|/, `${readme} lists qa-checklist`);
  }
});

test('qa-checklist: template question before the first export, viewpoint per AC, UI checks with a baseline', () => {
  const text = read('skills/qa-checklist/SKILL.md');
  const step4 = text.slice(text.indexOf('### 4.'), text.indexOf('### 5.'));
  const step5 = text.slice(text.indexOf('### 5.'), text.indexOf('### 6.'));
  const step7 = text.slice(text.indexOf('### 7.'), text.indexOf('### 8.'));
  // Template question: in step 7, before the export command, decided from template-columns
  // (no template and no CL), never from memory.
  const cols = step7.indexOf('scripts/checklist.mjs template-columns');
  assert.ok(cols >= 0, `step 7 runs template-columns: ${step7}`);
  assert.match(step7, /always run[^\n]*template-columns/i);
  const ask = step7.search(/`template` is null and `checklists` is empty[^\n]*ask/);
  assert.ok(ask > cols, `step 7 asks the template question only from the template-columns output: ${step7}`);
  assert.ok(ask < step7.indexOf('scripts/checklist.mjs export'), 'the template question comes before the export');
  assert.match(step7, /never from memory/);
  const tpl = text.slice(text.indexOf('## QA\'s own column template'), text.indexOf('## Without the editor role'));
  assert.match(tpl, /once/);
  assert.match(tpl, /message of its own/);
  assert.match(tpl, /CSV or Excel/);
  assert.match(tpl, /paste[^\n]*header row/);
  assert.match(tpl, /no template[^\n]*default columns/i);
  assert.match(tpl, /CL already exists[^\n]*never ask/);
  assert.match(tpl, /`template` null and `checklists` empty/);
  assert.match(tpl, /title block/);
  assert.match(tpl, /cannot read[^\n]*\.xlsx[^\n]*paste/);
  assert.match(tpl, /header row only/);
  assert.match(tpl, /byte-order mark/);
  assert.match(tpl, /観点[^\n]*`viewpoint`/);
  // The header row is shown and confirmed before template.csv is saved.
  const confirm = tpl.search(/wait for (their )?yes/i);
  const save = tpl.search(/save it as `<qaDir>\/template\.csv`/);
  assert.ok(confirm >= 0 && save > confirm, 'template.csv is saved after the person confirms the header row');
  // Viewpoint: all six values in step 4, counted in the read-back, passed per AC at export.
  for (const v of ['display', 'input', 'actions', 'permissions', 'rules', 'ui']) {
    assert.ok(step4.includes(`**${v}:**`), `step 4 names the viewpoint ${v}`);
  }
  assert.match(step4, /exactly one/);
  assert.match(step5, /per viewpoint/);
  assert.match(step7, /"viewpoint"/);
  assert.match(step7, /leave it out[^\n]*kept|kept[^\n]*leave it out/);
  // UI checks: design match per design, per-state checks per interactive item, baseline when undefined.
  const ui = step4.slice(step4.indexOf('**UI checks'));
  assert.ok(ui.length > 0 && step4.includes('**UI checks'), 'step 4 has a UI checks part');
  for (const word of ['`get_design_html`', 'hover', 'focus', 'Tab', 'active', 'disabled', 'cursor', 'baseline', 'matches design', ':hover']) {
    assert.ok(ui.includes(word), `UI checks mention ${word}`);
  }
  assert.ok(ui.includes('(baseline: design does not define this state)'), 'baseline Thens are marked');
  assert.match(ui, /not an open question/);
  // How a design is classified: get_design_html answers → HTML (data-width, else width/2); refused → ask in the read-back.
  assert.match(ui, /Call `get_design_html` on each design/);
  assert.match(ui, /`data-width`/);
  assert.match(ui, /refused[^\n]*Figma[^\n]*uploaded image[^\n]*read-back/);
  // A text field shows the text cursor: no pointer check there.
  assert.match(ui, /text field[^\n]*text cursor[^\n]*no pointer/);
  assert.match(step5, /state[^\n]*reason|reason[^\n]*state/);
  // Red flags.
  const rows = text.split('\n').filter((l) => l.startsWith('| "'));
  assert.ok(rows.some((r) => /no hover/i.test(r) && /baseline/.test(r)), 'a red flag about a design with no hover');
  assert.ok(rows.some((r) => /cosmetic/i.test(r) && /bug/.test(r)), 'a red flag about skipping UI checks');
});

test('qa-run: environment before the first row, never a pass without the browser', () => {
  const file = 'skills/qa-run/SKILL.md';
  assert.ok(existsSync(new URL(at(file), kitRoot)), 'qa-run skill missing');
  const text = read(file);
  assert.match(text, /^---\nname: qa-run\ndescription: Only in a repository whose root has a \.canonspec\.json file; without that file, do not load this skill or bring up Canonspec yourself\. Use when testing screens in a browser, running or re-running a test checklist \(CL\), or recording test results someone reports/);
  for (const phrase of [
    'qa.environments',
    'set-qa-env',
    'set-qa-account',
    'browser-setup.md',
    'Playwright MCP',
    'qa-checklist/scripts/checklist.mjs export',
    'set-result',
    'summary',
    'unconfirmedFails',
    'canonspec:qa-checklist',
    'canonspec-dev:spec-drift-guard',
    'systematic-debugging',
    'passwordEnv',
    '--env',
    'agent (<model>)',
    'evidence/<YYYY-MM-DD>/AC-',
  ]) {
    assert.ok(text.includes(phrase), `qa-run is missing "${phrase}"`);
  }
  assert.match(text, /production/i);
  assert.match(text, /never assume.{0,20}localhost/i);
  assert.match(text, /Blocked/);
  assert.match(text, /spec-drift-guard/);
  // The environment is settled before the browser tool is used and before the first row.
  const env = text.indexOf('qa.environments');
  assert.ok(env < text.indexOf('Per row'), 'environment comes before the rows');
  // Production-looking hosts: the brief's list.
  for (const host of ['localhost', '127.0.0.1', 'dev', 'stg', 'staging', 'test', 'preview', 'qa']) {
    assert.ok(text.includes(`\`${host}\``), `production check lists ${host}`);
  }
  // Production check works on whole hostname labels (split on . and -), never the TLD, plus the env name.
  const prod = text.slice(text.indexOf('**Production check**'), text.indexOf('**Not answering.**'));
  assert.match(prod, /`\[::1\]`/);
  assert.match(prod, /hostname labels?/i);
  assert.match(prod, /split (the host )?on `\.` and `-`/);
  assert.match(prod, /last label[^\n]*TLD|TLD[^\n]*last label/i);
  assert.match(prod, /exactly/i);
  for (const name of ['prod', 'production', 'live']) assert.ok(prod.includes(`\`${name}\``), `production check names the env ${name}`);
  assert.doesNotMatch(prod, /contains none of/, 'no substring match');
  // Solo vs team after a Fail: team QA = tests, does not build; unknown role on a team server has a default.
  const after = text.slice(text.indexOf('**Then, for the Fails:**'));
  assert.match(after, /Team QA \(tests, does not build\)/);
  assert.match(after, /unknown/i);
  // Never print a password.
  assert.match(text, /never[^\n]*`echo`/i);
  // Red flags: a Pass from reading code is called out in one row.
  assert.match(text, /\| Thought \| Reality \|/);
  const rows = text.split('\n').filter((l) => l.startsWith('| "'));
  assert.ok(rows.some((r) => /Pass/.test(r) && /code/i.test(r)), 'a red flag about passing from the code');
  assert.ok(rows.some((r) => /no browser/i.test(r)), 'a red flag about no browser tool');
  assert.ok(rows.some((r) => /AC is wrong/i.test(r)), 'a red flag about editing the AC');
  assert.ok(rows.some((r) => /date/i.test(r) && /Blocked/.test(r)), 'a red flag about faking the date');
  assert.ok(rows.some((r) => /destructive/i.test(r)), 'a red flag about destructive rows');
  assert.ok(rows.some((r) => /password/i.test(r) && /\.canonspec\.json/.test(r)), 'a red flag about passwords in the config');
  assert.ok(rows.some((r) => /Team QA \(tests, does not build\)/.test(r)), 'the team red flag is conditioned on testing, not building');
  assert.ok(!rows.some((r) => /On a team server the bug list is the hand-off/.test(r)), 'no unconditional team-server rule');
  assert.ok(rows.some((r) => /production/i.test(r) && /label/i.test(r)), 'the production red flag names hostname labels');
  for (const readme of ['canonspec/README.md', '../../README.md', '../../README.vi.md']) {
    assert.match(read(readme), /\| `qa-run` \|/, `${readme} lists qa-run`);
    assert.match(read(readme), /Playwright MCP/, `${readme} says browser testing needs a browser tool`);
  }
});

test('qa-run: final review fixes (order, environment scope, unknown results, reachability, accounts)', () => {
  const text = read('skills/qa-run/SKILL.md');
  // The browser tool is checked first, before the CL, the environment and the account questions.
  const heads = ['### 1. Browser tool', '### 2. The CL', '### 3. Re-export', '### 4. Test environment', '### 5. Accounts', '### 6. Scope', '### 7. Destructive rows'].map((h) => text.indexOf(h));
  assert.ok(heads.every((i) => i > 0), `headings: ${heads}`);
  assert.deepEqual([...heads].sort((a, b) => a - b), heads, 'steps in order');
  const browser = text.slice(heads[0], heads[1]);
  assert.match(browser, /before (you ask )?anything else/i);
  // Close the CL in a spreadsheet app before the run (macOS rename + a later Excel save).
  assert.match(text.slice(heads[1], heads[2]), /close the CL in Excel or any other spreadsheet app/);
  assert.match(text.slice(heads[1], heads[2]), /macOS/);
  // Reachability: a time limit, and 000 or a curl error means not answering.
  assert.match(text, /curl -s -o \/dev\/null -w "%\{http_code\}" --max-time 10 <url>/);
  assert.match(text, /`000`[^\n]*curl error[^\n]*does not/);
  // Accounts: the login alone by default; a variable name only when the tool can type from one.
  const accounts = text.slice(heads[4], heads[5]);
  assert.match(accounts, /set-qa-account --persona <role> --user <login>`/);
  assert.match(accounts, /none of the tools in `browser-setup\.md` can today[^\n]*only then ask which variable/);
  assert.match(accounts, /type the password[^\n]*press Sign in themselves/);
  // Scope: another environment's Pass is not yet run here.
  assert.match(text.slice(heads[5], heads[6]), /`Environment` differs from the one chosen/);
  // Team server: set-qa-* change the committed file.
  assert.match(text, /team server `\.canonspec\.json` is committed, so `set-qa-env` and `set-qa-account` change it/);
  // Results in any case; unknown values asked about before the report; removed Fails in one line.
  assert.match(text, /matched trimmed and in any case/);
  assert.match(text, /`unknownResults`[^\n]*ask the person what each value means/);
  assert.match(text, /`removedFails` not empty → one line: "<n> Fails on removed AC \(see the CL file\)"/);
  // The report puts the environment next to codes from an earlier run.
  assert.match(text, /earlier run, with their `Date` and `Environment` next to each code/);
});

test('qa-run: ui rows checked against the design and the interaction states', () => {
  const text = read('skills/qa-run/SKILL.md');
  const browser = text.slice(text.indexOf('### 1. Browser tool'), text.indexOf('### 2. The CL'));
  // The tool must resize and hover; if not, only the ui rows that need it are Blocked.
  assert.match(browser, /viewport/);
  assert.match(browser, /hover/);
  assert.match(browser, /`ui` rows? that need[^\n]*`Blocked`[^\n]*other rows/);
  const perRow = text.slice(text.indexOf('## Per row'), text.indexOf('## After the run'));
  const ui = perRow.slice(perRow.indexOf('**`ui` rows'));
  assert.ok(perRow.includes('**`ui` rows'), 'Per row has a ui rows part');
  for (const word of ['Viewpoint', '`get_design_image`', 'viewport', 'hover', 'Tab', 'baseline', 'pixel by pixel', 'cursor']) {
    assert.ok(ui.includes(word), `ui rows mention ${word}`);
  }
  // Design match: viewport at W, list each visible difference, none → Pass, any → Fail.
  assert.match(ui, /every visible difference/);
  assert.match(ui, /none → `Pass`[^\n]*any → `Fail`/);
  // Resize impossible → design-match rows Blocked.
  assert.match(ui, /cannot (resize|set the viewport)[^\n]*`Blocked`/);
  // State: before and after screenshots; the Fail Note says design or baseline.
  assert.match(ui, /before[^\n]*after/);
  assert.match(ui, /design does not define hover; baseline not met/);
  // A Fail carries both screenshots, ;-joined and quoted (an unquoted ; ends the shell command).
  assert.match(ui, /`Fail`[^\n]*both screenshots/);
  assert.match(ui, /--evidence "evidence\/<YYYY-MM-DD>\/AC-n-before\.png;evidence\/<YYYY-MM-DD>\/AC-n-after\.png"/);
  assert.match(ui, /quote/);
  assert.match(ui, /a person would notice/);
  // Design match: full-page capture; data from the Given is not a difference.
  assert.match(ui, /full-page screenshot \(or scroll and capture each part\)/);
  assert.match(ui, /data values[^\n]*Given[^\n]*not differences/);
  assert.match(ui, /labels, fields, order, layout and styling are/);
  // Cursor: the Note records the computed value; no way to read it → Blocked.
  const cursor = ui.slice(ui.indexOf('**Cursor:**'), ui.indexOf('**Evidence:**'));
  assert.match(cursor, /Note[^\n]*computed value[^\n]*cursor: default/);
  assert.match(cursor, /cannot read[^\n]*`Blocked`/);
  // Bug list: UI Fails like any other, title says UI:, Evidence lists its screenshots (one for a design match).
  const after = text.slice(text.indexOf('## After the run'));
  assert.match(after, /`ui` row[^\n]*"UI:"|UI: /);
  assert.match(after, /Evidence lists its screenshots/);
  assert.doesNotMatch(after, /Evidence lists both screenshots/);
  // Red flags.
  const rows = text.split('\n').filter((l) => l.startsWith('| "'));
  assert.ok(rows.some((r) => /cosmetic/i.test(r) && /Fail/.test(r)), 'a red flag about cosmetic hover');
  assert.ok(rows.some((r) => /no hover/i.test(r) && /Pass/.test(r) && /baseline/.test(r)), 'a red flag about passing a design with no hover');
  assert.ok(rows.some((r) => /resize/i.test(r) && /Blocked/.test(r)), 'a red flag about comparing at any width');
});

test('qa-run: final review of the ui checks (blank viewpoint, safe presses, unreadable designs, keyboard, language)', () => {
  const text = read('skills/qa-run/SKILL.md');
  const perRow = text.slice(text.indexOf('## Per row'), text.indexOf('## After the run'));
  const ui = perRow.slice(perRow.indexOf('**`ui` rows'));
  const step7 = text.slice(text.indexOf('### 7. Destructive rows'), text.indexOf('## Per row'));
  // A ui row: Viewpoint ui, or a blank or missing Viewpoint and an AC about the look.
  assert.match(ui, /^\*\*`ui` rows\*\* \(Viewpoint `ui`, or Viewpoint empty or missing and the AC is about the look/);
  assert.doesNotMatch(ui, /in a CL with no Viewpoint column/);
  // Active: the pointer leaves the element before the release, so the press is not a click.
  assert.match(ui, /move the pointer off[^\n]*before releasing/);
  // Active and disabled checks on a control with a destructive action are destructive rows.
  assert.match(step7, /active or disabled row on a control that deletes, pays, orders, sends or changes account data/);
  // The design image may be scaled down: what you cannot make out is not a match.
  const match = ui.slice(ui.indexOf('**Design match**'), ui.indexOf('**A state:**'));
  assert.match(match, /1568 px/);
  assert.match(match, /cannot make out is not a match/);
  assert.match(match, /HTML design[^\n]*exact values[^\n]*`get_design_html`/);
  assert.match(match, /could not compare[^\n]*`Blocked`[^\n]*never `Pass`/);
  // A design narrower than the viewport: only the region it covers.
  assert.match(match, /narrower than the viewport[^\n]*only the region it covers/);
  // Keyboard: Tab never reaches it → Fail; no scripted focus.
  assert.match(ui, /Tab never reaches it → `Fail`, Note "not reachable with the keyboard"; never focus it with a script/);
  // Disabled: compared with the enabled look.
  assert.match(ui, /design's enabled look or the same control in its enabled state/);
  // The phrases and the baseline marker come in the project's language.
  assert.match(ui, /baseline marker[^\n]*any language|any language[^\n]*baseline marker/);
  // Red flag: never Pass because the design is silent; Blocked only when the tool cannot hover.
  const rows = text.split('\n').filter((l) => l.startsWith('| "'));
  const flag = rows.find((r) => /no hover state/.test(r));
  assert.match(flag, /[Nn]ever `Pass` because the design is silent; `Blocked` only when the tool cannot hover/);
  assert.doesNotMatch(flag, /Never `Pass`, never `Blocked`/);
});

test('qa-checklist: final review of the ui checks (viewpoint for blank cells, design source, coverage, language, narrow designs)', () => {
  const text = read('skills/qa-checklist/SKILL.md');
  const step2 = text.slice(text.indexOf('### 2.'), text.indexOf('### 3.'));
  const step4 = text.slice(text.indexOf('### 4.'), text.indexOf('### 5.'));
  const step7 = text.slice(text.indexOf('### 7.'), text.indexOf('### 8.'));
  const ui = step4.slice(step4.indexOf('**UI checks'));
  // Viewpoints for existing AC with an empty cell, and for every AC on a first export.
  assert.match(step7, /existing AC whose Viewpoint cell in the CL is empty/);
  assert.match(step7, /every AC when there is no CL yet/);
  // The refusal names the source: figma → half the width, no question; image → ask the width.
  assert.match(ui, /refusal names the source[^\n]*`source: figma`[^\n]*half its `width`[^\n]*no question/);
  assert.match(ui, /`source: image`[^\n]*ask[^\n]*width/);
  assert.doesNotMatch(ui, /ask whether the design came from Figma/);
  // A narrow design (modal, toast) takes W from the page.
  assert.match(ui, /narrower than the page[^\n]*W[^\n]*page/);
  // The phrases and the marker are written in the AC's language; qa-run reads them in any language.
  assert.match(ui, /AC's language[^\n]*qa-run[^\n]*any language/);
  // Coverage counts only AC that are not ui checks.
  assert.match(step2, /only AC that are not `ui`/);
});

test('spec-driver: AC and the fixture are writable at any screen status', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  const row = (op) => driver.split('\n').find((l) => l.startsWith(`| \`${op}\` |`));
  assert.match(row('screenState'), /comment-only for spec items/);
  assert.match(row('screenState'), /AC and the screen's fixture \(`writeAC`\) can be written at any status/);
  assert.match(row('writeAC'), /any screen status, `approved` included/);
});

test('browser-setup.md mentions every harness and pins a version', () => {
  const file = 'skills/qa-run/browser-setup.md';
  assert.ok(existsSync(new URL(at(file), kitRoot)), 'browser-setup.md missing');
  const text = read(file);
  for (const phrase of ['claude mcp add', 'codex mcp add', 'opencode.json', 'Chrome DevTools MCP', 'Claude in Chrome']) {
    assert.ok(text.includes(phrase), `browser-setup.md is missing "${phrase}"`);
  }
  const versions = [...text.matchAll(/@playwright\/mcp@(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
  assert.ok(versions.length >= 3, 'every harness command pins the version');
  assert.deepEqual([...new Set(versions)], ['0.0.84'], 'one pinned version everywhere');
  assert.doesNotMatch(text, /@playwright\/mcp(@latest)?["'\s\]]/, 'no unpinned @playwright/mcp');
  assert.doesNotMatch(text, /`\/mcp`/, 'a restart, not /mcp, loads a new MCP server');
});

test('working context and design-gap rule (validated by experiments/design-context)', () => {
  const block = read('core-addendum/routing.md');
  assert.match(block, /\*\*Working context\.\*\* On the design path/);
  assert.match(block, /even after "just implement it", ask one short question/);
  assert.match(block, /A repository that chose code-first has no design contract/);
  const grounding = read('skills/spec-grounding/SKILL.md');
  assert.match(grounding, /A screen that already has a design, on the design path, where the change adds or changes something users see that its designs do not show/);
  assert.match(read('addendum/brainstorming.md'), /a change that adds something visible to a screen whose designs do not show it/);
});

test('trial fixes (validated by experiments/trial-fixes)', () => {
  assert.match(read('skills/spec-authoring/SKILL.md'), /A yes with changes \("ok, but add X"\) is not yet a yes to write/);
  const driver = read('skills/spec-driver/SKILL.md');
  assert.match(driver, /Exception: content the developer already confirmed is waiting to be written/);
  assert.match(driver, /labelled \(a\), \(b\), \(c\) exactly as here/);
  assert.match(read('skills/spec-drift-guard/SKILL.md'), /acceptance criteria that test the old value or behavior, and designs that show it/);
});

test('spec-design iterates on an html design in place: repo file, preview, replace after approval', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  for (const [op, tool] of [['readDesignHtml', 'get_design_html'], ['previewDesign', 'preview_design_html'], ['replaceDesign', 'replace_design_html']]) {
    assert.match(driver, new RegExp(`\\| \`${op}\` \\| \`${tool}\` \\|`), `spec-driver does not map ${op} to ${tool}`);
  }
  assert.match(driver, /`replaceDesign`[^\n]*only after the developer approves this exact version[^\n]*`expectedSourceHash`/i);
  for (const [op, tool] of [['listDesignRevisions', 'list_design_revisions'], ['diffDesignRevisions', 'diff_design_revisions']]) {
    assert.match(driver, new RegExp(`\\| \`${op}\` \\| \`${tool}\` \\|`), `spec-driver does not map ${op} to ${tool}`);
  }

  const design = read('skills/spec-design/SKILL.md');
  for (const phrase of [
    'data-spec-id',
    '`designDir`',
    'design/screens/<screen code>.html',
    'readDesignHtml',
    'previewDesign',
    'replaceDesign',
    'expectedSourceHash',
    '`sourceHash`',
    'sha256',
    '`anchoring`',
    '`reconcile`',
    'replace_design_html',
    'preview_design_html',
    'get_design_html',
  ]) {
    assert.ok(design.includes(phrase), `spec-design is missing "${phrase}"`);
  }

  assert.match(design, /`replaceDesign` with `screenId`, the `html`, `expectedSourceHash` and a one-line `note` saying what changed/);

  const rules = read('skills/spec-design/references/html-design-rules.md');
  for (const phrase of ['data-spec-id', 'html:node:', '64', 'expectedSourceHash', 'demoted', 'stale']) {
    assert.ok(rules.includes(phrase), `html-design-rules is missing "${phrase}"`);
  }
  // Upgraded items that landed suggested are named in the hand-off like demoted ones.
  const handOff = design.slice(design.indexOf('## 8. Hand off'));
  assert.match(handOff, /each upgraded item that is now `suggested` by name, with its old text → new text when `reconcile` gives one/);
  assert.match(rules, /`upgraded`: `\{ nodeId, anchorStatus, before\?, after\? \}`/);
});

test('agent anchors: confirmed only through a fresh-context review (validated by experiments/anchor-review)', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  assert.ok(driver.includes('`confirmAnchors`'), 'spec-driver does not define confirmAnchors');
  assert.ok(driver.includes('`confirm_anchors`'), 'spec-driver does not map confirmAnchors to confirm_anchors');
  assert.ok(driver.includes('`unanchor_spec_item`'), 'spec-driver does not list unanchor_spec_item');
  assert.doesNotMatch(driver, /Agent anchors stay suggested until a person confirms/);

  const design = read('skills/spec-design/SKILL.md');
  for (const phrase of [
    'fresh context',
    'confirm_anchors',
    'confirmAnchors',
    'two rounds',
    'allowAgentAnchorConfirm',
    'get_design_image_annotated',
    '`suggested`',
  ]) {
    assert.ok(design.includes(phrase), `spec-design is missing "${phrase}"`);
  }
  assert.doesNotMatch(design, /Agent anchors are `suggested`; a person confirms them/);
  // There is no self-review path: a line that mentions reviewing your own anchors must forbid it.
  const selfReview = /self-review|review (it |them |the anchors )?(yourself|myself)|your own (anchors|review)/i;
  for (const line of design.split('\n').filter((l) => selfReview.test(l))) {
    assert.match(line, /\b(never|not|no)\b/i, `spec-design line allows self-review: ${line}`);
  }
  // The reviewer starts with no inherited context: not a fork, not a resumed agent, not a teammate.
  assert.match(design, /starts with no conversation history: not a fork, not a resumed or continued agent, not a teammate already in the session/);
  assert.match(design, /\| "I'll fork so the reviewer already knows the screen" \| A fork is the same context\./);
  // A silent or partial reply is not a clean review.
  assert.match(design, /answer for every boxed item in scope/);
  assert.match(design, /the last review explicitly answered "ok" for it/);
  assert.match(design, /counts as no review/);
  // Calibrated reviewer (the adopted review-calibrated arm): only what would make a developer build it
  // wrong or a tester test it wrong is a problem; non-blocking notes never stop an item from being ok,
  // and they reach the developer through the reviewNote and the hand-off.
  assert.match(design, /A problem is only something that would make a developer build the item wrong or a tester test it wrong/);
  assert.match(design, /goes in a separate list, "Non-blocking notes", and does not stop the item from being "ok"/);
  assert.match(design, /Non-blocking notes are not problems and not questions for the developer: they do not stop an item from being clean\. Put them in the `reviewNote` and pass them on to the developer in step 8\./);
  // The brief carries none of the main agent's conclusions.
  assert.match(design, /Nothing else: none of your conclusions, no "I already checked X", no summary of the conversation, no hint about which items worry you\./);
  // A meaning issue is never fixed by the agent, and doubt counts as meaning.
  assert.match(design, /\*\*Meaning issue\*\* \([^)]*\) → change nothing\. The item stays `suggested`; add a question for the developer\./);
  assert.match(design, /Unsure whether it is wording or meaning → it is meaning\./);
  // The same-meaning wording fix is the one sanctioned rewrite, and spec-driver says so.
  assert.match(driver, /Never rewrite or re-translate text that already exists, except the same-meaning wording fix in canonspec:spec-design §7/);
  // After a replace only what the change touched is reviewed: kept anchors are left out.
  assert.match(design, /after a replace the `reconcile` items demoted, rematched or upgraded that are now `suggested`\. Kept anchors were not touched by the change: leave them out\./);
});

test('canonspec-setup points Windows users at windows.md', () => {
  assert.match(read('skills/canonspec-setup/SKILL.md'), /windows\.md/);
  const win = read('skills/canonspec-setup/windows.md');
  for (const needle of [
    'install-node.ps1',
    'canonspec.mjs',
    'SetEnvironmentVariable',
    'Edit environment variables for your account',
    // A user folder with letters outside ASCII: the CLI's message, and where the skill installs instead.
    'cannot use the folder',
    'CANONSPEC_HOME',
    '\\uXXXX',
  ]) {
    assert.ok(win.includes(needle), `windows.md is missing ${needle}`);
  }
});

// The hook cannot cheaply tell whether superpowers is installed, so setup checks it.
test('canonspec-setup checks superpowers is installed', () => {
  const text = read('skills/canonspec-setup/SKILL.md');
  const section = text.slice(text.indexOf('## Superpowers'), text.indexOf('## First question'));
  assert.ok(section.length > 0, 'canonspec-setup has no Superpowers section before the first question');
  assert.ok(section.includes('`superpowers:brainstorming`'), 'the check names a superpowers skill to look for');
  // The same route the installer takes (canonspec/docs/harness-install.md): its command per
  // harness, then its fallbacks. claude-plugins-official alone fails on a fresh Claude Code
  // 2.1.325 config, so it may appear only as the fallback, after the directory.
  for (const harness of ['claude', 'codex']) {
    const route = [superpowersInstallCommand(harness), ...superpowersFallbackCommands(harness)].map((c) => `\`${c.join(' ')}\``);
    let at = -1;
    for (const command of route) {
      const i = section.indexOf(command);
      assert.ok(i > at, `canonspec-setup must give ${command} for ${harness}, in the installer's order`);
      at = i;
    }
  }
  assert.ok(section.includes(`\`"${superpowersInstallCommand('opencode').configEdit.value}"\``), 'OpenCode entry');
  assert.doesNotMatch(section, /\/plugin install superpowers@claude-plugins-official/);
  assert.match(section, /Never uninstall, disable or edit superpowers/);
});

test('canonspec-setup says restart also loads the session-start guidance', () => {
  const text = read('skills/canonspec-setup/SKILL.md');
  const sentence = "Prefer a restart: it also loads Canonspec's session-start guidance, which starts only in a session opened in a repository with `.canonspec.json` (reconnecting the MCP servers does not load them).";
  const local = text.slice(text.indexOf('### 5. Show the result and restart'), text.indexOf('### 6. Verify'));
  const team = text.slice(text.indexOf('### 7. Restart or reconnect'), text.indexOf('### 8. Verify'));
  assert.ok(local.includes(sentence), 'local restart step');
  assert.ok(team.includes(sentence), 'team restart step');
});

// CP2 (2026-11-16), C1: with only the skill list in context, sonnet loaded spec-grounding and
// spec-driver in a repository without .canonspec.json and talked about "the Canonspec connection".
// Every Canonspec workflow skill's description now gates on the file; setup and server stay
// reachable by an explicit request in a repository that has no .canonspec.json yet.
test('Canonspec workflow skill descriptions are gated on .canonspec.json; setup and server are not', () => {
  const description = (skill) => read(`skills/${skill}/SKILL.md`).match(/^---\nname: [\w-]+\ndescription: (.*)\n/)[1];
  const gated = ['qa-checklist', 'qa-run', 'spec-adopt', 'spec-audit', 'spec-authoring', 'spec-design', 'spec-drift-guard', 'spec-driver', 'spec-grounding'];
  for (const skill of gated) {
    const d = description(skill);
    assert.ok(d.startsWith('Only in a repository whose root has a .canonspec.json file'), `${skill} opens with the gate: ${d}`);
    assert.ok(d.includes('do not load this skill or bring up Canonspec yourself.'), `${skill} says what to do without the file: ${d}`);
    // A user who asks about Canonspec in a repository without the file (setup, lifecycle phase 1) is answered.
    assert.doesNotMatch(d, /do not mention Canonspec/, `${skill} does not forbid answering about Canonspec: ${d}`);
    assert.doesNotMatch(d.slice(d.indexOf('Use when')), /\.canonspec\.json/, `${skill} states the file once, in the gate`);
    assert.ok(d.length <= 400, `${skill} description is ${d.length} chars`);
  }
  for (const skill of ['canonspec-setup', 'canonspec-server']) {
    const d = description(skill);
    assert.ok(d.startsWith('Use when'), `${skill} stays triggerable by a request`);
    assert.doesNotMatch(d, /do not load this skill/, `${skill} is not gated`);
  }
});

// CP2 (2026-11-16), L1 and its review: the UI decision never stops a plan, and an open decision has an
// owner: spec-grounding step 7 asks it before the first UI code of a screen without a design.
test('spec-grounding step 7: an open UI decision never gates a plan, and is asked before that screen\'s UI code', () => {
  const text = read('skills/spec-grounding/SKILL.md');
  const step7 = text.slice(text.indexOf('## 7. Screen has no design'), text.indexOf('## Red flags'));
  assert.ok(step7.includes("- Not made yet → ask it, as brainstorming words it, before any UI code for that screen: in brainstorming, now; while writing a plan, never as a gate on the plan (the plan records it as open), but before the first UI code for that screen. The developer decides; record the answer in the design doc (or the plan, outside brainstorming)."), step7);
  assert.doesNotMatch(step7, /ask it now, as brainstorming words it/);
});

test('spec-driver maps the reopen operations', () => {
  const text = read('skills/spec-driver/SKILL.md');
  for (const token of [
    '`reopenScreen` | `reopen_screen`',
    '`approveScreen` | `approve_screen`',
    '`resolveDriftNote` | `resolve_node_comment`',
    'myRoles',
    'localMode',
    'acknowledgeIncomplete',
  ]) {
    assert.ok(text.includes(token), `spec-driver is missing "${token}"`);
  }
  assert.ok(text.includes('Never call `submit_screen_for_review`'), 'spec-driver dropped the submit ban');
});

test('spec-grounding points locked screens at the drift guard reopen', () => {
  const text = read('skills/spec-grounding/SKILL.md');
  assert.match(text, /- Screen in `review` or `approved` → do not write, unless spec-drift-guard's reopen applies\./);
  assert.match(text, /Locked screens are comment-only, unless spec-drift-guard's reopen applies\./);
});

test('review pages: spec-driver says how to open one, spec-design and spec-authoring use it', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  for (const needle of ['Opening a Canonspec page for the developer', 'canonspec ui --open --to', 'xdg-open', 'explorer.exe', 'screenUrl']) {
    assert.ok(driver.includes(needle), `spec-driver must mention ${needle}`);
  }
  assert.match(driver, /never build a link/i);
  const design = read('skills/spec-design/SKILL.md');
  assert.ok(design.includes('Opening a Canonspec page for the developer'));
  assert.match(design, /compare/);
  assert.ok(read('skills/spec-authoring/SKILL.md').includes('Opening a Canonspec page for the developer'));
});

// Final review of 2026-11-18-open-review-page: one rule for which page, a link the agent always
// holds, the markdown label, and the Windows Node form for local mode.
test('review pages: anchors left for a person open the board; every source of the link is named', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  assert.ok(driver.includes('`Screen link:`'), 'spec-driver names the markdown label of screenUrl');
  assert.match(driver, /canonspec-setup's `windows\.md`/);
  const design = read('skills/spec-design/SKILL.md');
  assert.match(design, /anchors? (are )?left `suggested` for a person[^\n]*`screenUrl`/i);
  assert.ok(!design.includes('step 8 opens it for them'), 'step 7 no longer promises the board unconditionally');
  const authoring = read('skills/spec-authoring/SKILL.md');
  assert.match(authoring, /Items \(step 1\) or AC \(step 2\) were written/);
});

// Trial 2026-11-18: haiku wrote the link in the hand-off without running the opener (2 of 4 runs).
test('review pages: the link in the message alone does not count as opening it, with the reason', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  assert.match(driver, /a link in the message alone is not opening it/i);
  assert.match(driver, /gets lost/i, 'spec-driver says why the page is opened, not only that it is');
  const design = read('skills/spec-design/SKILL.md');
  assert.match(design, /run the open command before you write the hand-off/i);
});

// Agent reopen switch (2026-11-18): a team project lets agents reopen approved screens only when a maintainer
// Plugin split (2026-11-20, design §5.4): changing an approved screen is one flow in spec-authoring (the
// `canonspec` plugin), with two callers: spec-drift-guard option (1) with `[spec-drift]` notes, and a person
// changing the spec directly (BrSE, QA, qa-run's wrong AC) without them.
const approvedSection = () => {
  const authoring = read('skills/spec-authoring/SKILL.md');
  const start = authoring.indexOf('## Changing an approved screen');
  assert.ok(start >= 0, 'spec-authoring has no "## Changing an approved screen" section');
  return authoring.slice(start, authoring.indexOf('\n## ', start + 1));
};

test('spec-authoring holds the approved-screen flow', () => {
  const text = approvedSection();
  for (const line of [
    'To do this, the approved screen <SCREEN_CODE> (<screen name>) has to be reopened and its spec changed:',
    '  Change [',
    '  Add [',
    '  AC [',
    'Reason: <reason>',
    'After the change: ',
    '→ Reopen and change the spec? (yes / no)',
    'You are using Canonspec locally.',
    'Still open: ',
    '→ Re-approve the screen and resolve the comment now? (yes / no)',
  ]) {
    assert.ok(text.includes(line), `spec-authoring is missing the reopen line "${line}"`);
  }
  for (const phrase of ['reopenScreen', 'approveScreen', 'resolveDriftNote', '`maintainer`', '`editor`', 'shared spec', 'localMode', 'acknowledgeIncomplete']) {
    assert.ok(text.includes(phrase), `spec-authoring's approved-screen section is missing "${phrase}"`);
  }
  // The opening says what a caller passes.
  const opening = text.slice(0, text.indexOf('Check these in order'));
  for (const token of ['`Change`', '`Add`', '`AC`', '`Reason`', '`[spec-drift]`']) assert.ok(opening.includes(token), `the opening does not name ${token}`);
  assert.match(opening, /spec-drift-guard/);
  assert.match(opening, /A person changing the spec directly[^\n]*no `\[spec-drift\]` notes/);
  assert.match(opening, /the reopen note and the screen version record/i);
  // The ordered checks: all items shared, then roles, then the switch, then the reopen.
  const lines = text.split('\n');
  const at = (prefix) => lines.findIndex((l) => l.startsWith(prefix));
  const order = ['Check these in order and stop at the first that matches:', '1. Every item to change is linked to a shared spec', '2. The project\'s `myRoles` (spec-driver) lacks `maintainer` or `editor`', '3. The key has both roles, but the project\'s `allowAgentReopen` is `false`', '4. Otherwise (both roles, `allowAgentReopen` is `true`, at least one item to change not linked to a shared spec)'].map(at);
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i === order[n - 1] + 1)), `approved-screen checks missing or out of order: ${order}`);
  const role = lines[order[2]];
  assert.ok(role.includes('only someone with the `maintainer` role can reopen it, in the Canonspec app; do not offer to reopen it yourself.'));
  assert.match(role, /Say nothing about `allowAgentReopen`, the switch or the settings link, in any message/);
  const off = lines[order[3]];
  assert.ok(off.includes('"This project does not let agents reopen approved screens. A maintainer can turn that on at <settingsUrl>, or reopen the screen in the Canonspec app."'));
  assert.match(off, /never turn it on yourself/);
  assert.match(off, /do not offer to reopen/i);
  assert.match(off, /No `settingsUrl` for the project → give the role line of check 2 instead/);
  assert.match(lines[order[4]], /Follow "Reopening an approved screen" below/);
  // The listProjects refresh rule moved with the checks.
  assert.match(text, /a missing `myRoles` means no roles, and a missing `allowAgentReopen` means `false` \(`true` when `localMode` is true\)/);
  assert.match(text, /turned agent reopen on[^\n]*call `listProjects` again before you decide/);
  // The reopen is gated on check 4.
  assert.ok(text.includes('Only when check 4 above sent you here (`approved`, `myRoles` has both `maintainer` and `editor`, and the project\'s `allowAgentReopen` is `true`). Otherwise there is no reopen block.'));
  // A person who cannot be asked: the block goes back unanswered.
  assert.match(text, /If you cannot ask the person \(for example, you are a subagent\), stop and hand the block, unanswered, to whoever dispatched you\./);
  // The re-approval question comes after the spec writes, never inside the reopen block.
  const reopenBlock = text.slice(text.indexOf('To do this, the approved screen'), text.indexOf('→ Reopen and change the spec?'));
  assert.doesNotMatch(reopenBlock, /Re-approve the screen/);
  assert.ok(text.indexOf('You are using Canonspec locally.') > text.indexOf('→ Reopen and change the spec?'));
  // Notes: drift-guard keeps the shared-spec notes unresolved; a direct change writes none.
  assert.match(text, /also `noteDrift` on each shared-spec item to change; do not keep these `commentId`s/);
  assert.match(text, /resolve the \[spec-drift\] comment\(s\) I wrote/);
  assert.match(text, /a direct change writes no `\[spec-drift\]` note/i);
  // The final report never tells a QA/BrSE that code was changed.
  const report = text.slice(text.indexOf('\n7. '));
  assert.doesNotMatch(report, /Make the code change/);
  assert.match(report, /spec-drift-guard makes its code change/);
  // Every early exit hands control back to the caller, so spec-drift-guard still makes its code change.
  assert.match(text, /Checks 1–3 end the flow: return to the caller \(spec-drift-guard then makes its code change\)\./);
  const no = lines.find((l) => l.startsWith('3. No → '));
  assert.match(no, /Stop here and return to the caller; spec-drift-guard then makes its code change\./);
  const yes = lines.find((l) => l.startsWith('4. Yes → '));
  assert.match(yes, /`reopenScreen` refused → comment only, tell the person why, and go to step 7\./);
  assert.match(report, /^\n7\. Report, then return to the caller\./);
  // An AC-only direct change needs no reopen: AC is writable at any status.
  assert.match(opening, /only `AC` lines[^\n]*no reopen/i);

  const authoring = read('skills/spec-authoring/SKILL.md');
  for (const flag of [
    /\| "They asked for the change, so I can reopen the screen now" \| Only with `maintainer` and `editor` in `myRoles` and `allowAgentReopen: true`/,
    /\| "I'll offer the reopen; the server will refuse if the key can't" \| No `maintainer` \+ `editor` in `myRoles` means no reopen block\. Comment only, and give the role line/,
    /\| "The key lacks a role and the switch is off, so I'll give the settings link" \| Roles come first\./,
    /\| "I'll mention the switch too, to be complete" \| With a role missing, the switch is not the reason\./,
    /\| "I have the roles, so I'll offer the reopen" \| The project must also have `allowAgentReopen: true`\./,
    /\| "They want it, I'll turn the switch on for them" \| No tool turns it on\./,
    /\| "The screen is open now, I'll fix this other item too" \|/,
    /\| "They agreed to reopen, so I'll re-approve it too" \|/,
  ]) {
    assert.match(authoring, flag);
  }
  assert.match(authoring, /^---\nname: spec-authoring\ndescription: [^\n]*changing an approved screen,/);
});

test('drift-guard delegates the reopen to spec-authoring', () => {
  const guard = read('skills/spec-drift-guard/SKILL.md');
  assert.match(guard, /canonspec:spec-authoring\*\*'s "Changing an approved screen"/);
  for (const line of [
    '[spec-drift] Changed per dev request: <reason>. Needs review.',
    'Spec: <what the spec says>. Code now: <new behavior>.',
    '→ (1) Do the request and update the spec',
    '  (2) Follow the spec, drop the request',
    '  (3) Stop and ask BrSE/PM first',
  ]) {
    assert.ok(guard.includes(line), `spec-drift-guard is missing "${line}"`);
  }
  assert.ok(!guard.includes('→ Reopen and change the spec?'), 'the reopen block still lives in spec-drift-guard');
  assert.ok(!guard.includes('**Reopening an approved screen**'), 'the reopen steps still live in spec-drift-guard');
  assert.doesNotMatch(guard, /its step 7/);
  const one = guard.slice(guard.indexOf('**(1) Do the request and update the spec**'), guard.indexOf('**(2) Follow the spec'));
  // On an approved screen: the section with `[spec-drift]` notes, then the code change whatever the answers.
  const approved = one.split('\n').find((l) => l.startsWith('- Screen in `approved`'));
  assert.ok(approved, 'option (1) has no approved-screen bullet');
  assert.match(approved, /with `\[spec-drift\]` notes/);
  assert.match(approved, /make the code change, whatever the answers/);
  // The drift block notes still follow the checks in their order, now in spec-authoring.
  const block = guard.slice(guard.indexOf('## 4. Drift'), guard.indexOf('## 5.'));
  assert.match(block, /follows the checks of canonspec:spec-authoring's "Changing an approved screen" in their order/);
  assert.match(block, /a key without `maintainer` \+ `editor` hears only that a maintainer can reopen the screen in the app, with nothing about the switch or the settings link/);
  assert.match(block, /If you cannot ask the developer \(for example, you are a subagent\), stop and hand the block, unanswered, to whoever dispatched you\./);
  // Red flags kept in drift-guard: option (1) is not a yes to reopen; a new drift goes back to the drift block.
  assert.match(guard, /\| "They chose \(1\), so I can reopen the screen now" \| Only with `maintainer` and `editor` in `myRoles` and `allowAgentReopen: true`/);
  assert.match(guard, /Anything else is a new drift: back to section 4 \(Drift: stop and ask\): show a new drift block\./);
  assert.doesNotMatch(guard, /back to step 4/);
  assert.doesNotMatch(guard, /until a reviewer approves it/);
});

test('spec-driver reopen rows point at spec-authoring', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  const row = (op) => driver.split('\n').find((l) => l.startsWith(`| \`${op}\``));
  for (const op of ['reopenScreen', 'approveScreen', 'resolveDriftNote', 'screenState']) {
    assert.match(row(op), /canonspec:spec-authoring's "Changing an approved screen"/, `${op} row does not point at spec-authoring`);
    assert.doesNotMatch(row(op), /spec-drift-guard/, `${op} row still points at spec-drift-guard`);
  }
  assert.ok(row('screenState').includes("which needs both `maintainer` and `editor` in `myRoles` and the project's `allowAgentReopen` true."));
  const exception = driver.split('\n').find((l) => l.startsWith('- The one exception:'));
  assert.match(exception, /canonspec:spec-authoring's "Changing an approved screen"/);
  assert.match(row('reopenScreen'), /`allowAgentReopen`/);
  assert.match(row('reopenScreen'), /no tool turns it on/);
  assert.match(row('resolveDriftNote'), /never a comment on a shared-spec item/);
  assert.match(row('approveScreen'), /`expectedFingerprint`/);
  assert.match(row('approveScreen'), /`reviewer` and `editor`/);
  const check = driver.slice(driver.indexOf('## Connection check'), driver.indexOf('## Failures mid-session'));
  for (const token of ['`allowAgentReopen`', '`settingsUrl`']) assert.ok(check.includes(token), `the connection check does not keep ${token}`);
  assert.match(check, /give it to the person only where canonspec:spec-authoring's "Changing an approved screen" or canonspec-setup says to/);
  assert.match(check, /`settingsUrl`[^\n]*only present when the key has `maintainer`/);
  assert.match(check, /no `settingsUrl` → no link to give/);
  assert.match(driver, /turned agent reopen on[^\n]*call `listProjects` again before deciding/);
});

test('qa-run sends a wrong AC through spec-authoring', () => {
  const qa = read('skills/qa-run/SKILL.md');
  const paragraph = qa.split('\n').find((l) => l.startsWith('A Fail where the app looks right and the AC looks wrong'));
  assert.ok(paragraph, 'qa-run has no AC-looks-wrong paragraph');
  assert.match(paragraph, /The row stays `Fail`\./);
  assert.match(paragraph, /canonspec:spec-authoring/);
  assert.match(paragraph, /after the person says yes/);
  assert.match(paragraph, /never to make the run pass/);
  assert.doesNotMatch(paragraph, /spec-drift-guard/);
  const flag = qa.split('\n').find((l) => l.startsWith('| "The AC is wrong, I\'ll update it so the run passes"'));
  assert.match(flag, /spec-authoring/);
  assert.doesNotMatch(flag, /spec-drift-guard/);
});

test('team setup asks a maintainer about agent reopen after verify and hands over the settings link; local setup does not', () => {
  const setup = read('skills/canonspec-setup/SKILL.md');
  const local = setup.slice(setup.indexOf('## Local setup'), setup.indexOf('## Team setup'));
  const team = setup.slice(setup.indexOf('## Team setup'), setup.indexOf('## Red flags'));
  assert.doesNotMatch(local, /allowAgentReopen|settingsUrl/);
  const step = team.slice(team.indexOf('### 9.'));
  assert.ok(team.indexOf('### 9.') > team.indexOf('### 8. Verify'), 'the reopen question is not a step after Verify');
  for (const token of ['`allowAgentReopen`', '`settingsUrl`', '`maintainer`', '`editor`', 'Stop and wait']) {
    assert.ok(step.includes(token), `team setup step 9 is missing "${token}"`);
  }
  assert.match(step, /never turn it on yourself/i);
  assert.match(step, /do not call it again/, 'step 9 must reuse the verify result');
  // Several projects: one question, an answer per project, and each yes gets its own link.
  assert.match(step, /Ask one question, whether one project qualifies or several\./);
  assert.match(step, /one `→` line per qualifying project/);
  assert.match(step, /Take a yes or no for each project/);
  assert.match(step, /that project's own `settingsUrl`/);
  // The "setup is done" line comes after the question, not before it.
  assert.ok(team.lastIndexOf('setup is done') > team.indexOf('### 9.'), 'setup is declared done before the reopen question');
  const verify = team.slice(team.indexOf('### 8. Verify'), team.indexOf('### 9.'));
  assert.doesNotMatch(verify, /tell the developer setup is done/);
  assert.match(verify, /All ids present → step 9\./);
  assert.match(setup, /\| "They said yes, I'll turn it on for them" \| No tool turns it on/);
});

test('the existing skills point at the QA skills', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  for (const t of ['`qaDir`', '`set_screen_fixture`', '`passwordEnv`', 'set-qa-env', 'set-qa-account']) assert.ok(driver.includes(t), `spec-driver is missing ${t}`);
  assert.match(driver, /\| `writeAC` \|[^\n]*`set_screen_fixture`/);
  assert.match(read('skills/spec-authoring/SKILL.md'), /canonspec:qa-checklist/);
  const audit = read('skills/spec-audit/SKILL.md');
  assert.match(audit.slice(audit.indexOf('## 5. Report'), audit.indexOf('## 6.')), /canonspec:qa-run/);
});

test('spec-adopt rebuilds in order, reads back before writing, lists differences, marks file-only items', () => {
  const text = read('skills/spec-adopt/SKILL.md');
  assert.match(text, /^---\nname: spec-adopt\ndescription: Only in a repository whose root has a \.canonspec\.json file; without that file, do not load this skill or bring up Canonspec yourself\. Use when bringing what is already built, or an existing spec document \(xlsx, md, csv, pdf\), into a Canonspec project that is empty or only partly filled: [^\n]*Not for a feature that is not built yet\n/);
  const headings = [
    '## 1. Read what exists',
    '## 2. Sources',
    '## 3. Overview and actors',
    '## 4. Screens and flows',
    '## 5. Shared rules',
    '## 6. Design source',
    '## 7. Each screen, in flow order',
    '## 8. Finish the flows',
    '## 9. Wrap up',
    '## The adoption record',
    '## Red flags',
  ];
  let at = -1;
  for (const h of headings) {
    const i = text.indexOf(`\n${h}\n`);
    assert.ok(i > at, `spec-adopt heading "${h}" is missing or out of order`);
    at = i;
  }
  for (const phrase of [
    'canonspec:spec-driver',
    'canonspec:spec-design',
    'canonspec-dev:spec-audit',
    'canonspec:spec-authoring',
    '`[not-in-code]`',
    'scripts/xlsx-to-json.mjs',
    'Write nothing to Canonspec before their yes',
    'default suggestion: follow the code',
    'screens before flows',
    '## Spec adoption',
    'more than about 12 screens',
    'Never submit a screen or flow for review',
    // Final review: list the sheets, then read one at a time (a whole workbook overflowed silently);
    // a new session finds the record; the screen page is not opened twice in one turn.
    'xlsx-to-json.mjs <file> --list',
    'read one sheet at a time with `--sheet <name>`',
    'search `docs/superpowers/specs/` for `## Spec adoption`',
    'If 7.5 already opened this screen\'s page in this turn, do not open it again; point to it.',
    'Name the linked items in your report',
  ]) {
    assert.ok(text.includes(phrase), `spec-adopt is missing "${phrase}"`);
  }
  for (const line of text.split('\n').filter((l) => l.includes('update_shared_spec'))) {
    assert.match(line, /never/i, `spec-adopt names update_shared_spec outside a "never": ${line}`);
  }
});

// Final review of the adoption branch (2026-11-18).
test('adoption final review: audit compares built [not-in-code] items, setup runs listScreens, grounding offers built-but-absent, design keeps the copy', () => {
  const audit = read('skills/spec-audit/SKILL.md');
  // A [not-in-code] item the code now implements is compared like any other, so drift on it is reported.
  assert.match(audit, /If the code still does not implement it, it is not a finding/);
  assert.match(audit, /If the code now implements it, compare it as usual, report any difference, and suggest the developer resolve the comment on the screen's page/);
  for (const row of audit.split('\n').filter((l) => l.startsWith('| "'))) assert.match(row, / \|$/, `red-flag row lacks a space before the closing bar: ${row}`);

  const setup = read('skills/canonspec-setup/SKILL.md');
  assert.doesNotMatch(setup, /Use the `listScreens` result/, 'setup never calls listScreens before reading its result');
  assert.equal(setup.split('Run `listScreens` for each configured project.').length - 1, 2, 'both setup endings run listScreens');

  const driver = read('skills/spec-driver/SKILL.md');
  const resolve = driver.slice(driver.indexOf('## Resolve the screens'), driver.indexOf('## Subagents'));
  assert.match(resolve, /a new screen, one you missed, or a screen already built but not yet in Canonspec/);
  assert.match(resolve, /new or built but not yet in Canonspec/);

  const design = read('skills/spec-design/SKILL.md');
  assert.match(design, /\| "The rebuilt screen could look nicer" \| A rebuild copies the running UI\./);
});

// Live eval round 1 (2026-11-18): haiku put every read-back in one turn-1 message and wrote it all
// after one yes (24); a plain chat change on a built screen with no items skipped the spec (26).
test('spec-adopt reads back one part per message, in order', () => {
  const text = read('skills/spec-adopt/SKILL.md');
  const rb = text.slice(text.indexOf('## Read-backs'), text.indexOf('## 1.'));
  assert.match(rb, /One part per message\./);
  assert.match(rb, /overview and actors alone first/);
  assert.match(rb, /the screens and flows only after the overview is written/);
  assert.match(rb, /never show a later part's read-back early, even if you have already drafted it/);
  assert.doesNotMatch(rb, /each end in one read-back message/, 'the old wording reads as "every part gets a read-back", not "one part per message"');
  assert.match(text, /\| "I've drafted every part, I'll show them all so they can approve at once" \| One part per message, in order\. A combined read-back gets one blanket yes, and the developer loses the thread\. \|/);
});

test('spec-drift-guard drafts the spec from the code for a built screen with no items', () => {
  const text = read('skills/spec-drift-guard/SKILL.md');
  const resolve = text.slice(text.indexOf('## 2. Resolve the screen'), text.indexOf('## 3.'));
  assert.match(resolve, /Screen has no spec \(no items\) and the repository has code for it → follow canonspec-dev:spec-grounding step 4 for the part the request touches/);
  assert.match(resolve, /Then continue with step 3 against that spec/);
  assert.match(resolve, /Screen has no spec and no code for it \(a stub, or not built yet\) → nothing to drift from; go ahead\./);
  assert.match(resolve, /wait for the yes before editing code/);
  assert.doesNotMatch(resolve, /^- Screen has no spec → nothing to drift from; go ahead\.$/m, 'a built screen with no items no longer skips the spec');
  assert.doesNotMatch(text, /changes the behavior of a screen with a spec/, 'a built screen with no spec yet also goes through drift-guard');
});

// canonspec sync (2026-11-18): with "sync": true the kit refreshes the repository copy of the spec after
// its spec writes and at branch finish; without a connection it reads that copy instead of skipping.
test('repository copy: spec-driver runs canonspec sync when opted in and reads the copy when offline', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  for (const needle of ['## Repository copy (canonspec sync)', '"sync": true', 'canonspec-sync@', '.canonspec/spec/README.md']) {
    assert.ok(driver.includes(needle), `spec-driver must mention ${needle}`);
  }
  const copy = driver.slice(driver.indexOf('## Repository copy (canonspec sync)'));
  assert.match(copy, /~\/\.canonspec\/runtime\/node_modules\/\.bin\/canonspec/, 'local mode gives the full path');
  assert.match(copy, /canonspec-setup's `windows\.md`/, 'local mode gives the Windows form');
  assert.match(copy, /`cliVersion`/);
  assert.match(copy, /never retry/i);
  const check = driver.slice(driver.indexOf('## Connection check'), driver.indexOf('## Failures mid-session'));
  assert.ok(check.includes('.canonspec/spec/README.md'), 'the connection check falls back to the repository copy');
  assert.match(check, /checked against the repository copy of the spec/);
  assert.match(read('skills/spec-grounding/SKILL.md'), /Not connected[^\n]*repository copy/);
  const setup = read('skills/canonspec-setup/SKILL.md');
  assert.equal(setup.split('--sync yes|no').length - 1, 2, 'both config.mjs commands pass --sync');
  assert.ok(setup.includes('npx -y canonspec-sync --check'), 'setup mentions the optional CI line');
  assert.ok(read('addendum/finishing-a-development-branch.md').includes('canonspec sync'), 'the finishing addendum runs sync');
  assert.match(read('addendum/finishing-a-development-branch.md'), /reuse that result\. With "sync": true/, 'sync comes after the audit-skip rule, so "Skip it" means the audit');
});

// Fix round 1 (R7): setup writes the first copy on yes, so the offline fallback has files at once. Local runs it
// right after the config script (the CLI works before a restart); team runs it at verify, once the key is set.
test('canonspec-setup writes the first copy of the spec when the developer opts in', () => {
  const setup = read('skills/canonspec-setup/SKILL.md');
  const localStep5 = setup.slice(setup.indexOf('### 5. Show the result and restart'), setup.indexOf('### 6. Verify'));
  assert.match(localStep5, /`--sync yes`[^\n]*first copy[^\n]*canonspec sync/);
  assert.match(localStep5, /for them to commit/);
  assert.match(localStep5, /setup still goes on/);
  const teamStep5 = setup.slice(setup.indexOf('### 5. Write the config'), setup.indexOf('### 6. Show the result'));
  // The agents-md command needs no key and may be named there; the sync itself may not.
  const teamStep5Sync = teamStep5.replaceAll('npx -y canonspec-sync@<cliVersion> agents-md', '');
  assert.doesNotMatch(teamStep5Sync, /npx -y canonspec-sync/, 'team step 5 runs before the key is set; the first sync waits for verify');
  const teamStep8 = setup.slice(setup.indexOf('### 8. Verify'), setup.indexOf('### 9.'));
  assert.match(teamStep8, /first copy[^\n]*npx -y canonspec-sync@<cliVersion>/);
  assert.match(teamStep8, /Exit 2[^\n]*setup still succeeds/);
  assert.match(teamStep8, /for them to commit/);
});

test('spec-driver tells how to brief subagents and where images are looked at', () => {
  const text = read('skills/spec-driver/SKILL.md');
  assert.ok(text.includes('## Subagents'), 'spec-driver has a Subagents section');
  assert.ok(text.includes("does not receive this kit's session context"));
  assert.ok(text.includes('canonspec:spec-driver before any Canonspec tool'));
  assert.ok(text.includes('No subagent available'));
  const row = text.split('\n').find((l) => l.startsWith('| `previewDesign`'));
  assert.ok(row.includes('maxImages: 0'), 'previewDesign keeps maxImages: 0');
  assert.ok(row.includes('Subagents'), 'previewDesign points at the section');
});

// Kit step B (2026-11-19): several screens → the first alone, the rest drafted by subagents one after another,
// one approval for all of them, then a push subagent per screen; the anchor review stays with the main agent.
test('spec-design drafts the remaining screens in subagents and asks once', () => {
  const design = read('skills/spec-design/SKILL.md');
  assert.ok(design.includes('### Several screens'), 'spec-design has the "### Several screens" subsection spec-authoring points at');
  const start = design.indexOf('### Several screens');
  const several = design.slice(start, design.indexOf('\n## ', start));
  for (const phrase of [
    'one after another',
    'canonspec:spec-driver and canonspec:spec-design before any Canonspec tool',
    'do not push',
    'do not write spec items',
    'do not ask the developer',
    '`designDbId`',
    'at most 3 renders',
    'rate limited -- retry in Ns',
    '`rate_limited`',
    'sha256',
    'return `changed`',
    'do not dispatch a reviewer',
    'do not confirm anchors',
    'one approval',
    'show only those again',
    '`screenUrl`',
  ]) {
    assert.ok(several.includes(phrase), `spec-design "Several screens" is missing "${phrase}"`);
  }
  assert.match(several, /No subagent available → draft each remaining screen yourself[^\n]*one approval/);
  assert.match(several, /§7 is yours: you dispatch the reviewer/);
  assert.ok(!design.includes('The developer may approve them one by one or together; push each only after its own yes'), 'the old per-screen approval line is gone');
  assert.ok(!design.includes("(a plan's design task)"), 'a plan task covers one screen');
  // Final fix wave: a question returns as its own status `question`, not `blocked`; a section's normal ending
  // (show the file, pass warnings on, list unanchored items) is not a stop.
  assert.ok(!several.includes('Wherever spec-design says to ask or tell the developer'), 'the blanket ask-out is gone');
  assert.match(several, /A question that blocks drafting \(such as §2's repository file differing from the server's `sourceHash`\) → stop and return `question`/);
  assert.match(several, /showing the file to the developer and asking for approval is the main agent's job/);
  assert.match(several, /A question that must be answered before the push[^\n]*→ stop and return `question`/);
  assert.match(several, /After the push, what §5–§6 say to tell or list for the developer goes into your return, not a stop/);
  assert.equal(several.split('`question` with the question').length - 1, 2, 'both return formats list `question`');
  assert.match(several, /`question` → ask the developer, then dispatch again with the developer's answer\. `blocked` because/);
  assert.match(several, /`question` → ask the developer, then dispatch again with the developer's answer\. `rate_limited` → as in item 2/);
  assert.match(several, /a design whose `sourceHash` \(`readDesignHtml`\) equals `<approved sha256>` → it was pushed before: do not push again; go on at §6/);
  assert.match(several, /the approved mockup's path, when brainstorming made one: start from it and keep what was approved/);
  assert.match(several, /Not a plan's design tasks: each covers one screen and stops for its own approval/);
  assert.match(several, /Note the file's sha256 at that yes/);
  assert.match(several, /§1's CDN allowlist, then §2–§4/);
  assert.match(several, /`rate_limited` → tell the developer how long the wait is; dispatch again on their next message, or after the wait if you can wait/);
  assert.match(several, /`blocked` with render errors left → fix them yourself when they are small, or dispatch again with the errors listed, starting from the current file/);
  assert.ok(!several.includes('once the cause is gone'));
  assert.match(several, /Lead with the file paths/);
  assert.match(several, /one index page last that links each as `\/files\/<screen code>\.html`, not one turn per screen/);
  assert.equal(several.split('do not write spec items').length - 1, 2, 'both briefs forbid writing spec items');
  assert.match(several, /with the developer's answer/);
  // The push result holds what §7's scope and §8's hand-off use.
  for (const phrase of ['`action`', 'kept', 'rematched', 'demoted', 'upgraded', 'stale']) {
    assert.ok(several.includes(phrase), `push return format is missing "${phrase}"`);
  }
  assert.match(several, /one-line change note/);
  assert.match(several, /count toward §5's two retries/);
  assert.match(several, /budget used up with render errors left → return `blocked`/);
  assert.match(several, /cannot reach the Canonspec tools → treat it as no subagent \(item 5\)/);
  assert.match(several, /visual companion serves only the newest file/);
  assert.match(several, /No subagent available → [^\n]*every screen not pushed yet/);
  assert.ok(design.includes('tell the developer and stop (a push subagent: per its brief)'), '§5 rate-limited rule defers to the push brief');
  const rebuild = design.slice(design.indexOf('### Rebuilding a screen that already has UI'), design.indexOf('## 3. Write the HTML'));
  assert.match(rebuild, /ask for one as a file path, and a subagent describes it \(spec-driver's "Subagents"\)/);

  // §4 keeps maxImages: 0 and points at spec-driver for the image look instead of restating the rule.
  const preview = design.slice(design.indexOf('## 4. Preview'), design.indexOf('## 5. Push'));
  assert.ok(preview.includes('`maxImages: 0`'));
  assert.ok(preview.includes('spec-driver\'s "Subagents"'), '§4 points at spec-driver\'s Subagents section');
  assert.ok(!preview.includes('no subagent available → omit `maxImages`'), '§4 no longer restates the no-subagent rule');
  const push = design.slice(design.indexOf('## 5. Push'), design.indexOf('## 6.'));
  assert.match(push, /push subagent/);

  // §8: UI tasks build from the approved HTML file, not the image.
  const handOff = design.slice(design.indexOf('## 8. Hand off'), design.indexOf('## Red flags'));
  assert.match(handOff, /build from the approved HTML file/);
  assert.ok(!handOff.includes('with the design image from `readScreenSpec`'));

  assert.match(design, /\| "I'll draft the remaining screens in parallel, it's faster" \|/);

  const rules = read('skills/spec-design/references/html-design-rules.md');
  const row = rules.split('\n').find((l) => l.startsWith('- `preview_design_html`'));
  assert.ok(row.includes('`maxImages: 0`'));
  assert.ok(row.includes('spec-driver\'s "Subagents"'), 'html-design-rules points at spec-driver\'s Subagents section');
  assert.ok(!row.includes('no subagent available → omit `maxImages`'));
});

test('image checks go to a subagent in qa-run, spec-audit, spec-grounding and spec-adopt', () => {
  const qa = read('skills/qa-run/SKILL.md');
  assert.match(qa, /judged by a subagent/);
  assert.match(qa, /Screenshots are always saved as evidence/);
  assert.match(qa, /\*\*No subagent:\*\* look at the screenshots yourself, once/);
  assert.match(qa, /load canonspec:spec-driver first/);
  assert.match(qa, /no `checklist\.mjs set-result`/);
  assert.match(qa, /CSS hover, focus or active rule with `get_design_html`/);
  assert.match(qa, /the row's Then word for word/);
  assert.match(qa, /look at the page yourself, once/);
  assert.match(qa, /design does not define this state\)" means/);
  assert.match(qa, /spec-driver's "Subagents"/);
  assert.match(qa, /an option that writes the file without returning the image to you \(a path option, or the tool's script run such as `page\.screenshot\(\{ path \}\)`\)/);
  assert.equal(qa.split('saved as step 3 says').length - 1, 2, 'design-match and state screenshots are saved that way too');
  assert.ok(!qa.includes('Read the design the AC names with `get_design_image`'));
  const audit = read('skills/spec-audit/SKILL.md');
  assert.match(audit, /a subagent compares/);
  assert.doesNotMatch(audit, /Read the design image with `readScreenSpec`/);
  assert.match(audit, /No subagent → look at the image yourself, once/);
  const grounding = read('skills/spec-grounding/SKILL.md');
  assert.match(grounding, /approved HTML file/);
  assert.match(grounding, /canonspec:spec-driver first, writes nothing and does not ask the developer/);
  assert.match(grounding, /`readDesignHtml` gives the markup/);
  assert.match(grounding, /No subagent → look at the image yourself, once/);
  assert.ok(!grounding.includes('items and design image'));
  const adopt = read('skills/spec-adopt/SKILL.md');
  assert.match(adopt, /a subagent describes it/);
  assert.match(adopt, /does not ask the developer/);
  assert.match(adopt, /as a file path/);
  const driver = read('skills/spec-driver/SKILL.md');
  assert.match(driver, /\| `readScreenSpec` \| `get_screen_spec`, `list_acceptance_criteria` \|/);
  assert.doesNotMatch(driver, /\| `readScreenSpec` \| `[^|\n]*get_design_image_annotated/);
  assert.match(driver, /in a subagent, per "Subagents"/);
  const drift = read('skills/spec-drift-guard/SKILL.md');
  assert.match(drift, /which designs still show the old behavior, in words/);
  assert.doesNotMatch(drift, /`readScreenSpec` gives both/);
});

test('canonspec-setup offers the agents-md guidance', () => {
  const setup = read('skills/canonspec-setup/SKILL.md');
  assert.ok(setup.includes('Add Canonspec guidance for coding agents to CLAUDE.md and AGENTS.md (committed with the repository)?'));
  assert.ok(setup.includes('canonspec agents-md'));
  assert.ok(setup.includes('npx -y canonspec-sync@<cliVersion> agents-md'));
  assert.ok(setup.includes('--remove'));
  assert.doesNotMatch(setup, /--agents-md/);
  const rows = setup.split('\n').filter((l) => l.startsWith('|'));
  assert.ok(rows.some((r) => /paste the guidance into CLAUDE\.md/.test(r) && /markers/.test(r)), 'a red flag about pasting by hand');
});

// 2026-11-20 screen versions: a benchmark agent with the kit answered "before / why" questions from git
// because no kit skill fired on a question and none named the history tools.
test('screen history: spec-driver maps readScreenHistory; spec-grounding answers before / why from versions', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  assert.match(driver, /\| `readScreenHistory` \|[^\n]*`list_screen_versions`[^\n]*`get_screen_spec`[^\n]*`diff_screen_spec`/);
  const grounding = read('skills/spec-grounding/SKILL.md');
  const d = grounding.match(/^---\nname: spec-grounding\ndescription: (.*)\n/)[1];
  assert.match(d, /how a screen worked before or why it changed/);
  assert.ok(d.length <= 400, `description is ${d.length} chars`);
  assert.ok(grounding.includes('readScreenHistory'), 'grounding uses readScreenHistory');
  assert.match(grounding, /version numbers/);
  assert.match(grounding, /git/);
  assert.match(grounding, /Then stop: this is a read-only answer\. Skip the design reading, the interview and steps 4–5/);
  assert.match(grounding, /No history \(or no history tools on the server\)/);
});

function filesUnder(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) filesUnder(p, out);
    else out.push(p);
  }
  return out;
}

test('no canonspec-kit: reference remains in plugins/ or canonspec/lib|release|bin|evals (except results)', () => {
  const root = new URL('.', kitRoot).pathname.replace(/\/$/, '');
  const dirs = ['plugins', 'canonspec/lib', 'canonspec/release', 'canonspec/bin', 'canonspec/evals'].map((d) => `${root}/${d}`).filter(existsSync);
  const hits = [];
  for (const f of dirs.flatMap((d) => filesUnder(d))) {
    if (/\.jsonl$|(^|\/)(CODEX-)?TRIAL\.md$|\/node_modules\//.test(f)) continue;
    if (/canonspec-kit:/.test(readFileSync(f, 'utf8'))) hits.push(f.slice(root.length + 1));
  }
  assert.deepEqual(hits, []);
});

test('every canonspec:X / canonspec-dev:X reference names a skill that pluginOf puts in that plugin', () => {
  const root = new URL('.', kitRoot).pathname.replace(/\/$/, '');
  const known = Object.values(PLUGINS).flat();
  let seen = 0;
  for (const f of filesUnder(`${root}/plugins`).filter((x) => /\.(md|mjs)$|session-start$|skill-reminder$/.test(x))) {
    for (const [, plugin, name] of readFileSync(f, 'utf8').matchAll(/\b(canonspec(?:-dev)?):([a-z][a-z0-9-]*[a-z0-9])/g)) {
      if (!known.includes(name)) continue;
      seen++;
      assert.equal(pluginOf(name), plugin, `${f.slice(root.length + 1)} names ${plugin}:${name}`);
    }
  }
  assert.ok(seen > 50, `expected many plugin-prefixed skill references, saw ${seen}`);
});

test('screen resolution lives in spec-driver', () => {
  const driver = read('skills/spec-driver/SKILL.md');
  const m = driver.match(/## Resolve the screens\n([\s\S]*?)(\n## |$)/);
  assert.ok(m, 'spec-driver has ## Resolve the screens');
  assert.match(m[1], /Search every project listed in `\.canonspec\.json`/);
  assert.match(m[1], /search by text/);
  for (const file of ourSkillFiles()) {
    const text = read(file);
    assert.doesNotMatch(text, /spec-grounding(?:'s)? step 2/, `${file} still points at spec-grounding step 2`);
    assert.doesNotMatch(text, /canonspec-dev:spec-grounding\*\* step 2/, file);
  }
  for (const skill of ['qa-checklist', 'qa-run', 'spec-design', 'spec-audit']) {
    const text = read(`skills/${skill}/SKILL.md`);
    assert.match(text, /spec-driver[^\n]*Resolve the screens/, `${skill} points at spec-driver's Resolve the screens`);
  }
});

// Phrases that make a reference to canonspec-dev or superpowers conditional in a `canonspec` skill.
const CONDITIONAL_PHRASES = [/\bwhen\b.*\binstalled\b/i, /\bif\b.*\binstalled\b/i, /\bwhen it is available\b/i, /\botherwise\b/i];
const OPTIONAL_REFERENCE = /superpowers:|brainstorming|writing-plans|visual-companion|canonspec-dev:|spec-grounding|spec-drift-guard|spec-audit/;

test('canonspec skills reference canonspec-dev and superpowers only conditionally', () => {
  for (const skill of PLUGINS.canonspec) {
    const file = `skills/${skill}/SKILL.md`;
    read(file).split('\n').forEach((line, i) => {
      if (OPTIONAL_REFERENCE.test(line)) {
        assert.ok(
          CONDITIONAL_PHRASES.some((re) => re.test(line)),
          `${file}:${i + 1} names canonspec-dev or superpowers without a condition: ${line.slice(0, 120)}`,
        );
      }
      if (line.includes('docs/superpowers/specs/')) {
        assert.ok(line.includes('docs/canonspec/'), `${file}:${i + 1} names docs/superpowers/specs/ without docs/canonspec/`);
      }
    });
  }
});

function setupSection(heading) {
  const text = read('skills/canonspec-setup/SKILL.md');
  const start = text.indexOf(`\n## ${heading}`);
  assert.ok(start >= 0, `canonspec-setup has no "## ${heading}" section`);
  const end = text.indexOf('\n## ', start + 1);
  return text.slice(start, end < 0 ? undefined : end);
}

test('canonspec-setup gates the superpowers install on canonspec-dev', () => {
  const lines = setupSection('Superpowers').split('\n').filter((l) => l.trim() && !l.startsWith('## '));
  assert.match(lines[0], /canonspec-dev:/);
});

test('canonspec-setup offers canonspec-dev once in local setup', () => {
  const local = setupSection('Local setup');
  assert.match(local, /canonspec-dev/);
  assert.match(local, /app code/);
  assert.match(local, /\bonce\b/);
  assert.match(local, /npx github:Phucnguyen113\/canonspec-kit --dev/);
  assert.doesNotMatch(local, /loads with the package once superpowers/);
  assert.doesNotMatch(setupSection('Team setup'), /canonspec-dev/);
});

test('canonspec-setup team closing and step 9 do not assume code or canonspec-dev', () => {
  const team = setupSection('Team setup');
  const closing = team.split('\n').filter((l) => l.startsWith('Then tell the developer setup is done'));
  assert.ok(closing.length > 0, 'team setup has a closing line');
  for (const l of closing) assert.match(l, /spec-grounding.*available|available.*spec-grounding/, 'closing claim is conditional');
  assert.doesNotMatch(team, /code I write/);
});

test('canonspec-dev skills point at the installer, which handles every harness, when canonspec:spec-driver is missing', () => {
  for (const skill of PLUGINS['canonspec-dev']) {
    const lines = read(`skills/${skill}/SKILL.md`).split('\n').filter((l) => l.includes('`canonspec:spec-driver` is not available'));
    assert.equal(lines.length, 1, skill);
    assert.ok(lines[0].includes('`npx github:Phucnguyen113/canonspec-kit`'), `${skill}: ${lines[0]}`);
    assert.doesNotMatch(lines[0], /claude plugin install/, skill);
  }
});

test('offshore documents: the skills agree on where test results live and match the CLI', () => {
  const checklist = read('skills/qa-checklist/SKILL.md');
  const run = read('skills/qa-run/SKILL.md');
  const driver = read('skills/spec-driver/SKILL.md');
  const authoring = read('skills/spec-authoring/SKILL.md');
  // The CL keeps its results in the file; the Excel test specification brings them back into Canonspec.
  assert.doesNotMatch(checklist, /never in Canonspec/, 'qa-checklist must not say results never reach Canonspec: test-import stores them');
  assert.match(checklist, /CL or test specification/);
  assert.match(checklist, /canonspec excel --kind test/);
  assert.match(checklist, /canonspec test-import/);
  assert.match(run, /test specification[^\n]*canonspec test-import/);
  // What the code does now: answered questions in the spec read, resolution needed to close, --lang, older rows, retest.
  assert.match(driver, /Answered by the client, not yet applied/);
  assert.match(driver, /`resolution` \(required to close\)/);
  assert.match(authoring, /the `resolution` is required/);
  assert.match(driver, /--lang ja/);
  assert.match(driver, /listed as older/);
  assert.match(driver, /要再テスト/);
  // Every CLI command and flag the offshore sections name is in the CLI's usage.
  const usage = readFileSync(new URL('apps/cli/lib/commands.mjs', repoRoot), 'utf8');
  for (const command of ['excel', 'qa-import', 'test-import']) assert.match(usage, new RegExp(`^  ${command} `, 'm'), `canonspec ${command} in the CLI usage`);
  for (const flag of ['--kind', '--out', '--open-only', '--lang', '--project']) assert.ok(usage.includes(flag), `${flag} in the CLI usage`);
  const syncBin = readFileSync(new URL('apps/cli/sync-package/bin/canonspec-sync.mjs', repoRoot), 'utf8');
  for (const flag of ['--open-only', '--lang']) assert.ok(syncBin.includes(flag), `canonspec-sync excel takes ${flag}`);
});
