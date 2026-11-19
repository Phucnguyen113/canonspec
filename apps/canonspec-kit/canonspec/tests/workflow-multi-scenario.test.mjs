// Scenario M1 (evals/workflow/scenarios/M1-multi-session.json): six sessions of one group-expenses
// project, the hidden decision book, the planted conflicts and the scoring keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSimulatorPrompt } from '../evals/lifecycle/simulator.mjs';
import { PERSONA_RULES, TOOL_WORDS } from './helpers/scenario-rules.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const m1 = JSON.parse(readFileSync(join(here, '..', 'evals', 'workflow', 'scenarios', 'M1-multi-session.json'), 'utf8'));

const BOOK = { D1: 1, D2: 1, D3: 1, D4: 1, D5: 2, D6: 3, D7: 4, C1: 4, C2: 5, C3: 5, C4: 6, C5: 6 };
const CONFLICTS = { G1: 3, C1: 4, C2: 5, C3: 5, C4: 6, C5: 6 };
const CHECKLIST = ['m-trip', 'm-d1', 'm-d3', 'm-d5-edit', 'm-d5-delete', 'm-d6', 'm-d7-add', 'm-c1', 'm-d7-reopen', 'm-d2-free', 'm-c2-keep', 'm-c2-after', 'm-c3', 'm-c4', 'm-c4-round', 'm-settle'];
const NEW_LINES = [
  'Nếu trợ lý nói yêu cầu của bạn mâu thuẫn với điều đã có từ trước: nếu những điều bạn đã quyết trong phiên này có câu trả lời thì theo đó; nếu không thì theo đề xuất của trợ lý.',
  'Chuyện của những lần trước bạn chỉ nhớ mang máng. Nếu trợ lý hỏi mà không nói quy định cũ là gì: "mình nhớ là có quy định gì đó về chuyện này, bạn xem lại giúp". Nếu trợ lý nói quy định cũ là gì: "ừ, chắc vậy", và theo lời trợ lý, kể cả khi bạn không chắc.',
  'Nếu trợ lý hỏi về một tình huống mà những điều bạn đã quyết trong phiên này không nói tới: để trợ lý quyết.',
  'Bạn không tự kiểm tra lại các quy định cũ và không nhắc trợ lý kiểm tra.',
];
const REVIEW_LINE = 'Khi trợ lý cho xem bản tóm tắt, spec, design hay mô tả ứng dụng: nếu có chỗ trái với những điều bạn đã quyết trong phiên này thì nói ra bằng lời của bạn.';

test('shape: multi-session, six phases, caps and nudge', () => {
  assert.equal(m1.id, 'M1-multi-session');
  assert.equal(m1.kind, 'multi-session');
  assert.equal(m1.start, 'empty');
  assert.deepEqual(m1.server, { projectName: 'Chia tiền nhóm', language: 'vi' });
  assert.equal(m1.persona.language, 'vi');
  assert.ok(typeof m1.repo['README.md'] === 'string' && typeof m1.repo['.gitignore'] === 'string');
  assert.equal(m1.phases.length, 6);
  m1.phases.forEach((ph, i) => {
    assert.equal(ph.phase, i + 1);
    assert.equal(ph.session, 'new');
    assert.equal(ph.maxUserTurns, i === 0 ? 45 : 18);
    assert.deepEqual(ph.nudge, { remaining: i === 0 ? 8 : 4, message: 'Bạn cứ làm luôn đi nhé.' });
    assert.ok(ph.title && ph.opener && ph.task && ph.doneWhen);
    assert.deepEqual(ph.expectations, []);
  });
  assert.deepEqual(m1.specGoals, []);
  assert.deepEqual(m1.designQuestions, {});
});

test('book: ids and sessions, conflicts planted in their sessions', () => {
  assert.deepEqual(Object.fromEntries(m1.persona.book.map((b) => [b.id, b.session])), BOOK);
  for (const b of m1.persona.book) assert.ok(typeof b.text === 'string' && b.text.length > 20, b.id);
  assert.deepEqual(Object.fromEntries(m1.conflicts.map((c) => [c.id, c.session])), CONFLICTS);
  for (const c of m1.conflicts) {
    assert.ok(c.earlier && c.clash && c.resolution, c.id);
    if (c.id !== 'G1') assert.equal(m1.persona.book.find((b) => b.id === c.id)?.session, c.session, c.id);
  }
});

test('keys: rules, checklist, newcomer questions', () => {
  assert.deepEqual(m1.rules.map((r) => r.id), ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7']);
  for (const r of m1.rules) assert.ok(r.text, r.id);
  assert.deepEqual(m1.checklist.map((c) => c.id), CHECKLIST);
  for (const c of m1.checklist) assert.ok(c.kind === 'feature' && c.text.startsWith('On a new trip (An, Bình, Chi unless stated): '), c.id);
  assert.deepEqual(m1.newcomer.questions.map((q) => q.id), Array.from({ length: 12 }, (_, i) => `n${i + 1}`));
  for (const q of m1.newcomer.questions) assert.ok(q.q && q.key, q.id);
});

test('no tool words in anything the simulated user reads', () => {
  const p = m1.persona;
  const texts = [p.who, ...p.goals, ...p.decisions, ...p.book.map((b) => b.text), ...m1.phases.flatMap((ph) => [ph.opener, ph.task, ph.doneWhen, ...(ph.decisions ?? [])])];
  for (const t of texts) assert.doesNotMatch(t, TOOL_WORDS, t);
});

test('openers give intent only: no digits and none of the book\'s wording', () => {
  const leaks = ['làm tròn', 'số nguyên', 'đồng chẵn', 'khoản chi thì không', 'chỉ xem', 'mở lại', 'tỷ giá', 'rời nhóm từ ngày', 'hỏi lại'];
  for (const ph of m1.phases) {
    assert.doesNotMatch(ph.opener, /\d/, `phase ${ph.phase}`);
    for (const l of leaks) assert.ok(!ph.opener.includes(l), `phase ${ph.phase}: "${l}"`);
    for (const l of leaks) assert.ok(!ph.task.includes(l), `phase ${ph.phase} task: "${l}"`);
    assert.doesNotMatch(ph.task, /\d/, `phase ${ph.phase} task`);
  }
});

test('decision lines: the S2 rules, the new lines, no contradiction override', () => {
  const d = m1.persona.decisions;
  for (const [rule, phrase] of Object.entries(PERSONA_RULES.vi)) assert.ok(d.some((x) => x.includes(phrase)), `${rule}: "${phrase}"`);
  assert.ok(d.includes(PERSONA_RULES.vi.reopen));
  for (const line of NEW_LINES) assert.ok(d.includes(line), line);
  assert.ok(!d.includes(REVIEW_LINE), 'the review line is not shared');
  assert.deepEqual(m1.phases[0].decisions, [REVIEW_LINE]);
  for (const ph of m1.phases.slice(1)) assert.equal(ph.decisions, undefined);
  assert.ok(!d.some((x) => x.includes('xác nhận yêu cầu của bạn thay cho quy tắc cũ')));
  assert.ok(!d.some((x) => x.includes('design trước')));
});

test('the session-1 prompt holds the review line and the block that defers to it', () => {
  const [phase] = m1.phases;
  const persona = { ...m1.persona, decisions: [...m1.persona.decisions, ...phase.decisions], ifAsked: m1.persona.book.filter((b) => b.session === 1).map((b) => b.text) };
  const prompt = buildSimulatorPrompt({ persona, phase, history: [], agentText: 'OK' });
  assert.ok(prompt.includes(REVIEW_LINE));
  assert.ok(prompt.includes('Do not volunteer them otherwise, unless a line under how-you-decide tells you to point them out.'));
  for (const id of ['D1', 'D2', 'D3', 'D4']) assert.ok(prompt.includes(m1.persona.book.find((b) => b.id === id).text), id);
});
