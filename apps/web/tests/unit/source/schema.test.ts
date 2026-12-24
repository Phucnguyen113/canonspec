import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createTestNode, createTestProject, createTestScreen } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const sync = (projectId: string, runId = 'r1') => prisma.sourceSync.create({ data: { projectId, runId } });
const piece = (projectId: string, syncId: string, over: { scope?: string; key?: string; screenDbId?: string } = {}) =>
  prisma.sourcePiece.create({
    data: {
      projectId,
      scope: over.scope ?? '',
      key: over.key ?? 'BR-1',
      screenDbId: over.screenDbId,
      kind: 'rule',
      path: 'specs/a.md',
      lineStart: 1,
      lineEnd: 2,
      text: 't',
      hash: 'h',
      firstSyncId: syncId,
      lastChangedSyncId: syncId,
    },
  });

async function setup() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { screenId: 'S1' });
  const s = await sync(project.id);
  const p = await piece(project.id, s.id, { scope: 'S1', screenDbId: screen.id });
  return { project, screen, s, p };
}

describe('source layer tables', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('SourceSync: one per project and run id', async () => {
    const project = await createTestProject();
    await sync(project.id);
    await expect(sync(project.id)).rejects.toMatchObject({ code: 'P2002' });
  });

  it('SourcePiece: unique per project, scope and key', async () => {
    const project = await createTestProject();
    const s = await sync(project.id);
    await piece(project.id, s.id, { scope: 'S1' });
    await expect(piece(project.id, s.id, { scope: 'S1' })).rejects.toMatchObject({ code: 'P2002' });
    await piece(project.id, s.id, { scope: 'S2' });
  });

  it('SourceLink: exactly one element, except a dropped link with none', async () => {
    const { project, screen, p } = await setup();
    const node = await createTestNode(screen.id);
    const link = (data: { mode: string; pieceId?: string; nodeId?: string; screenDbId?: string }) =>
      prisma.sourceLink.create({ data: { projectId: project.id, pieceId: p.id, ...data } });

    await expect(link({ mode: 'verbatim' })).rejects.toThrow(/SourceLink_one_element_check/);
    await expect(link({ mode: 'verbatim', nodeId: node.id, screenDbId: screen.id })).rejects.toThrow(/SourceLink_one_element_check/);
    await expect(link({ mode: 'dropped', nodeId: node.id, screenDbId: screen.id })).rejects.toThrow(/SourceLink_one_element_check/);
    await link({ mode: 'verbatim', nodeId: node.id });
    await expect(link({ mode: 'verbatim', nodeId: node.id })).rejects.toMatchObject({ code: 'P2002' });
    await link({ mode: 'dropped' });
    await expect(link({ mode: 'dropped' })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('deleting a Node deletes its links', async () => {
    const { project, screen, p } = await setup();
    const node = await createTestNode(screen.id);
    await prisma.sourceLink.create({ data: { projectId: project.id, pieceId: p.id, mode: 'verbatim', nodeId: node.id } });
    await prisma.node.delete({ where: { id: node.id } });
    expect(await prisma.sourceLink.count()).toBe(0);
    expect(await prisma.sourcePiece.count()).toBe(1);
  });

  it('deleting a Screen deletes its pieces, their revisions and links', async () => {
    const { project, screen, s, p } = await setup();
    await prisma.sourcePieceRevision.create({ data: { pieceId: p.id, syncId: s.id, text: 't', hash: 'h' } });
    await prisma.sourceLink.create({ data: { projectId: project.id, pieceId: p.id, mode: 'verbatim', screenDbId: screen.id } });
    await prisma.screen.delete({ where: { id: screen.id } });
    expect(await prisma.sourcePiece.count()).toBe(0);
    expect(await prisma.sourcePieceRevision.count()).toBe(0);
    expect(await prisma.sourceLink.count()).toBe(0);
  });

  it('deleting the Project with syncs, pieces and links succeeds', async () => {
    const { project, screen, s, p } = await setup();
    await prisma.sourcePiece.update({ where: { id: p.id }, data: { removedInSyncId: s.id } });
    await prisma.sourcePieceRevision.create({ data: { pieceId: p.id, syncId: s.id, removed: true } });
    const node = await createTestNode(screen.id);
    await prisma.sourceLink.create({ data: { projectId: project.id, pieceId: p.id, syncId: s.id, mode: 'verbatim', nodeId: node.id } });
    await prisma.project.delete({ where: { id: project.id } });
    expect(await prisma.sourceSync.count()).toBe(0);
    expect(await prisma.sourcePiece.count()).toBe(0);
    expect(await prisma.sourcePieceRevision.count()).toBe(0);
    expect(await prisma.sourceLink.count()).toBe(0);
  });
});
