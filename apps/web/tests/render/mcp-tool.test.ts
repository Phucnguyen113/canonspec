// create_design_from_html's body end to end: the real renderer, the Design in the database.
// (Registration, role gate and the pre-render refusals are in tests/mcp/create-design-from-html.test.ts.)
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { createDesignFromHtmlTool } = await import('@/lib/mcp/design-tools');
const { createTestProject, createTestScreen, createTestUser, actorFor } = await import('../unit/support/fixtures');
const { resetUnitTestDb } = await import('../unit/support/reset-db');

let uploads: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-render-mcp-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetUnitTestDb();
});

describe('createDesignFromHtmlTool (real renderer)', () => {
  it('creates the chosen section as a design and returns it', async () => {
    const html = (await readFile(path.join(__dirname, '..', 'fixtures', 'html', 'render-login.html'))).toString('utf8');
    const project = await createTestProject();
    const user = await createTestUser();
    const screen = await createTestScreen(project.id);

    const res = await createDesignFromHtmlTool(actorFor(user), { screenId: screen.id, html, sections: [' Login '] });

    expect(res.isError).toBeFalsy();
    const out = res.structuredContent as { designs: { id: string; label: string; candidateCount: number }[]; warnings: string[] };
    expect(out.designs).toHaveLength(1);
    expect(out.designs[0]).toMatchObject({ label: 'Login' });
    expect(out.designs[0].candidateCount).toBeGreaterThan(0);
    const stored = await prisma.design.findMany({ where: { screenId: screen.id } });
    expect(stored.map((d) => d.id)).toEqual([out.designs[0].id]);
    expect(stored[0].source).toBe('html');
  });
});
