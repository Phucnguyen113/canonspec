import { beforeEach, describe, expect, it } from 'vitest';
import { prisma, withSharedSpecCoreBypass } from '@/lib/prisma';
import { claimMembers } from '@/lib/change-request/members';
import { createSpecItemCore, setSpecScopeCore, bulkSetSpecItemStatusCore } from '@/lib/spec-write/spec-items-core';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import { linkSpecToSharedCore, updateSharedSpecCore } from '@/lib/spec-write/shared-spec-core';
import { importParsedItems } from '@/lib/excel/import';
import { confirmAcCore, createAcCore, moveAcCore, updateAcCore } from '@/lib/ac/ac-write-core';
import { recordRevisionInTx, type RevisionImage } from '@/lib/design-history/record';
import {
  actorFor, createTestDesign, createTestNode, createTestProject, createTestScreen, createTestSection, createTestSharedSpec, createTestSpec, createTestUser, loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup(opts: { inCr: boolean; status?: string }) {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status: opts.status });
  const cr = await prisma.changeRequest.create({
    data: { projectId: project.id, number: 1, title: 'CR', status: 'open', kind: 'explicit', createdById: user.id },
  });
  if (opts.inCr) {
    await prisma.$transaction((tx) =>
      claimMembers(tx, cr.id, [{ kind: 'screen', targetId: screen.id }], { actorId: user.id, via: 'ui', pending: false }),
    );
  }
  return { user, project, screen, cr, actor: actorFor(user) };
}

const expected = (inCr: boolean, cr: { id: string }) => (inCr ? cr.id : null);

describe.each([true, false])('history stamping (screen in an open CR: %s)', (inCr) => {
  beforeEach(resetUnitTestDb);

  it('item create', async () => {
    const { screen, cr, actor } = await setup({ inCr });
    const r = await createSpecItemCore(actor, screen.id, { itemName: loc('x'), itemType: 'Text' });
    expect(r.success).toBe(true);
    if (!r.success) return;
    const revs = await prisma.specRevision.findMany({ where: { nodeId: r.data.node.id } });
    expect(revs).toHaveLength(1);
    expect(revs[0].changeRequestId).toBe(expected(inCr, cr));
  });

  it('item logic edit', async () => {
    const { screen, cr, actor } = await setup({ inCr });
    const node = await createTestNode(screen.id, { itemName: loc('x') });
    await createTestSpec(node.id, { logic: loc('old') });
    const r = await saveSpecDetailCore(actor, node.id, { spec: { logic: loc('new') } });
    expect(r.success).toBe(true);
    const revs = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
    expect(revs.length).toBeGreaterThan(0);
    expect(revs.every((v) => v.changeRequestId === expected(inCr, cr))).toBe(true);
  });

  it('bulk status and scope revisions', async () => {
    const { screen, cr, actor } = await setup({ inCr });
    const node = await createTestNode(screen.id, { itemName: loc('x'), status: 'draft' });
    await createTestSpec(node.id, { logic: loc('l') });
    expect((await bulkSetSpecItemStatusCore(actor, screen.id, [node.id], 'review')).success).toBe(true);
    expect((await setSpecScopeCore(actor, screen.id, [node.id], 'screen')).success).toBe(true);
    const revs = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
    expect(revs).toHaveLength(2);
    expect(revs.every((v) => v.changeRequestId === expected(inCr, cr))).toBe(true);
  });

  it('shared-spec link and fan-out', async () => {
    const { project, screen, cr, actor } = await setup({ inCr });
    const node = await createTestNode(screen.id, { itemName: loc('x') });
    const shared = await createTestSharedSpec(project.id, { logic: loc('A') });
    expect((await linkSpecToSharedCore(actor, node.id, shared.id)).success).toBe(true);
    expect((await updateSharedSpecCore(actor, shared.id, { logic: loc('B') })).success).toBe(true);
    const revs = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
    expect(revs).toHaveLength(2);
    expect(revs.every((v) => v.changeRequestId === expected(inCr, cr))).toBe(true);
  });

  it('shared-spec fan-out stamps per screen', async () => {
    const { project, screen, cr, actor } = await setup({ inCr });
    const other = await createTestScreen(project.id);
    const a = await createTestNode(screen.id);
    const b = await createTestNode(other.id);
    const shared = await createTestSharedSpec(project.id, { logic: loc('A') });
    await withSharedSpecCoreBypass(async () => {
      for (const n of [a, b]) await prisma.spec.create({ data: { nodeId: n.id, logic: loc('A') as object, sharedSpecId: shared.id } });
    });
    expect((await updateSharedSpecCore(actor, shared.id, { logic: loc('B') })).success).toBe(true);
    expect((await prisma.specRevision.findFirstOrThrow({ where: { nodeId: a.id } })).changeRequestId).toBe(expected(inCr, cr));
    expect((await prisma.specRevision.findFirstOrThrow({ where: { nodeId: b.id } })).changeRequestId).toBeNull();
  });

  it('excel import', async () => {
    const { user, screen, cr } = await setup({ inCr });
    const node = await createTestNode(screen.id, { itemName: loc('Foo') });
    await createTestSpec(node.id, { logic: loc('old') });
    const report = await importParsedItems(screen.id, null, {
      sections: [],
      warnings: [],
      items: [{ sectionCode: null, itemName: loc('Foo'), itemType: 'Text', required: true, min: '1', max: '9', default: 'd', formatPlaceholder: 'p', logic: { vi: 'x', ja: 'x' } }],
    }, user.id);
    expect(report.updatedCount).toBe(1);
    const revs = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
    expect(revs.length).toBeGreaterThan(0);
    expect(revs.every((v) => v.changeRequestId === expected(inCr, cr))).toBe(true);
  });

  it('AC create and edit', async () => {
    const { user, screen, cr } = await setup({ inCr });
    const author = { actorId: user.id, via: 'ui' as const };
    const c = await createAcCore(author, screen.id, [{ given: 'g', when: 'w', then: 't', targetIds: [] }]);
    expect(c.success).toBe(true);
    if (!c.success) return;
    const row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: c.data[0].id } });
    const u = await updateAcCore(author, row.id, { then: 't2' } as never, row.updatedAt.toISOString());
    expect(u.success).toBe(true);
    const revs = await prisma.acRevision.findMany({ where: { acId: row.id } });
    expect(revs).toHaveLength(2);
    expect(revs.every((v) => v.changeRequestId === expected(inCr, cr))).toBe(true);
  });

  it('AC confirm and move', async () => {
    const { user, screen, cr } = await setup({ inCr });
    const author = { actorId: user.id, via: 'ui' as const };
    const c = await createAcCore(author, screen.id, [{ given: 'g', when: 'w', then: 't', targetIds: [] }]);
    expect(c.success).toBe(true);
    if (!c.success) return;
    const id = c.data[0].id;
    const created = await prisma.acRevision.count({ where: { acId: id } });
    const before = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id } });
    expect(await confirmAcCore(author, [{ id, expectedUpdatedAt: before.updatedAt.toISOString() }])).toMatchObject({ success: true });
    const section = await createTestSection(screen.id);
    const confirmed = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id } });
    expect(await moveAcCore(author, id, { sectionId: section.id }, confirmed.updatedAt.toISOString())).toMatchObject({ success: true });
    const revs = await prisma.acRevision.findMany({ where: { acId: id }, orderBy: { createdAt: 'asc' } });
    expect(revs).toHaveLength(created + 2);
    expect(revs.every((v) => v.changeRequestId === expected(inCr, cr))).toBe(true);
  });

  it('design revision', async () => {
    const { screen, cr } = await setup({ inCr });
    const design = await createTestDesign(screen.id);
    const image = { revisionId: 'rev-' + Math.random().toString(36).slice(2), imageHash: 'h' } as unknown as RevisionImage;
    await prisma.$transaction((tx) =>
      recordRevisionInTx(tx, {
        designId: design.id, screenId: screen.id, label: 'D', kind: 'replaced', via: 'agent', actorId: null,
        width: 10, height: 10, sourceHash: null, sectionLabel: null, renderWidth: null, pool: [], image,
      }),
    );
    const rev = await prisma.designRevision.findFirstOrThrow({ where: { designId: design.id } });
    expect(rev.changeRequestId).toBe(expected(inCr, cr));
  });
});

describe('history stamping scope', () => {
  beforeEach(resetUnitTestDb);

  it('AC on an approved screen outside any CR stays null while another CR is open in the project', async () => {
    const { user, project } = await setup({ inCr: true });
    const approved = await createTestScreen(project.id, { status: 'approved' });
    const author = { actorId: user.id, via: 'ui' as const };
    const c = await createAcCore(author, approved.id, [{ given: 'g', when: 'w', then: 't', targetIds: [] }]);
    expect(c.success).toBe(true);
    const revs = await prisma.acRevision.findMany({ where: { ac: { screenId: approved.id } } });
    expect(revs).toHaveLength(1);
    expect(revs[0].changeRequestId).toBeNull();
  });
});
