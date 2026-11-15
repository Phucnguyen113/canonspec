// The compare page's pair (spec §4): approved ↔ newest by default, previous ↔ newest when nothing
// is pinned; a pair given newest-first is put in order (so added / removed are not reversed) and
// says it was swapped; the same version twice is not a comparison.
import { beforeEach, describe, expect, it } from 'vitest';
import type { RevisionPoolElement } from '@screen-spec/shared';

const { prisma } = await import('@/lib/prisma');
const { compareDesignRevisions, revisionParam } = await import('@/lib/design-history/compare');
const { createTestDesign, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

beforeEach(async () => {
  await resetUnitTestDb();
});

const el = (figmaNodeId: string): RevisionPoolElement => ({
  figmaNodeId,
  figmaName: figmaNodeId,
  itemType: 'Button',
  textContent: 'Save',
  contentSig: null,
  bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.05 },
});

async function seed() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const design = await createTestDesign(screen.id);
  const add = (number: number, pool: RevisionPoolElement[], pinnedEventId: string | null = null) =>
    prisma.designRevision.create({
      data: {
        designId: design.id,
        screenId: screen.id,
        label: design.label,
        number,
        kind: number === 1 ? 'created' : 'replaced',
        via: 'ui',
        width: 400,
        height: 800,
        imageHash: String(number).repeat(64).slice(0, 64),
        pool: pool as unknown as object,
        pinned: pinnedEventId !== null,
        pinnedEventId,
      },
    });
  return { screen, design, add };
}

describe('compareDesignRevisions', () => {
  it('defaults to the approved version against the newest', async () => {
    const { screen, design, add } = await seed();
    const user = await createTestUser();
    const approve = await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: user.id, action: 'approve' } });
    await add(1, [el('html:node:a')]);
    await add(2, [el('html:node:a')], approve.id);
    await add(3, [el('html:node:a'), el('html:node:b')]);
    await add(4, [el('html:node:b')]);

    const result = await compareDesignRevisions(screen.id, design.id, 'en', {});

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect([result.from.number, result.to.number, result.swapped]).toEqual([2, 4, false]);
    expect(result.counts).toMatchObject({ added: 1, removed: 1 });
  });

  it('defaults to the previous version when nothing is pinned', async () => {
    const { screen, design, add } = await seed();
    await add(1, []);
    await add(2, []);
    await add(3, []);

    const result = await compareDesignRevisions(screen.id, design.id, 'en', {});

    expect(result.status === 'ok' && [result.from.number, result.to.number]).toEqual([2, 3]);
  });

  it('puts a newest-first pair in order and says it swapped them', async () => {
    const { screen, design, add } = await seed();
    await add(1, [el('html:node:old')]);
    await add(2, [el('html:node:new')]);

    const result = await compareDesignRevisions(screen.id, design.id, 'en', { from: 2, to: 1 });

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect([result.from.number, result.to.number, result.swapped]).toEqual([1, 2, true]);
    expect(result.changes.map((c) => [c.figmaNodeId, c.kinds])).toEqual([
      ['html:node:new', ['added']],
      ['html:node:old', ['removed']],
    ]);
  });

  it('reports the same version, a single version and an unknown number instead of a diff', async () => {
    const { screen, design, add } = await seed();
    await add(1, []);

    expect(await compareDesignRevisions(screen.id, design.id, 'en', {})).toEqual({ status: 'only-one-version' });
    await add(2, []);
    expect(await compareDesignRevisions(screen.id, design.id, 'en', { from: 2, to: 2 })).toEqual({ status: 'same-version', number: 2 });
    expect(await compareDesignRevisions(screen.id, design.id, 'en', { from: 9 })).toEqual({ status: 'unknown-revision', unknown: 9, available: [1, 2] });
  });
});

describe('revisionParam', () => {
  it('reads a positive revision number and ignores anything else', () => {
    expect(revisionParam('3')).toBe(3);
    expect(revisionParam(['4', '5'])).toBe(4);
    for (const bad of [undefined, '', '0', '-1', '1.5', 'abc', '01']) expect(revisionParam(bad)).toBeUndefined();
  });
});
