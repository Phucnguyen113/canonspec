// Every reader of a design PNG must find it where the writers put it: under UPLOADS_DIR when that
// is set. The CLI (apps/cli) runs the app with UPLOADS_DIR pointing at ~/.screen-spec/uploads or
// the team data home, never at <cwd>/uploads -- a reader that builds `<cwd>/uploads` itself makes
// get_design_image answer "image unavailable" and the HTML export fail with ENOENT there.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';

const { lookupDesignImage } = await import('@/lib/mcp/tools');
const { buildExportHtml } = await import('@/lib/export/build-html');
const { createTestDesign, createTestProject, createTestScreen } = await import('./support/fixtures');
const { resetUnitTestDb } = await import('./support/reset-db');

let uploads: string;
let png: Buffer;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-design-image-'));
  process.env.UPLOADS_DIR = uploads;
  png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#c0ffee' } }).png().toBuffer();
});

afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

beforeEach(resetUnitTestDb);

async function seedDesignWithImage() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const design = await createTestDesign(screen.id);
  const file = path.join(uploads, screen.id, `${design.id}.png`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, png);
  return { screenId: screen.id, designId: design.id };
}

describe('design image under UPLOADS_DIR', () => {
  it('is what the MCP image lookup reads', async () => {
    const { designId } = await seedDesignWithImage();

    const lookup = await lookupDesignImage(designId);

    expect('error' in lookup ? lookup.error : null).toBeNull();
    expect('raw' in lookup && lookup.raw.equals(png)).toBe(true);
  });

  it('is what the HTML export inlines', async () => {
    const { screenId } = await seedDesignWithImage();

    const result = await buildExportHtml(screenId, 'en');

    expect(result.html).toContain(`data:image/png;base64,${png.toString('base64')}`);
  });
});
