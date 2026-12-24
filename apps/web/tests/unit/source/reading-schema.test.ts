// The reading layer's new columns and tables (design 2026-12-22-spec-rewrite, parts 2-3), and the
// read shapes that carry them.
import { beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { buildAgentSpecInput, computeContentFingerprint } = await import('@/lib/agent-spec/build-input');
const { readingStatus } = await import('@/lib/reading/status');
const { toDTO, withTargets } = await import('@/lib/ac/ac-write-core');
const { listQuestionsCore } = await import('@/lib/questions/core');
const { createTestNode, createTestProject, createTestScreen, createTestSpec, loc } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

let projectId: string;
let screenDbId: string;
let syncId: string;
let pieceId: string;

beforeEach(async () => {
  await resetUnitTestDb();
  projectId = (await createTestProject()).id;
  screenDbId = (await createTestScreen(projectId, { screenId: 'S1' })).id;
  syncId = (await prisma.sourceSync.create({ data: { projectId, runId: 'r1' } })).id;
  pieceId = (
    await prisma.sourcePiece.create({
      data: {
        projectId,
        scope: '',
        key: 'flow:1',
        kind: 'flow',
        path: 'specs/a.md',
        lineStart: 1,
        lineEnd: 2,
        text: 't',
        hash: 'h2',
        firstSyncId: syncId,
        lastChangedSyncId: syncId,
      },
    })
  ).id;
});

const createFlow = (externalKey: string | null = 'F1') =>
  prisma.flow.create({ data: { projectId, code: 'FL-01', name: loc('Flow'), order: 0, externalKey } });
const createQuestion = () => prisma.question.create({ data: { projectId, number: 1, body: loc('Q') } });
const createAc = (waitQuestionId?: string) =>
  prisma.acceptanceCriterion.create({
    data: { screenId: screenDbId, number: 1, order: 0, given: 'g', when: 'w', then: 't', title: 'Title', waitQuestionId },
    include: withTargets,
  });

describe('flow links', () => {
  it('a link may name a flow alone, never a flow and another element', async () => {
    const flow = await createFlow();
    const node = await createTestNode(screenDbId);
    const link = (data: { nodeId?: string; flowId?: string }) => prisma.sourceLink.create({ data: { projectId, pieceId, mode: 'rewritten', ...data } });
    await expect(link({ flowId: flow.id, nodeId: node.id })).rejects.toThrow(/SourceLink_one_element_check/);
    await link({ flowId: flow.id });
    await expect(link({ flowId: flow.id })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('deleting a Flow deletes its links', async () => {
    const flow = await createFlow();
    await prisma.sourceLink.create({ data: { projectId, pieceId, mode: 'rewritten', flowId: flow.id } });
    await prisma.flow.delete({ where: { id: flow.id } });
    expect(await prisma.sourceLink.count()).toBe(0);
  });

  it('a flow external key is unique in its project', async () => {
    await createFlow();
    await expect(prisma.flow.create({ data: { projectId, code: 'FL-02', name: loc('Other'), order: 1, externalKey: 'F1' } })).rejects.toMatchObject({
      code: 'P2002',
    });
  });

  it('readingStatus names a stale flow by its external key', async () => {
    const flow = await createFlow();
    await prisma.sourceLink.create({ data: { projectId, pieceId, mode: 'rewritten', hashAtWrite: 'h1', flowId: flow.id } });
    const status = await prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: '' }));
    expect(status.stale).toEqual([{ kind: 'flow', key: 'F1', screen: null, elementId: `flow:${flow.id}`, pieces: [expect.objectContaining({ key: 'flow:1', removed: false })] }]);
  });
});

describe('AC wait question and spec issue', () => {
  it('deleting a Question nulls waitQuestionId of its ACs', async () => {
    const question = await createQuestion();
    const ac = await createAc(question.id);
    expect(toDTO(ac)).toMatchObject({ title: 'Title', waitQuestionId: question.id });
    await prisma.question.delete({ where: { id: question.id } });
    expect((await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: ac.id } })).waitQuestionId).toBeNull();
  });

  it('the question view carries the spec issue, null without one', async () => {
    const issue = { title: 'T', context: 'C', sides: [{ label: 'A', quote: 'q', url: 'https://example.com' }], impact: 'I' };
    await createQuestion();
    await prisma.question.create({ data: { projectId, number: 2, body: loc('Q2'), issue } });
    expect((await listQuestionsCore(projectId)).map((q) => q.issue)).toEqual([null, issue]);
  });
});

describe('SourceAck', () => {
  const createAck = (elementId: string) =>
    prisma.sourceAck.create({
      data: {
        projectId,
        elementKind: 'node',
        elementId,
        elementKey: 'B2',
        pieceKey: 'item:B2',
        fromHash: 'h1',
        toHash: 'h2',
        syncId,
        note: 'wording only, no change',
        via: 'agent',
      },
    });

  it('survives deleting its node', async () => {
    const node = await createTestNode(screenDbId);
    const ack = await createAck(node.id);
    await prisma.node.delete({ where: { id: node.id } });
    expect(await prisma.sourceAck.findUnique({ where: { id: ack.id } })).toMatchObject({ elementId: node.id, reviewedAt: null });
  });

  it('goes with its Project', async () => {
    await createAck('gone');
    await prisma.project.delete({ where: { id: projectId } });
    expect(await prisma.sourceAck.count()).toBe(0);
  });
});

describe('spec facts and gaps in the agent spec input', () => {
  async function setup() {
    const node = await createTestNode(screenDbId);
    await createTestSpec(node.id, { required: true, min: '1', logic: loc('Logic') });
    return node;
  }

  it('empty facts and gaps add no key and leave the fingerprint as it was', async () => {
    const node = await setup();
    await prisma.spec.update({ where: { nodeId: node.id }, data: { gaps: { vi: '  ' } } });
    expect(await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } })).toMatchObject({ facts: {} });
    const input = (await buildAgentSpecInput(screenDbId))!;
    const spec = input.items[0].spec!;
    expect(spec).not.toHaveProperty('facts');
    expect(spec).not.toHaveProperty('gaps');
    // The spec object exactly as it was built before the two columns existed.
    const before = { required: true, min: '1', max: undefined, default: undefined, formatPlaceholder: undefined, logic: loc('Logic') };
    expect(input.contentFingerprint).toBe(computeContentFingerprint({ ...input, items: [{ ...input.items[0], spec: before }] }));
  });

  it('facts and gaps with text are returned and move the fingerprint', async () => {
    const node = await setup();
    const empty = (await buildAgentSpecInput(screenDbId))!.contentFingerprint;
    await prisma.spec.update({ where: { nodeId: node.id }, data: { facts: { vi: '- a' }, gaps: { vi: '- b' } } });
    const input = (await buildAgentSpecInput(screenDbId))!;
    expect(input.items[0].spec).toMatchObject({ facts: { vi: '- a' }, gaps: { vi: '- b' } });
    expect(input.contentFingerprint).not.toBe(empty);
  });
});
