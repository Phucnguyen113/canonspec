// Source-derived contract tests for sections-core.ts (2026-08-27-mcp-write-tools, phase 2),
// written against lib/actions/sections.ts's pre-extraction behavior, plus the new duplicate-
// code guard and fingerprint gate.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createSectionCore } from '@/lib/spec-write/sections-core';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { actorFor, createTestProject, createTestScreen, createTestUser, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup(overrides: { screenStatus?: string } = {}) {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status: overrides.screenStatus });
  return { screen, actor: actorFor(user) };
}

describe('createSectionCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('creates a section with the next order value', async () => {
    const { screen, actor } = await setup();
    const first = await createSectionCore(actor, screen.id, { code: 'S1', name: loc('Section 1') });
    expect(first.success).toBe(true);
    if (first.success) expect(first.data.section.order).toBe(0);

    const second = await createSectionCore(actor, screen.id, { code: 'S2', name: loc('Section 2') });
    expect(second.success).toBe(true);
    if (second.success) expect(second.data.section.order).toBe(1);
  });

  it('rejects a blank code and a name missing a locale with exact messages', async () => {
    const { screen, actor } = await setup();
    const blankCode = await createSectionCore(actor, screen.id, { code: '   ', name: loc('x') });
    expect(blankCode).toEqual({ success: false, error: 'Section code is required' });

    // Sections follow spec items: primary language required, translations optional. Holding a
    // stricter bar here would mean a screen could be fully written but not fully sectioned.
    const onlyTranslated = await createSectionCore(actor, screen.id, { code: 'S1', name: { en: 'Header', ja: 'ヘッダー' } });
    expect(onlyTranslated).toEqual({ success: false, error: 'Name is required in Tiếng Việt' });

    const primaryOnly = await createSectionCore(actor, screen.id, { code: 'S1', name: { vi: 'Đầu trang' } });
    expect(primaryOnly.success).toBe(true);
  });

  it('rejects a duplicate code on the same screen, as an idempotency guard for blind retries', async () => {
    const { screen, actor } = await setup();
    const first = await createSectionCore(actor, screen.id, { code: 'S1', name: loc('Section 1') });
    expect(first.success).toBe(true);

    const duplicate = await createSectionCore(actor, screen.id, { code: 'S1', name: loc('Section 1 again') });
    expect(duplicate).toEqual({ success: false, error: 'a section with this code already exists on this screen' });

    const sections = await prisma.section.findMany({ where: { screenId: screen.id } });
    expect(sections).toHaveLength(1);
  });

  it('allows the same code on a different screen', async () => {
    const { screen: screenA, actor } = await setup();
    const project = await createTestProject();
    const screenB = await createTestScreen(project.id);

    const a = await createSectionCore(actor, screenA.id, { code: 'S1', name: loc('x') });
    const b = await createSectionCore(actor, screenB.id, { code: 'S1', name: loc('x') });
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
  });

  it('returns the screen-locked error for an approved screen, and creates nothing', async () => {
    const { screen, actor } = await setup({ screenStatus: 'approved' });
    const result = await createSectionCore(actor, screen.id, { code: 'S1', name: loc('x') });
    expect(result).toEqual({ success: false, error: 'This screen is approved -- reopen it to make changes.' });
    expect(await prisma.section.findMany({ where: { screenId: screen.id } })).toHaveLength(0);
  });

  it('expectedFingerprint chains: a matching fingerprint succeeds, a stale one is rejected', async () => {
    const { screen, actor } = await setup();
    const before = (await screenFingerprint(screen.id))!;

    const stale = await createSectionCore(actor, screen.id, { code: 'S1', name: loc('x') }, { expectedFingerprint: '0000000000000000' });
    expect(stale).toEqual({ success: false, error: 'stale_fingerprint' });

    const result = await createSectionCore(actor, screen.id, { code: 'S1', name: loc('x') }, { expectedFingerprint: before });
    expect(result.success).toBe(true);
    if (!result.success) return;
    const after = await screenFingerprint(screen.id);
    expect(result.data.newFingerprint).toBe(after);
    expect(result.data.newFingerprint).not.toBe(before);
  });

  it('omitting expectedFingerprint never returns newFingerprint', async () => {
    const { screen, actor } = await setup();
    const result = await createSectionCore(actor, screen.id, { code: 'S1', name: loc('x') });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.newFingerprint).toBeUndefined();
  });
});
