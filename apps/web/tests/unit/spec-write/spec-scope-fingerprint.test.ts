// specScope has to be visible to contentFingerprint, and this is the case that proves it:
// reclassifying an ALREADY-unanchored item moves nothing else that is hashed -- bbox stays
// null, designId stays null, anchorStatus stays 'none'. Without specScope in the hash, an
// agent's expectedFingerprint would survive a bulk reclassification it never saw, silently
// reopening the last-write-wins race the whole gate exists to close (screen-editable.ts).
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { createTestNode, createTestProject, createTestScreen } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('specScope in contentFingerprint', () => {
  beforeEach(resetUnitTestDb);

  it('changes the fingerprint when an already-unanchored item becomes screen-scoped', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id, { anchorStatus: 'none' });

    const before = await screenFingerprint(screen.id);
    await prisma.node.update({ where: { id: node.id }, data: { specScope: 'screen' } });
    const after = await screenFingerprint(screen.id);

    expect(before).toBeTruthy();
    expect(after).not.toBe(before);
  });

  it('leaves the fingerprint untouched by a no-op rewrite of the default scope', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id, { anchorStatus: 'none' });

    const before = await screenFingerprint(screen.id);
    await prisma.node.update({ where: { id: node.id }, data: { specScope: 'node' } });
    const after = await screenFingerprint(screen.id);

    expect(after).toBe(before);
  });
});

// The mirror of the case above: configuration must NOT be visible to contentFingerprint.
// AgentSpecInput.project carries the project's languages so the agent renderer knows which
// order to fall back through -- and `project` is one of the fields the fingerprint hashes, so
// carrying them there is one line away from making an admin's settings change look, to every
// agent polling this, like every screen in the project was just edited.
// Screen.status must be visible to contentFingerprint too: a review/approve transition landing
// between an agent's read and its next write must stale the fingerprint it is holding, the same
// as any other writable field (write-tools plan, phase 1).
describe('Screen.status in contentFingerprint', () => {
  beforeEach(resetUnitTestDb);

  it('a review transition changes the fingerprint', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'review' });
    const before = await screenFingerprint(screen.id);
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });
    expect(await screenFingerprint(screen.id)).not.toBe(before);
  });
});

describe('project language configuration in contentFingerprint', () => {
  beforeEach(resetUnitTestDb);

  it('does not change the fingerprint when the project adds a language', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    await createTestNode(screen.id);

    const before = await screenFingerprint(screen.id);
    await prisma.project.update({ where: { id: project.id }, data: { languages: ['vi', 'en', 'ja', 'ko'] } });
    const after = await screenFingerprint(screen.id);

    expect(before).toBeTruthy();
    expect(after).toBe(before);
  });

  it('does not change the fingerprint when the primary language changes', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    await createTestNode(screen.id);

    const before = await screenFingerprint(screen.id);
    await prisma.project.update({ where: { id: project.id }, data: { primaryLanguage: 'ja' } });

    expect(await screenFingerprint(screen.id)).toBe(before);
  });
});
