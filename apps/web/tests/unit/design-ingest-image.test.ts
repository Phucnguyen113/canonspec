// Plain PNG/JPEG upload as a design: validated and re-encoded to PNG, no Figma snapshot.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { createDesignFromImage } = await import('@/lib/design-ingest');
const { ScreenLockedError } = await import('@/lib/screen-editable');
const { createTestProject, createTestScreen } = await import('./support/fixtures');
const { resetUnitTestDb } = await import('./support/reset-db');

const actor = { userId: 'image-test-user', via: 'ui' as const };
let uploads: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-ingest-img-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetUnitTestDb();
});

/** Design images of the screen; revision images (rev/) are covered by tests/unit/design-revisions. */
const filesIn = async (screenId: string) => (await readdir(path.join(uploads, screenId)).catch(() => [] as string[])).filter((f) => f !== 'rev');
const blank = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#fff' } });

describe('createDesignFromImage', () => {
  it('stores a PNG as an image design without a snapshot', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const image = await blank(800, 600).png().toBuffer();

    const result = await createDesignFromImage({ actor, target: { kind: 'existing', screenId: screen.id }, image, label: ' Home ' });

    expect(result).toMatchObject({ screenId: screen.id, width: 800, height: 600 });
    const design = await prisma.design.findUniqueOrThrow({ where: { id: result.designId }, include: { figmaSnapshot: true } });
    expect(design).toMatchObject({ source: 'image', label: 'Home', width: 800, height: 600, figmaFileKey: null, figmaNodeId: null });
    expect(design.sourceHash).toBeNull();
    expect(design.figmaSnapshot).toBeNull();
    expect(await filesIn(screen.id)).toEqual([`${result.designId}.png`]);
  });

  it('caps the label at 200 characters', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const image = await blank(10, 10).png().toBuffer();
    const result = await createDesignFromImage({ actor, target: { kind: 'existing', screenId: screen.id }, image, label: 'x'.repeat(300) });
    expect((await prisma.design.findUniqueOrThrow({ where: { id: result.designId } })).label).toBe('x'.repeat(200));
  });

  it('re-encodes a JPEG as PNG', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const image = await blank(300, 200).jpeg().toBuffer();

    const result = await createDesignFromImage({ actor, target: { kind: 'existing', screenId: screen.id }, image, label: '' });

    const stored = await readFile(path.join(uploads, screen.id, `${result.designId}.png`));
    expect((await sharp(stored).metadata()).format).toBe('png');
    expect((await prisma.design.findUniqueOrThrow({ where: { id: result.designId } })).label).toBe('Image');
  });

  it('rejects garbage bytes without writing a file', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    await expect(createDesignFromImage({ actor, target: { kind: 'existing', screenId: screen.id }, image: Buffer.from('nope'), label: 'x' }))
      .rejects.toMatchObject({ code: 'image_invalid' });
    expect(await filesIn(screen.id)).toEqual([]);
  });

  it('rejects an 11MB upload and an over-long edge', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const target = { kind: 'existing' as const, screenId: screen.id };
    await expect(createDesignFromImage({ actor, target, image: Buffer.alloc(11 * 1024 * 1024), label: 'x' }))
      .rejects.toMatchObject({ code: 'image_too_large' });
    const wide = await blank(20000, 10).png().toBuffer();
    await expect(createDesignFromImage({ actor, target, image: wide, label: 'x' })).rejects.toMatchObject({ code: 'image_too_large' });
    expect(await filesIn(screen.id)).toEqual([]);
  });

  it('refuses an approved screen without writing a file', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });
    const image = await blank(10, 10).png().toBuffer();
    await expect(createDesignFromImage({ actor, target: { kind: 'existing', screenId: screen.id }, image, label: 'x' }))
      .rejects.toBeInstanceOf(ScreenLockedError);
    expect(await filesIn(screen.id)).toEqual([]);
  });
});
