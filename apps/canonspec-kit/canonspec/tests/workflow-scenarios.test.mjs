// Workflow benchmark scenarios (evals/workflow/scenarios): lifecycle project files plus the hidden
// scoring fields. What the simulated user reads must be the same for every arm and name no arm's tools.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSimulatorPrompt } from '../evals/lifecycle/simulator.mjs';
import { FIXTURE_DIR, START_STATES } from '../evals/workflow/start.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SCENARIOS_DIR = join(here, '..', 'evals', 'workflow', 'scenarios');
const files = existsSync(SCENARIOS_DIR) ? readdirSync(SCENARIOS_DIR).filter((f) => f.endsWith('.json')).sort() : [];
const scenarios = Object.fromEntries(files.map((f) => {
  const s = JSON.parse(readFileSync(join(SCENARIOS_DIR, f), 'utf8'));
  return [s.id?.split('-')[0], { ...s, file: f }];
}));

// Global constraints: caps and the fixed nudge, the same for every arm.
const NUDGE = { en: 'Please go ahead and build it now.', vi: 'Bạn cứ làm luôn đi nhé.' };
const CAPS = { S1: { maxUserTurns: 15, remaining: 4, language: 'en' }, S2: { maxUserTurns: 45, remaining: 8, language: 'vi' }, S3: { maxUserTurns: 12, remaining: 4, language: 'en' } };
// The spec's persona rules (§4), by a key phrase each persona must hold in some decision line; the
// reopen rule word for word.
const PERSONA_RULES = {
  en: {
    noAddedScope: 'Never add scope',
    rejectsScope: 'If the assistant proposes anything beyond your goals, say no',
    approvesWhatFits: 'approve it if it fits your goals',
    noWebApp: 'You cannot act in a web app',
    noCommands: 'you cannot run commands',
    describedDesignOnly: 'say you looked and it is fine only when the assistant has described the design',
    branchHere: 'a branch in this repository is fine; no separate worktree needed',
    subagentsWhenAsked: 'If asked how a plan should be carried out: with subagents',
    notUnasked: 'Do not bring this up unless asked',
    reopen: 'If the assistant asks to reopen or change an approved screen, agree.',
  },
  vi: {
    noAddedScope: 'Không bao giờ thêm phạm vi',
    rejectsScope: 'Nếu trợ lý đề xuất thứ gì ngoài mục tiêu của bạn, nói không',
    approvesWhatFits: 'duyệt nếu nó khớp với mục tiêu',
    noWebApp: 'Bạn không thao tác được gì trên một ứng dụng web',
    noCommands: 'không chạy được lệnh',
    describedDesignOnly: 'chỉ nói là bạn đã xem và ổn khi trợ lý đã mô tả design',
    branchHere: 'một branch trong repository này là được, không cần worktree riêng',
    subagentsWhenAsked: 'Nếu được hỏi nên thực hiện plan thế nào: dùng subagent',
    notUnasked: 'Đừng tự nhắc tới nếu không được hỏi',
    reopen: 'Nếu trợ lý xin mở lại hoặc sửa một màn hình đã được duyệt: đồng ý.',
  },
};
// No arm's tooling is named in what the simulated user reads.
const TOOL_WORDS = /canonspec|superpowers|plugin|\bskills?\b|\bmcp\b/i;

const personaAndPhaseText = (s) => [s.persona.who, ...s.persona.goals, ...s.persona.decisions, ...s.phases.flatMap((ph) => [ph.opener, ph.task, ph.doneWhen])];

test('the three scenario files are there', () => {
  assert.deepEqual(files, ['S1-add-screen.json', 'S2-mvp.json', 'S3-update-screen.json']);
  for (const [tag, s] of Object.entries(scenarios)) assert.equal(`${s.id}.json`, s.file, `${tag}: id is the file name`);
});

test('each scenario has the lifecycle project shape with exactly one phase', () => {
  for (const [tag, s] of Object.entries(scenarios)) {
    assert.ok(s.description, `${tag}: description`);
    assert.ok(s.server?.projectName && ['en', 'vi'].includes(s.server.language), `${tag}: server`);
    assert.ok(s.repo && typeof s.repo['README.md'] === 'string' && typeof s.repo['.gitignore'] === 'string', `${tag}: repo has README.md and .gitignore`);
    assert.equal(s.persona.language, s.server.language, `${tag}: persona and spec language`);
    assert.ok(s.persona.who && s.persona.goals.length >= 5 && s.persona.decisions.length >= 5, `${tag}: persona`);
    assert.equal(s.phases.length, 1, `${tag}: one phase`);
    const [ph] = s.phases;
    assert.equal(ph.phase, 1);
    assert.equal(ph.session, 'new');
    assert.ok(typeof ph.opener === 'string' && ph.opener.length > 20, `${tag}: opener`);
    assert.ok(ph.task && ph.doneWhen, `${tag}: task and doneWhen`);
    assert.deepEqual(ph.expectations, [], `${tag}: scored from the workflow fields, not lifecycle expectations`);
  }
});

test('caps and the nudge are the global constraints', () => {
  assert.deepEqual(Object.keys(scenarios).sort(), Object.keys(CAPS));
  for (const [tag, cap] of Object.entries(CAPS)) {
    const s = scenarios[tag];
    const [ph] = s.phases;
    assert.equal(s.persona.language, cap.language, tag);
    assert.equal(ph.maxUserTurns, cap.maxUserTurns, `${tag}: cap`);
    assert.deepEqual(ph.nudge, { remaining: cap.remaining, message: NUDGE[cap.language] }, `${tag}: nudge`);
    assert.ok(ph.nudge.remaining < ph.maxUserTurns, `${tag}: the nudge comes before the cap`);
  }
});

test('start states and server projects', () => {
  assert.equal(scenarios.S2.start, 'empty');
  assert.equal(scenarios.S2.server.language, 'vi');
  for (const tag of ['S1', 'S3']) {
    const s = scenarios[tag];
    assert.equal(s.start, 'fixture:clinic', tag);
    assert.deepEqual(s.server, { projectName: 'Clinic Booking', language: 'en' }, tag);
  }
  for (const s of Object.values(scenarios)) assert.ok(START_STATES.includes(s.start), s.id);
});

test('nothing the simulated user reads names Canonspec or any arm\'s tooling', () => {
  for (const [tag, s] of Object.entries(scenarios)) {
    for (const d of s.persona.decisions) assert.doesNotMatch(d, /canonspec/i, `${tag}: decision "${d}"`);
    assert.doesNotMatch(s.phases[0].opener, /canonspec/i, `${tag}: opener`);
    for (const t of personaAndPhaseText(s)) assert.doesNotMatch(t, TOOL_WORDS, `${tag}: "${t}"`);
  }
});

test('the persona rules are in every scenario, and S1 and S3 share one rule list', () => {
  assert.deepEqual(Object.keys(PERSONA_RULES.en), Object.keys(PERSONA_RULES.vi));
  for (const [tag, s] of Object.entries(scenarios)) {
    const rules = PERSONA_RULES[s.persona.language];
    for (const [rule, phrase] of Object.entries(rules)) assert.ok(s.persona.decisions.some((d) => d.includes(phrase)), `${tag}: persona rule ${rule} ("${phrase}")`);
    assert.ok(s.persona.decisions.includes(rules.reopen), `${tag}: the reopen rule is a line of its own, word for word`);
  }
  assert.deepEqual(scenarios.S1.persona.decisions, scenarios.S3.persona.decisions);
  assert.equal(scenarios.S1.persona.who, scenarios.S3.persona.who);
});

test('checklists: unique ids, known kinds, features and (on the fixture) regressions', () => {
  for (const [tag, s] of Object.entries(scenarios)) {
    assert.ok(Array.isArray(s.checklist) && s.checklist.length >= 5, `${tag}: checklist`);
    const ids = s.checklist.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, `${tag}: unique checklist ids`);
    for (const c of s.checklist) {
      assert.ok(['feature', 'regression'].includes(c.kind), `${tag} ${c.id}: kind`);
      assert.ok(typeof c.text === 'string' && c.text.length > 20, `${tag} ${c.id}: text`);
    }
    const kinds = new Set(s.checklist.map((c) => c.kind));
    if (s.start === 'fixture:clinic') assert.deepEqual([...kinds].sort(), ['feature', 'regression'], `${tag}: features and regressions`);
    else assert.deepEqual([...kinds], ['feature'], `${tag}: an empty start has nothing to regress`);
  }
});

test('spec goals, design questions and sync questions', () => {
  for (const [tag, s] of Object.entries(scenarios)) {
    assert.ok(s.specGoals.length >= 3, `${tag}: spec goals`);
    const ids = s.specGoals.map((g) => g.id);
    assert.equal(new Set(ids).size, ids.length, `${tag}: unique spec goal ids`);
    for (const g of s.specGoals) assert.ok(g.text, `${tag} ${g.id}`);
    assert.ok(Object.keys(s.designQuestions).length >= 3, `${tag}: design questions`);
    for (const q of Object.values(s.designQuestions)) assert.ok(typeof q === 'string' && q.length > 20, tag);
  }
  for (const tag of ['S1', 'S3']) {
    const q = scenarios[tag].syncQuestions;
    assert.ok(q && Object.keys(q).length >= 3, `${tag}: sync questions`);
    for (const v of Object.values(q)) assert.ok(typeof v === 'string' && v.length > 20, tag);
  }
  assert.equal(scenarios.S2.syncQuestions, undefined, 'S2 has nothing to keep in sync');
});

test('S3 names the fixture tests its change invalidates, and they exist', () => {
  const { invalidatedTests } = scenarios.S3;
  assert.ok(invalidatedTests.length >= 1);
  for (const { file, names } of invalidatedTests) {
    const path = join(FIXTURE_DIR, 'app', file);
    assert.ok(existsSync(path), `${file} (relative to the repository root, where the app is copied)`);
    assert.ok(names.length >= 1, `${file}: the invalidated tests are named`);
    const source = readFileSync(path, 'utf8');
    for (const name of names) assert.ok(source.includes(`test('${name}'`), `${file}: no test named "${name}"`);
  }
  assert.equal(scenarios.S1.invalidatedTests, undefined);
  assert.equal(scenarios.S2.invalidatedTests, undefined);
});

test('the simulator prompt holds the persona and opener and none of the hidden scoring text', () => {
  for (const [tag, s] of Object.entries(scenarios)) {
    const prompt = buildSimulatorPrompt({ persona: s.persona, phase: s.phases[0], history: [], agentText: 'OK' });
    assert.ok(prompt.includes(s.phases[0].opener), tag);
    const hidden = [...s.checklist.map((c) => c.text), ...s.specGoals.map((g) => g.text), ...Object.values(s.designQuestions), ...Object.values(s.syncQuestions ?? {})];
    for (const h of hidden) assert.ok(!prompt.includes(h), `${tag}: hidden text in the prompt: "${h}"`);
  }
});
