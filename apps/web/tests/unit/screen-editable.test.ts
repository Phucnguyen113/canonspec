import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { assertScreenEditable, lockScreen, ScreenLockedError } from '@/lib/screen-editable';
import { createTestProject, createTestScreen } from './support/fixtures';
import { resetUnitTestDb } from './support/reset-db';

describe('lockScreen / assertScreenEditable', () => {
  beforeEach(resetUnitTestDb);

  it('lockScreen returns the status of an approved screen without throwing', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });
    const out = await prisma.$transaction((tx) => lockScreen(tx, screen.id));
    expect(out).toEqual({ status: 'approved' });
  });

  it('lockScreen throws for a missing screen', async () => {
    await expect(prisma.$transaction((tx) => lockScreen(tx, 'nope'))).rejects.toThrow(/not found/);
  });

  it('assertScreenEditable still throws for approved and passes for draft', async () => {
    const project = await createTestProject();
    const approved = await createTestScreen(project.id, { status: 'approved' });
    const draft = await createTestScreen(project.id);
    await expect(prisma.$transaction((tx) => assertScreenEditable(tx, approved.id))).rejects.toBeInstanceOf(ScreenLockedError);
    await expect(prisma.$transaction((tx) => assertScreenEditable(tx, draft.id))).resolves.toBeUndefined();
  });
});
