// The rename action is a thin wrapper, but the thin part is exactly where a silent failure
// lives: the form speaks the user's language, and the core answers in fixed English strings.
// If that mapping drifts by one character the form falls back to showing the raw core string,
// which reads to a Vietnamese or Japanese user like a crash rather than "that code is taken".
// So these tests assert the CODE, not the sentence.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
const redirectCalls: { href: string; locale: string }[] = [];

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/i18n/navigation', () => ({
  // The real one throws NEXT_REDIRECT, which would be indistinguishable here from the action
  // failing. Recording the target instead is what lets a test say where the user lands.
  redirect: (args: { href: string; locale: string }) => {
    redirectCalls.push(args);
  },
}));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireRole: async () => {
    if (!actorRef.current) throw new Error('test actor not set');
    return actorRef.current;
  },
  requireSession: async () => {
    if (!actorRef.current) throw new Error('test actor not set');
    return actorRef.current;
  },
}));

const { prisma } = await import('@/lib/prisma');
const { updateScreen } = await import('@/lib/actions/screens');
const { actorFor, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

function form(screenCode: string, name: string): FormData {
  const data = new FormData();
  data.set('screenId', screenCode);
  data.set('name', name);
  return data;
}

describe('updateScreen', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    redirectCalls.length = 0;
    actorRef.current = actorFor(await createTestUser({ role: 'editor' }));
  });

  it('saves the rename and sends the editor back to the project screen list', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'SCR-1', name: 'Old' });

    const state = await updateScreen(screen.id, project.id, 'vi', { status: 'idle' }, form('SCR-2', 'New'));

    expect(state).toEqual({ status: 'idle' });
    expect(redirectCalls).toEqual([{ href: `/projects/${project.id}`, locale: 'vi' }]);
    const after = await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } });
    expect(after.screenId).toBe('SCR-2');
    expect(after.name).toBe('New');
  });

  it('reports a blank field as `required` and stays on the form', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'SCR-1', name: 'Old' });

    const state = await updateScreen(screen.id, project.id, 'vi', { status: 'idle' }, form('  ', 'New'));

    expect(state).toEqual({ status: 'error', code: 'required' });
    expect(redirectCalls).toEqual([]);
  });

  it('reports a code another screen already holds as `duplicate`', async () => {
    const project = await createTestProject();
    await createTestScreen(project.id, { screenId: 'SCR-1', name: 'First' });
    const second = await createTestScreen(project.id, { screenId: 'SCR-2', name: 'Second' });

    const state = await updateScreen(second.id, project.id, 'vi', { status: 'idle' }, form('SCR-1', 'Second'));

    expect(state).toEqual({ status: 'error', code: 'duplicate' });
  });

  it('reports an approved screen as `locked`, not as a generic failure', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'SCR-1', name: 'Approved', status: 'approved' });

    const state = await updateScreen(screen.id, project.id, 'vi', { status: 'idle' }, form('SCR-2', 'Renamed'));

    expect(state).toEqual({ status: 'error', code: 'locked' });
  });

  it('refuses a screen that belongs to a different project', async () => {
    // The page already checks this when it loads the screen, but a Server Action is a plain
    // HTTP endpoint -- the bound projectId is caller-supplied, so it is re-checked here.
    const projectA = await createTestProject();
    const projectB = await createTestProject();
    const screen = await createTestScreen(projectA.id, { screenId: 'SCR-1', name: 'A' });

    const state = await updateScreen(screen.id, projectB.id, 'vi', { status: 'idle' }, form('SCR-9', 'Hijacked'));

    expect(state).toEqual({ status: 'error', code: 'not-found' });
    const after = await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } });
    expect(after.screenId).toBe('SCR-1');
  });
});
