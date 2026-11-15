import { describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createTestDesign, createTestProject, createTestScreen, createTestUser } from '../support/fixtures';

async function setup() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const design = await createTestDesign(screen.id);
  return { project, screen, design };
}

function revisionData(screenId: string, designId: string | null, number: number, extra: Record<string, unknown> = {}) {
  return {
    designId,
    screenId,
    label: 'Design',
    number,
    kind: 'create',
    via: 'ui',
    width: 400,
    height: 800,
    imageHash: 'a'.repeat(64),
    pool: [],
    ...extra,
  };
}

describe('DesignRevision schema', () => {
  it('rejects a duplicate number within one design', async () => {
    const { screen, design } = await setup();
    await prisma.designRevision.create({ data: revisionData(screen.id, design.id, 1) });
    await prisma.designRevision.create({ data: revisionData(screen.id, design.id, 2) });
    await expect(prisma.designRevision.create({ data: revisionData(screen.id, design.id, 2) })).rejects.toThrow();
  });

  it('keeps a pinned revision with designId null when the design is deleted', async () => {
    const { project, screen, design } = await setup();
    const user = await createTestUser();
    const event = await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: user.id, action: 'approve' } });
    expect(project.id).toBeTruthy();
    const rev = await prisma.designRevision.create({
      data: revisionData(screen.id, design.id, 1, { pinned: true, pinnedAt: new Date(), pinnedEventId: event.id }),
    });
    await prisma.design.delete({ where: { id: design.id } });
    const after = await prisma.designRevision.findUniqueOrThrow({ where: { id: rev.id } });
    expect(after.designId).toBeNull();
    expect(after.pinned).toBe(true);
    expect(after.pinnedEventId).toBe(event.id);
  });

  it('nulls pinnedEventId when the review event is deleted', async () => {
    const { screen, design } = await setup();
    const user = await createTestUser();
    const event = await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: user.id, action: 'approve' } });
    const rev = await prisma.designRevision.create({ data: revisionData(screen.id, design.id, 1, { pinned: true, pinnedEventId: event.id }) });
    await prisma.reviewEvent.delete({ where: { id: event.id } });
    expect((await prisma.designRevision.findUniqueOrThrow({ where: { id: rev.id } })).pinnedEventId).toBeNull();
  });

  it('removes all revisions when the screen is deleted', async () => {
    const { screen, design } = await setup();
    await prisma.designRevision.create({ data: revisionData(screen.id, design.id, 1) });
    await prisma.designRevision.create({ data: revisionData(screen.id, design.id, 2, { pinned: true }) });
    await prisma.screen.delete({ where: { id: screen.id } });
    expect(await prisma.designRevision.count({ where: { screenId: screen.id } })).toBe(0);
  });
});
