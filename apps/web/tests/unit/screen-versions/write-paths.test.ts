// Screen versions (2026-11-20), task 3: every spec-content write path records a whole-screen
// version in its own transaction -- a lazy `baseline` of the state before the screen's first
// write, then the write itself with the source of whoever made it.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/i18n/navigation', () => ({ redirect: () => { throw new Error('NEXT_REDIRECT'); } }));
vi.mock('@/lib/auth-guard', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/auth-guard')>();
  const current = async () => {
    if (!sessionRef.current) throw new Error('test session not set');
    return sessionRef.current;
  };
  return { ...original, requireSession: current, getOptionalSession: async () => sessionRef.current, requireRole: current };
});

const { prisma, withSharedSpecCoreBypass } = await import('@/lib/prisma');
const { screenFingerprint } = await import('@/lib/agent-spec/build-input');
const { saveSpecDetailCore } = await import('@/lib/spec-write/spec-detail-core');
const { createSpecItemCore, deleteSpecItemCore, setSpecScopeCore, bulkSetSpecItemStatusCore } = await import('@/lib/spec-write/spec-items-core');
const { writeScreenSpecCore } = await import('@/lib/spec-write/screen-spec-batch-core');
const { createSectionCore } = await import('@/lib/spec-write/sections-core');
const { linkSpecToSharedCore, unlinkSpecCore, unlinkAllConsumersCore, updateSharedSpecCore, linkManyToSharedCore } = await import(
  '@/lib/spec-write/shared-spec-core'
);
const { createScreenCore, updateScreenCore } = await import('@/lib/spec-write/screens-core');
const { createScreen } = await import('@/lib/actions/screens');
const { importParsedItems } = await import('@/lib/excel/import');
const { transitionScreenStatusCore } = await import('@/lib/spec-write/review-core');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

async function seed(overrides: { status?: string; role?: string } = {}) {
  const user = await f.createTestUser({ role: overrides.role ?? 'editor' });
  const project = await f.createTestProject();
  const screen = await f.createTestScreen(project.id, { status: overrides.status });
  const node = await f.createTestNode(screen.id, { itemName: f.loc('Foo') });
  await f.createTestSpec(node.id, { logic: f.loc('old logic') });
  return { user, project, screen, node, actor: f.actorFor(user) };
}

async function versions(screenId: string) {
  return prisma.screenVersion.findMany({ where: { screenId }, orderBy: { number: 'asc' } });
}

async function sourcesOf(screenId: string) {
  return (await versions(screenId)).map((v) => v.source);
}

async function fp(screenId: string) {
  return (await screenFingerprint(screenId))!;
}

describe('every spec-content write records a screen version', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    sessionRef.current = null;
  });

  it('saveSpecDetailCore: MCP call (fingerprint) -> [baseline, mcp], with the reason', async () => {
    const { screen, node, actor, user } = await seed();
    const res = await saveSpecDetailCore(
      actor,
      node.id,
      { spec: { logic: f.loc('new logic') } },
      { expectedFingerprint: await fp(screen.id), machineWrite: true, versionReason: 'QA: logic fix' },
    );
    expect(res.success).toBe(true);
    const rows = await versions(screen.id);
    expect(rows.map((r) => [r.number, r.source, r.reason])).toEqual([
      [1, 'baseline', 'baseline'],
      [2, 'mcp', 'QA: logic fix'],
    ]);
    expect(rows[1].actorId).toBe(user.id);
    // The gate's own fingerprint is untouched by the wrapping.
    if (res.success) expect(res.data.newFingerprint).toBe(await fp(screen.id));
  });

  it('saveSpecDetailCore: UI call -> [baseline, web]', async () => {
    const { screen, node, actor } = await seed();
    const res = await saveSpecDetailCore(actor, node.id, { spec: { logic: f.loc('ui logic') } });
    expect(res.success).toBe(true);
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'web']);
  });

  it('createSpecItemCore: MCP -> [baseline, mcp]', async () => {
    const { screen, actor } = await seed();
    const res = await createSpecItemCore(actor, screen.id, { itemName: f.loc('Bar'), itemType: 'Text' }, { expectedFingerprint: await fp(screen.id) });
    expect(res.success).toBe(true);
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'mcp']);
  });

  it('deleteSpecItemCore: UI -> [baseline, web]', async () => {
    const { screen, node, actor } = await seed();
    const res = await deleteSpecItemCore(actor, node.id);
    expect(res.success).toBe(true);
    const rows = await versions(screen.id);
    expect(rows.map((r) => r.source)).toEqual(['baseline', 'web']);
    expect((rows[0].data as { items: unknown[] }).items).toHaveLength(1);
    expect((rows[1].data as { items: unknown[] }).items).toHaveLength(0);
  });

  it('setSpecScopeCore: MCP -> [baseline, mcp]', async () => {
    const { screen, node, actor } = await seed();
    const res = await setSpecScopeCore(actor, screen.id, [node.id], 'screen', { expectedFingerprint: await fp(screen.id) });
    expect(res.success).toBe(true);
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'mcp']);
  });

  it('bulkSetSpecItemStatusCore: UI -> [baseline, web]', async () => {
    const { screen, node, actor } = await seed();
    const res = await bulkSetSpecItemStatusCore(actor, screen.id, [node.id], 'review');
    expect(res.success).toBe(true);
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'web']);
  });

  it('writeScreenSpecCore: MCP -> [baseline, mcp]', async () => {
    const { screen, node, actor } = await seed();
    const res = await writeScreenSpecCore(
      actor,
      screen.id,
      { update: [{ nodeId: node.id, spec: { logic: f.loc('batch logic') } }] },
      { via: 'agent', requireIncluded: true, expectedFingerprint: await fp(screen.id), versionReason: 'batch' },
    );
    expect(res.success).toBe(true);
    const rows = await versions(screen.id);
    expect(rows.map((r) => [r.source, r.reason])).toEqual([
      ['baseline', 'baseline'],
      ['mcp', 'batch'],
    ]);
  });

  it('write_screen_spec with 3 sections and 10 items is one version', async () => {
    const { screen, actor } = await seed();
    const res = await writeScreenSpecCore(
      actor,
      screen.id,
      {
        sections: [1, 2, 3].map((n) => ({ code: `S${n}`, name: f.loc(`Section ${n}`) })),
        create: Array.from({ length: 10 }, (_, i) => ({
          itemName: f.loc(`Item ${i}`),
          itemType: 'Text' as const,
          section: { code: `S${(i % 3) + 1}` },
          spec: { required: false, logic: f.loc(`rule ${i}`) },
        })),
      },
      { via: 'agent', expectedFingerprint: await fp(screen.id) },
    );
    expect(res.success).toBe(true);
    const rows = await versions(screen.id);
    expect(rows.map((r) => r.source)).toEqual(['baseline', 'mcp']);
    expect((rows[1].data as { items: unknown[] }).items).toHaveLength(11);
  });

  it('createSectionCore: MCP -> [baseline, mcp]', async () => {
    const { screen, actor } = await seed();
    const res = await createSectionCore(actor, screen.id, { code: 'S9', name: f.loc('Nine') }, { expectedFingerprint: await fp(screen.id) });
    expect(res.success).toBe(true);
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'mcp']);
  });

  it('linkSpecToSharedCore: MCP -> [baseline, mcp]', async () => {
    const { screen, node, project, actor } = await seed();
    const shared = await f.createTestSharedSpec(project.id);
    const res = await linkSpecToSharedCore(actor, node.id, shared.id, { via: 'agent', requireIncluded: true });
    expect(res.success).toBe(true);
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'mcp']);
  });

  it('unlinkSpecCore: UI -> [baseline, web] after the link versions', async () => {
    const { screen, node, project, actor } = await seed();
    const shared = await f.createTestSharedSpec(project.id);
    await linkSpecToSharedCore(actor, node.id, shared.id, { via: 'agent' });
    const res = await unlinkSpecCore(actor, node.id);
    expect(res.success).toBe(true);
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'mcp', 'web']);
  });

  it('unlinkAllConsumersCore loops but merges', async () => {
    const { project, actor } = await seed();
    const shared = await f.createTestSharedSpec(project.id);
    const screens = [];
    for (let s = 0; s < 2; s++) {
      const screen = await f.createTestScreen(project.id);
      for (let n = 0; n < 3; n++) {
        const node = await f.createTestNode(screen.id, { badgeNumber: n + 1 });
        await f.createTestSpec(node.id, { logic: f.loc('x') });
        await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { sharedSpecId: shared.id, logic: shared.logic as object } }));
      }
      screens.push(screen);
    }
    const res = await unlinkAllConsumersCore(actor, shared.id);
    expect(res.success && res.data.unlinkedNodeIds).toHaveLength(6);
    for (const screen of screens) expect(await sourcesOf(screen.id)).toEqual(['baseline', 'web']);
  });

  it('updateSharedSpecCore over 5 consumer screens', async () => {
    const { project, actor } = await seed();
    const shared = await f.createTestSharedSpec(project.id, { logic: f.loc('shared v1') });
    const screens = [];
    for (let s = 0; s < 5; s++) {
      const screen = await f.createTestScreen(project.id);
      const node = await f.createTestNode(screen.id);
      await f.createTestSpec(node.id, { logic: f.loc('shared v1') });
      await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { sharedSpecId: shared.id } }));
      screens.push(screen);
    }
    const res = await updateSharedSpecCore(actor, shared.id, { logic: f.loc('shared v2') }, { via: 'agent', versionReason: 'BR change' });
    expect(res.success).toBe(true);
    for (const screen of screens) {
      const rows = await versions(screen.id);
      expect(rows.map((r) => [r.source, r.reason])).toEqual([
        ['baseline', 'baseline'],
        ['shared', 'BR change'],
      ]);
    }
  });

  it('updateSharedSpecCore: the edited screen keeps its own source, the rest are shared', async () => {
    const { project, actor } = await seed();
    const shared = await f.createTestSharedSpec(project.id, { logic: f.loc('shared v1') });
    const screens = [];
    for (let s = 0; s < 2; s++) {
      const screen = await f.createTestScreen(project.id);
      const node = await f.createTestNode(screen.id);
      await f.createTestSpec(node.id, { logic: f.loc('shared v1') });
      await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { sharedSpecId: shared.id } }));
      screens.push(screen);
    }
    const res = await updateSharedSpecCore(actor, shared.id, { logic: f.loc('shared v2') }, { editedScreenId: screens[0].id });
    expect(res.success).toBe(true);
    expect(await sourcesOf(screens[0].id)).toEqual(['baseline', 'web']);
    expect(await sourcesOf(screens[1].id)).toEqual(['baseline', 'shared']);
  });

  it('updateSharedSpecCore: an editedScreenId that is not a consumer is ignored', async () => {
    const { screen: notConsumer, project, actor } = await seed();
    const shared = await f.createTestSharedSpec(project.id, { logic: f.loc('shared v1') });
    const consumer = await f.createTestScreen(project.id);
    const node = await f.createTestNode(consumer.id);
    await f.createTestSpec(node.id, { logic: f.loc('shared v1') });
    await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { sharedSpecId: shared.id } }));
    const res = await updateSharedSpecCore(actor, shared.id, { logic: f.loc('shared v2') }, { editedScreenId: notConsumer.id });
    expect(res.success).toBe(true);
    expect(await sourcesOf(consumer.id)).toEqual(['baseline', 'shared']);
    expect(await versions(notConsumer.id)).toHaveLength(0);
  });

  it('linkManyToSharedCore (bulk link): UI -> [baseline, web] per screen', async () => {
    const { screen, node, project, actor } = await seed();
    const other = await f.createTestScreen(project.id);
    const otherNode = await f.createTestNode(other.id);
    const shared = await f.createTestSharedSpec(project.id);
    const res = await linkManyToSharedCore(actor, project.id, shared.id, [node.id, otherNode.id]);
    expect(res.success).toBe(true);
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'web']);
    expect(await sourcesOf(other.id)).toEqual(['baseline', 'web']);
  });

  it('createScreenCore: MCP -> one version from the create', async () => {
    const { project, actor } = await seed();
    const res = await createScreenCore(actor, { projectId: project.id, screenCode: 'NEW-1', name: 'New' }, { via: 'agent', versionReason: 'new screen' });
    expect(res.success).toBe(true);
    if (!res.success) return;
    const rows = await versions(res.data.screenDbId);
    expect(rows.map((r) => [r.number, r.source, r.reason])).toEqual([[1, 'mcp', 'new screen']]);
  });

  it('updateScreenCore: UI rename -> [baseline, web]', async () => {
    const { screen, actor } = await seed();
    const res = await updateScreenCore(actor, { screenDbId: screen.id, screenCode: 'RENAMED', name: 'Renamed' });
    expect(res.success).toBe(true);
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'web']);
  });

  it('UI createScreen action -> one web version', async () => {
    const { project, user } = await seed();
    sessionRef.current = f.actorFor(user);
    const form = new FormData();
    form.set('screenId', 'UI-1');
    form.set('name', 'From the form');
    await expect(createScreen(project.id, 'en', form)).rejects.toThrow('NEXT_REDIRECT');
    const created = await prisma.screen.findFirstOrThrow({ where: { projectId: project.id, screenId: 'UI-1' } });
    expect((await versions(created.id)).map((r) => [r.number, r.source, r.actorId])).toEqual([[1, 'web', user.id]]);
  });

  it('importParsedItems -> [baseline, excel]', async () => {
    const { screen, user } = await seed();
    await importParsedItems(screen.id, null, {
      sections: [],
      warnings: [],
      items: [
        {
          sectionCode: null,
          itemName: { vi: 'Foo', en: 'Foo', ja: 'Foo' },
          itemType: 'Text',
          required: true,
          min: null,
          max: null,
          default: null,
          formatPlaceholder: null,
          logic: { en: 'excel logic' },
        },
      ],
    }, user.id);
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'excel']);
  });

  it('transitionReviewSubject: status events land on the latest version, no new version', async () => {
    const admin = await f.createTestUser({ role: 'admin' });
    const screen = await f.screenWith([{ written: true, confirmed: true }]);
    const actor = f.actorFor(admin);
    const node = await prisma.node.findFirstOrThrow({ where: { screenId: screen.id } });
    await saveSpecDetailCore(actor, node.id, { spec: { logic: f.loc('edited') } });
    expect(await sourcesOf(screen.id)).toEqual(['baseline', 'web']);

    const steps: Array<[Parameters<typeof transitionScreenStatusCore>[2], string | undefined, string]> = [
      ['submit', undefined, 'submitted'],
      ['reject', 'needs work', 'rejected'],
      ['submit', undefined, 'submitted'],
      ['approve', undefined, 'approved'],
      ['reopen', undefined, 'reopened'],
    ];
    for (const [action, note] of steps) {
      const res = await transitionScreenStatusCore(actor, screen.id, action, note);
      expect(res.success, `${action}: ${res.success ? '' : res.error}`).toBe(true);
    }
    const rows = await versions(screen.id);
    expect(rows.map((r) => r.source)).toEqual(['baseline', 'web']);
    const events = rows[1].events as Array<{ kind: string; note?: string; actorId: string }>;
    expect(events.map((e) => e.kind)).toEqual(steps.map((s) => s[2]));
    expect(events[1].note).toBe('needs work');
    expect(events[0].actorId).toBe(admin.id);
    expect(rows[1].closedAt).not.toBeNull();
  });

  it('a write that fails inside the wrap rolls the baseline back', async () => {
    const { screen, actor } = await seed();
    // The stale fingerprint is refused by the gate, which runs after the baseline was inserted.
    const res = await createSpecItemCore(actor, screen.id, { itemName: f.loc('Bar'), itemType: 'Text' }, { expectedFingerprint: '0000000000000000' });
    expect(res.success).toBe(false);
    expect(await versions(screen.id)).toHaveLength(0);
  });

  it('a refused write leaves no version', async () => {
    const { screen, actor } = await seed({ status: 'approved' });
    const res = await createSpecItemCore(actor, screen.id, { itemName: f.loc('Bar'), itemType: 'Text' });
    expect(res.success).toBe(false);
    expect(await versions(screen.id)).toHaveLength(0);
  });
});
