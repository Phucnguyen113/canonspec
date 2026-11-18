// The language configuration is the one piece of project state that other people's work hangs
// off: content already written in a language stays on disk when the language leaves the list,
// and two admins editing the list at once must not silently drop one another's change. Both
// are invisible failures -- content loss looks like it was never typed, and a lost toggle looks
// like the click missed -- so they are asserted here rather than left to the form.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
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
const { previewPrimaryLanguageChange, updateAgentAnchorConfirm, updateAgentReopen, updateProjectLanguages } = await import('@/lib/actions/project-settings');
const { actorFor, createTestNode, grantProject, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

const DEFAULTS = { languages: ['vi', 'en', 'ja'], primaryLanguage: 'vi' };

describe('project language configuration', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    actorRef.current = actorFor(await createTestUser({ role: 'admin' }));
  });

  it('gives a brand-new project the three languages that used to be hardcoded', async () => {
    const project = await createTestProject();
    expect(project.languages).toEqual(['vi', 'en', 'ja']);
    expect(project.primaryLanguage).toBe('vi');
  });

  it('carries the defaults as column defaults, which is what backfills projects that already existed', async () => {
    // The assertion above would pass even if the migration only defaulted NEW rows. Postgres
    // materialises a column default across existing rows on ADD COLUMN, so what actually
    // backfills a project created before this feature is the DEFAULT clause being on the
    // column at all -- that is what this reads back from the catalog.
    const [languages] = await prisma.$queryRaw<{ column_default: string | null }[]>`
      SELECT column_default FROM information_schema.columns
      WHERE table_name = 'Project' AND column_name = 'languages'`;
    const [primary] = await prisma.$queryRaw<{ column_default: string | null }[]>`
      SELECT column_default FROM information_schema.columns
      WHERE table_name = 'Project' AND column_name = 'primaryLanguage'`;

    expect(languages.column_default).toContain("'vi'");
    expect(languages.column_default).toContain("'en'");
    expect(languages.column_default).toContain("'ja'");
    expect(primary.column_default).toContain("'vi'");
  });

  it('replaces the whole configuration, keeping the given order', async () => {
    const project = await createTestProject();

    const result = await updateProjectLanguages(project.id, { languages: ['vi', 'ja', 'ko'], primaryLanguage: 'ja' }, DEFAULTS);

    expect(result.success).toBe(true);
    const after = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(after.languages).toEqual(['vi', 'ja', 'ko']);
    expect(after.primaryLanguage).toBe('ja');
  });

  it('refuses to drop the primary language out of the list', async () => {
    const project = await createTestProject();

    const result = await updateProjectLanguages(project.id, { languages: ['en', 'ja'], primaryLanguage: 'vi' }, DEFAULTS);

    expect(result).toEqual({ success: false, error: expect.stringContaining('primary language') });
    const after = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(after.languages).toEqual(['vi', 'en', 'ja']);
  });

  it('refuses a language code that is not selectable', async () => {
    const project = await createTestProject();

    const result = await updateProjectLanguages(project.id, { languages: ['vi', 'jp'], primaryLanguage: 'vi' }, DEFAULTS);

    expect(result.success).toBe(false);
    const after = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(after.languages).toEqual(['vi', 'en', 'ja']);
  });

  it('refuses an empty list', async () => {
    const project = await createTestProject();

    const result = await updateProjectLanguages(project.id, { languages: [], primaryLanguage: 'vi' }, DEFAULTS);

    expect(result.success).toBe(false);
  });

  it('rejects a second admin whose change was based on a stale list, instead of dropping the first', async () => {
    const project = await createTestProject();

    const first = await updateProjectLanguages(project.id, { languages: ['vi', 'en', 'ja', 'ko'], primaryLanguage: 'vi' }, DEFAULTS);
    expect(first.success).toBe(true);

    // Second admin still holds the pre-Korean list they loaded, and drops Japanese.
    const second = await updateProjectLanguages(project.id, { languages: ['vi', 'en'], primaryLanguage: 'vi' }, DEFAULTS);

    // `code` is what the form reads to render this in the admin's own language; `error` stays
    // the readable fallback. Both are pinned because dropping either breaks a different caller.
    expect(second).toEqual({ success: false, code: 'conflict', error: expect.stringContaining('Reload') });
    const after = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(after.languages).toEqual(['vi', 'en', 'ja', 'ko']);
  });

  // Not a claim about Postgres -- it is a guard on this action's blast radius. A future
  // "tidy up the removed language" pass that rewrote every `Loc` blob would be a one-line
  // change here and would silently destroy a project's translations; this test is what fails
  // when someone writes it.
  it('touches only the project row -- removing a language rewrites no spec content', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id, { itemName: { vi: 'Nút gửi', en: 'Submit', ja: '送信' } });
    await prisma.spec.create({ data: { nodeId: node.id, logic: { vi: 'Bấm để gửi', en: 'Click to submit', ja: '押して送信' } } });

    const result = await updateProjectLanguages(project.id, { languages: ['vi', 'en'], primaryLanguage: 'vi' }, DEFAULTS);
    expect(result.success).toBe(true);

    // The Japanese text is still on disk, unread -- which is what makes re-adding `ja` restore
    // the translation rather than losing a project's worth of work to one click.
    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect(spec.logic).toMatchObject({ ja: '押して送信' });
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.itemName).toMatchObject({ ja: '送信' });
  });
});

describe('previewPrimaryLanguageChange', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    actorRef.current = actorFor(await createTestUser({ role: 'admin' }));
  });

  it('prices the change before anything is written, and names the approved screens in it', async () => {
    // The figures are the point. "Are you sure?" asks an admin to guess at the consequence of
    // the only action here that can reverse work someone else finished.
    const project = await createTestProject();
    const approved = await createTestScreen(project.id, { status: 'approved' });
    const node = await createTestNode(approved.id, { itemName: { vi: 'Nút gửi' }, anchorStatus: 'confirmed' });
    await prisma.spec.create({ data: { nodeId: node.id, logic: { vi: 'Bấm để gửi' } } });
    await prisma.node.update({ where: { id: node.id }, data: { sectionId: null, specScope: 'screen' } });

    const result = await previewPrimaryLanguageChange(project.id, 'ja');

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toMatchObject({
      currentPrimary: 'vi',
      proposedPrimary: 'ja',
      screensAffected: 1,
      approvedScreensAffected: 1,
      currentPercent: 100,
      proposedPercent: 0,
    });

    // Nothing written -- this is a preview.
    const after = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(after.primaryLanguage).toBe('vi');
  });

  it('refuses a language the project does not configure', async () => {
    const project = await createTestProject();
    const result = await previewPrimaryLanguageChange(project.id, 'ko');
    expect(result.success).toBe(false);
  });
});

describe('agent anchor confirmation switch', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('maintainer can turn agent confirmation off and on', async () => {
    actorRef.current = actorFor(await createTestUser({ role: 'admin' }));
    const project = await createTestProject();
    expect(project.allowAgentAnchorConfirm).toBe(true);

    const off = await updateAgentAnchorConfirm(project.id, false);
    expect(off).toEqual({ success: true, data: { allowAgentAnchorConfirm: false } });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).allowAgentAnchorConfirm).toBe(false);

    const on = await updateAgentAnchorConfirm(project.id, true);
    expect(on).toEqual({ success: true, data: { allowAgentAnchorConfirm: true } });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).allowAgentAnchorConfirm).toBe(true);
  });

  it('editor cannot change it', async () => {
    const editor = await createTestUser({ role: 'editor' });
    actorRef.current = actorFor(editor);
    const project = await createTestProject();
    await grantProject(editor.id, project.id, ['editor']);

    const result = await updateAgentAnchorConfirm(project.id, false);

    expect(result.success).toBe(false);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).allowAgentAnchorConfirm).toBe(true);
  });
});

describe('agent reopen switch', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  const reopenOf = async (id: string) => (await prisma.project.findUniqueOrThrow({ where: { id } })).allowAgentReopen;

  it('is off by default and a maintainer can turn it on and off', async () => {
    actorRef.current = actorFor(await createTestUser({ role: 'admin' }));
    const project = await createTestProject();
    expect(project.allowAgentReopen).toBe(false);

    expect(await updateAgentReopen(project.id, true)).toEqual({ success: true, data: { allowAgentReopen: true } });
    expect(await reopenOf(project.id)).toBe(true);
    expect(await updateAgentReopen(project.id, false)).toEqual({ success: true, data: { allowAgentReopen: false } });
    expect(await reopenOf(project.id)).toBe(false);
  });

  it('editor cannot change it', async () => {
    const editor = await createTestUser({ role: 'editor' });
    actorRef.current = actorFor(editor);
    const project = await createTestProject();
    await grantProject(editor.id, project.id, ['editor']);

    const result = await updateAgentReopen(project.id, true);

    expect(result.success).toBe(false);
    expect(await reopenOf(project.id)).toBe(false);
  });

  it('refuses in local mode', async () => {
    actorRef.current = actorFor(await createTestUser({ role: 'admin' }));
    const project = await createTestProject();
    vi.stubEnv('CANONSPEC_LOCAL', '1');
    vi.stubEnv('NEXTAUTH_URL', 'http://127.0.0.1:3000');
    try {
      const result = await updateAgentReopen(project.id, true);
      expect(result.success).toBe(false);
      expect(await reopenOf(project.id)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
