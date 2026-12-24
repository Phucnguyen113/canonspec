// Integration tests for the Q&A tools over MCP, run via `pnpm test:mcp`: create_questions,
// list_questions, answer_question, set_question_status -- including naming a question by its code
// ("Q-2" with projectId), which is how people and agents refer to it. One project seeded in pg.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

const P = 'mcp-question-project';

let editor: Client;
let reviewer: Client;
let outsider: Client;

async function seed(): Promise<void> {
  const c = await createTestDbClient();
  try {
    await c.query(`DELETE FROM "Project" WHERE id = $1`, [P]);
    await c.query(`INSERT INTO "Project" (id, name, languages, "primaryLanguage") VALUES ($1, 'MCP Questions', ARRAY['ja','vi'], 'ja')`, [P]);
    await grantLegacyRoles(c, P);
    await c.query(`INSERT INTO "Question" (id, "projectId", number, body, "updatedAt") VALUES ('mcp-question-q1', $1, 1, '{"ja":"上限は？","vi":"Giới hạn?"}', now())`, [P]);
  } finally {
    await c.end();
  }
}

async function connect(key: string, name: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return client;
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await seed();
  editor = await connect(handoff.editorKeyPlaintext, 'question-editor');
  reviewer = await connect(handoff.reviewerKeyPlaintext, 'question-reviewer');
  outsider = await connect(handoff.outsiderKeyPlaintext, 'question-outsider');
});

test.afterAll(async () => {
  await editor.close();
  await reviewer.close();
  await outsider.close();
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Result = Awaited<ReturnType<Client['callTool']>>;
const text = (r: Result) => (r.content?.[0] as { text: string } | undefined)?.text ?? '';
const call = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });

test('create, list, answer by code, close with a resolution', async () => {
  const created = await call(editor, 'create_questions', { projectId: P, items: [{ question: { ja: '代理承認は必要ですか？', vi: 'Có cần duyệt thay không?' } }] });
  expect(created.isError).toBeFalsy();
  expect((created.structuredContent as Json).created[0].code).toBe('Q-2');

  const list = await call(editor, 'list_questions', { projectId: P, status: 'open' });
  expect((list.structuredContent as Json).questions.map((q: Json) => q.code)).toEqual(['Q-1', 'Q-2']);

  // By code, any case: no id lookup needed.
  const answered = await call(editor, 'answer_question', { projectId: P, code: 'q-2', answer: { ja: '不要です。', vi: 'Không cần.' }, answeredBy: '佐藤' });
  expect(answered.isError).toBeFalsy();
  expect((answered.structuredContent as Json).question).toMatchObject({ code: 'Q-2', status: 'answered' });

  const noResolution = await call(editor, 'set_question_status', { projectId: P, code: 'Q-2', status: 'closed' });
  expect(noResolution.isError).toBe(true);

  const closed = await call(editor, 'set_question_status', { projectId: P, code: 'Q-2', status: 'closed', resolution: 'no spec change: confirms BR-1' });
  expect(closed.isError).toBeFalsy();
  expect((closed.structuredContent as Json).question.status).toBe('closed');

  // By id still works.
  const byId = await call(editor, 'answer_question', { questionId: 'mcp-question-q1', answer: { ja: '100万円です。' } });
  expect((byId.structuredContent as Json).question).toMatchObject({ code: 'Q-1', status: 'answered' });
});

test('a code needs its project; an unknown code is named', async () => {
  const neither = await call(editor, 'answer_question', { answer: { ja: 'x' } });
  expect(neither.isError).toBe(true);
  expect(text(neither)).toContain('give questionId, or projectId and code');

  const missing = await call(editor, 'answer_question', { projectId: P, code: 'Q-99', answer: { ja: 'x' } });
  expect(missing.isError).toBe(true);
  expect(text(missing)).toContain('unknown question Q-99');
});

test('outside the project a code reveals nothing; without editor nothing is written', async () => {
  const outside = await call(outsider, 'answer_question', { projectId: P, code: 'Q-1', answer: { ja: 'x' } });
  const outsideMissing = await call(outsider, 'answer_question', { projectId: P, code: 'Q-99', answer: { ja: 'x' } });
  expect(outside.isError).toBe(true);
  expect(text(outside)).toBe(text(outsideMissing));

  const asReviewer = await call(reviewer, 'set_question_status', { projectId: P, code: 'Q-1', status: 'closed', resolution: 'x' });
  expect(asReviewer.isError).toBe(true);
});

test('I3: an imported question is named by the code list_questions shows; Q-n never reaches it', async () => {
  const c = await createTestDbClient();
  try {
    await c.query(
      `INSERT INTO "Question" (id, "projectId", number, "externalKey", body, "updatedAt") VALUES
         ('mcp-question-k1', $1, 10, 'sc0101/Q13', '{"ja":"k1"}', now()),
         ('mcp-question-k2', $1, 11, 'sc0101/Q1', '{"ja":"k2"}', now()),
         ('mcp-question-k3', $1, 12, 'sc0102/Q1', '{"ja":"k3"}', now())`,
      [P],
    );
  } finally {
    await c.end();
  }
  const list = await call(editor, 'list_questions', { projectId: P });
  const codes = (list.structuredContent as Json).questions.map((q: Json) => q.code);
  expect(codes).toEqual(expect.arrayContaining(['sc0101/Q13', 'sc0101/Q1', 'sc0102/Q1']));

  const byShown = await call(editor, 'answer_question', { projectId: P, code: 'sc0101/Q13', answer: { ja: 'a' } });
  expect(byShown.isError).toBeFalsy();
  expect((byShown.structuredContent as Json).question).toMatchObject({ id: 'mcp-question-k1', code: 'sc0101/Q13' });
  const bare = await call(editor, 'answer_question', { projectId: P, code: 'Q13', answer: { ja: 'b' } });
  expect((bare.structuredContent as Json).question.id).toBe('mcp-question-k1');

  const ambiguous = await call(editor, 'answer_question', { projectId: P, code: 'Q1', answer: { ja: 'x' } });
  expect(ambiguous.isError).toBe(true);
  expect(text(ambiguous)).toContain('sc0101/Q1, sc0102/Q1');
  // Q-1 is the question made in Canonspec, not an imported Q1; Q-10 is an imported number, refused.
  const dash = await call(editor, 'answer_question', { projectId: P, code: 'Q-1', answer: { ja: 'c' } });
  expect((dash.structuredContent as Json).question.id).toBe('mcp-question-q1');
  const hidden = await call(editor, 'answer_question', { projectId: P, code: 'Q-10', answer: { ja: 'x' } });
  expect(hidden.isError).toBe(true);
  expect(text(hidden)).toContain('sc0101/Q13');
});
