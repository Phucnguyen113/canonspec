import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { findQuestionIdByCode, listQuestionsCore, QuestionError, questionCode, questionCodeLabel } from '@/lib/questions/core';
import { createTestProject } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('questionCodeLabel', () => {
  it('an imported question shows its whole key, which names it in the project', () => {
    expect(questionCodeLabel({ number: 40, externalKey: 'sc0101/Q13' })).toBe('sc0101/Q13');
    expect(questionCodeLabel({ number: 40, externalKey: 'Q13' })).toBe('Q13');
  });
  it('falls back to Q-n', () => {
    expect(questionCodeLabel({ number: 40 })).toBe('Q-40');
    expect(questionCodeLabel({ number: 40, externalKey: '' })).toBe('Q-40');
    expect(questionCodeLabel({ number: 40, externalKey: null })).toBe(questionCode(40));
  });
});

describe('findQuestionIdByCode (I3: the shown code can be typed back, never a wrong row)', () => {
  let projectId: string;
  const ids: Record<string, string> = {};
  beforeEach(async () => {
    await resetUnitTestDb();
    projectId = (await createTestProject()).id;
    const make = async (number: number, externalKey: string | null) =>
      (await prisma.question.create({ data: { projectId, number, externalKey, body: { vi: `q${number}` } } })).id;
    ids.hand1 = await make(1, null); // Q-1, made in Canonspec
    ids.a13 = await make(13, 'sc0101/Q1'); // imported; its number 13 is not what anyone sees
    ids.b14 = await make(14, 'sc0102/Q1');
    ids.a15 = await make(15, 'sc0101/Q13');
    ids.hand20 = await make(20, null);
  });
  const find = (code: string) => findQuestionIdByCode(projectId, code);

  it('the full key, as shown, finds that question (any case)', async () => {
    expect(await find('sc0101/Q13')).toBe(ids.a15);
    expect(await find('SC0102/q1')).toBe(ids.b14);
  });
  it('a bare Qn unique among the keys finds it', async () => {
    expect(await find('Q13')).toBe(ids.a15);
  });
  it('a bare Qn on several screens is refused, naming the full codes', async () => {
    await expect(find('Q1')).rejects.toThrow(QuestionError);
    await expect(find('Q1')).rejects.toThrow(/sc0101\/Q1.*sc0102\/Q1/);
  });
  it('Q-n never lands on an imported question with that number', async () => {
    expect(await find('Q-1')).toBe(ids.hand1);
    expect(await find('Q-20')).toBe(ids.hand20);
    await expect(find('Q-13')).rejects.toThrow(/unknown question Q-13/);
    await expect(find('Q-15')).rejects.toThrow(/sc0101\/Q13/); // says which code to use
  });
  it('a bare Qn that no key has falls back to an unkeyed question with that number', async () => {
    expect(await find('Q20')).toBe(ids.hand20);
    await expect(find('Q14')).rejects.toThrow(/unknown question/);
  });
  it('the project-wide list shows the codes these lookups take', async () => {
    const codes = (await listQuestionsCore(projectId, {})).map((q) => q.code);
    expect(codes).toEqual(['Q-1', 'sc0101/Q1', 'sc0102/Q1', 'sc0101/Q13', 'Q-20']);
    for (const code of codes) expect(await find(code)).toBeTruthy();
  });
  it('a full key that does not exist is unknown', async () => {
    await expect(find('sc0999/Q1')).rejects.toThrow(/unknown question sc0999\/Q1/);
  });
});
