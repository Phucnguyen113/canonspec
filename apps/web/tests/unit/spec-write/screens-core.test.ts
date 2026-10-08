// Contract tests for screens-core.ts's NEW-contract createScreenCore (2026-08-27-
// mcp-write-tools, phase 2) -- there is no pre-extraction baseline for this one (the real UI
// action throws/redirects and is untouched), so these tests pin down the deliberate,
// enumerated deltas instead of "matches prior behavior verbatim".
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createScreenCore, updateScreenCore } from '@/lib/spec-write/screens-core';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { actorFor, createTestProject, createTestScreen, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('createScreenCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('creates a screen and returns its fresh (empty-screen) fingerprint', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();

    const result = await createScreenCore(actorFor(user), { projectId: project.id, screenCode: 'SCR-1', name: 'Screen One' });
    expect(result.success).toBe(true);
    if (!result.success) return;

    const screen = await prisma.screen.findUniqueOrThrow({ where: { id: result.data.screenDbId } });
    expect(screen.screenId).toBe('SCR-1');
    expect(screen.name).toBe('Screen One');
    expect(screen.designUrl).toBeNull();

    const fresh = await screenFingerprint(result.data.screenDbId);
    expect(result.data.newFingerprint).toBe(fresh);
  });

  it('accepts an optional designUrl', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const result = await createScreenCore(actorFor(user), { projectId: project.id, screenCode: 'SCR-1', name: 'x', designUrl: 'https://figma.com/x' });
    expect(result.success).toBe(true);
    if (result.success) {
      const screen = await prisma.screen.findUniqueOrThrow({ where: { id: result.data.screenDbId } });
      expect(screen.designUrl).toBe('https://figma.com/x');
    }
  });

  it('rejects a blank screenCode or name with the exact validation message', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const noCode = await createScreenCore(actorFor(user), { projectId: project.id, screenCode: '  ', name: 'x' });
    expect(noCode).toEqual({ success: false, error: 'Screen ID and name are required' });

    const noName = await createScreenCore(actorFor(user), { projectId: project.id, screenCode: 'SCR-1', name: '  ' });
    expect(noName).toEqual({ success: false, error: 'Screen ID and name are required' });
  });

  it('rejects a duplicate screenCode within the same project as a curated business error', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const first = await createScreenCore(actorFor(user), { projectId: project.id, screenCode: 'SCR-1', name: 'x' });
    expect(first.success).toBe(true);

    const duplicate = await createScreenCore(actorFor(user), { projectId: project.id, screenCode: 'SCR-1', name: 'y' });
    expect(duplicate).toEqual({ success: false, error: 'screenCode already exists in this project' });
  });

  it('allows the same screenCode across different projects', async () => {
    const user = await createTestUser({ role: 'editor' });
    const projectA = await createTestProject();
    const projectB = await createTestProject();
    const a = await createScreenCore(actorFor(user), { projectId: projectA.id, screenCode: 'SCR-1', name: 'x' });
    const b = await createScreenCore(actorFor(user), { projectId: projectB.id, screenCode: 'SCR-1', name: 'x' });
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
  });
});

// Renaming is a content write, not metadata: `screen.screenCode` and `screen.name` are both
// hashed into contentFingerprint (agent-spec/build-input.ts), which is exactly the set of
// columns screen-editable.ts's lock-discipline invariant names. So these tests care about two
// things the create tests never had to -- that an approved screen refuses the write, and that
// every rejection leaves the row byte-identical rather than half-applied.
describe('updateScreenCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('renames both the screen code and the display name', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'SCR-1', name: 'Old name' });

    const result = await updateScreenCore(actorFor(user), { screenDbId: screen.id, screenCode: 'SCR-2', name: 'New name' });
    expect(result).toEqual({ success: true, data: { screenDbId: screen.id } });

    const after = await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } });
    expect(after.screenId).toBe('SCR-2');
    expect(after.name).toBe('New name');
  });

  it('trims surrounding whitespace off both fields', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'SCR-1', name: 'x' });

    await updateScreenCore(actorFor(user), { screenDbId: screen.id, screenCode: '  SCR-2  ', name: '  Trimmed  ' });

    const after = await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } });
    expect(after.screenId).toBe('SCR-2');
    expect(after.name).toBe('Trimmed');
  });

  it('rejects a blank screenCode or name with the same message the create path uses', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'SCR-1', name: 'Original' });

    const noCode = await updateScreenCore(actorFor(user), { screenDbId: screen.id, screenCode: '  ', name: 'x' });
    expect(noCode).toEqual({ success: false, error: 'Screen ID and name are required' });

    const noName = await updateScreenCore(actorFor(user), { screenDbId: screen.id, screenCode: 'SCR-2', name: '  ' });
    expect(noName).toEqual({ success: false, error: 'Screen ID and name are required' });

    // A rejected rename must not have applied the half of the pair that WAS valid.
    const after = await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } });
    expect(after.screenId).toBe('SCR-1');
    expect(after.name).toBe('Original');
  });

  it('rejects a screenCode already taken by another screen in the same project', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    await createTestScreen(project.id, { screenId: 'SCR-1', name: 'First' });
    const second = await createTestScreen(project.id, { screenId: 'SCR-2', name: 'Second' });

    const result = await updateScreenCore(actorFor(user), { screenDbId: second.id, screenCode: 'SCR-1', name: 'Second' });
    expect(result).toEqual({ success: false, error: 'screenCode already exists in this project' });

    const after = await prisma.screen.findUniqueOrThrow({ where: { id: second.id } });
    expect(after.screenId).toBe('SCR-2');
  });

  it('lets a screen keep its own code while only the name changes', async () => {
    // The unique index is (projectId, screenId) and the row already holds that pair, so a
    // no-op on the code must not read as a collision with itself.
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'SCR-1', name: 'Old name' });

    const result = await updateScreenCore(actorFor(user), { screenDbId: screen.id, screenCode: 'SCR-1', name: 'New name' });
    expect(result.success).toBe(true);

    const after = await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } });
    expect(after.name).toBe('New name');
  });

  it('allows a code that is only taken in a different project', async () => {
    const user = await createTestUser({ role: 'editor' });
    const projectA = await createTestProject();
    const projectB = await createTestProject();
    await createTestScreen(projectA.id, { screenId: 'SCR-1', name: 'A' });
    const target = await createTestScreen(projectB.id, { screenId: 'SCR-9', name: 'B' });

    const result = await updateScreenCore(actorFor(user), { screenDbId: target.id, screenCode: 'SCR-1', name: 'B' });
    expect(result.success).toBe(true);

    const after = await prisma.screen.findUniqueOrThrow({ where: { id: target.id } });
    expect(after.screenId).toBe('SCR-1');
  });

  it('refuses to rename an approved screen, and leaves it untouched', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'SCR-1', name: 'Approved name', status: 'approved' });

    const result = await updateScreenCore(actorFor(user), { screenDbId: screen.id, screenCode: 'SCR-2', name: 'Sneaky rename' });
    expect(result).toEqual({ success: false, error: 'This screen is approved -- reopen it to make changes.' });

    const after = await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } });
    expect(after.screenId).toBe('SCR-1');
    expect(after.name).toBe('Approved name');
  });

  it('reports a screen that does not exist instead of throwing', async () => {
    const user = await createTestUser({ role: 'editor' });
    const result = await updateScreenCore(actorFor(user), { screenDbId: 'no-such-screen', screenCode: 'SCR-1', name: 'x' });
    expect(result).toEqual({ success: false, error: 'screen not found' });
  });
});
