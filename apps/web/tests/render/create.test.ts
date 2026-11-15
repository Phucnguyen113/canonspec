// createDesignsFromHtml end to end: the real renderer container (Tailwind from its CDN, so this
// needs the Internet), then the Design, its snapshot and candidates in the database and its files
// on disk.
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { createDesignsFromHtml } = await import('@/lib/design-ingest');
const { createTestProject, createTestScreen } = await import('../unit/support/fixtures');
const { resetUnitTestDb } = await import('../unit/support/reset-db');

let uploads: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-render-create-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetUnitTestDb();
});

describe('createDesignsFromHtml (real renderer)', () => {
  it('turns render-tailwind.html into an html design with its candidates', async () => {
    const html = await readFile(path.join(__dirname, '..', 'fixtures', 'html', 'render-tailwind.html'));
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);

    const result = await createDesignsFromHtml({
      actor: { userId: 'render-test-user', via: 'ui' },
      target: { kind: 'existing', screenId: screen.id },
      html,
      fileName: 'render-tailwind.html',
      width: 1440,
      sectionIndexes: null,
    });

    expect(result.designs).toHaveLength(1);
    const [created] = result.designs;
    expect(created).toMatchObject({ label: 'Order', width: 2880 });
    const design = await prisma.design.findUniqueOrThrow({
      where: { id: created.id },
      include: { figmaSnapshot: { include: { candidates: true } } },
    });
    const sha = createHash('sha256').update(html).digest('hex');
    expect(design).toMatchObject({ source: 'html', sourceHash: sha, label: 'Order', width: created.width, height: created.height });

    const candidates = design.figmaSnapshot!.candidates;
    expect(candidates).toHaveLength(created.candidateCount);
    const button = candidates.find((c) => c.figmaName === 'Cancel order');
    expect(button).toMatchObject({ itemType: 'Button' });
    expect(button!.figmaNodeId).toMatch(/^html:\d+(\.\d+)*$/);
    expect(candidates.some((c) => c.itemType === 'Text' && c.textContent === 'Your order')).toBe(true);

    expect((await readdir(path.join(uploads, screen.id))).sort()).toEqual([`${created.id}.png`, 'html', 'rev']);
    const revision = await prisma.designRevision.findFirstOrThrow({ where: { designId: created.id } });
    expect(await readdir(path.join(uploads, screen.id, 'rev'))).toEqual([`${revision.id}.png`]);
    expect(await readFile(path.join(uploads, screen.id, 'html', `${sha}.html`))).toEqual(html);
    const png = await sharp(path.join(uploads, screen.id, `${created.id}.png`)).metadata();
    expect([png.format, png.width, png.height]).toEqual(['png', created.width, created.height]);
  });
});
