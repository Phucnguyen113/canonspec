import { beforeEach, describe, expect, it } from 'vitest';
import { diffAgentSpecInputs, type AgentSpecContent } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { withScreenVersions, type VersionContext } from '@/lib/screen-versions/record';
import { getScreenVersion, listScreenVersions } from '@/lib/screen-versions/read';
import {
  createTestNode,
  createTestProject,
  createTestScreen,
  createTestSection,
  createTestSpec,
  createTestUser,
  loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const T0 = new Date('2026-11-20T10:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

async function threeVersions() {
  const user = await createTestUser();
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const node = await createTestNode(screen.id);
  await createTestSpec(node.id, { logic: loc('v1 logic') });
  const ctx = (minutes: number): VersionContext => ({ actorId: user.id, source: 'web', reason: `step ${minutes}`, now: at(minutes) });
  // v2 adds an item, v3 edits its logic.
  await prisma.$transaction((tx) =>
    withScreenVersions(tx, [screen.id], ctx(10), async () => {
      const n = await tx.node.create({
        data: { screenId: screen.id, itemName: loc('Second') as unknown as object, itemType: 'Text', badgeNumber: 2, zOrder: 2 },
      });
      await tx.spec.create({ data: { nodeId: n.id, logic: loc('second') as unknown as object } });
    }),
  );
  await prisma.$transaction((tx) =>
    withScreenVersions(tx, [screen.id], ctx(60), async () => {
      await tx.spec.update({ where: { nodeId: node.id }, data: { logic: loc('v3 logic') as unknown as object } });
    }),
  );
  return { screen };
}

describe('screen versions reads', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('lists newest first with change counts', async () => {
    const { screen } = await threeVersions();
    const { versions, total } = await listScreenVersions(screen.id, { limit: 2 });
    expect(total).toBe(3);
    expect(versions.map((v) => v.number)).toEqual([3, 2]);
    expect(versions[1].changes).toEqual({ itemsAdded: 1, itemsRemoved: 0, itemsChanged: 0, sectionsChanged: 0 });
    expect(versions[0].changes).toEqual({ itemsAdded: 0, itemsRemoved: 0, itemsChanged: 1, sectionsChanged: 0 });
    expect(versions[1].reason).toBe('step 10');
    expect(versions[1].createdAt).toBe(at(10).toISOString());
  });

  it('an anchor-only item change is not counted; a section rename is', async () => {
    const user = await createTestUser();
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const section = await createTestSection(screen.id, { name: loc('Header') });
    const node = await createTestNode(screen.id);
    await prisma.node.update({ where: { id: node.id }, data: { sectionId: section.id } });
    await createTestSpec(node.id, { logic: loc('logic') });
    await prisma.$transaction((tx) =>
      withScreenVersions(tx, [screen.id], { actorId: user.id, source: 'web', reason: 'rename', now: at(10) }, async () => {
        await tx.node.update({ where: { id: node.id }, data: { anchorStatus: 'stale' } });
        await tx.section.update({ where: { id: section.id }, data: { name: loc('Top bar') as unknown as object } });
      }),
    );
    const { versions } = await listScreenVersions(screen.id);
    expect(versions.map((v) => v.number)).toEqual([2, 1]);
    expect(versions[0].changes).toEqual({ itemsAdded: 0, itemsRemoved: 0, itemsChanged: 0, sectionsChanged: 1 });
    // The item did change, but only in an anchor field.
    const rows = await prisma.screenVersion.findMany({ where: { screenId: screen.id }, orderBy: { number: 'asc' } });
    const [v1, v2] = rows.map((r) => r.data as unknown as AgentSpecContent);
    const diff = diffAgentSpecInputs(v1, v2, v2.project.primaryLanguage);
    expect(diff.items.changed.map((i) => i.fields.map((f) => f.field))).toEqual([['anchorStatus']]);
  });

  it('baseline has null changes; an approved unversioned screen still gets it', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });
    const { versions, total } = await listScreenVersions(screen.id);
    expect(total).toBe(1);
    expect(versions).toHaveLength(1);
    expect(versions[0].number).toBe(1);
    expect(versions[0].source).toBe('baseline');
    expect(versions[0].changes).toBeNull();
  });

  it('gets a version by number', async () => {
    const { screen } = await threeVersions();
    const r = await getScreenVersion(screen.id, { number: 2 });
    expect('version' in r && r.version.number).toBe(2);
    expect(await getScreenVersion(screen.id, { number: 9 })).toEqual({ error: 'not_found' });
  });

  it('gets a version by time', async () => {
    const { screen } = await threeVersions();
    const mid = await getScreenVersion(screen.id, { at: at(30) });
    expect('version' in mid && mid.version.number).toBe(2);
    const before = await getScreenVersion(screen.id, { at: at(-5) });
    expect(before).toEqual({ error: 'before_history', earliest: at(10).toISOString() });
  });
});
