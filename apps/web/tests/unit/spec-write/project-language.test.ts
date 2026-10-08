// Four join paths to one answer. A wrong one is invisible: content gets validated against a
// language the project never chose, and the only symptom is a screen that quietly refuses to
// reach 100%.
import { beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { primaryLanguageFor } = await import('@/lib/spec-write/project-language');
const { createTestNode, createTestProject, createTestScreen } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

describe('primaryLanguageFor', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('reaches the same project from every direction', async () => {
    const project = await createTestProject();
    await prisma.project.update({ where: { id: project.id }, data: { languages: ['ja', 'vi'], primaryLanguage: 'ja' } });
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id);
    const sharedSpec = await prisma.sharedSpec.create({
      data: { projectId: project.id, code: 'CS-01', name: 'rule', logic: { ja: '押して送信' } },
    });

    expect(await primaryLanguageFor(prisma, { projectId: project.id })).toBe('ja');
    expect(await primaryLanguageFor(prisma, { screenId: screen.id })).toBe('ja');
    expect(await primaryLanguageFor(prisma, { nodeId: node.id })).toBe('ja');
    expect(await primaryLanguageFor(prisma, { sharedSpecId: sharedSpec.id })).toBe('ja');
  });

  it('does not answer with another project\'s language', async () => {
    const vietnamese = await createTestProject({ name: 'vi project' });
    const korean = await createTestProject({ name: 'ko project' });
    await prisma.project.update({ where: { id: korean.id }, data: { languages: ['ko'], primaryLanguage: 'ko' } });
    const koreanScreen = await createTestScreen(korean.id);

    expect(await primaryLanguageFor(prisma, { screenId: koreanScreen.id })).toBe('ko');
    expect(await primaryLanguageFor(prisma, { projectId: vietnamese.id })).toBe('vi');
  });

  it('throws on an unknown id instead of guessing a default', async () => {
    // A default here would validate new content against the wrong language and show up only as
    // a screen that never reaches 100%.
    await expect(primaryLanguageFor(prisma, { screenId: 'no-such-screen' })).rejects.toThrow();
  });
});
