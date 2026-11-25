import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LEGACY_SKILLS, pluginOf, PLUGINS } from '../lib/layout.mjs';

import {
  ADDON_CHANGES,
  CORE_HEADER,
  HEADER,
  TARGET_SKILLS,
  loadAddendum,
  LEGACY_RENAMES,
  loadCoreRouting,
  normalizeForkBlock,
  renameLegacy,
  renderAddendumParts,
  renderCoreParts,
} from '../lib/addendum.mjs';

const addendumDir = fileURLToPath(new URL('../../plugins/canonspec-dev/addendum/', import.meta.url));
const coreAddendumDir = fileURLToPath(new URL('../../plugins/canonspec/addendum/', import.meta.url));
const lines = (text) => text.split('\n');
const sorted = (arr) => [...arr].sort();
const fixture = (name) =>
  readFileSync(new URL(`fixtures/fork-blocks-0914ea7/${name}.md`, import.meta.url), 'utf8');

test('TARGET_SKILLS lists the 8 skills in order', () => {
  assert.deepEqual(TARGET_SKILLS, [
    'brainstorming',
    'writing-plans',
    'executing-plans',
    'subagent-driven-development',
    'systematic-debugging',
    'requesting-code-review',
    'finishing-a-development-branch',
    'verification-before-completion',
  ]);
});

test('addendum equals the fork blocks after the allowed edits', () => {
  const addendum = loadAddendum(addendumDir);
  assert.deepEqual(
    addendum.sections.map((s) => s.skill),
    TARGET_SKILLS,
  );
  for (const { skill, text } of addendum.sections) {
    assert.equal(text, normalizeForkBlock(fixture(skill), skill), skill);
  }
});

// The fork's routing block was split between the two plugins (design 2026-11-20-plugin-split §5.5).
// Since the agent-first rework (2026-11-25) the core routing is the canonspec plugin's own router; the
// dev routing still comes from the fork: each of its lines is a line of the fork routing.
test('dev routing lines are lines of the fork routing after the allowed edits', () => {
  const dev = lines(loadAddendum(addendumDir).routing);
  const fork = new Set(lines(normalizeForkBlock(fixture('using-superpowers'), 'using-superpowers')));
  for (const line of dev) assert.ok(fork.has(line), `dev routing line not in the fork: ${line}`);
  assert.equal(dev.length, 4);
});

test('core and dev routing share no line', () => {
  const core = new Set(lines(loadCoreRouting(coreAddendumDir)).filter((l) => l.trim() !== ''));
  const shared = lines(loadAddendum(addendumDir).routing).filter((l) => core.has(l));
  assert.deepEqual(shared, []);
});

test('core routing names only canonspec: skills, each of them once, and stays short', () => {
  const core = loadCoreRouting(coreAddendumDir);
  assert.doesNotMatch(core, /superpowers:|canonspec-dev:|brainstorming/);
  const refs = [...core.matchAll(/\bcanonspec:([a-z][a-z0-9-]*)/g)].map((m) => m[1]);
  assert.deepEqual([...refs].sort(), [...PLUGINS.canonspec].sort(), 'every canonspec skill is routed once');
  assert.ok(lines(core).length <= 40, `${lines(core).length} lines`);
});

test('core routing: who it is for, natural phrases in vi / ja / en per skill, read-back, CLI, images, brief', () => {
  const core = loadCoreRouting(coreAddendumDir);
  for (const s of ['BrSE', 'Vietnamese, Japanese or English', 'never has to name a skill', 'read back exactly what will be written and wait for a yes', 'never guessed', '`canonspec` CLI', 'not with MCP tools', 'subagent that reports in words', 'Canonspec brief']) {
    assert.ok(core.includes(s), `core routing lacks ${s}`);
  }
  const vi = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
  const ja = /[\u3040-\u30ff\u4e00-\u9faf]/;
  for (const skill of PLUGINS.canonspec) {
    const row = lines(core).find((l) => l.startsWith('|') && l.includes(`canonspec:${skill} |`));
    assert.ok(row, `no table row for ${skill}`);
    assert.match(row, vi, `${skill}: a Vietnamese example`);
    assert.match(row, ja, `${skill}: a Japanese example`);
    assert.match(row, /"[A-Za-z][^"]*"/, `${skill}: an English example`);
  }
  const dev = loadAddendum(addendumDir).routing;
  for (const s of ['canonspec-dev:spec-grounding', 'canonspec-dev:spec-drift-guard', 'canonspec-dev:spec-audit', 'ask the UI decision (brainstorming)']) {
    assert.ok(dev.includes(s), `dev routing lacks ${s}`);
  }
});

test('the dev addendum names no skill the canonspec plugin dropped', () => {
  const addendum = loadAddendum(addendumDir);
  for (const text of [addendum.routing, ...addendum.sections.map((x) => x.text)]) {
    for (const old of Object.keys(LEGACY_SKILLS)) assert.ok(!text.includes(old), `${old} in: ${text.slice(0, 120)}`);
    for (const [, skill] of text.matchAll(/\bcanonspec:([a-z][a-z0-9-]*)/g)) assert.ok(PLUGINS.canonspec.includes(skill), `canonspec:${skill}`);
  }
});

test('renameLegacy points the old canonspec skills at their new homes', () => {
  assert.ok(LEGACY_RENAMES.length >= 5);
  assert.equal(renameLegacy("follow spec-driver's \"Failures mid-session\"."), "follow \"Failures mid-session\" in canonspec:spec's `reference.md`.");
  assert.equal(renameLegacy('Design task → run canonspec:spec-design.'), 'Design task → run canonspec:spec (`design.md`).');
  assert.equal(renameLegacy('hand off to canonspec:spec-authoring first'), 'hand off to canonspec:spec first');
  assert.equal(renameLegacy("Read it with canonspec:spec-driver's `readScreenSpec`."), "Read it with `readScreenSpec` (canonspec:spec's `operations.md`).");
});

// The add-on's intentional divergences from the fork: every one named, dated and explained, and each
// applies to exactly one place in its fork block, so every other line still equals the fork.
test('ADDON_CHANGES are named, explained, and each applies once to its fork block', () => {
  assert.deepEqual(ADDON_CHANGES.map((c) => c.name), ['no-canonspec-guard', 'ui-decision-timing', 'ui-decision-open-in-plan', 'qa-routing', 'route-existing-to-spec-adopt', 'brainstorming-existing-to-spec-adopt', 'sync-at-branch-finish', 'images-in-subagent', 'design-drafting-delegated', 'ui-from-approved-html', 'core-routing-ui-decision']);
  for (const c of ADDON_CHANGES) {
    assert.match(c.reason, /^[A-Za-z0-9 ,-]+, \d{4}-\d{2}-\d{2}: .{20,}/, c.name);
    assert.ok([...TARGET_SKILLS, 'using-superpowers'].includes(c.skill), c.name);
    const fork = fixture(c.skill).split('\n');
    for (const line of c.dropLines ?? []) assert.equal(fork.filter((l) => l === line).length, 1, `${c.name} drops a line the fork has once: ${line}`);
    const forkPlugin = (s) => (Object.hasOwn(LEGACY_SKILLS, s) ? 'canonspec' : pluginOf(s));
    for (const [from] of c.edits ?? []) assert.equal(fixture(c.skill).replace(/superpowers:(spec-[a-z-]+)/g, (_, s) => `${forkPlugin(s)}:${s}`).split(from).length - 1, 1, `${c.name} edits text the fork has once: ${from}`);
  }
});

test('normalizeForkBlock refuses an ADDON_CHANGES edit its fork block no longer has', () => {
  assert.throws(() => normalizeForkBlock('- **UI decision.** reworded upstream.', 'brainstorming'), /ui-decision-timing/);
});

test('brainstorming pins when the UI decision is asked, and skips it for screens that have a design', () => {
  const text = loadAddendum(addendumDir).sections.find((s) => s.skill === 'brainstorming').text;
  const line = text.split('\n').find((l) => l.startsWith('- **UI decision.**'));
  assert.ok(line.includes('Ask it during brainstorming, as soon as the screen list is settled; never as a gate on writing the plan (if the plan is requested first, write it and record the UI decision there as open: spec-grounding step 7 asks it before the first UI code for that screen).'), line);
  assert.ok(line.includes('Skip the question when every screen in scope already has a design (a screen that already has a design is on the design path; a part its design does not show is a design gap for spec-grounding step 7, not this question), or `canonspec tools` lists no `create_design_from_html` (say so instead).'), line);
});

test('writing-plans gives an open UI decision an owner before the first UI task', () => {
  const text = loadAddendum(addendumDir).sections.find((s) => s.skill === 'writing-plans').text;
  assert.ok(text.includes('so a subagent cannot run them. UI decision still open: the plan says so, and before the first task that codes the UI of a screen without a design puts a "main session" step that asks it (canonspec-dev:spec-grounding step 7), then a design task to run if they choose design.'), text);
});

test('routing block asks for images to be looked at in a subagent', () => {
  const routing = loadCoreRouting(coreAddendumDir);
  assert.ok(routing.includes('Look at images (designs, screenshots) in a subagent that reports in words'));
});

test('subagent-driven-development lets spec-design delegate drafting', () => {
  const text = loadAddendum(addendumDir).sections.find((s) => s.skill === 'subagent-driven-development').text;
  assert.ok(text.includes('Design tasks run in the main session'));
  assert.ok(text.includes('may hand drafting and pushing a screen to subagents of its own'));
  assert.ok(text.includes('an HTML design whose file is not in this repository → `readDesignHtml` gives the markup'));
});

test('executing-plans builds UI from the approved HTML', () => {
  const text = loadAddendum(addendumDir).sections.find((s) => s.skill === 'executing-plans').text;
  assert.ok(text.includes('approved HTML file'));
  assert.ok(text.includes('a subagent looks at the design image'));
  assert.ok(text.includes('An HTML design whose file is not in this repository → `readDesignHtml` gives the markup.'));
  assert.ok(text.includes('No subagent → look at the image yourself, once.'));
});

test('normalizeForkBlock applies the allowed edits', () => {
  assert.equal(
    normalizeForkBlock('\nIn a repository with .canonspec.json:\n- run superpowers:spec-audit and superpowers:spec-adopt.\n'),
    '- run canonspec-dev:spec-audit and canonspec:spec.',
  );
  assert.equal(
    normalizeForkBlock("- it is a stop besides the four above.\n- Design tasks run in the main session with superpowers:spec-design, never in a subagent: they need your human partner's approval.\n- A task that codes a screen's UI: add to its dispatch the screen code, \"read the design with `readScreenSpec` before writing UI; match layout, fields, labels, order and states; a difference you cannot avoid is a drift\".", 'subagent-driven-development'),
    "- it is a stop besides the four stops subagent-driven-development lists.\n- Design tasks run in the main session with canonspec:spec (`design.md`): they need your human partner's approval. canonspec:spec (`design.md`) may hand drafting and pushing a screen to subagents of its own; the approval and the anchor review stay in the main session.\n- A task that codes a screen's UI: add to its dispatch the screen code, \"build from the approved HTML file (`design/screens/<screen code>.html` or `designDir`); an HTML design whose file is not in this repository → `readDesignHtml` gives the markup; read the design image (`get_design_image`, its design id from `readScreenSpec`) only when the design has no HTML; match layout, fields, labels, order and states; a difference you cannot avoid is a drift\".",
  );
});

test('no superpowers:spec- or superpowers:canonspec- references remain', () => {
  const addendum = loadAddendum(addendumDir);
  const core = loadCoreRouting(coreAddendumDir);
  const all = [core, addendum.routing, ...addendum.sections.map((s) => s.text)];
  for (const text of all) {
    assert.doesNotMatch(text, /superpowers:(spec-|canonspec-)/);
    assert.doesNotMatch(text, /In a repository with \.canonspec\.json:/);
    assert.doesNotMatch(text, /the four above/);
  }
  for (const routing of [core, addendum.routing]) {
    assert.doesNotMatch(routing, /^## Canonspec/m);
    assert.doesNotMatch(routing, /ignore this block entirely/);
  }
});

test('renderAddendumParts keeps every part under 9500 and every section whole', () => {
  const addendum = loadAddendum(addendumDir);
  const parts = renderAddendumParts(addendum);
  const n = parts.length;
  assert.ok(n >= 1);
  parts.forEach((part, i) => {
    assert.ok(part.length <= 9500, `part ${i + 1} is ${part.length} chars`);
    assert.ok(part.startsWith(`<canonspec-addendum plugin="canonspec-dev" part="${i + 1}/${n}">\n`), `part ${i + 1} opens`);
    assert.ok(part.endsWith('\n</canonspec-addendum>'), `part ${i + 1} closes`);
  });
  const body1 = parts[0].slice(parts[0].indexOf('\n') + 1);
  assert.ok(body1.startsWith(`${HEADER}\n\n${addendum.routing}`), 'part 1 starts with HEADER then routing');

  const joined = parts.join('\n');
  let last = -1;
  for (const { skill, text } of addendum.sections) {
    const wrapped = `<when-using skill="superpowers:${skill}">\n${text}\n</when-using>`;
    const at = joined.indexOf(wrapped);
    assert.ok(at >= 0, `${skill} appears whole`);
    assert.ok(at > last, `${skill} follows TARGET_SKILLS order`);
    assert.equal(parts.filter((p) => p.includes(wrapped)).length, 1, `${skill} is in exactly one part`);
    last = at;
  }
});

test('renderCoreParts gives one part: the canonspec tag, CORE_HEADER, then the core routing', () => {
  const routing = loadCoreRouting(coreAddendumDir);
  const parts = renderCoreParts(routing);
  assert.equal(parts.length, 1);
  const [part] = parts;
  assert.ok(part.length <= 9500, `${part.length} chars`);
  assert.equal(part, `<canonspec-addendum plugin="canonspec" part="1/1">\n${CORE_HEADER}\n\n${routing}\n</canonspec-addendum>`);
  assert.equal(CORE_HEADER, "This repository has .canonspec.json. The canonspec plugin, which the user installed, keeps this repository's screen specs in Canonspec.");
  assert.throws(() => renderCoreParts(routing, { maxChars: 500 }), /over the 500-char part budget/);
  assert.throws(() => renderCoreParts('a\u0007b'), /control character U\+0007 in the core routing block/);
});

test('loadCoreRouting reads a CRLF checkout as LF', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'cs-core-crlf-'));
  writeFileSync(join(dir, 'routing.md'), readFileSync(join(coreAddendumDir, 'routing.md'), 'utf8').replace(/\n/g, '\r\n'));
  assert.equal(loadCoreRouting(dir), loadCoreRouting(coreAddendumDir));
});

test('renderAddendumParts splits into more parts under a smaller budget', () => {
  const addendum = loadAddendum(addendumDir);
  const parts = renderAddendumParts(addendum, { maxChars: 4000 });
  assert.ok(parts.length > 1);
  for (const part of parts) assert.ok(part.length <= 4000);
});

test('renderAddendumParts throws on an oversize section', () => {
  const addendum = {
    routing: 'route',
    sections: [
      { skill: 'brainstorming', text: 'short' },
      { skill: 'writing-plans', text: 'x'.repeat(600) },
    ],
  };
  assert.throws(() => renderAddendumParts(addendum, { maxChars: 500 }), /writing-plans/);
});

// The bash hook's escape_for_json escapes \ " \n \r \t only; any other C0 control character would
// reach the harness as invalid JSON. The build refuses them.
test('renderAddendumParts refuses C0 control characters other than \\n and \\t', () => {
  const ok = loadAddendum(addendumDir);
  assert.doesNotThrow(() => renderAddendumParts({ ...ok, routing: `${ok.routing}\n\tindented` }));
  for (const ch of ['\u0000', '\u0007', '\u001b', '\r', '\u001f']) {
    const bad = { ...ok, sections: ok.sections.map((s, i) => (i === 2 ? { ...s, text: `${s.text} x${ch}y` } : s)) };
    assert.throws(() => renderAddendumParts(bad), new RegExp(`control character U\\+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')} in the section for ${TARGET_SKILLS[2]}`), JSON.stringify(ch));
  }
  assert.throws(() => renderAddendumParts({ ...ok, routing: 'a\u0008b' }), /control character U\+0008 in the routing block/);
});

test('loadAddendum reads a CRLF checkout as LF', async () => {
  const { mkdtempSync, writeFileSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'cs-addendum-crlf-'));
  for (const f of readdirSync(addendumDir)) writeFileSync(join(dir, f), readFileSync(join(addendumDir, f), 'utf8').replace(/\n/g, '\r\n'));
  assert.deepEqual(renderAddendumParts(loadAddendum(dir)), renderAddendumParts(loadAddendum(addendumDir)));
});

test('addenda name get_design_image, not readScreenSpec, for the design image', async () => {
  const { readFileSync } = await import('node:fs');
  const sdd = readFileSync(new URL('../../plugins/canonspec-dev/addendum/subagent-driven-development.md', import.meta.url), 'utf8');
  const ep = readFileSync(new URL('../../plugins/canonspec-dev/addendum/executing-plans.md', import.meta.url), 'utf8');
  assert.ok(sdd.includes('(`get_design_image`, its design id from `readScreenSpec`)'));
  assert.ok(ep.includes('(`get_design_image`, its design id from `readScreenSpec`)'));
  assert.ok(!ep.includes('`readScreenSpec` gives it'));
});
