// Applying an imported screen bundle (design 7.3, 7.6): create, re-import, edits made in Canonspec.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { importScreenBundle, applyScreenBundle, ImportRefusedError } = await import('@/lib/spec-import/apply-screen');
const { screenBundleSchema } = await import('@/lib/spec-import/bundle-schema');
const { resolveKeyRefs } = await import('@/lib/spec-import/refs');
const { importRowHash } = await import('@/lib/spec-import/hash');
const { ScreenLockedError } = await import('@/lib/screen-editable');
const { actorFor, createTestProject, createTestScreen, createTestNode, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

const { design, makeBundle, withPieces } = await import('./helpers');
type Bundle = import('./helpers').Bundle;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-import-screen-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

/** Every file under the uploads dir (directories left empty by a rollback do not count). */
async function allFiles(dir = uploads): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await allFiles(p)));
    else out.push(p);
  }
  return out.sort();
}

let user: Awaited<ReturnType<typeof createTestUser>>;
let projectId: string;
const actor = () => actorFor(user);
const run = (bundle: Bundle, opts: { force?: boolean; dryRun?: boolean } = {}) => importScreenBundle(actor(), projectId, bundle, { force: false, ...opts });

beforeEach(async () => {
  await resetUnitTestDb();
  user = await createTestUser();
  projectId = (await createTestProject()).id;
});

const sourceCounts = () =>
  Promise.all([prisma.sourceSync.count(), prisma.sourcePiece.count(), prisma.sourcePieceRevision.count(), prisma.sourceLink.count()]);

const nodeOf = (screenDbId: string, key: string) =>
  prisma.node.findFirstOrThrow({ where: { screenId: screenDbId, externalKey: key }, include: { spec: true, section: true } });

describe('first import', () => {
  it('creates the screen, design, sections, items and rules', async () => {
    const r = await run(await makeBundle());
    const screen = await prisma.screen.findUniqueOrThrow({ where: { id: r.screenDbId }, include: { designs: true, sections: true } });
    expect(screen).toMatchObject({ screenId: 'sc1', name: 'Search', version: '0.2.0', designUrl: 'https://figma.example/x', description: 'About **search**', status: 'draft' });
    expect(screen.designs).toHaveLength(1);
    expect(screen.designs[0]).toMatchObject({ externalKey: 'list', label: 'list', source: 'image', width: 200, height: 100 });
    expect(screen.sections.map((s) => s.code).sort()).toEqual(['A', 'B']);
    expect(r.counts.designs.created).toBe(1);
    expect(r.counts.sections.created).toBe(2);
    expect(r.counts.items).toEqual({ created: 2, updated: 0, deleted: 0, unchanged: 0 });
    expect(r.counts.rules).toEqual({ created: 3, updated: 0, deleted: 0, unchanged: 0 });
    expect(r.rulesByPrefix).toEqual({ BR: 1, UI: 1, MESSAGES: 1 });
    expect(await readdir(path.join(uploads, r.screenDbId))).toContain(`${screen.designs[0].id}.png`);

    const a1 = await nodeOf(r.screenDbId, 'A1');
    expect(a1).toMatchObject({ itemType: 'Button', specScope: 'node', anchorStatus: 'confirmed', designId: screen.designs[0].id, status: 'review' });
    expect(a1.bbox).toEqual({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 });
    expect(a1.itemName).toMatchObject({ vi: 'Tìm', ja: '検索' });
    expect(a1.section?.code).toBe('A');
    expect(a1.spec).toMatchObject({ required: true, max: '100' });
    const br = await nodeOf(r.screenDbId, 'BR-1');
    expect(br).toMatchObject({ specScope: 'screen', status: 'review', bbox: null, designId: null });
    expect(br.ruleNumber).not.toBeNull();
    expect(br.importHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('resolves key references to spec refs; an unknown key becomes plain text and is listed', async () => {
    const shared = await prisma.sharedSpec.create({ data: { projectId, code: 'S1', name: 'Loan', logic: { vi: 'x' }, externalKey: '_common/loan' } });
    const r = await run(await makeBundle());
    const ui6 = await nodeOf(r.screenDbId, 'UI-6');
    const a1 = await nodeOf(r.screenDbId, 'A1');
    const b1 = await nodeOf(r.screenDbId, 'B1');
    const br1 = await nodeOf(r.screenDbId, 'BR-1');
    expect((a1.spec!.logic as { vi: string }).vi).toBe(`Goes to [@UI-6 Open](spec:node/${ui6.id})`);
    expect((b1.spec!.logic as { vi: string }).vi).toBe(`See [@BR-1 Rule](spec:node/${br1.id}) and Q`);
    expect((ui6.spec!.logic as { vi: string }).vi).toBe(`Shared: [@loan](spec:shared/${shared.id})`);
    expect(r.unresolved).toEqual(['B1: key:NOPE']);
  });

  it('an item with a box but no design stays unanchored, no throw', async () => {
    const r = await run(await makeBundle({ designs: [] }));
    const a1 = await nodeOf(r.screenDbId, 'A1');
    expect(a1).toMatchObject({ anchorStatus: 'none', designId: null, bbox: null });
    expect(r.unresolved.some((u) => u.startsWith('A1:'))).toBe(true);
  });

  it('writes status review, which the viewer export shows for rules', async () => {
    const r = await run(await makeBundle());
    const rules = await prisma.node.findMany({ where: { screenId: r.screenDbId, specScope: 'screen' } });
    expect(rules.every((n) => n.status === 'review')).toBe(true);
  });

  it('dry run changes nothing', async () => {
    const files = await allFiles();
    const r = await run(await makeBundle(), { dryRun: true });
    expect(r.counts.items.created).toBe(2);
    expect(r.source.added.length).toBeGreaterThan(0);
    expect(await prisma.screen.count()).toBe(0);
    expect(await sourceCounts()).toEqual([0, 0, 0, 0]);
    expect(await allFiles()).toEqual(files);
  });

  it('dry run after an import leaves syncs, pieces, revisions and links as they were', async () => {
    const first = await run(await makeBundle());
    const before = await sourceCounts();
    const links = await prisma.sourceLink.findMany({ orderBy: { id: 'asc' } });
    await prisma.node.update({ where: { id: (await nodeOf(first.screenDbId, 'A1')).id }, data: { itemName: { vi: 'Sửa' } } });
    const next = await makeBundle();
    next.pieces.find((p) => p.key === 'item:B1')!.text = 'changed';
    next.pieces = next.pieces.filter((p) => p.key !== 'BR-1');
    next.rules = next.rules.filter((r) => r.key !== 'BR-1');
    const r = await run(next, { dryRun: true });
    expect(r.newlyRewritten).toEqual([{ kind: 'item', key: 'A1' }]);
    expect(r.source.removed).toEqual(['BR-1']);
    expect(await sourceCounts()).toEqual(before);
    expect(await prisma.sourceLink.findMany({ orderBy: { id: 'asc' } })).toEqual(links);
  });
});

describe('re-import', () => {
  it('identical bundle: everything unchanged, no new screen version, same ids', async () => {
    const bundle = await makeBundle();
    const first = await run(bundle);
    const versions = await prisma.screenVersion.count({ where: { screenId: first.screenDbId } });
    const ids = (await prisma.node.findMany({ where: { screenId: first.screenDbId }, select: { id: true }, orderBy: { id: 'asc' } })).map((n) => n.id);
    const again = await run(bundle);
    expect(again.screenDbId).toBe(first.screenDbId);
    expect(again.counts.items).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2 });
    expect(again.counts.rules).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 3 });
    expect(again.counts.designs).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 1 });
    expect(again.counts.sections).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2 });
    expect(again.newlyRewritten).toEqual([]);
    expect(again.stale).toEqual([]);
    expect(await prisma.screenVersion.count({ where: { screenId: first.screenDbId } })).toBe(versions);
    expect((await prisma.node.findMany({ where: { screenId: first.screenDbId }, select: { id: true }, orderBy: { id: 'asc' } })).map((n) => n.id)).toEqual(ids);
  });

  it('a changed item name updates that node in place', async () => {
    const bundle = await makeBundle();
    const first = await run(bundle);
    const before = await nodeOf(first.screenDbId, 'A1');
    const changed = await makeBundle();
    changed.items[0].name.vi = 'Tìm sách';
    const again = await run(changed);
    expect(again.counts.items).toEqual({ created: 0, updated: 1, deleted: 0, unchanged: 1 });
    const after = await nodeOf(first.screenDbId, 'A1');
    expect(after.id).toBe(before.id);
    expect((after.itemName as { vi: string }).vi).toBe('Tìm sách');
  });

  it('a node edited in Canonspec and changed in the file becomes rewritten and stale; force does not overwrite it', async () => {
    const first = await run(await makeBundle());
    const a1 = await nodeOf(first.screenDbId, 'A1');
    await prisma.node.update({ where: { id: a1.id }, data: { itemName: { vi: 'Sửa tay' } } });
    const changed = await makeBundle();
    changed.items[0].spec.logic = 'new logic';
    changed.pieces.find((p) => p.key === 'item:A1')!.text = 'new logic in the file';
    const again = await run(changed);
    expect(again.newlyRewritten).toEqual([{ kind: 'item', key: 'A1' }]);
    expect(again.stale).toEqual([{ kind: 'item', key: 'A1', pieces: [{ key: 'item:A1', removed: false }] }]);
    expect(again.counts.items.updated).toBe(0);
    expect(((await nodeOf(first.screenDbId, 'A1')).itemName as { vi: string }).vi).toBe('Sửa tay');
    const forced = await run(changed, { force: true });
    expect(forced.newlyRewritten).toEqual([]);
    expect(forced.counts.items.updated).toBe(0);
    const after = await nodeOf(first.screenDbId, 'A1');
    expect((after.itemName as { vi: string }).vi).toBe('Sửa tay');
    expect((after.spec!.logic as { vi: string }).vi).not.toBe('new logic');
  });

  it('an edited rule (logic changed by hand, file unchanged) becomes rewritten, listed as a rule, not stale', async () => {
    const first = await run(await makeBundle());
    const br = await nodeOf(first.screenDbId, 'BR-1');
    await prisma.spec.update({ where: { nodeId: br.id }, data: { logic: { vi: 'edited' } } });
    const again = await run(await makeBundle());
    expect(again.newlyRewritten).toEqual([{ kind: 'rule', key: 'BR-1' }]);
    expect(again.stale).toEqual([]);
    expect(again.counts.rules.unchanged).toBe(3);
    expect(((await nodeOf(first.screenDbId, 'BR-1')).spec!.logic as { vi: string }).vi).toBe('edited');
  });

  it('an item removed from the file is deleted, with its anchors', async () => {
    const first = await run(await makeBundle());
    const smaller = await makeBundle();
    smaller.items = smaller.items.filter((i) => i.key !== 'B1');
    const again = await run(smaller);
    expect(again.counts.items.deleted).toBe(1);
    expect(await prisma.node.count({ where: { screenId: first.screenDbId, externalKey: 'B1' } })).toBe(0);
    expect(await prisma.node.count({ where: { screenId: first.screenDbId, externalKey: 'A1' } })).toBe(1);
  });

  it('an item removed from the file but edited in Canonspec is kept, rewritten, stale (source removed)', async () => {
    const first = await run(await makeBundle());
    const b1 = await nodeOf(first.screenDbId, 'B1');
    await prisma.node.update({ where: { id: b1.id }, data: { itemName: { vi: 'Của tôi' } } });
    const smaller = await makeBundle();
    smaller.items = smaller.items.filter((i) => i.key !== 'B1');
    smaller.pieces = smaller.pieces.filter((p) => p.key !== 'item:B1');
    const again = await run(smaller);
    expect(again.counts.items.deleted).toBe(0);
    expect(again.newlyRewritten).toEqual([{ kind: 'item', key: 'B1' }]);
    expect(again.stale).toEqual([{ kind: 'item', key: 'B1', pieces: [{ key: 'item:B1', removed: true }] }]);
    expect(await prisma.node.count({ where: { id: b1.id } })).toBe(1);
  });

  it('a vanished, unedited item is deleted with its AC targets (rows seeded directly)', async () => {
    const first = await run(await makeBundle());
    const b1 = await nodeOf(first.screenDbId, 'B1');
    const a1 = await nodeOf(first.screenDbId, 'A1');
    const ac = await prisma.acceptanceCriterion.create({ data: { screenId: first.screenDbId, number: 1, order: 1, given: 'g', when: 'w', then: 't' } });
    await prisma.acceptanceCriterionTarget.createMany({ data: [{ acId: ac.id, nodeId: b1.id }, { acId: ac.id, nodeId: a1.id }] });
    const smaller = await makeBundle();
    smaller.items = smaller.items.filter((i) => i.key !== 'B1');
    await run(smaller);
    const targets = await prisma.acceptanceCriterionTarget.findMany({ where: { acId: ac.id } });
    expect(targets.map((t) => t.nodeId)).toEqual([a1.id]);
    expect(await prisma.acceptanceCriterion.count({ where: { id: ac.id } })).toBe(1);
  });

  it('a reference to a key that leaves the file in the same import is plain text, listed', async () => {
    const first = await run(await makeBundle());
    const next = await makeBundle();
    next.items = next.items.filter((i) => i.key !== 'B1');
    next.items[0].spec.logic = 'Was [@B1 Keyword](key:B1)';
    const again = await run(next);
    expect(again.unresolved).toContain('A1: key:B1');
    expect(((await nodeOf(first.screenDbId, 'A1')).spec!.logic as { vi: string }).vi).toBe('Was B1 Keyword');
  });

  it('a reference to a vanished but edited key (kept) still resolves', async () => {
    const first = await run(await makeBundle());
    const b1 = await nodeOf(first.screenDbId, 'B1');
    await prisma.node.update({ where: { id: b1.id }, data: { itemName: { vi: 'mine' } } });
    const next = await makeBundle();
    next.items = next.items.filter((i) => i.key !== 'B1');
    next.items[0].spec.logic = 'Was [@B1 Keyword](key:B1)';
    const again = await run(next);
    expect(again.unresolved.filter((u) => u.startsWith('A1:'))).toEqual([]);
    expect(((await nodeOf(first.screenDbId, 'A1')).spec!.logic as { vi: string }).vi).toBe(`Was [@B1 Keyword](spec:node/${b1.id})`);
  });

  it('hand-made nodes are left alone and counted', async () => {
    const first = await run(await makeBundle());
    await createTestNode(first.screenDbId, { badgeNumber: 99, ruleNumber: null });
    const again = await run(await makeBundle());
    expect(again.handMade).toBe(1);
    expect(again.counts.items.unchanged).toBe(2);
  });

  it('same image keeps the design; a different image replaces it and is listed', async () => {
    const first = await run(await makeBundle());
    const d1 = await prisma.design.findFirstOrThrow({ where: { screenId: first.screenDbId } });
    const same = await run(await makeBundle());
    expect(same.designsReplaced).toEqual([]);
    const next = await makeBundle({ designs: [await design('list', '#000')] });
    const again = await run(next);
    expect(again.designsReplaced).toEqual(['list']);
    expect(again.counts.designs.updated).toBe(1);
    const d2 = await prisma.design.findFirstOrThrow({ where: { screenId: first.screenDbId } });
    expect(d2.id).toBe(d1.id);
    expect(d2.importHash).toBe(next.designs[0].sha256);
    expect(await prisma.designRevision.count({ where: { designId: d1.id, kind: 'replaced' } })).toBe(1);
    const files = (await readdir(path.join(uploads, first.screenDbId))).filter((f) => f !== 'rev');
    expect(files).toEqual([`${d1.id}.png`]);
  });
});

describe('final review fixes', () => {
  it('I7: an edit with the file unchanged is rewritten and current; changed on both sides is rewritten and stale', async () => {
    const first = await run(await makeBundle());
    const a1 = await nodeOf(first.screenDbId, 'A1');
    await prisma.node.update({ where: { id: a1.id }, data: { itemName: { vi: 'Sửa tay' } } });
    const same = await run(await makeBundle());
    expect(same.newlyRewritten).toEqual([{ kind: 'item', key: 'A1' }]);
    expect(same.stale).toEqual([]);
    const changed = await makeBundle();
    changed.items[0].spec.logic = 'file changed too';
    changed.pieces.find((p) => p.key === 'item:A1')!.text = 'file changed too';
    const both = await run(changed);
    expect(both.newlyRewritten).toEqual([]);
    expect(both.stale).toEqual([{ kind: 'item', key: 'A1', pieces: [{ key: 'item:A1', removed: false }] }]);
    expect(((await nodeOf(first.screenDbId, 'A1')).itemName as { vi: string }).vi).toBe('Sửa tay');
  });

  it('force does not touch edited rows', async () => {
    const first = await run(await makeBundle());
    const a1 = await nodeOf(first.screenDbId, 'A1');
    await prisma.node.update({ where: { id: a1.id }, data: { itemName: { vi: 'Sửa tay' } } });
    await prisma.screen.update({ where: { id: first.screenDbId }, data: { description: 'Mine' } });
    const forced = await run(await makeBundle(), { force: true });
    expect(forced.newlyRewritten).toEqual([{ kind: 'screen', key: 'sc1' }, { kind: 'item', key: 'A1' }]);
    expect(forced.counts.items.updated).toBe(0);
    expect(((await nodeOf(first.screenDbId, 'A1')).itemName as { vi: string }).vi).toBe('Sửa tay');
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: first.screenDbId } })).description).toBe('Mine');
  });

  it('I5: an edited screen description is kept as rewritten; a later file change makes the screen stale', async () => {
    const first = await run(await makeBundle());
    await prisma.screen.update({ where: { id: first.screenDbId }, data: { description: 'Mine' } });
    const same = await run(await makeBundle());
    expect(same.newlyRewritten).toEqual([{ kind: 'screen', key: 'sc1' }]);
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: first.screenDbId } })).description).toBe('Mine');
    const changed = await makeBundle();
    changed.screen.description = 'New text from the file';
    changed.screen.version = '0.3.0';
    changed.pieces.find((p) => p.key === 'meta')!.text = 'title: Search books';
    changed.pieces.find((p) => p.key === 'meta:version')!.text = 'version: 0.3.0';
    const both = await run(changed, { force: true });
    expect(both.newlyRewritten).toEqual([]);
    expect(both.stale).toEqual([{ kind: 'screen', key: 'sc1', pieces: [{ key: 'meta', removed: false }] }]);
    // The version follows the file whatever the verdict; the other fields stay as edited.
    expect(await prisma.screen.findUniqueOrThrow({ where: { id: first.screenDbId } })).toMatchObject({ description: 'Mine', version: '0.3.0' });
  });

  it('a rewritten screen (owned links on meta and intro) imported with a new version: not stale, version updated', async () => {
    const withIntro = async (version: string) => {
      const b = await makeBundle();
      b.screen.version = version;
      b.pieces.find((p) => p.key === 'meta:version')!.text = `version: ${version}`;
      b.pieces.push({ key: 'intro:top', kind: 'intro', path: b.source.path, lineStart: 20, lineEnd: 20, text: 'Intro text' });
      b.screen.pieces.push('intro:top');
      return b;
    };
    const first = await run(await withIntro('0.2.0'));
    await prisma.screen.update({ where: { id: first.screenDbId }, data: { description: 'Mine' } });
    expect((await run(await withIntro('0.2.0'))).newlyRewritten).toEqual([{ kind: 'screen', key: 'sc1' }]);
    const screenLinks = async () =>
      (await prisma.sourceLink.findMany({ where: { screenDbId: first.screenDbId }, include: { piece: true } }))
        .map((l) => [l.piece!.key, l.mode, l.hashAtWrite === l.piece!.hash])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(await screenLinks()).toEqual([
      ['intro:top', 'rewritten', true],
      ['meta', 'rewritten', true],
      ['meta:version', 'verbatim', true],
    ]);
    const bumped = await run(await withIntro('0.3.0'));
    expect(bumped.source.changed).toEqual(['meta:version']);
    expect(bumped.newlyRewritten).toEqual([]);
    expect(bumped.stale).toEqual([]);
    expect(await prisma.screen.findUniqueOrThrow({ where: { id: first.screenDbId } })).toMatchObject({ description: 'Mine', version: '0.3.0' });
    expect(await screenLinks()).toEqual([
      ['intro:top', 'rewritten', true],
      ['meta', 'rewritten', true],
      ['meta:version', 'verbatim', true],
    ]);
  });

  it('a version changed in Canonspec is no edit: the next import puts the file\'s back', async () => {
    const first = await run(await makeBundle());
    await prisma.screen.update({ where: { id: first.screenDbId }, data: { version: '9.9.9' } });
    const again = await run(await makeBundle());
    expect(again.newlyRewritten).toEqual([]);
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: first.screenDbId } })).version).toBe('0.2.0');
  });

  it('a screen whose importHash still covers the version (written before the version left it) is not edited', async () => {
    const first = await run(await makeBundle());
    const row = await prisma.screen.findUniqueOrThrow({ where: { id: first.screenDbId } });
    const old = importRowHash('screen', { name: row.name, description: row.description, version: row.version, designUrl: row.designUrl });
    await prisma.screen.update({ where: { id: row.id }, data: { importHash: old } });
    const changed = await makeBundle();
    changed.screen.name = 'Search books';
    const again = await run(changed);
    expect(again.newlyRewritten).toEqual([]);
    const after = await prisma.screen.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.name).toBe('Search books');
    expect(after.importHash).not.toBe(old);
  });

  it('I5: a changed file updates unedited screen fields; a null hash with equal fields settles', async () => {
    const first = await run(await makeBundle());
    const changed = await makeBundle();
    changed.screen.name = 'Search books';
    const again = await run(changed);
    expect(again.newlyRewritten).toEqual([]);
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: first.screenDbId } })).name).toBe('Search books');
    await prisma.screen.update({ where: { id: first.screenDbId }, data: { importHash: null } });
    const settled = await run(changed);
    expect(settled.newlyRewritten).toEqual([]);
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: first.screenDbId } })).importHash).toMatch(/^[0-9a-f]{64}$/);
    await prisma.screen.update({ where: { id: first.screenDbId }, data: { importHash: null, name: 'Hand' } });
    expect((await run(changed)).newlyRewritten).toEqual([{ kind: 'screen', key: 'sc1' }]);
  });

  it('I1: an item whose section code is not in the bundle sections is listed as unresolved', async () => {
    const bundle = await makeBundle();
    bundle.items[1].section = 'Z';
    const r = await run(bundle);
    expect(r.unresolved).toContain('B1: section "Z" not found, left without a section');
    expect((await nodeOf(r.screenDbId, 'B1')).sectionId).toBeNull();
  });

  it('M2: deleted keys are listed; a renamed section is listed', async () => {
    const first = await run(await makeBundle());
    const next = await makeBundle();
    next.items = next.items.filter((i) => i.key !== 'B1');
    next.rules = next.rules.filter((r) => r.key !== 'MESSAGES');
    next.sections[0].name = 'Top bar';
    const again = await run(next);
    expect(again.deleted).toEqual([{ kind: 'item', key: 'B1' }, { kind: 'rule', key: 'MESSAGES' }]);
    expect(again.sectionsRenamed).toEqual([{ code: 'A', from: 'Header', to: 'Top bar' }]);
    expect(first.deleted).toEqual([]);
  });

  it('M4: a key link whose label still holds a bracket is reported, not dropped silently', () => {
    const keys = new Map([['B6', { kind: 'node' as const, id: 'n6' }]]);
    const r = resolveKeyRefs('See [@B6 [必須] 氏名](key:B6).', keys);
    expect(r.unresolved).toEqual(['B6 (unreadable link)']);
  });
});

describe('source links', () => {
  /** The links of a node as `pieceKey -> mode`. */
  const linksOfNode = async (screenDbId: string, key: string) => {
    const node = await nodeOf(screenDbId, key);
    const links = await prisma.sourceLink.findMany({ where: { nodeId: node.id }, include: { piece: true } });
    return Object.fromEntries(links.map((l) => [l.piece!.key, l.mode]));
  };
  const pieceOf = (b: Bundle, key: string) => b.pieces.find((p) => p.key === key)!;
  /** B1 edited in Canonspec and imported once: rewritten, current. */
  async function rewrittenB1() {
    const first = await run(await makeBundle());
    const b1 = await nodeOf(first.screenDbId, 'B1');
    await prisma.node.update({ where: { id: b1.id }, data: { itemName: { vi: 'Của tôi' } } });
    const again = await run(await makeBundle());
    return { first, again, b1 };
  }

  it('first import: every item, rule, section and the screen link verbatim to exactly their named pieces', async () => {
    const r = await run(await makeBundle());
    for (const [key, piece] of [['A1', 'item:A1'], ['B1', 'item:B1'], ['BR-1', 'BR-1'], ['UI-6', 'UI-6'], ['MESSAGES', 'msg:1']]) {
      expect(await linksOfNode(r.screenDbId, key)).toEqual({ [piece]: 'verbatim' });
    }
    const sections = await prisma.section.findMany({ where: { screenId: r.screenDbId }, include: { sourceLinks: { include: { piece: true } } } });
    for (const s of sections) {
      expect(s.sourceLinks.map((l) => [l.piece!.key, l.mode, l.hashAtWrite === l.piece!.hash])).toEqual([[`area:${s.code}`, 'verbatim', true]]);
      expect(s.importHash).toMatch(/^[0-9a-f]{64}$/);
    }
    const screenLinks = await prisma.sourceLink.findMany({ where: { screenDbId: r.screenDbId }, include: { piece: true } });
    expect(screenLinks.map((l) => [l.piece!.key, l.mode]).sort()).toEqual([['meta', 'verbatim'], ['meta:version', 'verbatim']]);
    expect(r.source.added.length).toBe((await makeBundle()).pieces.length);
    expect(r.source).toMatchObject({ changed: [], removed: [], restored: [], unchanged: 0 });
    expect(r).toMatchObject({ newlyRewritten: [], stale: [], uncovered: [], previousCommit: null, commit: null });
  });

  it('idempotent re-import: no write, no new revision, no stale, links unchanged', async () => {
    const bundle = await makeBundle();
    const first = await run(bundle);
    const links = await prisma.sourceLink.findMany({ orderBy: { id: 'asc' } });
    const revisions = await prisma.sourcePieceRevision.count();
    const specRevisions = await prisma.specRevision.count();
    const again = await run({ ...bundle, sync: { ...bundle.sync, runId: randomUUID() } });
    expect(again.counts.items).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2 });
    expect(again.counts.rules).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 3 });
    expect(again.counts.sections).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2 });
    expect(again).toMatchObject({ newlyRewritten: [], stale: [], uncovered: [] });
    expect(again.source).toMatchObject({ added: [], changed: [], removed: [], restored: [], unchanged: bundle.pieces.length });
    expect(await prisma.sourcePieceRevision.count()).toBe(revisions);
    expect(await prisma.specRevision.count()).toBe(specRevisions);
    expect(await prisma.sourceLink.findMany({ orderBy: { id: 'asc' } })).toEqual(links);
    expect(first.screenDbId).toBe(again.screenDbId);
  });

  it('an item edited in Canonspec, same bundle again: untouched, newly rewritten, links rewritten, not stale', async () => {
    const { first, again, b1 } = await rewrittenB1();
    expect(again.newlyRewritten).toEqual([{ kind: 'item', key: 'B1' }]);
    expect(again.stale).toEqual([]);
    expect(await linksOfNode(first.screenDbId, 'B1')).toEqual({ 'item:B1': 'rewritten' });
    expect(((await nodeOf(first.screenDbId, 'B1')).itemName as { vi: string }).vi).toBe('Của tôi');
    expect((await nodeOf(first.screenDbId, 'B1')).id).toBe(b1.id);
    // Next time it is simply rewritten: not listed again.
    expect((await run(await makeBundle())).newlyRewritten).toEqual([]);
  });

  it('a rewritten item whose piece changed is untouched and stale', async () => {
    const { first } = await rewrittenB1();
    const next = await makeBundle();
    next.items[1].name.vi = 'Từ khoá mới';
    pieceOf(next, 'item:B1').text = '| B1 | Từ khoá mới |';
    const r = await run(next);
    expect(((await nodeOf(first.screenDbId, 'B1')).itemName as { vi: string }).vi).toBe('Của tôi');
    expect(r.stale).toEqual([{ kind: 'item', key: 'B1', pieces: [{ key: 'item:B1', removed: false }] }]);
    expect(r.source.changed).toEqual(['item:B1']);
  });

  it('a rewritten item whose piece is removed is kept, stale (source removed); removed then restored piece is current again', async () => {
    const { first, b1 } = await rewrittenB1();
    const without = await makeBundle();
    without.items = without.items.filter((i) => i.key !== 'B1');
    without.pieces = without.pieces.filter((p) => p.key !== 'item:B1');
    const r = await run(without);
    expect(await prisma.node.count({ where: { id: b1.id } })).toBe(1);
    expect(r.counts.items.deleted).toBe(0);
    expect(r.stale).toEqual([{ kind: 'item', key: 'B1', pieces: [{ key: 'item:B1', removed: true }] }]);
    const back = await run(await makeBundle());
    expect(back.source.restored).toEqual(['item:B1']);
    expect(back.stale).toEqual([]);
    expect(((await nodeOf(first.screenDbId, 'B1')).itemName as { vi: string }).vi).toBe('Của tôi');
  });

  it('an item edited in Canonspec whose data row leaves the file in the same sync: stale (source removed) for that row', async () => {
    const withData = async () => {
      const b = await makeBundle();
      const b1 = b.items.find((i) => i.key === 'B1')!;
      b1.pieces = ['item:B1', 'data:B1'];
      b.pieces.push({ ...pieceOf(b, 'item:B1'), key: 'data:B1', kind: 'data', text: '| B1 | 50 ký tự |' });
      return b;
    };
    const first = await run(await withData());
    expect(await linksOfNode(first.screenDbId, 'B1')).toEqual({ 'item:B1': 'verbatim', 'data:B1': 'verbatim' });
    const dataHash = (await prisma.sourcePiece.findFirstOrThrow({ where: { key: 'data:B1' } })).hash;
    const b1 = await nodeOf(first.screenDbId, 'B1');
    await prisma.node.update({ where: { id: b1.id }, data: { itemName: { vi: 'Của tôi' } } });
    const r = await run(await makeBundle());
    expect(r.source.removed).toEqual(['data:B1']);
    expect(r.newlyRewritten).toEqual([{ kind: 'item', key: 'B1' }]);
    expect(await linksOfNode(first.screenDbId, 'B1')).toEqual({ 'item:B1': 'rewritten', 'data:B1': 'rewritten' });
    const link = await prisma.sourceLink.findFirstOrThrow({ where: { nodeId: b1.id, piece: { key: 'data:B1' } } });
    expect(link.hashAtWrite).toBe(dataHash);
    expect(r.stale).toEqual([{ kind: 'item', key: 'B1', pieces: [{ key: 'data:B1', removed: true }] }]);
    expect(((await nodeOf(first.screenDbId, 'B1')).itemName as { vi: string }).vi).toBe('Của tôi');
  });

  it('a verbatim item whose piece is removed is deleted', async () => {
    const first = await run(await makeBundle());
    const without = await makeBundle();
    without.items = without.items.filter((i) => i.key !== 'B1');
    without.pieces = without.pieces.filter((p) => p.key !== 'item:B1');
    const r = await run(without);
    expect(r.deleted).toEqual([{ kind: 'item', key: 'B1' }]);
    expect(r.source.removed).toEqual(['item:B1']);
    expect(r.stale).toEqual([]);
    expect(await prisma.node.count({ where: { screenId: first.screenDbId, externalKey: 'B1' } })).toBe(0);
  });

  it('a geometry change in the file reaches a rewritten item, without touching its content', async () => {
    const { first } = await rewrittenB1();
    const moved = await makeBundle();
    moved.items[1].bbox = { x: 0.5, y: 0.5, w: 0.1, h: 0.1 };
    const r = await run(moved);
    const b1 = await nodeOf(first.screenDbId, 'B1');
    expect(b1.bbox).toEqual({ x: 0.5, y: 0.5, w: 0.1, h: 0.1 });
    expect(b1.anchorStatus).toBe('confirmed');
    expect((b1.itemName as { vi: string }).vi).toBe('Của tôi');
    expect(r.stale).toEqual([]);
  });

  it('a geometry change alone updates a verbatim item', async () => {
    const first = await run(await makeBundle());
    const moved = await makeBundle();
    moved.items[0].bbox = { x: 0.6, y: 0.6, w: 0.1, h: 0.1 };
    const r = await run(moved);
    expect((await nodeOf(first.screenDbId, 'A1')).bbox).toEqual({ x: 0.6, y: 0.6, w: 0.1, h: 0.1 });
    expect(r.counts.items.updated).toBe(1);
    expect(r.newlyRewritten).toEqual([]);
  });

  describe('1a rows (no links, importHash from the 1a hash with geometry)', () => {
    const plain = async () => {
      const b = await makeBundle();
      b.items[1].spec.logic = 'plain';
      return b;
    };
    /** The 1a hash of B1 as `plain()` writes it. */
    const legacyB1 = (logic: string) =>
      importRowHash('node', {
        name: { vi: 'Từ khoá' }, type: 'Textbox', section: 'B', design: 'list', bbox: { x: 0.4, y: 0.1, w: 0.2, h: 0.2 },
        required: false, min: null, max: null, default: null, formatPlaceholder: null, logic: { vi: logic },
      });
    async function as1a() {
      const first = await run(await plain());
      const b1 = await nodeOf(first.screenDbId, 'B1');
      await prisma.sourceLink.deleteMany({ where: { nodeId: b1.id } });
      await prisma.node.update({ where: { id: b1.id }, data: { importHash: legacyB1('plain') } });
      return { first, b1 };
    }
    const linkOf = (nodeId: string) => prisma.sourceLink.findFirstOrThrow({ where: { nodeId }, include: { piece: true } });

    it('unedited: unchanged, gets verbatim links and the new hash', async () => {
      const { b1 } = await as1a();
      const r = await run(await plain());
      expect(r.newlyRewritten).toEqual([]);
      expect(r.counts.items.unchanged).toBe(2);
      expect(await linkOf(b1.id)).toMatchObject({ mode: 'verbatim' });
      expect((await prisma.node.findUniqueOrThrow({ where: { id: b1.id } })).importHash).not.toBe(legacyB1('plain'));
    });

    it('edited, file unchanged: rewritten at the current hash', async () => {
      const { b1 } = await as1a();
      await prisma.node.update({ where: { id: b1.id }, data: { itemName: { vi: 'Sửa' } } });
      const r = await run(await plain());
      expect(r.newlyRewritten).toEqual([{ kind: 'item', key: 'B1' }]);
      const link = await linkOf(b1.id);
      expect(link).toMatchObject({ mode: 'rewritten', hashAtWrite: link.piece!.hash });
      expect(r.stale).toEqual([]);
    });

    it('edited and gone from the file: kept with an added link; the next import lists nothing', async () => {
      const { b1 } = await as1a();
      await prisma.node.update({ where: { id: b1.id }, data: { itemName: { vi: 'Sửa' } } });
      const gone = await plain();
      gone.items = gone.items.filter((i) => i.key !== 'B1');
      gone.pieces = gone.pieces.filter((p) => p.key !== 'item:B1');
      const r = await run(gone);
      expect(r.newlyRewritten).toEqual([{ kind: 'item', key: 'B1' }]);
      expect(r.counts.items.deleted).toBe(0);
      expect(await prisma.sourceLink.findMany({ where: { nodeId: b1.id } })).toEqual([
        expect.objectContaining({ mode: 'added', pieceId: null, note: 'kept from before source tracking' }),
      ]);
      const again = await run(gone);
      expect(again.newlyRewritten).toEqual([]);
      expect(again.counts.items.deleted).toBe(0);
      expect(await prisma.node.count({ where: { id: b1.id } })).toBe(1);
      expect(await prisma.sourceLink.count({ where: { nodeId: b1.id } })).toBe(1);
    });

    it('moved box on a 1a node is not an edit', async () => {
      const { b1 } = await as1a();
      await prisma.node.update({ where: { id: b1.id }, data: { bbox: { x: 0.7, y: 0.7, w: 0.1, h: 0.1 } } });
      const r = await run(await plain());
      expect(r.newlyRewritten).toEqual([]);
      expect(r.stale).toEqual([]);
      expect(await linkOf(b1.id)).toMatchObject({ mode: 'verbatim' });
      expect((await nodeOf(b1.screenId, 'B1')).bbox).toEqual({ x: 0.4, y: 0.1, w: 0.2, h: 0.2 });
      // Next time it is an ordinary verbatim row.
      const again = await run(await plain());
      expect(again.counts.items).toMatchObject({ updated: 0, unchanged: 2 });
    });

    it('moved box on a 1a node, file changed too: the file is written, not an edit', async () => {
      const { b1 } = await as1a();
      await prisma.node.update({ where: { id: b1.id }, data: { bbox: { x: 0.7, y: 0.7, w: 0.1, h: 0.1 } } });
      const next = await plain();
      next.items[1].spec.logic = 'plain, changed';
      const r = await run(next);
      expect(r.newlyRewritten).toEqual([]);
      expect(r.stale).toEqual([]);
      expect(r.counts.items.updated).toBe(1);
      expect(await linkOf(b1.id)).toMatchObject({ mode: 'verbatim' });
      const after = await nodeOf(b1.screenId, 'B1');
      expect((after.spec!.logic as { vi: string }).vi).toBe('plain, changed');
      expect(after.bbox).toEqual({ x: 0.4, y: 0.1, w: 0.2, h: 0.2 });
    });

    it('kept row whose piece returns: its added link becomes rewritten links at a null hash (stale)', async () => {
      const { b1 } = await as1a();
      await prisma.node.update({ where: { id: b1.id }, data: { itemName: { vi: 'Sửa' } } });
      const gone = await plain();
      gone.items = gone.items.filter((i) => i.key !== 'B1');
      gone.pieces = gone.pieces.filter((p) => p.key !== 'item:B1');
      await run(gone);
      const r = await run(await plain());
      expect(await prisma.sourceLink.findMany({ where: { nodeId: b1.id }, include: { piece: true } })).toEqual([
        expect.objectContaining({ mode: 'rewritten', hashAtWrite: null, piece: expect.objectContaining({ key: 'item:B1' }) }),
      ]);
      expect(r.stale).toEqual([{ kind: 'item', key: 'B1', pieces: [{ key: 'item:B1', removed: false }] }]);
      expect(((await nodeOf(b1.screenId, 'B1')).itemName as { vi: string }).vi).toBe('Sửa');
      expect(r.uncovered).toEqual([]);
    });

    it('edited, file changed too: rewritten with a null hash (stale)', async () => {
      const { b1 } = await as1a();
      await prisma.node.update({ where: { id: b1.id }, data: { itemName: { vi: 'Sửa' } } });
      const next = await plain();
      next.items[1].spec.logic = 'plain, changed';
      const r = await run(next);
      expect(r.newlyRewritten).toEqual([{ kind: 'item', key: 'B1' }]);
      expect(await linkOf(b1.id)).toMatchObject({ mode: 'rewritten', hashAtWrite: null });
      expect(r.stale).toEqual([{ kind: 'item', key: 'B1', pieces: [{ key: 'item:B1', removed: false }] }]);
      expect(((await nodeOf(b1.screenId, 'B1')).spec!.logic as { vi: string }).vi).toBe('plain');
    });
  });

  it('an item that names no pieces follows the file and leaves with it', async () => {
    const pieceless = async (logic: string) => {
      const b = await makeBundle();
      b.items[1].spec.logic = logic;
      b.items[1].pieces = [];
      b.pieces = b.pieces.filter((p) => p.key !== 'item:B1');
      return b;
    };
    const first = await run(await pieceless('one'));
    const again = await run(await pieceless('two'));
    expect(again.newlyRewritten).toEqual([]);
    expect(again.counts.items).toMatchObject({ updated: 1, unchanged: 1 });
    expect(((await nodeOf(first.screenDbId, 'B1')).spec!.logic as { vi: string }).vi).toBe('two');
    const gone = await pieceless('two');
    gone.items = gone.items.filter((i) => i.key !== 'B1');
    const r = await run(gone);
    expect(r.deleted).toEqual([{ kind: 'item', key: 'B1' }]);
    expect(await prisma.node.count({ where: { screenId: first.screenDbId, externalKey: 'B1' } })).toBe(0);
  });

  it('an item all of whose pieces carry another element rewritten link is deleted as covered', async () => {
    const first = await run(await makeBundle());
    const b1 = await nodeOf(first.screenDbId, 'B1');
    const other = await createTestNode(first.screenDbId);
    const piece = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, key: 'item:B1' } });
    await prisma.sourceLink.create({ data: { projectId, pieceId: piece.id, mode: 'rewritten', hashAtWrite: piece.hash, nodeId: other.id } });
    const r = await run(await makeBundle());
    expect(await prisma.node.count({ where: { id: b1.id } })).toBe(0);
    expect(r.counts.items.deleted).toBe(1);
    expect(r.deleted).toEqual([{ kind: 'item', key: 'B1' }]);
  });

  it('a covered item that does not exist yet is not created', async () => {
    const first = await run(await makeBundle());
    const extra = await makeBundle();
    extra.items.push({ ...extra.items[1], key: 'B2', pieces: ['item:B2'] });
    extra.pieces.push({ ...pieceOf(extra, 'item:B1'), key: 'item:B2', text: 'B2 row' });
    // Store item:B2 first (as a piece of the scope), then cover it by B1's rewritten link.
    await run(extra);
    const b2 = await nodeOf(first.screenDbId, 'B2');
    await prisma.node.delete({ where: { id: b2.id } });
    const piece = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, key: 'item:B2' } });
    const b1 = await nodeOf(first.screenDbId, 'B1');
    await prisma.sourceLink.create({ data: { projectId, pieceId: piece.id, mode: 'rewritten', hashAtWrite: piece.hash, nodeId: b1.id } });
    const r = await run(extra);
    expect(await prisma.node.count({ where: { screenId: first.screenDbId, externalKey: 'B2' } })).toBe(0);
    expect(r.counts.items.created).toBe(0);
  });

  it('a section edited in Canonspec becomes rewritten; a 1a section (no hash, no links) follows the file', async () => {
    const first = await run(await makeBundle());
    const a = await prisma.section.findFirstOrThrow({ where: { screenId: first.screenDbId, code: 'A' } });
    await prisma.section.update({ where: { id: a.id }, data: { name: { vi: 'Đầu trang' } } });
    const b = await prisma.section.findFirstOrThrow({ where: { screenId: first.screenDbId, code: 'B' } });
    await prisma.sourceLink.deleteMany({ where: { sectionId: b.id } });
    await prisma.section.update({ where: { id: b.id }, data: { name: { vi: 'Old' }, importHash: null } });
    const r = await run(await makeBundle());
    expect(r.newlyRewritten).toEqual([{ kind: 'section', key: 'A' }]);
    expect(r.sectionsRenamed).toEqual([{ code: 'B', from: 'Old', to: 'Filters' }]);
    expect((await prisma.section.findUniqueOrThrow({ where: { id: a.id } })).name).toEqual({ vi: 'Đầu trang' });
    const bAfter = await prisma.section.findUniqueOrThrow({ where: { id: b.id }, include: { sourceLinks: true } });
    expect(bAfter.importHash).toMatch(/^[0-9a-f]{64}$/);
    expect(bAfter.sourceLinks.map((l) => l.mode)).toEqual(['verbatim']);
  });

  it('a piece no element names is uncovered', async () => {
    const bundle = await makeBundle();
    bundle.pieces.push({ key: 'related', kind: 'related', path: bundle.source.path, lineStart: 90, lineEnd: 92, text: '## Related\n- sc2' });
    const r = await run(bundle);
    expect(r.uncovered).toEqual(['related']);
  });

  it('designs no longer in the file are listed in designsNotInFile', async () => {
    await run(await makeBundle());
    const r = await run(await makeBundle({ designs: [] }));
    expect(r.designsNotInFile).toEqual(['list']);
  });

  it('reports the sync commits', async () => {
    const bundle = await makeBundle();
    const r = await run({ ...bundle, sync: { ...bundle.sync, commit: 'abc1234' } });
    expect(r.commit).toBe('abc1234');
  });
});

describe('refusals', () => {
  it('an approved screen throws the locked error and writes nothing', async () => {
    const first = await run(await makeBundle());
    await prisma.screen.update({ where: { id: first.screenDbId }, data: { status: 'approved' } });
    const changed = await makeBundle();
    changed.items[0].name.vi = 'Changed';
    await expect(run(changed)).rejects.toBeInstanceOf(ScreenLockedError);
    expect(((await nodeOf(first.screenDbId, 'A1')).itemName as { vi: string }).vi).toBe('Tìm');
  });

  it('a screen with only hand-made rows is refused, even with force', async () => {
    const screen = await createTestScreen(projectId, { screenId: 'sc1' });
    await createTestNode(screen.id);
    const files = await allFiles();
    await expect(run(await makeBundle(), { force: true })).rejects.toThrow(ImportRefusedError);
    await expect(run(await makeBundle(), { force: true })).rejects.toThrow(/not made by an import/);
    expect(await allFiles()).toEqual(files);
  });

  it('a failed transaction removes the image files it staged', async () => {
    const first = await run(await makeBundle());
    await prisma.screen.update({ where: { id: first.screenDbId }, data: { status: 'approved' } });
    const files = await allFiles();
    const next = await makeBundle({ designs: [await design('list', '#123456')] });
    await expect(run(next)).rejects.toBeInstanceOf(ScreenLockedError);
    expect(await allFiles()).toEqual(files);
  });

  it('an image that does not match its sha256 is refused', async () => {
    const bundle = await makeBundle();
    bundle.designs[0].sha256 = 'b'.repeat(64);
    await expect(run(bundle)).rejects.toThrow(/sha256/);
    expect(await prisma.screen.count()).toBe(0);
  });

  it('applyScreenBundle works on its own for a bundle without designs, and refuses one with designs', async () => {
    const bare = bareBundle();
    const r = await prisma.$transaction((tx) => applyScreenBundle(tx, actor(), projectId, bare, { force: false }));
    expect(r.screenId).toBe('bare');
    const withDesigns = { ...bare, screen: { ...bare.screen, screenId: 'bare2' }, designs: (await makeBundle()).designs };
    await expect(prisma.$transaction((tx) => applyScreenBundle(tx, actor(), projectId, withDesigns, { force: false }))).rejects.toThrow(/not prepared/);
  });
});

function bareBundle() {
  return screenBundleSchema.parse(withPieces({
    format: 'ssot',
    source: { path: 'p', sha256: 'c'.repeat(64) },
    screen: { screenId: 'bare', name: 'Bare', description: '' },
    designs: [],
    sections: [],
    items: [],
    rules: [],
    acs: [],
    questions: [],
  }));
}

describe('helpers', () => {
  it('resolveKeyRefs maps node and shared keys', () => {
    const keys = new Map([['B1', { kind: 'node' as const, id: 'n1' }], ['shared/_common/x', { kind: 'shared' as const, id: 's1' }]]);
    expect(resolveKeyRefs('[@B1 A](key:B1) [@x](key:shared/_common/x) [@Z q](key:Z)', keys)).toEqual({
      text: '[@B1 A](spec:node/n1) [@x](spec:shared/s1) Z q',
      unresolved: ['Z'],
    });
  });

  it('importRowHash ignores key order and separates kinds', () => {
    expect(importRowHash('node', { a: 1, b: { c: 2, d: 3 } })).toBe(importRowHash('node', { b: { d: 3, c: 2 }, a: 1 }));
    expect(importRowHash('node', { a: 1 })).not.toBe(importRowHash('ac', { a: 1 }));
  });

  it('the schema rejects a duplicate key and a wrong format', async () => {
    const dup = await makeBundle();
    expect(() => screenBundleSchema.parse({ ...dup, rules: [...dup.rules, dup.rules[0]] })).toThrow(/twice/);
    expect(() => screenBundleSchema.parse({ ...dup, format: 'other' })).toThrow();
  });
});
