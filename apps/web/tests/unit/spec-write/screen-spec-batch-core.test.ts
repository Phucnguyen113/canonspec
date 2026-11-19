// writeScreenSpecCore (2026-11-19-mcp-batch-write): sections, items and edits for one screen in
// one transaction, behind one fingerprint check, all-or-nothing.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { writeScreenSpecCore, type ScreenSpecBatch } from '@/lib/spec-write/screen-spec-batch-core';
import { linkSpecToSharedCore } from '@/lib/spec-write/shared-spec-core';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { SCREEN_LOCKED_MESSAGE } from '@/lib/screen-editable';
import { NOT_FOUND_ERROR } from '@/lib/spec-write/errors';
import {
  actorFor,
  createTestNode,
  createTestProject,
  createTestScreen,
  createTestSection,
  createTestSharedSpec,
  createTestSpec,
  createTestUser,
  loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup(overrides: { screenStatus?: string } = {}) {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status: overrides.screenStatus });
  return { user, project, screen, actor: actorFor(user) };
}

const AGENT = { via: 'agent' as const, requireIncluded: true };

async function write(actor: ReturnType<typeof actorFor>, screenId: string, batch: ScreenSpecBatch, expectedFingerprint?: string) {
  return writeScreenSpecCore(actor, screenId, batch, { ...AGENT, expectedFingerprint: expectedFingerprint ?? (await screenFingerprint(screenId))! });
}

describe('writeScreenSpecCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('writes sections, items with section and spec, and edits in one fingerprint step', async () => {
    const { screen, actor } = await setup();
    const existing = await createTestNode(screen.id, { badgeNumber: 1 });
    await createTestSpec(existing.id, { required: false, logic: loc('old logic') });

    const result = await write(actor, screen.id, {
      sections: [{ code: 'S1', name: loc('Header') }],
      create: [
        { itemName: loc('Email'), itemType: 'Textbox', section: { code: 'S1' }, spec: { required: true, logic: loc('Must be an email'), max: '255' } },
        { itemName: loc('Timezone rule'), itemType: 'Other', specScope: 'screen', spec: { required: false, logic: loc('Times are in JST') } },
      ],
      update: [{ nodeId: existing.id, spec: { required: true } }],
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    const { sections, created, updated, newFingerprint } = result.data;
    expect(sections).toHaveLength(1);
    expect(sections[0].code).toBe('S1');
    expect(created).toHaveLength(2);
    expect(created[0].ruleCode).toBeUndefined();
    expect(created[1].ruleCode).toMatch(/^BR-/);
    expect(updated).toEqual([{ nodeId: existing.id }]);
    expect(newFingerprint).toBe(await screenFingerprint(screen.id));

    const email = await prisma.node.findUniqueOrThrow({ where: { id: created[0].nodeId }, include: { spec: true } });
    expect(email.sectionId).toBe(sections[0].sectionId);
    expect(email.spec).toMatchObject({ required: true, max: '255' });
    expect((email.spec!.logic as { vi: string }).vi).toBe('Must be an email');
    const rule = await prisma.node.findUniqueOrThrow({ where: { id: created[1].nodeId }, include: { spec: true } });
    expect(rule.specScope).toBe('screen');
    expect(rule.sectionId).toBeNull();
    expect(rule.spec).not.toBeNull();

    const edited = await prisma.spec.findUniqueOrThrow({ where: { nodeId: existing.id } });
    expect(edited.required).toBe(true);
    expect((edited.logic as { vi: string }).vi).toBe('old logic');
    expect(await prisma.specRevision.count({ where: { nodeId: existing.id } })).toBe(1);
  });

  it('a bad entry in the middle writes nothing', async () => {
    const { screen, actor } = await setup();
    await createTestNode(screen.id, { badgeNumber: 1 });
    const before = await screenFingerprint(screen.id);
    const nodesBefore = await prisma.node.count({ where: { screenId: screen.id } });

    const result = await write(actor, screen.id, {
      sections: [{ code: 'S9', name: loc('Footer') }],
      create: [
        { itemName: loc('First'), itemType: 'Text', section: { code: 'S9' }, spec: { required: false, logic: loc('a') } },
        { itemName: loc('Second'), itemType: 'Text', section: { code: 'NOPE' } },
        { itemName: loc('Third'), itemType: 'Text' },
      ],
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/^create\[1\]: /);
    expect(result.error).toContain('NOPE');
    expect(await prisma.node.count({ where: { screenId: screen.id } })).toBe(nodesBefore);
    expect(await prisma.section.count({ where: { screenId: screen.id } })).toBe(0);
    expect(await screenFingerprint(screen.id)).toBe(before);
  });

  it('stale fingerprint refuses the whole batch', async () => {
    const { screen, actor } = await setup();
    const result = await write(actor, screen.id, { sections: [{ code: 'S1', name: loc('A') }], create: [{ itemName: loc('X'), itemType: 'Text' }] }, 'stale');
    expect(result).toEqual({ success: false, error: 'stale_fingerprint' });
    expect(await prisma.node.count({ where: { screenId: screen.id } })).toBe(0);
    expect(await prisma.section.count({ where: { screenId: screen.id } })).toBe(0);
  });

  it('existing section code in sections is refused', async () => {
    const { screen, actor } = await setup();
    await createTestSection(screen.id, { code: 'S1' });
    const result = await write(actor, screen.id, { sections: [{ code: 'S1', name: loc('Again') }] });
    expect(result).toEqual({ success: false, error: 'sections[0]: a section with this code already exists on this screen' });
    expect(await prisma.section.count({ where: { screenId: screen.id } })).toBe(1);
  });

  it('duplicate code within sections is refused', async () => {
    const { screen, actor } = await setup();
    const result = await write(actor, screen.id, { sections: [{ code: 'S1', name: loc('A') }, { code: ' S1 ', name: loc('B') }] });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/^sections\[1\]: /);
    expect(await prisma.section.count({ where: { screenId: screen.id } })).toBe(0);
  });

  it('code reference resolves a section created in the same call before an existing one', async () => {
    const { screen, actor } = await setup();
    const s1 = await createTestSection(screen.id, { code: 'S1', order: 0 });

    const result = await write(actor, screen.id, {
      sections: [{ code: 'S2', name: loc('New') }],
      create: [
        { itemName: loc('In new'), itemType: 'Text', section: { code: 'S2' } },
        { itemName: loc('In existing by code'), itemType: 'Text', section: { code: 'S1' } },
        { itemName: loc('In existing by id'), itemType: 'Text', section: { id: s1.id } },
      ],
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    const s2Id = result.data.sections[0].sectionId;
    expect(s2Id).not.toBe(s1.id);
    const nodes = await Promise.all(result.data.created.map((c) => prisma.node.findUniqueOrThrow({ where: { id: c.nodeId } })));
    expect(nodes.map((n) => n.sectionId)).toEqual([s2Id, s1.id, s1.id]);
    const s2 = await prisma.section.findUniqueOrThrow({ where: { id: s2Id } });
    expect(s2.order).toBe(1); // appended after the existing one
  });

  it('item created with a section but no spec gets its baseline revision only', async () => {
    const { screen, actor } = await setup();
    const section = await createTestSection(screen.id, { code: 'S1' });

    const result = await write(actor, screen.id, { create: [{ itemName: loc('Label'), itemType: 'Text', section: { code: 'S1' } }] });

    expect(result.success).toBe(true);
    if (!result.success) return;
    const nodeId = result.data.created[0].nodeId;
    const node = await prisma.node.findUniqueOrThrow({ where: { id: nodeId }, include: { spec: true } });
    expect(node.sectionId).toBe(section.id);
    expect(node.spec).toBeNull();
    expect(await prisma.specRevision.count({ where: { nodeId } })).toBe(1);
  });

  it('update of a node on another screen is refused', async () => {
    const { project, screen, actor } = await setup();
    const other = await createTestScreen(project.id);
    const foreign = await createTestNode(other.id, { badgeNumber: 1 });
    const before = await screenFingerprint(screen.id);

    const result = await write(actor, screen.id, {
      create: [{ itemName: loc('Mine'), itemType: 'Text' }],
      update: [{ nodeId: foreign.id, itemType: 'Button' }],
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/^update\[0\]: that item belongs to another screen/);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: foreign.id } })).itemType).toBe('Text');
    expect(await prisma.node.count({ where: { screenId: screen.id } })).toBe(0);
    expect(await screenFingerprint(screen.id)).toBe(before);
  });

  it('update of a node in another project reads as not found, not as another screen', async () => {
    const { screen, actor } = await setup();
    const otherProject = await createTestProject();
    const otherScreen = await createTestScreen(otherProject.id);
    const foreign = await createTestNode(otherScreen.id, { badgeNumber: 1 });

    const result = await write(actor, screen.id, { update: [{ nodeId: foreign.id, itemType: 'Button' }] });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBe(`update[0]: ${NOT_FOUND_ERROR}`);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: foreign.id } })).itemType).toBe('Text');

    // An id that exists nowhere gives the same text.
    const unknown = await write(actor, screen.id, { update: [{ nodeId: 'no-such-node', itemType: 'Button' }] });
    expect(unknown.success).toBe(false);
    if (!unknown.success) expect(unknown.error).toBe(`update[0]: ${NOT_FOUND_ERROR}`);
  });

  it('same node twice in update is refused', async () => {
    const { screen, actor } = await setup();
    const node = await createTestNode(screen.id, { badgeNumber: 1 });

    // A stale fingerprint would be reported if the refusal came from inside the transaction.
    const result = await write(actor, screen.id, { update: [{ nodeId: node.id, itemType: 'Button' }, { nodeId: node.id, status: 'review' }] }, 'stale');

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/^update\[1\]: /);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: node.id } })).itemType).toBe('Text');
  });

  it('logic edit on a shared-spec-linked item is refused; required-only edit is allowed', async () => {
    const { project, screen, actor } = await setup();
    const node = await createTestNode(screen.id, { badgeNumber: 1 });
    await createTestSpec(node.id, { required: false, logic: loc('own text') });
    const shared = await createTestSharedSpec(project.id, { logic: loc('shared text') });
    const linked = await linkSpecToSharedCore(actor, node.id, shared.id);
    if (!linked.success) throw new Error(`setup failed: ${linked.error}`);

    const refused = await write(actor, screen.id, { update: [{ nodeId: node.id, spec: { logic: loc('overwrite') } }] });
    expect(refused.success).toBe(false);
    if (!refused.success) expect(refused.error).toMatch(/^update\[0\]: .*shared/i);
    const unchanged = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect((unchanged.logic as { vi: string }).vi).toBe('shared text');
    expect(unchanged.sharedSpecId).toBe(shared.id);

    const allowed = await write(actor, screen.id, { update: [{ nodeId: node.id, spec: { required: true } }] });
    expect(allowed.success).toBe(true);
    const after = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect(after.required).toBe(true);
    expect(after.sharedSpecId).toBe(shared.id);
  });

  it('approved screen is refused', async () => {
    const { screen, actor } = await setup({ screenStatus: 'approved' });
    const result = await write(actor, screen.id, { create: [{ itemName: loc('X'), itemType: 'Text' }] });
    expect(result).toEqual({ success: false, error: SCREEN_LOCKED_MESSAGE });
    expect(await prisma.node.count({ where: { screenId: screen.id } })).toBe(0);
  });

  it('writes the same revisions as create-then-update', async () => {
    const { screen, actor } = await setup();
    const result = await write(actor, screen.id, {
      create: [
        { itemName: loc('With spec'), itemType: 'Text', spec: { required: true, logic: loc('rule text') } },
        { itemName: loc('Bare'), itemType: 'Text' },
      ],
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    const [withSpec, bare] = result.data.created;
    const revisions = await prisma.specRevision.findMany({ where: { nodeId: withSpec.nodeId }, orderBy: { createdAt: 'asc' } });
    expect(revisions).toHaveLength(2);
    expect((revisions[0].data as { spec: { required: boolean } }).spec.required).toBe(false); // baseline
    expect((revisions[1].data as { spec: { required: boolean } }).spec.required).toBe(true);
    expect(await prisma.specRevision.count({ where: { nodeId: bare.nodeId } })).toBe(1);
  });

  it('reports hand-typed rule codes per entry that wrote logic', async () => {
    const { screen, actor } = await setup();
    await createTestNode(screen.id, { badgeNumber: 1, specScope: 'screen', ruleNumber: 1, itemType: 'Other' });
    const result = await write(actor, screen.id, {
      create: [
        { itemName: loc('Cites'), itemType: 'Text', spec: { required: false, logic: loc('see BR-1') } },
        { itemName: loc('Quiet'), itemType: 'Text', spec: { required: false, logic: loc('nothing here') } },
      ],
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.plainRuleCodes.map((p) => p.entry)).toEqual(['create[0]']);
    expect(result.data.plainRuleCodes[0].hits[0].code).toBe('BR-1');
  });

  it('refuses entries that fail the single cores\' checks, with the entry prefix', async () => {
    const { screen, actor } = await setup();
    const node = await createTestNode(screen.id, { badgeNumber: 1 });
    const cases: [ScreenSpecBatch, string][] = [
      [{ create: [{ itemName: { en: 'No vi' }, itemType: 'Text' }] }, 'create[0]: Name is required in Tiếng Việt'],
      [{ create: [{ itemName: loc('X'), itemType: 'Nope' as never }] }, 'create[0]: Invalid item type: "Nope"'],
      [{ create: [{ itemName: loc('X'), itemType: 'Text', specScope: 'page' as never }] }, 'create[0]: Invalid spec scope: "page"'],
      [{ sections: [{ code: '  ', name: loc('A') }] }, 'sections[0]: Section code is required'],
      [{ sections: [{ code: 'S1', name: { en: 'A' } }] }, 'sections[0]: Name is required in Tiếng Việt'],
      [{ update: [{ nodeId: node.id }] }, 'update[0]: patch contains no fields to update'],
      [{ update: [{ nodeId: node.id, status: 'done' as never }] }, 'update[0]: Invalid status: "done"'],
    ];
    for (const [batch, error] of cases) {
      expect(await write(actor, screen.id, batch)).toEqual({ success: false, error });
    }
  });

  it('the largest allowed batch commits', async () => {
    const { screen, actor } = await setup();
    const sections = Array.from({ length: 20 }, (_, i) => ({ code: `S${i}`, name: loc(`Section ${i}`) }));
    const create = Array.from({ length: 100 }, (_, i) => ({
      itemName: loc(`Item ${i}`),
      itemType: 'Text' as const,
      section: { code: `S${i % 20}` },
      spec: { required: i % 2 === 0, logic: loc(`logic ${i}`) },
    }));
    const result = await write(actor, screen.id, { sections, create });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.created).toHaveLength(100);
    expect(await prisma.spec.count({ where: { node: { screenId: screen.id } } })).toBe(100);
  }, 30_000);

  it('limits', async () => {
    const { screen, actor } = await setup();
    const item = { itemName: loc('X'), itemType: 'Text' as const };
    const tooManyItems = await write(actor, screen.id, { create: Array.from({ length: 101 }, () => item) });
    expect(tooManyItems.success).toBe(false);
    if (!tooManyItems.success) expect(tooManyItems.error).toMatch(/100/);
    const tooManySections = await write(actor, screen.id, { sections: Array.from({ length: 21 }, (_, i) => ({ code: `S${i}`, name: loc('S') })) });
    expect(tooManySections.success).toBe(false);
    if (!tooManySections.success) expect(tooManySections.error).toMatch(/20/);
    const node = await createTestNode(screen.id, { badgeNumber: 1 });
    const extraNodes = await Promise.all(Array.from({ length: 40 }, (_, i) => createTestNode(screen.id, { badgeNumber: i + 2 })));
    const combined = await write(actor, screen.id, {
      create: Array.from({ length: 60 }, () => item),
      update: [node, ...extraNodes].map((n) => ({ nodeId: n.id, itemType: 'Button' as const })),
    });
    expect(combined).toEqual({ success: false, error: 'too many items: 101 in create + update (at most 100 per call)' });
    for (const empty of [{}, { sections: [], create: [], update: [] }]) {
      expect(await write(actor, screen.id, empty)).toEqual({
        success: false,
        error: 'nothing to write -- give at least one entry in sections, create or update',
      });
    }
    expect(await prisma.node.count({ where: { screenId: screen.id, itemType: 'Button' } })).toBe(0);
    expect(await prisma.node.count({ where: { screenId: screen.id } })).toBe(41);
  });

  it('an excluded node in update is refused when requireIncluded is set', async () => {
    const { screen, actor } = await setup();
    const excluded = await createTestNode(screen.id, { badgeNumber: 1, include: false });
    const result = await write(actor, screen.id, { update: [{ nodeId: excluded.id, itemType: 'Button' }] });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/^update\[0\]: /);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: excluded.id } })).itemType).toBe('Text');
  });
});
