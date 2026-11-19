// create_design_from_html's body end to end: the real renderer, the Design in the database.
// (Registration, role gate and the pre-render refusals are in tests/mcp/create-design-from-html.test.ts.)
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { createDesignFromHtmlTool, replaceDesignHtmlTool, previewDesignHtmlTool } = await import('@/lib/mcp/design-tools');
const { checkLimits, resetRateLimits } = await import('@/lib/rate-limit');
const { createTestProject, createTestScreen, createTestUser, actorFor } = await import('../unit/support/fixtures');
const { resetUnitTestDb } = await import('../unit/support/reset-db');

let uploads: string;

const APP = 'http://app.test';
const savedNextAuthUrl = process.env.NEXTAUTH_URL;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-render-mcp-'));
  process.env.UPLOADS_DIR = uploads;
  process.env.NEXTAUTH_URL = APP;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  if (savedNextAuthUrl === undefined) delete process.env.NEXTAUTH_URL;
  else process.env.NEXTAUTH_URL = savedNextAuthUrl;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  resetRateLimits();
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
    // Where a person reviews it: the screen's board on this design (2026-11-18-open-review-page).
    const url = (out.designs[0] as { url?: string }).url;
    expect(url).toBe(`${APP}/vi/projects/${project.id}/screens/${screen.id}/curate?design=${out.designs[0].id}`);
    expect((out as { screenUrl?: string }).screenUrl).toBe(`${APP}/vi/projects/${project.id}/screens/${screen.id}/curate`);
  });

  it('a push without NEXTAUTH_URL still succeeds, only without a link', async () => {
    const project = await createTestProject();
    const user = await createTestUser();
    const screen = await createTestScreen(project.id);
    delete process.env.NEXTAUTH_URL;
    try {
      const res = await createDesignFromHtmlTool(actorFor(user), { screenId: screen.id, html: page('none', 20) });
      expect(res.isError).toBeFalsy();
      const out = res.structuredContent as { designs: { id: string; url?: string }[] };
      expect(out.designs).toHaveLength(1);
      expect(out.designs[0].url).toBeUndefined();
      expect((out as { screenUrl?: string }).screenUrl).toBeUndefined();
    } finally {
      process.env.NEXTAUTH_URL = APP;
    }
  });
});

const page = (nodeId: string, left: number, extra = '') =>
  `<!doctype html><html><head><style>body{margin:0}.s{position:relative;width:400px;height:300px}.s *{position:absolute;margin:0}</style></head><body>` +
  `<section data-design="Home" class="s"><button data-spec-id="${nodeId}" style="left:${left}px;top:20px;width:120px;height:40px">Go</button>${extra}</section></body></html>`;

type Json = Record<string, unknown>;

describe('replace_design_html and preview_design_html (real renderer)', () => {
  async function setup() {
    const project = await createTestProject();
    const user = await createTestUser();
    const screen = await createTestScreen(project.id);
    const node = await prisma.node.create({
      data: { screenId: screen.id, itemName: { en: 'Go' }, itemType: 'Button', status: 'draft', badgeNumber: 1, zOrder: 1, specScope: 'node', anchorStatus: 'none' },
    });
    return { actor: actorFor(user), screen, node };
  }

  it('replace keeps a confirmed anchor', async () => {
    const { actor, screen, node } = await setup();
    const created = await createDesignFromHtmlTool(actor, { screenId: screen.id, html: page(node.id, 20) });
    expect(created.isError).toBeFalsy();
    const anchored = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(anchored.designId).not.toBeNull();
    await prisma.node.update({ where: { id: node.id }, data: { anchorStatus: 'confirmed' } });
    const before = anchored.bbox as { x: number };

    const res = await replaceDesignHtmlTool(actor, { screenId: screen.id, html: page(node.id, 200) });

    expect(res.isError).toBeFalsy();
    const out = res.structuredContent as { designs: { id: string; action: string }[]; reconcile: { kept: string[] }[]; newFingerprint: string | null };
    expect(out.designs.map((d) => d.action)).toEqual(['replaced']);
    expect(out.reconcile[0].kept).toEqual([node.id]);
    expect(out.newFingerprint).toEqual(expect.any(String));
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.anchorStatus).toBe('confirmed');
    expect(after.designId).toBe(anchored.designId);
    expect((after.bbox as { x: number }).x).toBeGreaterThan(before.x);
    const replacedId = out.designs[0].id;
    expect((out.designs[0] as { url?: string }).url).toBe(`${APP}/vi/projects/${screen.projectId}/screens/${screen.id}/designs/${replacedId}/compare`);
  });

  it('a replace that adds a section links the replaced design to compare and the new one to the board', async () => {
    const { actor, screen, node } = await setup();
    await createDesignFromHtmlTool(actor, { screenId: screen.id, html: page(node.id, 20) });
    const html = page(node.id, 200).replace('</body>', '<section data-design="Second" class="s"><p style="left:5px;top:5px">hi</p></section></body>');

    const res = await replaceDesignHtmlTool(actor, { screenId: screen.id, html });

    expect(res.isError).toBeFalsy();
    const out = res.structuredContent as { designs: { id: string; label: string; action: string; url?: string }[] };
    const home = out.designs.find((d) => d.label === 'Home')!;
    const second = out.designs.find((d) => d.label === 'Second')!;
    expect(home.action).toBe('replaced');
    expect(second.action).toBe('created');
    const prefix = `${APP}/vi/projects/${screen.projectId}/screens/${screen.id}`;
    expect(home.url).toBe(`${prefix}/designs/${home.id}/compare`);
    expect(second.url).toBe(`${prefix}/curate?design=${second.id}`);
    // The board too: anchors left for a person are confirmed there, not on the compare page.
    expect((res.structuredContent as { screenUrl?: string }).screenUrl).toBe(`${prefix}/curate`);
  });

  it('replace with nothing matching lists the screen html designs', async () => {
    const { actor, screen, node } = await setup();
    await createDesignFromHtmlTool(actor, { screenId: screen.id, html: page(node.id, 20) });
    // One section against one design would match by position; two unknown labels match nothing.
    const other = page(node.id, 20).replace('data-design="Home"', 'data-design="Other"').replace('</body>', '<section data-design="Third" class="s"><p>x</p></section></body>');

    const res = await replaceDesignHtmlTool(actor, { screenId: screen.id, html: other });

    expect(res.isError).toBe(true);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('"Home"');
    expect(text).toContain('map');
    expect(text).toContain('create_design_from_html');
  });

  async function state(screenId: string) {
    const designs = await prisma.design.count();
    const candidates = await prisma.figmaCandidate.count();
    const anchored = await prisma.node.count({ where: { designId: { not: null } } });
    const files = await readdir(path.join(uploads, screenId)).catch(() => [] as string[]);
    const html = await readdir(path.join(uploads, screenId, 'html')).catch(() => [] as string[]);
    return { designs, candidates, anchored, files: files.sort(), html: html.sort() };
  }

  it('preview writes nothing, in create and in replace mode', async () => {
    const { actor, screen, node } = await setup();
    const empty = await state(screen.id);
    const res = await previewDesignHtmlTool(actor, { screenId: screen.id, html: page(node.id, 20) });
    expect(res.isError).toBeFalsy();
    expect(await state(screen.id)).toEqual(empty);

    await createDesignFromHtmlTool(actor, { screenId: screen.id, html: page(node.id, 20) });
    const withDesign = await state(screen.id);
    const rep = await previewDesignHtmlTool(actor, { screenId: screen.id, html: page(node.id, 200), mode: 'replace' });
    expect(rep.isError).toBeFalsy();
    expect(await state(screen.id)).toEqual(withDesign);
    const out = rep.structuredContent as { designs: { id?: string; action: string }[]; reconcile: unknown[] };
    expect(out.designs[0].action).toBe('replaced');
    expect(out.reconcile).toHaveLength(1);
  });

  it('preview returns one image per section and names a new design by label', async () => {
    const { actor, screen, node } = await setup();
    const html = page(node.id, 20).replace('</body>', '<section data-design="Second" class="s"><p style="left:5px;top:5px">hi</p></section></body>');

    const res = await previewDesignHtmlTool(actor, { screenId: screen.id, html });

    expect(res.isError).toBeFalsy();
    const kinds = res.content.map((c) => c.type);
    expect(kinds).toEqual(['text', 'image', 'text', 'image', 'text']);
    const out = res.structuredContent as { designs: Json[]; anchoring: { anchored: Json[] }; imagesOmitted: string[] };
    expect(out.designs.map((d) => d.label)).toEqual(['Home', 'Second']);
    expect(out.designs.every((d) => !('id' in d))).toBe(true);
    expect(out.anchoring.anchored).toEqual([{ nodeId: node.id, designLabel: 'Home' }]);
    expect(out.imagesOmitted).toEqual([]);
  });

  it('preview maxImages 0 returns only the JSON part, 1 returns one image, omitted returns all', async () => {
    const { actor, screen, node } = await setup();
    const html = page(node.id, 20).replace('</body>', '<section data-design="Second" class="s"><p style="left:5px;top:5px">hi</p></section></body>');

    const none = await previewDesignHtmlTool(actor, { screenId: screen.id, html, maxImages: 0 });
    expect(none.isError).toBeFalsy();
    expect(none.content.length).toBe(1);
    const noneOut = none.structuredContent as { anchoring: { anchored: Json[] }; imagesOmitted: string[] };
    expect(noneOut.imagesOmitted).toEqual(['Home', 'Second']);
    expect(noneOut.anchoring.anchored).toEqual([{ nodeId: node.id, designLabel: 'Home' }]);

    const one = await previewDesignHtmlTool(actor, { screenId: screen.id, html, maxImages: 1 });
    expect(one.content.map((c) => c.type)).toEqual(['text', 'image', 'text']);
    expect((one.structuredContent as { imagesOmitted: string[] }).imagesOmitted).toEqual(['Second']);

    const all = await previewDesignHtmlTool(actor, { screenId: screen.id, html });
    expect(all.content.map((c) => c.type)).toEqual(['text', 'image', 'text', 'image', 'text']);
    expect((all.structuredContent as { imagesOmitted: string[] }).imagesOmitted).toEqual([]);
  });

  it('preview lists sections past the image budget in imagesOmitted', async () => {
    const { actor, screen, node } = await setup();
    const html = page(node.id, 20).replace('</body>', '<section data-design="Second" class="s"><p style="left:5px;top:5px">hi</p></section></body>');

    const res = await previewDesignHtmlTool(actor, { screenId: screen.id, html }, { imageBudget: 1 });

    expect(res.isError).toBeFalsy();
    expect(res.content.map((c) => c.type)).toEqual(['text']);
    expect((res.structuredContent as { imagesOmitted: string[] }).imagesOmitted).toEqual(['Home', 'Second']);
  });

  it('preview (create mode) and replace are charged to html_render', async () => {
    const { actor, screen, node } = await setup();
    const created = await createDesignFromHtmlTool(actor, { screenId: screen.id, html: page(node.id, 20) });
    expect(created.isError).toBeFalsy();
    while (checkLimits(actor.id, ['html_render'], { alwaysEnforce: true }).allowed);

    const preview = await previewDesignHtmlTool(actor, { screenId: screen.id, html: page(node.id, 20) });
    expect(preview.isError).toBe(true);
    expect((preview.content[0] as { text: string }).text).toContain('rate limited');

    const replace = await replaceDesignHtmlTool(actor, { screenId: screen.id, html: page(node.id, 200) });
    expect(replace.isError).toBe(true);
    expect((replace.content[0] as { text: string }).text).toContain('rate limited');
  });
});
