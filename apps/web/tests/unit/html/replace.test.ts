// replaceDesignsFromHtml / previewCreateFromHtml with a fake renderer: designs replaced in place,
// rule-B reconcile of their anchors, auto-anchor of the rest, refusals that write nothing, and
// the dry run.
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HtmlRawElement, HtmlRect } from '@screen-spec/shared';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => actorRef.current!,
  getOptionalSession: async () => actorRef.current,
}));

const { prisma } = await import('@/lib/prisma');
const { createDesignsFromHtml, replaceDesignsFromHtml, previewCreateFromHtml, IngestError } = await import('@/lib/design-ingest');
const { HTML_DEVICE_SCALE } = await import('@/lib/design-ingest/html/limits');
const { ScreenLockedError } = await import('@/lib/screen-editable');
const { deleteDesign } = await import('@/lib/actions/designs');
const { actorFor, createTestDesign, createTestNode, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

type RenderFn = NonNullable<NonNullable<Parameters<typeof createDesignsFromHtml>[1]>['render']>;
type Request = Parameters<RenderFn>[1][number];

let uploads: string;
let userId: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-replace-html-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetUnitTestDb();
  const user = await createTestUser({ role: 'admin' });
  userId = user.id;
  actorRef.current = actorFor(user);
});

const actor = () => ({ userId, via: 'ui' as const });
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const file = (sections: string[], salt = '') =>
  Buffer.from(`<!doctype html><body>${sections.map((s) => `<section data-design="${s}"><p>${s}</p></section>`).join('')}<!--${salt}--></body>`);

/** One element of a section: `id` sets data-spec-id. */
interface El {
  tag?: string;
  text: string;
  id?: string;
  y?: number;
  /** Text inside child elements only (the element's own direct text is then empty). */
  nested?: boolean;
}

function raw(at: number, el: El, rect: HtmlRect): HtmlRawElement {
  return {
    path: String(at),
    tag: el.tag ?? 'button',
    role: null,
    inputType: null,
    hasHref: false,
    directText: el.nested ? '' : el.text,
    fullText: el.text,
    placeholder: null,
    value: null,
    specId: el.id ?? null,
    ariaLabel: null,
    specName: null,
    specType: null,
    rect: { x: 10, y: rect.y + (el.y ?? 10 + at * 40), w: 120, h: 30 },
    visible: true,
    ignored: false,
    docOrder: at,
  };
}

/** A stand-in renderer: per label, the elements to return and the section height (CSS px). */
function fakeRender(bySection: Record<string, El[]>, opts: { height?: number; throws?: Error } = {}) {
  const calls: Request[][] = [];
  const render: RenderFn = async (_html, requests) => {
    calls.push([...requests]);
    if (opts.throws) throw opts.throws;
    const h = opts.height ?? 300;
    return Promise.all(
      requests.map(async (request, at) => {
        const rect: HtmlRect = { x: 0, y: at * h, w: request.width, h };
        const png = await sharp({ create: { width: rect.w * HTML_DEVICE_SCALE, height: h * HTML_DEVICE_SCALE, channels: 3, background: '#fff' } })
          .png()
          .toBuffer();
        const elements = (bySection[request.label] ?? []).map((el, i) => raw(i, el, rect));
        return { index: request.index, label: request.label, png, rect, elements };
      }),
    );
  };
  return { render, calls };
}

async function setup(status = 'draft') {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status });
  return { project, screen };
}

async function create(screenId: string, html: Buffer, bySection: Record<string, El[]>) {
  return createDesignsFromHtml(
    { actor: actor(), target: { kind: 'existing', screenId }, html, fileName: null, width: 390, sectionIndexes: null },
    fakeRender(bySection),
  );
}

function replace(screenId: string, html: Buffer, bySection: Record<string, El[]>, extra: { expectedSourceHash?: string; map?: Record<string, string>; dryRun?: boolean; height?: number; throws?: Error } = {}) {
  const fake = fakeRender(bySection, { height: extra.height, throws: extra.throws });
  const promise = replaceDesignsFromHtml(
    { actor: actor(), screenId, html, fileName: null, width: 390, sectionIndexes: null, expectedSourceHash: extra.expectedSourceHash, map: extra.map, dryRun: extra.dryRun },
    { render: fake.render },
  );
  return Object.assign(promise, { calls: fake.calls });
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a rejection');
}

const filesIn = async (dir: string): Promise<string[]> => {
  const entries = await readdir(path.join(uploads, dir), { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    if (e.isDirectory()) out.push(...(await filesIn(path.join(dir, e.name))).map((f) => `${e.name}/${f}`));
    else out.push(e.name);
  }
  return out.sort();
};

/** Everything a replace may change on a screen, for "nothing written" checks. */
async function snapshotOf(screenId: string) {
  const designs = await prisma.design.findMany({
    where: { screenId },
    orderBy: { id: 'asc' },
    include: { figmaSnapshot: { include: { candidates: { orderBy: { figmaNodeId: 'asc' } } } } },
  });
  const nodes = await prisma.node.findMany({ where: { screenId }, orderBy: { id: 'asc' } });
  const files = await filesIn(screenId);
  const bytes = await Promise.all(files.map((f) => readFile(path.join(uploads, screenId, f))));
  return { designs, nodes, files, bytes };
}

const anchorOn = (nodeId: string) => prisma.node.findUniqueOrThrow({ where: { id: nodeId } });

describe('replaceDesignsFromHtml', () => {
  it('replaces in place keeping design id and order', async () => {
    const { screen } = await setup();
    await createTestDesign(screen.id, { source: 'figma', label: 'Figma' }); // order 0
    const v1 = file(['Home', 'Cart']);
    const created = await create(screen.id, v1, { Home: [{ text: 'Go' }], Cart: [{ text: 'Pay' }] });
    const [home, cart] = created.designs;
    const before = await prisma.design.findUniqueOrThrow({ where: { id: home.id }, include: { figmaSnapshot: true } });

    const v2 = file(['Home'], 'v2');
    const r = await replace(screen.id, v2, { Home: [{ text: 'Go' }, { text: 'More', tag: 'a' }] }, { height: 400 });

    expect(r.designs).toEqual([{ id: home.id, label: 'Home', action: 'replaced', width: 780, height: 800, candidateCount: 2 }]);
    expect(r.untouched).toEqual([{ id: cart.id, label: 'Cart' }]);
    const after = await prisma.design.findUniqueOrThrow({ where: { id: home.id }, include: { figmaSnapshot: { include: { candidates: true } } } });
    expect(after).toMatchObject({ label: 'Home', order: before.order, width: 780, height: 800, sourceHash: sha256(v2), source: 'html' });
    expect(after.figmaSnapshot!.id).toBe(before.figmaSnapshot!.id);
    expect(after.figmaSnapshot!.poolVersion.getTime()).toBeGreaterThan(before.figmaSnapshot!.poolVersion.getTime());
    expect(after.figmaSnapshot!.candidates.map((c) => c.figmaNodeId).sort()).toEqual(['html:0', 'html:1']);
    const meta = await sharp(path.join(uploads, screen.id, `${home.id}.png`)).metadata();
    expect([meta.width, meta.height]).toEqual([780, 800]);
    expect((await prisma.design.findUniqueOrThrow({ where: { id: cart.id } })).sourceHash).toBe(sha256(v1));
    expect(r.newFingerprint).toEqual(expect.any(String));
    // No leftover tmp files.
    expect((await filesIn(screen.id)).filter((f) => f.includes('tmp'))).toEqual([]);
  });

  it('new label creates a design', async () => {
    const { screen } = await setup();
    const created = await create(screen.id, file(['Home', 'Cart']), {});
    const r = await replace(screen.id, file(['Home', 'Settings']), { Settings: [{ text: 'Save' }] });

    expect(r.designs.map((d) => [d.label, d.action])).toEqual([
      ['Home', 'replaced'],
      ['Settings', 'created'],
    ]);
    expect(r.designs[0].id).toBe(created.designs[0].id);
    const settings = await prisma.design.findUniqueOrThrow({ where: { id: r.designs[1].id } });
    expect(settings).toMatchObject({ label: 'Settings', order: 2, source: 'html' });
    expect(await filesIn(screen.id)).toContain(`${settings.id}.png`);
    // The created design gets its 'created' revision.
    const revision = await prisma.designRevision.findFirstOrThrow({ where: { designId: settings.id } });
    expect(revision).toMatchObject({ number: 1, kind: 'created', label: 'Settings', sectionLabel: 'Settings', renderWidth: 390 });
    expect(await filesIn(screen.id)).toContain(`rev/${revision.id}.png`);
    expect((await filesIn(screen.id)).filter((f) => f.includes('tmp'))).toEqual([]);
  });

  describe('rule B', () => {
    async function anchoredSetup(status: 'confirmed' | 'suggested' | 'stale', via: 'human' | 'agent' | null = status === 'confirmed' ? 'human' : null) {
      const { screen } = await setup();
      const node = await createTestNode(screen.id);
      const created = await create(screen.id, file(['Home']), { Home: [{ text: 'Pay', id: node.id }] });
      await prisma.node.update({
        where: { id: node.id },
        data: { anchorStatus: status, anchorConfirmedVia: via, anchorReviewNote: via === 'agent' ? 'R1: label matches' : null },
      });
      return { screen, node, design: created.designs[0] };
    }

    it('confirmed anchor with same text stays confirmed', async () => {
      const { screen, node, design } = await anchoredSetup('confirmed');
      const before = await anchorOn(node.id);

      const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Pay', id: node.id, y: 200 }] });

      expect(r.reconcile).toEqual([{ designId: design.id, kept: [node.id], demoted: [], stale: [], rematched: [], upgraded: [] }]);
      const after = await anchorOn(node.id);
      expect(after).toMatchObject({ anchorStatus: 'confirmed', designId: design.id, figmaNodeId: `html:node:${node.id}` });
      expect(after.bbox).not.toEqual(before.bbox);
      expect(r.anchoring).toEqual({ anchored: [], skipped: [] });
    });

    it('changed text demotes', async () => {
      const { screen, node, design } = await anchoredSetup('confirmed');

      const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Pay now', id: node.id }] });

      expect(r.reconcile[0]).toMatchObject({ designId: design.id, kept: [] });
      expect(r.reconcile[0].demoted).toEqual([
        { nodeId: node.id, before: { text: 'Pay', itemType: 'Button' }, after: { text: 'Pay now', itemType: 'Button' } },
      ]);
      expect(await anchorOn(node.id)).toMatchObject({ anchorStatus: 'suggested', textContent: 'Pay now' });
    });

    it('removed element goes stale', async () => {
      const { screen, node, design } = await anchoredSetup('suggested');
      const before = await anchorOn(node.id);

      const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Other' }] });

      expect(r.reconcile).toEqual([{ designId: design.id, kept: [], demoted: [], stale: [node.id], rematched: [], upgraded: [] }]);
      const after = await anchorOn(node.id);
      expect(after).toMatchObject({ anchorStatus: 'stale', designId: design.id, figmaNodeId: before.figmaNodeId });
      expect(after.bbox).toEqual(before.bbox);
    });

    it('stale anchor whose element is back is rematched to suggested', async () => {
      const { screen, node, design } = await anchoredSetup('stale');
      const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Pay', id: node.id }] });
      expect(r.reconcile[0]).toMatchObject({ designId: design.id, rematched: [node.id] });
      expect(await anchorOn(node.id)).toMatchObject({ anchorStatus: 'suggested' });
    });

    it('a nested label change is reported with its text', async () => {
      const { screen } = await setup();
      const node = await createTestNode(screen.id);
      await create(screen.id, file(['Home']), { Home: [{ text: 'Pay', id: node.id, nested: true }] });
      await prisma.node.update({ where: { id: node.id }, data: { anchorStatus: 'confirmed' } });

      const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Pay now', id: node.id, nested: true }] });

      expect(r.reconcile[0].demoted).toEqual([
        { nodeId: node.id, before: { text: 'Pay', itemType: 'Button' }, after: { text: 'Pay now', itemType: 'Button' } },
      ]);
    });

    describe('a positional anchor going stale', () => {
      async function positionalSetup() {
        const { screen } = await setup();
        const node = await createTestNode(screen.id);
        const created = await create(screen.id, file(['Home']), { Home: [{ text: 'Pay' }] });
        const design = created.designs[0];
        const candidate = await prisma.figmaCandidate.findFirstOrThrow({ where: { figmaNodeId: 'html:0', snapshot: { designId: design.id } } });
        await prisma.node.update({
          where: { id: node.id },
          data: { designId: design.id, figmaNodeId: 'html:0', bbox: candidate.bbox ?? undefined, textContent: 'Pay', anchorStatus: 'confirmed' },
        });
        return { screen, node, design };
      }

      it('lets go of the path id the new file gives to another element', async () => {
        const { screen, node, design } = await positionalSetup();
        const before = await anchorOn(node.id);

        // html:0 is now an unrelated element.
        const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Back', tag: 'a' }] });

        expect(r.reconcile).toEqual([{ designId: design.id, kept: [], demoted: [], stale: [node.id], rematched: [], upgraded: [] }]);
        const after = await anchorOn(node.id);
        expect(after).toMatchObject({ anchorStatus: 'stale', designId: design.id, figmaNodeId: null });
        expect(after.bbox).toEqual(before.bbox);
      });

      it('is upgraded later when the file names it with data-spec-id', async () => {
        const { screen, node, design } = await positionalSetup();
        await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Back', tag: 'a' }] });

        const r = await replace(screen.id, file(['Home'], 'v3'), { Home: [{ text: 'Back', tag: 'a' }, { text: 'Pay', id: node.id }] });

        expect(r.reconcile[0].upgraded).toEqual([{ nodeId: node.id, anchorStatus: 'suggested' }]);
        expect(await anchorOn(node.id)).toMatchObject({ anchorStatus: 'suggested', designId: design.id, figmaNodeId: `html:node:${node.id}` });
      });

      it('an anchor already stale on a path id lets go of it too', async () => {
        const { screen, node, design } = await positionalSetup();
        await prisma.node.update({ where: { id: node.id }, data: { anchorStatus: 'stale' } });

        const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Back', tag: 'a' }] });

        expect(r.reconcile).toEqual([{ designId: design.id, kept: [], demoted: [], stale: [], rematched: [], upgraded: [] }]);
        expect(await anchorOn(node.id)).toMatchObject({ anchorStatus: 'stale', designId: design.id, figmaNodeId: null });
      });
    });

    describe('who confirmed the anchor', () => {
      it('an agent-confirmed anchor kept as is keeps its provenance and review note', async () => {
        const { screen, node } = await anchoredSetup('confirmed', 'agent');
        const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Pay', id: node.id, y: 200 }] });
        expect(r.reconcile[0].kept).toEqual([node.id]);
        expect(await anchorOn(node.id)).toMatchObject({ anchorStatus: 'confirmed', anchorConfirmedVia: 'agent', anchorReviewNote: 'R1: label matches' });
      });

      it('demoting an agent-confirmed anchor clears its provenance and review note', async () => {
        const { screen, node } = await anchoredSetup('confirmed', 'agent');
        const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Pay now', id: node.id }] });
        expect(r.reconcile[0].demoted.map((d) => d.nodeId)).toEqual([node.id]);
        expect(await anchorOn(node.id)).toMatchObject({ anchorStatus: 'suggested', anchorConfirmedVia: null, anchorReviewNote: null });
      });

      it('an agent-confirmed anchor going stale loses its provenance and review note', async () => {
        const { screen, node } = await anchoredSetup('confirmed', 'agent');
        const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Other' }] });
        expect(r.reconcile[0].stale).toEqual([node.id]);
        expect(await anchorOn(node.id)).toMatchObject({ anchorStatus: 'stale', anchorConfirmedVia: null, anchorReviewNote: null });
      });
    });

    it('legacy positional anchors upgrade', async () => {
      const { screen } = await setup();
      const node = await createTestNode(screen.id);
      const created = await create(screen.id, file(['Home']), { Home: [{ text: 'Pay' }] });
      const design = created.designs[0];
      const candidate = await prisma.figmaCandidate.findFirstOrThrow({ where: { figmaNodeId: 'html:0', snapshot: { designId: design.id } } });
      await prisma.node.update({
        where: { id: node.id },
        data: {
          designId: design.id,
          figmaNodeId: 'html:0',
          bbox: candidate.bbox ?? undefined,
          textContent: 'Pay',
          anchorStatus: 'confirmed',
          anchorConfirmedVia: 'agent',
          anchorReviewNote: 'R1: ok',
        },
      });

      const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Intro', tag: 'p' }, { text: 'Pay', id: node.id }] });

      expect(r.reconcile).toEqual([{ designId: design.id, kept: [], demoted: [], stale: [], rematched: [], upgraded: [{ nodeId: node.id, anchorStatus: 'confirmed' }] }]);
      expect(await anchorOn(node.id)).toMatchObject({
        anchorStatus: 'confirmed',
        anchorConfirmedVia: 'agent',
        anchorReviewNote: 'R1: ok',
        designId: design.id,
        figmaNodeId: `html:node:${node.id}`,
        zOrder: 1,
      });
    });
  });

  it('a legacy anchor upgraded onto changed text reports old -> new', async () => {
    const { screen } = await setup();
    const node = await createTestNode(screen.id);
    const created = await create(screen.id, file(['Home']), { Home: [{ text: 'Pay' }] });
    const design = created.designs[0];
    // A design made before content signatures: its candidates carry none.
    await prisma.figmaCandidate.updateMany({ where: { snapshot: { designId: design.id } }, data: { contentSig: null } });
    await prisma.node.update({ where: { id: node.id }, data: { designId: design.id, figmaNodeId: 'html:0', anchorStatus: 'confirmed' } });

    const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Pay now', id: node.id }] });

    expect(r.reconcile[0].upgraded).toEqual([
      { nodeId: node.id, anchorStatus: 'suggested', before: { text: 'Pay', itemType: 'Button' }, after: { text: 'Pay now', itemType: 'Button' } },
    ]);
  });

  it('two anchors trading elements do not collide mid-way', async () => {
    const { screen } = await setup();
    // Updates run in node-id order: `a` (smaller id) moves onto the element `b` is leaving.
    const [a, b] = (await Promise.all([createTestNode(screen.id), createTestNode(screen.id)])).sort((x, y) => (x.id < y.id ? -1 : 1));
    const created = await create(screen.id, file(['Home']), { Home: [{ text: 'Pay', id: a.id }, { text: 'Go' }] });
    const design = created.designs[0];
    const bbox = { x: 0, y: 0, w: 0.1, h: 0.1 };
    // a on a positional id, b on html:node:<a> (anchored to the wrong element by hand).
    await prisma.node.update({ where: { id: a.id }, data: { figmaNodeId: 'html:1', anchorStatus: 'confirmed' } });
    await prisma.node.update({ where: { id: b.id }, data: { designId: design.id, figmaNodeId: `html:node:${a.id}`, bbox, anchorStatus: 'suggested' } });

    const r = await replace(screen.id, file(['Home'], 'v2'), { Home: [{ text: 'Pay', id: a.id }, { text: 'Go', id: b.id }] });

    expect(r.reconcile[0].upgraded.map((u) => u.nodeId).sort()).toEqual([a.id, b.id].sort());
    expect(await anchorOn(a.id)).toMatchObject({ designId: design.id, figmaNodeId: `html:node:${a.id}` });
    expect(await anchorOn(b.id)).toMatchObject({ designId: design.id, figmaNodeId: `html:node:${b.id}` });
  });

  it('auto-anchors unanchored items not handled by reconcile', async () => {
    const { screen } = await setup();
    const handled = await createTestNode(screen.id);
    const fresh = await createTestNode(screen.id);
    const elsewhere = await createTestNode(screen.id);
    const created = await create(screen.id, file(['Home', 'Cart']), {
      Home: [{ text: 'A', id: handled.id }],
      Cart: [{ text: 'C', id: elsewhere.id }],
    });
    const [home, cart] = created.designs;

    const r = await replace(screen.id, file(['Home'], 'v2'), {
      Home: [
        { text: 'A', id: handled.id },
        { text: 'B', id: fresh.id },
        { text: 'C', id: elsewhere.id },
      ],
    });

    expect(r.anchoring).toEqual({
      anchored: [{ nodeId: fresh.id, designId: home.id }],
      skipped: [{ nodeId: elsewhere.id, reason: 'already_anchored' }],
    });
    expect(r.reconcile[0].kept).toEqual([handled.id]);
    expect(await anchorOn(fresh.id)).toMatchObject({
      designId: home.id,
      anchorStatus: 'suggested',
      anchorConfirmedVia: null,
      anchorReviewNote: null,
      figmaNodeId: `html:node:${fresh.id}`,
    });
    expect(await anchorOn(elsewhere.id)).toMatchObject({ designId: cart.id });
  });

  it('an item moving to another replaced section goes stale on its old design, not re-anchored', async () => {
    const { screen } = await setup();
    const node = await createTestNode(screen.id);
    const created = await create(screen.id, file(['Home', 'Cart']), { Home: [{ text: 'A', id: node.id }] });
    const r = await replace(screen.id, file(['Home', 'Cart'], 'v2'), { Cart: [{ text: 'A', id: node.id }] });
    expect(r.reconcile.find((x) => x.designId === created.designs[0].id)?.stale).toEqual([node.id]);
    expect(r.anchoring).toEqual({ anchored: [], skipped: [] });
    expect(await anchorOn(node.id)).toMatchObject({ designId: created.designs[0].id, anchorStatus: 'stale' });
  });

  describe('refusals write nothing', () => {
    it('stale expectedSourceHash refuses', async () => {
      const { screen } = await setup();
      const v1 = file(['Home']);
      await create(screen.id, v1, { Home: [{ text: 'Go' }] });
      const before = await snapshotOf(screen.id);

      const error = await rejection(replace(screen.id, file(['Home'], 'v2'), {}, { expectedSourceHash: 'f'.repeat(64) }));

      expect(error).toBeInstanceOf(IngestError);
      expect(error).toMatchObject({
        code: 'source_changed',
        message: 'This design was replaced by someone else while you were editing it. Read it again with get_design_html.',
      });
      expect(await snapshotOf(screen.id)).toEqual(before);
    });

    it('a matching expectedSourceHash replaces', async () => {
      const { screen } = await setup();
      const v1 = file(['Home']);
      await create(screen.id, v1, {});
      const r = await replace(screen.id, file(['Home'], 'v2'), {}, { expectedSourceHash: sha256(v1) });
      expect(r.designs[0].action).toBe('replaced');
    });

    it('approved screen refuses', async () => {
      const { screen } = await setup();
      await create(screen.id, file(['Home']), {});
      await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });
      const before = await snapshotOf(screen.id);

      const p = replace(screen.id, file(['Home'], 'v2'), {});
      expect(await rejection(p)).toBeInstanceOf(ScreenLockedError);
      expect(p.calls).toHaveLength(0);
      expect(await snapshotOf(screen.id)).toEqual(before);
    });

    it('render failure writes nothing', async () => {
      const { screen } = await setup();
      await create(screen.id, file(['Home']), { Home: [{ text: 'Go' }] });
      const before = await snapshotOf(screen.id);

      const error = await rejection(replace(screen.id, file(['Home'], 'v2'), {}, { throws: new IngestError('section_empty', 'Section "Home" renders to nothing.') }));

      expect(error).toMatchObject({ code: 'section_empty' });
      expect(await snapshotOf(screen.id)).toEqual(before);
    });

    it('no matching section refuses before rendering, listing the html labels', async () => {
      const { screen } = await setup();
      await create(screen.id, file(['Home', 'Cart']), {});
      const before = await snapshotOf(screen.id);

      const p = replace(screen.id, file(['Other']), {});
      const error = await rejection(p);

      expect(error).toMatchObject({ code: 'replace_no_match' });
      // Said once: no copy of the message in details (the web panel shows message + details).
      expect((error as InstanceType<typeof IngestError>).details ?? []).toEqual([]);
      expect(error.message).toContain('"Home"');
      expect(error.message).toContain('"Cart"');
      expect(p.calls).toHaveLength(0);
      expect(await snapshotOf(screen.id)).toEqual(before);
    });

    it('two html designs with the section’s label refuse', async () => {
      const { screen } = await setup();
      await create(screen.id, file(['Home']), {});
      await create(screen.id, file(['Home'], 'again'), {});
      const error = await rejection(replace(screen.id, file(['Home'], 'v2'), {}));
      expect(error).toMatchObject({ code: 'replace_duplicate_label' });
      expect((error as InstanceType<typeof IngestError>).details ?? []).toEqual([]);
    });
  });

  describe('the stored HTML source', () => {
    it('old html file removed when no design or revision uses it', async () => {
      const { screen } = await setup();
      const v1 = file(['Home', 'Cart']);
      await create(screen.id, v1, {});
      const htmlFiles = async () => (await filesIn(screen.id)).filter((f) => f.startsWith('html/'));

      const v2 = file(['Home'], 'v2');
      await replace(screen.id, v2, {});
      // Cart still uses v1.
      expect(await htmlFiles()).toEqual([`html/${sha256(v1)}.html`, `html/${sha256(v2)}.html`].sort());

      const v3 = file(['Home', 'Cart'], 'v3');
      await replace(screen.id, v3, {});
      // v2 goes. v1 stays: the designs' 'created' revisions reference it (the renders are the same,
      // so the replaces recorded no revision referencing v2 or v3).
      expect(await htmlFiles()).toEqual([`html/${sha256(v1)}.html`, `html/${sha256(v3)}.html`].sort());

      // Deleting the designs deletes their unpinned revisions: nothing references either file.
      for (const d of await prisma.design.findMany({ where: { screenId: screen.id } })) {
        expect(await deleteDesign(d.id)).toMatchObject({ success: true });
      }
      expect(await htmlFiles()).toEqual([]);
    });
  });

  it('dryRun writes nothing and returns the same reconcile', async () => {
    const { screen } = await setup();
    const kept = await createTestNode(screen.id);
    const fresh = await createTestNode(screen.id);
    await create(screen.id, file(['Home']), { Home: [{ text: 'Pay', id: kept.id }] });
    await prisma.node.update({ where: { id: kept.id }, data: { anchorStatus: 'confirmed' } });
    const before = await snapshotOf(screen.id);
    const v2 = file(['Home', 'New'], 'v2');
    const bySection = { Home: [{ text: 'Pay now', id: kept.id }, { text: 'B', id: fresh.id }], New: [{ text: 'x' }] };

    const dry = await replace(screen.id, v2, bySection, { dryRun: true });

    expect(await snapshotOf(screen.id)).toEqual(before);
    expect(dry.newFingerprint).toBeNull();
    // The hash the matched design has now: what an apply sends back as expectedSourceHash.
    expect(dry.sourceHash).toBe((await prisma.design.findFirstOrThrow({ where: { screenId: screen.id } })).sourceHash);
    expect(dry.sourceHash).not.toBeNull();
    expect(dry.rendered?.map((p) => [p.label, p.width, p.height, p.candidateCount])).toEqual([
      ['Home', 780, 600, 2],
      ['New', 780, 600, 1],
    ]);
    expect((await sharp(dry.rendered![0].png).metadata()).format).toBe('png');

    const wet = await replace(screen.id, v2, bySection);
    expect(wet.rendered).toBeUndefined();
    expect(wet.sourceHash).toBeUndefined();
    expect(dry.reconcile).toEqual(wet.reconcile);
    expect(dry.reconcile[0].demoted.map((d) => d.nodeId)).toEqual([kept.id]);
    expect(dry.untouched).toEqual(wet.untouched);
    const withoutId = (d: { id: string; label: string; action: string; width: number }) => [d.label, d.action, d.width];
    expect(dry.designs.map(withoutId)).toEqual(wet.designs.map(withoutId));
    expect(dry.designs[0].id).toBe(wet.designs[0].id);
    expect(dry.anchoring.anchored.map((a) => a.nodeId)).toEqual(wet.anchoring.anchored.map((a) => a.nodeId));
    expect(dry.anchoring.skipped).toEqual(wet.anchoring.skipped);
    expect(wet.anchoring.anchored).toEqual([{ nodeId: fresh.id, designId: wet.designs[0].id }]);
  });
});

describe('previewCreateFromHtml', () => {
  it('previewCreateFromHtml writes nothing and predicts anchoring', async () => {
    const { screen } = await setup();
    const free = await createTestNode(screen.id);
    const other = await createTestDesign(screen.id);
    const taken = await createTestNode(screen.id, { designId: other.id, bbox: { x: 0, y: 0, w: 0.1, h: 0.1 }, anchorStatus: 'confirmed' });
    const before = await snapshotOf(screen.id);
    const { render } = fakeRender({ A: [{ text: 'a', id: free.id }, { text: 'b', id: taken.id }] });

    const r = await previewCreateFromHtml(
      { actor: actor(), screenId: screen.id, html: file(['A']), fileName: null, width: 390, sectionIndexes: null },
      { render },
    );

    expect(await snapshotOf(screen.id)).toEqual(before);
    expect(r.rendered.map((p) => [p.label, p.width, p.height, p.candidateCount])).toEqual([['A', 780, 600, 2]]);
    expect(r.anchoring.anchored.map((a) => a.nodeId)).toEqual([free.id]);
    expect(r.anchoring.skipped).toEqual([{ nodeId: taken.id, reason: 'already_anchored' }]);
  });
});
