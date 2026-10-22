// The design and screen-create server actions write inline (no core), so their realtime events
// are pinned through the action itself. Auth is stubbed the way tests/unit/actions/screens.test.ts does.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/i18n/navigation', () => ({ redirect: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireRole: async () => actorRef.current,
  requireSession: async () => actorRef.current,
}));

const { prisma } = await import('@/lib/prisma');
const { deleteDesign, moveDesign, updateDesignLabel } = await import('@/lib/actions/designs');
const { createScreen } = await import('@/lib/actions/screens');
const { parseStoredEvent } = await import('@/lib/realtime/protocol');
const { UNIT_TEST_DATABASE_URL } = await import('../support/db');
const { resetUnitTestDb } = await import('../support/reset-db');
const { actorFor, createTestDesign, createTestNode, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');

let listener: pg.Client;
const received: string[] = [];

beforeAll(async () => {
  listener = new pg.Client({ connectionString: UNIT_TEST_DATABASE_URL });
  await listener.connect();
  listener.on('notification', (msg) => {
    if (msg.channel === 'screen_events' && msg.payload) received.push(msg.payload);
  });
  await listener.query('LISTEN screen_events');
});
afterAll(async () => {
  await listener.end();
});
beforeEach(async () => {
  await resetUnitTestDb();
});

async function events(fn: () => Promise<unknown>) {
  await new Promise((r) => setTimeout(r, 150));
  received.length = 0;
  await fn();
  await new Promise((r) => setTimeout(r, 250));
  return received.map((raw) => parseStoredEvent(raw)!);
}

async function setup() {
  const user = await createTestUser({ role: 'editor' });
  actorRef.current = actorFor(user);
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  return { user, project, screen };
}

describe('design actions', () => {
  it('updateDesignLabel and moveDesign -> design.changed via ui; a no-op move emits nothing', async () => {
    const { user, project, screen } = await setup();
    const first = await createTestDesign(screen.id);
    const second = await createTestDesign(screen.id);
    await prisma.design.update({ where: { id: second.id }, data: { order: 1 } });
    const expected = { projectId: project.id, screenId: screen.id, kind: 'design.changed', actor: { userId: user.id, via: 'ui' } };

    expect(await events(() => updateDesignLabel(first.id, 'Renamed'))).toEqual([expected]);
    expect(await events(() => moveDesign(second.id, 'up'))).toEqual([expected]);
    expect(await events(() => moveDesign(second.id, 'up'))).toHaveLength(0); // already first
    expect(await events(() => updateDesignLabel(first.id, '  '))).toHaveLength(0); // refused
  });

  it('deleteDesign -> design.changed, plus nodes.bulk when it unanchored nodes', async () => {
    const { project, screen } = await setup();
    const empty = await createTestDesign(screen.id);
    const got = await events(() => deleteDesign(empty.id));
    expect(got.map((e) => e.kind)).toEqual(['design.changed']);

    const anchored = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id);
    await prisma.node.update({ where: { id: node.id }, data: { designId: anchored.id, anchorStatus: 'confirmed' } });
    const bulk = await events(() => deleteDesign(anchored.id));
    expect(bulk.map((e) => e.kind)).toEqual(['design.changed', 'nodes.bulk']);
    expect(bulk.every((e) => e.projectId === project.id && e.screenId === screen.id)).toBe(true);
  });
});

describe('createScreen action', () => {
  it('publishes screen.changed for the new screen', async () => {
    const { user, project } = await setup();
    const form = new FormData();
    form.set('screenId', 'SCR-X');
    form.set('name', 'X');
    const got = await events(() => createScreen(project.id, 'en', form));
    const created = await prisma.screen.findFirstOrThrow({ where: { projectId: project.id, screenId: 'SCR-X' } });
    expect(got).toEqual([{ projectId: project.id, screenId: created.id, kind: 'screen.changed', actor: { userId: user.id, via: 'ui' } }]);
  });
});
