// Invariant hardening (2026-08-29-shared-spec-reuse, phase 4). MAIN PATH chosen: Phase 1's
// spike (plans/2026-08-29-shared-spec-reuse/reports/phase-01-spike.md) confirmed `$extends`
// still intercepts create/update/updateMany/upsert from inside `prisma.$transaction`, verified
// against a real Postgres DB via the same `@/lib/prisma` singleton -- not assumed from docs. No
// fallback needed.
//
// This is a genuinely structural test, not a characterization of shared-spec-core.ts's own
// behavior (that's covered by shared-spec-core.test.ts) -- it calls the raw `prisma.spec.*`
// operations DIRECTLY, the way a future write path that never heard of this invariant would,
// and asserts the guard in lib/prisma.ts stops it. `withSharedSpecCoreBypass` is exercised the
// same way shared-spec-core.ts's own writers use it, proving the escape hatch that's supposed
// to keep working actually does.
//
// Two known, accepted gaps are verified here as facts, not left as comments a future reader
// might mistake for "protected": `$executeRaw`/`$queryRaw` bypass every query extension
// outright, and a nested write through a DIFFERENT model (e.g. `prisma.node.update({ data: {
// spec: { update: {...} } } })`) never reaches this guard's hooks at all -- Prisma's query
// extensions only intercept the top-level `model.operation()` call that was actually invoked.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma, withSharedSpecCoreBypass } from '@/lib/prisma';
import { createTestNode, createTestProject, createTestScreen, createTestSharedSpec, createTestSpec, loc } from './support/fixtures';
import { resetUnitTestDb } from './support/reset-db';

async function setupLinkedSpec() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const node = await createTestNode(screen.id);
  const shared = await createTestSharedSpec(project.id, { logic: loc('shared text') });
  const spec = await createTestSpec(node.id, { logic: loc('shared text') });
  // Test-setup only: seeding "already linked" state directly, the same way shared-spec-core.ts
  // itself is allowed to -- via the bypass, not by fighting the guard this file is testing.
  await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { sharedSpecId: shared.id } }));
  return { project, screen, node, shared, specId: spec.id };
}

describe('shared-spec invariant guard (lib/prisma.ts $extends)', () => {
  beforeEach(resetUnitTestDb);

  describe('blocks a bare write to logic on a linked row -- direct and inside $transaction', () => {
    it('update', async () => {
      const { node } = await setupLinkedSpec();
      await expect(prisma.spec.update({ where: { nodeId: node.id }, data: { logic: loc('rogue') } })).rejects.toThrow();
      await expect(prisma.$transaction(async (tx) => tx.spec.update({ where: { nodeId: node.id }, data: { logic: loc('rogue') } }))).rejects.toThrow();
    });

    it('updateMany', async () => {
      const { node } = await setupLinkedSpec();
      await expect(prisma.spec.updateMany({ where: { nodeId: node.id }, data: { logic: loc('rogue') } })).rejects.toThrow();
      await expect(
        prisma.$transaction(async (tx) => tx.spec.updateMany({ where: { nodeId: node.id }, data: { logic: loc('rogue') } })),
      ).rejects.toThrow();
    });

    it('upsert', async () => {
      const { node } = await setupLinkedSpec();
      await expect(
        prisma.spec.upsert({ where: { nodeId: node.id }, create: { nodeId: node.id, logic: loc('rogue') }, update: { logic: loc('rogue') } }),
      ).rejects.toThrow();
      await expect(
        prisma.$transaction(async (tx) =>
          tx.spec.upsert({ where: { nodeId: node.id }, create: { nodeId: node.id, logic: loc('rogue') }, update: { logic: loc('rogue') } }),
        ),
      ).rejects.toThrow();
    });

    it('create (a fresh row created WITH a link and mismatched logic, not an existing linked row)', async () => {
      const { screen, shared } = await setupLinkedSpec();
      const freshNode = await createTestNode(screen.id);
      await expect(
        prisma.spec.create({ data: { nodeId: freshNode.id, logic: loc('mismatched'), sharedSpecId: shared.id } }),
      ).rejects.toThrow();
      const freshNode2 = await createTestNode(screen.id);
      await expect(
        prisma.$transaction(async (tx) => tx.spec.create({ data: { nodeId: freshNode2.id, logic: loc('mismatched'), sharedSpecId: shared.id } })),
      ).rejects.toThrow();
    });
  });

  it('vế (a): allows a write that sets logic AND sharedSpecId: null in the same call, no bypass needed', async () => {
    const { node } = await setupLinkedSpec();
    await expect(prisma.spec.update({ where: { nodeId: node.id }, data: { logic: loc('own text'), sharedSpecId: null } })).resolves.not.toThrow();

    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect(spec.sharedSpecId).toBeNull();
    expect((spec.logic as { vi: string }).vi).toBe('own text');
  });

  it('vế (b): allows a write inside withSharedSpecCoreBypass, keeping the existing link', async () => {
    const { node, shared } = await setupLinkedSpec();
    await expect(
      withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { logic: loc('fanout') } })),
    ).resolves.not.toThrow();

    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect(spec.sharedSpecId).toBe(shared.id);
    expect((spec.logic as { vi: string }).vi).toBe('fanout');
  });

  it('vế (b) works from inside $transaction too, same as shared-spec-core.ts uses it', async () => {
    const { node, shared } = await setupLinkedSpec();
    await prisma.$transaction(async (tx) =>
      withSharedSpecCoreBypass(() => tx.spec.update({ where: { nodeId: node.id }, data: { logic: loc('fanout-in-tx') } })),
    );

    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect(spec.sharedSpecId).toBe(shared.id);
    expect((spec.logic as { vi: string }).vi).toBe('fanout-in-tx');
  });

  it('blocks a write that sets sharedSpecId alone, with no logic key at all', async () => {
    // A write establishing a link without also copying `logic` over is just as dangerous as one
    // that rewrites `logic` on an already-linked row -- either way the row ends up linked to
    // content nothing has verified matches. The guard must fire on `sharedSpecId` presence, not
    // only on `logic` presence.
    const { screen } = await setupLinkedSpec();
    const otherNode = await createTestNode(screen.id);
    await createTestSpec(otherNode.id, { logic: loc('own text') });
    const { shared: otherShared } = await setupLinkedSpec(); // a second, unrelated SharedSpec

    await expect(
      prisma.spec.update({ where: { nodeId: otherNode.id }, data: { sharedSpecId: otherShared.id } }),
    ).rejects.toThrow();

    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: otherNode.id } });
    expect(spec.sharedSpecId).toBeNull();
    expect((spec.logic as { vi: string }).vi).toBe('own text');
  });

  it('does NOT block a nested write through Node -- documents the gap as a verified fact, not a promise', async () => {
    // Prisma's query-extension hooks only intercept the top-level `model.operation()` call that
    // was actually invoked -- a relation write nested inside a DIFFERENT model's call (here,
    // Node) never reaches `query.spec.update` at all. No caller in this codebase writes Spec
    // this way today; this test exists so the limit is a verified fact, not a comment someone
    // might mistake for "handled".
    const { node } = await setupLinkedSpec();
    await expect(
      prisma.node.update({ where: { id: node.id }, data: { spec: { update: { logic: loc('nested rogue') } } } }),
    ).resolves.not.toThrow();

    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect((spec.logic as { vi: string }).vi).toBe('nested rogue'); // the guard never saw this write
    expect(spec.sharedSpecId).not.toBeNull(); // still "linked", now silently desynced -- the actual gap
  });

  it('does not block a write to logic on a node that is NOT linked', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id);
    await createTestSpec(node.id, { logic: loc('inline') });

    await expect(prisma.spec.update({ where: { nodeId: node.id }, data: { logic: loc('still inline') } })).resolves.not.toThrow();
  });

  it('does NOT block $executeRaw -- documents the gap as a verified fact, not a promise', async () => {
    const { node } = await setupLinkedSpec();
    await expect(
      prisma.$executeRaw`UPDATE "Spec" SET logic = '{"vi":"raw","en":"raw","ja":"raw"}'::jsonb WHERE "nodeId" = ${node.id}`,
    ).resolves.not.toThrow();

    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect((spec.logic as { vi: string }).vi).toBe('raw'); // the guard never saw this write
  });
});
