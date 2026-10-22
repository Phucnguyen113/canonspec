// requireSession() reads a NextAuth session that has no request context here, so the auth door
// is mocked; the actions, the graph and the database are real.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => ({ id: 'test-user', role: 'admin', githubLogin: null }),
  getOptionalSession: async () => ({ id: 'test-user', role: 'admin', githubLogin: null }),
}));

const { getIncomingRefs, getRefBacklinks, searchRefTargets } = await import('@/lib/actions/spec-refs');
const { createTestNode, createTestProject, createTestScreen, createTestSpec, loc } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

async function seed() {
  const project = await createTestProject();
  const a = await createTestScreen(project.id, { screenId: 'Ad_A' });
  const b = await createTestScreen(project.id, { screenId: 'Ad_B' });
  const target = await createTestNode(b.id, { badgeNumber: 5, itemName: loc('Nút xác nhận') });
  const source = await createTestNode(a.id, { badgeNumber: 1 });
  await createTestSpec(source.id, { logic: loc(`Đi tới [@B](spec:node/${target.id}) hoặc [@màn](spec:screen/${b.id})`) });
  return { project, a, b, target, source };
}

describe('spec-refs actions', () => {
  beforeEach(resetUnitTestDb);

  it('searchRefTargets finds a node by its name without diacritics', async () => {
    const s = await seed();
    const result = await searchRefTargets(s.project.id, 'nut xac', 'vi');
    expect(result.success && result.data.map((t) => t.key)).toEqual([`node:${s.target.id}`]);
  });

  it('searchRefTargets ranks the editing screen first for a BR code', async () => {
    const s = await seed();
    const onA = await createTestNode(s.a.id, { specScope: 'screen', ruleNumber: 6, badgeNumber: 30, itemName: loc('Ở A') });
    const onB = await createTestNode(s.b.id, { specScope: 'screen', ruleNumber: 6, badgeNumber: 30, itemName: loc('Ở B') });
    const fromB = await searchRefTargets(s.project.id, 'BR-6', 'vi', s.b.id);
    expect(fromB.success && fromB.data.map((t) => t.key)).toEqual([`node:${onB.id}`, `node:${onA.id}`]);
    const fromA = await searchRefTargets(s.project.id, 'BR-6', 'vi', s.a.id);
    expect(fromA.success && fromA.data.map((t) => t.key)).toEqual([`node:${onA.id}`, `node:${onB.id}`]);
  });

  it('getRefBacklinks lists sources with a curate href and context', async () => {
    const s = await seed();
    const result = await getRefBacklinks(`node:${s.target.id}`, 'vi');
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toHaveLength(1);
    expect(result.data[0].from.key).toBe(`node:${s.source.id}`);
    expect(result.data[0].href).toBe(`/vi/projects/${s.project.id}/screens/${s.a.id}/curate?item=${s.source.id}`);
    expect(result.data[0].context).toContain('@B');
  });

  it('getRefBacklinks on a screen key collects refs to the screen', async () => {
    const s = await seed();
    const result = await getRefBacklinks(`screen:${s.b.id}`, 'vi');
    expect(result.success && result.data.map((b) => b.from.key)).toEqual([`node:${s.source.id}`]);
  });

  it('getIncomingRefs returns nothing for an unknown key rather than failing', async () => {
    await seed();
    expect(await getIncomingRefs(['node:missing'], 'vi')).toEqual({ success: true, data: [] });
  });
});
