// Every spec item / shared spec / AC write path emits exactly the right screen event inside its
// own transaction, and a core that fails (business error, rollback) emits nothing.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import {
  bulkConfirmAnchorsCore,
  bulkSetSpecItemStatusCore,
  confirmAnchorCore,
  createSpecItemCore,
  deleteSpecItemCore,
  reAnchorSpecItemCore,
  setSpecScopeCore,
  unanchorSpecItemCore,
} from '@/lib/spec-write/spec-items-core';
import { linkManyToSharedCore, linkSpecToSharedCore, unlinkSpecCore, updateSharedSpecCore } from '@/lib/spec-write/shared-spec-core';
import { importParsedItems } from '@/lib/excel/import';
import { confirmAcCore, createAcCore, deleteAcCore, moveAcCore, setFixtureCore, updateAcCore, type AcAuthor } from '@/lib/ac/ac-write-core';
import { createCommentCore, resolveCommentCore } from '@/lib/spec-write/comments-core';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import { createSectionCore } from '@/lib/spec-write/sections-core';
import { createScreenCore, updateScreenCore } from '@/lib/spec-write/screens-core';
import { createDesignFromFrame, createDesignFromImage, createDesignsFromHtml, prepareFrame, resyncDesignFromFrame } from '@/lib/design-ingest';
import { HTML_DEVICE_SCALE } from '@/lib/design-ingest/html/limits';
import sharp from 'sharp';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { prisma } from '@/lib/prisma';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseStoredEvent, type StoredScreenEvent } from '@/lib/realtime/protocol';
import type { ParseResult } from '@screen-spec/shared';
import { UNIT_TEST_DATABASE_URL } from '../support/db';
import { resetUnitTestDb } from '../support/reset-db';
import {
  actorFor,
  createTestDesign,
  createTestNode,
  createTestProject,
  createTestScreen,
  createTestSection,
  createTestSharedSpec,
  createTestSpec,
  createTestUser,
  loc,
} from '../support/fixtures';
import { loginFrame } from '../support/figma-fixtures';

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

/** Runs `fn`, then returns every event it published (waits for NOTIFY delivery). */
async function events(fn: () => Promise<unknown>): Promise<StoredScreenEvent[]> {
  // Let notifications from this test's own setup writes arrive before the buffer is cleared.
  await new Promise((r) => setTimeout(r, 150));
  received.length = 0;
  await fn();
  await new Promise((r) => setTimeout(r, 250));
  return received.map((raw) => parseStoredEvent(raw)!);
}

async function setup(screenStatus?: string) {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status: screenStatus });
  return { user, actor: actorFor(user), project, screen };
}

const BBOX = { x: 10, y: 10, w: 20, h: 20 };

describe('spec detail', () => {
  it('saveSpecDetailCore -> node.updated via ui; machineWrite -> agent', async () => {
    const { user, actor, project, screen } = await setup();
    const node = await createTestNode(screen.id);
    const ui = await events(() => saveSpecDetailCore(actor, node.id, { status: 'review' }));
    expect(ui).toEqual([
      { projectId: project.id, screenId: screen.id, kind: 'node.updated', nodeIds: [node.id], actor: { userId: user.id, via: 'ui' } },
    ]);
    const agent = await events(() => saveSpecDetailCore(actor, node.id, { status: 'draft' }, { machineWrite: true }));
    expect(agent).toHaveLength(1);
    expect(agent[0].actor.via).toBe('agent');
  });

  it('a save that fails inside the transaction emits nothing', async () => {
    const { actor, project, screen } = await setup();
    const node = await createTestNode(screen.id);
    const otherScreen = await createTestScreen(project.id);
    const foreignSection = await createTestSection(otherScreen.id);
    const result = { value: null as unknown };
    const got = await events(async () => {
      result.value = await saveSpecDetailCore(actor, node.id, { sectionId: foreignSection.id });
    });
    expect(result.value).toMatchObject({ success: false });
    expect(got).toHaveLength(0);
  });
});

describe('spec items', () => {
  it('createSpecItemCore -> node.created; deleteSpecItemCore -> node.deleted', async () => {
    const { actor, screen } = await setup();
    const created = await events(async () => {
      const r = await createSpecItemCore(actor, screen.id, { itemName: loc('New'), itemType: 'Text' });
      expect(r.success).toBe(true);
    });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ kind: 'node.created', screenId: screen.id, actor: { via: 'ui' } });
    const nodeId = created[0].nodeIds![0];

    const deleted = await events(() => deleteSpecItemCore(actor, nodeId, { expectedFingerprint: undefined, via: 'agent' }));
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatchObject({ kind: 'node.deleted', screenId: screen.id, nodeIds: [nodeId], actor: { via: 'agent' } });
  });

  it('createSpecItemCore with invalid input emits nothing', async () => {
    const { actor, screen } = await setup();
    const got = await events(() => createSpecItemCore(actor, screen.id, { itemName: loc('x'), itemType: 'Nope' as never }));
    expect(got).toHaveLength(0);
  });

  it('reAnchorSpecItemCore and unanchorSpecItemCore -> node.updated', async () => {
    const { actor, screen } = await setup();
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id);
    const reAnchored = await events(() => reAnchorSpecItemCore(actor, node.id, { bbox: BBOX, designId: design.id }, 'ui'));
    expect(reAnchored).toHaveLength(1);
    expect(reAnchored[0]).toMatchObject({ kind: 'node.updated', screenId: screen.id, nodeIds: [node.id], actor: { via: 'ui' } });

    const unanchored = await events(() => unanchorSpecItemCore(actor, node.id));
    expect(unanchored).toHaveLength(1);
    expect(unanchored[0]).toMatchObject({ kind: 'node.updated', nodeIds: [node.id] });
  });

  it('unanchoring a business-logic item (business error) emits nothing', async () => {
    const { actor, screen } = await setup();
    const node = await createTestNode(screen.id, { specScope: 'screen', ruleNumber: 1 });
    const got = await events(() => unanchorSpecItemCore(actor, node.id));
    expect(got).toHaveLength(0);
  });

  it('setSpecScopeCore -> node.updated with all ids; >50 ids collapse to nodes.bulk', async () => {
    const { actor, screen } = await setup();
    const a = await createTestNode(screen.id, { badgeNumber: 1 });
    const b = await createTestNode(screen.id, { badgeNumber: 2 });
    const got = await events(() => setSpecScopeCore(actor, screen.id, [a.id, b.id], 'screen'));
    expect(got).toHaveLength(1);
    expect(got[0].kind).toBe('node.updated');
    expect([...got[0].nodeIds!].sort()).toEqual([a.id, b.id].sort());

    const many: string[] = [];
    for (let i = 0; i < 51; i++) many.push((await createTestNode(screen.id, { badgeNumber: 10 + i, specScope: 'screen', ruleNumber: 10 + i })).id);
    const bulk = await events(() => setSpecScopeCore(actor, screen.id, many, 'node'));
    expect(bulk).toHaveLength(1);
    expect(bulk[0].kind).toBe('nodes.bulk');
    expect(bulk[0].nodeIds).toBeUndefined();
  });

  it('setSpecScopeCore with ids outside the screen emits nothing', async () => {
    const { actor, project, screen } = await setup();
    const other = await createTestScreen(project.id);
    const foreign = await createTestNode(other.id);
    const got = await events(() => setSpecScopeCore(actor, screen.id, [foreign.id], 'screen'));
    expect(got).toHaveLength(0);
  });

  it('confirmAnchorCore -> node.updated; a non-suggested anchor emits nothing', async () => {
    const { actor, screen } = await setup();
    const design = await createTestDesign(screen.id);
    const suggested = await createTestNode(screen.id, { anchorStatus: 'suggested', bbox: BBOX, designId: design.id });
    const confirmed = await events(() => confirmAnchorCore(actor, suggested.id));
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]).toMatchObject({ kind: 'node.updated', screenId: screen.id, nodeIds: [suggested.id], actor: { via: 'ui' } });

    const again = await events(() => confirmAnchorCore(actor, suggested.id));
    expect(again).toHaveLength(0);
  });

  it('bulkConfirmAnchorsCore -> one event with the promoted ids; nothing to promote emits nothing', async () => {
    const { actor, screen } = await setup();
    const design = await createTestDesign(screen.id);
    const a = await createTestNode(screen.id, { badgeNumber: 1, anchorStatus: 'suggested', bbox: BBOX, designId: design.id });
    const b = await createTestNode(screen.id, { badgeNumber: 2, anchorStatus: 'suggested', bbox: BBOX, designId: design.id });
    const got = await events(() => bulkConfirmAnchorsCore(actor, screen.id, [a.id, b.id]));
    expect(got).toHaveLength(1);
    expect(got[0].kind).toBe('node.updated');
    expect([...got[0].nodeIds!].sort()).toEqual([a.id, b.id].sort());

    const none = await events(() => bulkConfirmAnchorsCore(actor, screen.id, [a.id, b.id]));
    expect(none).toHaveLength(0);
  });

  it('bulkSetSpecItemStatusCore -> one event with the changed ids; invalid status emits nothing', async () => {
    const { actor, screen } = await setup();
    const a = await createTestNode(screen.id, { badgeNumber: 1 });
    const b = await createTestNode(screen.id, { badgeNumber: 2, status: 'review' });
    const got = await events(() => bulkSetSpecItemStatusCore(actor, screen.id, [a.id, b.id], 'review'));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'node.updated', screenId: screen.id, nodeIds: [a.id] });

    const bad = await events(() => bulkSetSpecItemStatusCore(actor, screen.id, [a.id], 'bogus' as never));
    expect(bad).toHaveLength(0);
  });
});

describe('excel import', () => {
  it('importParsedItems -> one nodes.bulk for the screen', async () => {
    const { user, project, screen } = await setup();
    const parseResult: ParseResult = {
      sections: [],
      warnings: [],
      items: [
        {
          sectionCode: null,
          itemName: loc('Imported'),
          itemType: 'Text',
          required: false,
          min: null,
          max: null,
          default: null,
          formatPlaceholder: null,
          logic: loc('x'),
        },
      ],
    };
    const got = await events(() => importParsedItems(screen.id, null, parseResult, user.id));
    expect(got).toEqual([{ projectId: project.id, screenId: screen.id, kind: 'nodes.bulk', actor: { userId: user.id, via: 'ui' } }]);
  });
});

describe('shared spec', () => {
  it('linkSpecToSharedCore and unlinkSpecCore -> node.updated', async () => {
    const { actor, project, screen } = await setup();
    const node = await createTestNode(screen.id);
    const shared = await createTestSharedSpec(project.id);
    const linked = await events(() => linkSpecToSharedCore(actor, node.id, shared.id));
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({ kind: 'node.updated', screenId: screen.id, nodeIds: [node.id], actor: { via: 'ui' } });

    const agentLinked = await events(async () => {
      await unlinkSpecCore(actor, node.id);
      await linkSpecToSharedCore(actor, node.id, shared.id, { via: 'agent' });
    });
    expect(agentLinked.map((e) => e.actor.via)).toEqual(['ui', 'agent']);

    const unlinked = await events(() => unlinkSpecCore(actor, node.id));
    expect(unlinked).toHaveLength(1);
    expect(unlinked[0]).toMatchObject({ kind: 'node.updated', nodeIds: [node.id] });
  });

  it('unlinking a node that is not linked emits nothing', async () => {
    const { actor, screen } = await setup();
    const node = await createTestNode(screen.id);
    await createTestSpec(node.id);
    const got = await events(() => unlinkSpecCore(actor, node.id));
    expect(got).toHaveLength(0);
  });

  it('updateSharedSpecCore -> one event per consuming screen with that screen\'s nodes', async () => {
    const { actor, project, screen } = await setup();
    const screen2 = await createTestScreen(project.id);
    const shared = await createTestSharedSpec(project.id);
    const n1 = await createTestNode(screen.id);
    const n2 = await createTestNode(screen2.id);
    for (const n of [n1, n2]) {
      const r = await linkSpecToSharedCore(actor, n.id, shared.id);
      expect(r.success).toBe(true);
    }
    const got = await events(() => updateSharedSpecCore(actor, shared.id, { logic: loc('Updated') }));
    expect(got).toHaveLength(2);
    expect(got.map((e) => e.screenId).sort()).toEqual([screen.id, screen2.id].sort());
    const byScreen = new Map(got.map((e) => [e.screenId, e]));
    expect(byScreen.get(screen.id)).toMatchObject({ kind: 'node.updated', nodeIds: [n1.id], projectId: project.id });
    expect(byScreen.get(screen2.id)).toMatchObject({ kind: 'node.updated', nodeIds: [n2.id] });
  });

  it('updateSharedSpecCore rejected by an approved consumer screen emits nothing', async () => {
    const { actor, project, screen } = await setup();
    const approved = await createTestScreen(project.id);
    const shared = await createTestSharedSpec(project.id);
    const n1 = await createTestNode(screen.id);
    const n2 = await createTestNode(approved.id);
    for (const n of [n1, n2]) await linkSpecToSharedCore(actor, n.id, shared.id);
    const { prisma } = await import('@/lib/prisma');
    await prisma.screen.update({ where: { id: approved.id }, data: { status: 'approved' } });
    const got = await events(() => updateSharedSpecCore(actor, shared.id, { logic: loc('Nope') }));
    expect(got).toHaveLength(0);
  });

  it('a name-only updateSharedSpecCore emits nothing (no node content changed)', async () => {
    const { actor, project, screen } = await setup();
    const shared = await createTestSharedSpec(project.id);
    const node = await createTestNode(screen.id);
    await linkSpecToSharedCore(actor, node.id, shared.id);
    const got = await events(() => updateSharedSpecCore(actor, shared.id, { name: 'Renamed' }));
    expect(got).toHaveLength(0);
  });

  it('linkManyToSharedCore (bulkLinkNodesCore) -> one event per touched screen', async () => {
    const { actor, project, screen } = await setup();
    const screen2 = await createTestScreen(project.id);
    const shared = await createTestSharedSpec(project.id);
    const a = await createTestNode(screen.id, { badgeNumber: 1 });
    const b = await createTestNode(screen.id, { badgeNumber: 2 });
    const c = await createTestNode(screen2.id);
    const got = await events(() => linkManyToSharedCore(actor, project.id, shared.id, [a.id, b.id, c.id]));
    expect(got).toHaveLength(2);
    const byScreen = new Map(got.map((e) => [e.screenId, e]));
    expect([...byScreen.get(screen.id)!.nodeIds!].sort()).toEqual([a.id, b.id].sort());
    expect(byScreen.get(screen2.id)!.nodeIds).toEqual([c.id]);
  });
});

describe('acceptance criteria', () => {
  async function acSetup() {
    const base = await setup();
    const ui: AcAuthor = { actorId: base.user.id, via: 'ui' };
    const agent: AcAuthor = { actorId: base.user.id, via: 'agent' };
    return { ...base, ui, agent };
  }
  const item = { given: 'g', when: 'w', then: 't', targetIds: [] as string[] };

  it('every AC write -> ac.changed with author.via; setFixtureCore -> fixture.changed', async () => {
    const { user, project, screen, ui, agent } = await acSetup();
    const expected = (via: 'ui' | 'agent', kind = 'ac.changed') => ({ projectId: project.id, screenId: screen.id, kind, actor: { userId: user.id, via } });

    const created = await events(() => createAcCore(agent, screen.id, [item, { ...item, given: 'g2' }]));
    expect(created).toEqual([expected('agent')]);

    const acs = await (await import('@/lib/prisma')).prisma.acceptanceCriterion.findMany({ where: { screenId: screen.id }, orderBy: { number: 'asc' } });

    const updated = await events(() => updateAcCore(ui, acs[0].id, { given: 'changed' }, acs[0].updatedAt.toISOString()));
    expect(updated).toEqual([expected('ui')]);

    const fresh = await (await import('@/lib/prisma')).prisma.acceptanceCriterion.findMany({ where: { screenId: screen.id }, orderBy: { number: 'asc' } });
    const confirmed = await events(() => confirmAcCore(ui, [{ id: fresh[1].id, expectedUpdatedAt: fresh[1].updatedAt.toISOString() }]));
    expect(confirmed).toEqual([expected('ui')]);

    const fresh2 = await (await import('@/lib/prisma')).prisma.acceptanceCriterion.findMany({ where: { screenId: screen.id }, orderBy: { number: 'asc' } });
    const moved = await events(() => moveAcCore(ui, fresh2[1].id, { direction: 'up' }, fresh2[1].updatedAt.toISOString()));
    expect(moved).toEqual([expected('ui')]);

    const deleted = await events(() => deleteAcCore(ui, fresh2[0].id));
    expect(deleted).toEqual([expected('ui')]);

    const fixture = await events(() => setFixtureCore(agent, screen.id, '{"a":1}', null));
    expect(fixture).toEqual([expected('agent', 'fixture.changed')]);
  });

  it('an AC conflict or invalid write emits nothing', async () => {
    const { screen, ui } = await acSetup();
    const created = await createAcCore(ui, screen.id, [item]);
    expect(created.success).toBe(true);
    const { prisma } = await import('@/lib/prisma');
    const ac = await prisma.acceptanceCriterion.findFirstOrThrow({ where: { screenId: screen.id } });

    const stale = await events(() => updateAcCore(ui, ac.id, { given: 'x' }, new Date(0).toISOString()));
    expect(stale).toHaveLength(0);
    const badFixture = await events(() => setFixtureCore(ui, screen.id, 'x', new Date(0).toISOString()));
    expect(badFixture).toHaveLength(0);
    const empty = await events(() => createAcCore(ui, screen.id, [{ ...item, given: '   ' }]));
    expect(empty).toHaveLength(0);
  });
});

describe('comments', () => {
  it('create and resolve -> comment.changed on the commented node; via ui by default, agent from MCP', async () => {
    const { user, actor, project, screen } = await setup();
    const node = await createTestNode(screen.id);
    let commentId = '';
    const created = await events(async () => {
      const r = await createCommentCore(actor, node.id, 'hello');
      if (r.success) commentId = r.data.id;
    });
    expect(created).toEqual([
      { projectId: project.id, screenId: screen.id, kind: 'comment.changed', nodeIds: [node.id], actor: { userId: user.id, via: 'ui' } },
    ]);
    const resolved = await events(() => resolveCommentCore(actor, commentId, true));
    expect(resolved).toMatchObject([{ kind: 'comment.changed', nodeIds: [node.id], actor: { via: 'ui' } }]);
    const agent = await events(() => createCommentCore(actor, node.id, 'from agent', 'agent'));
    expect(agent[0].actor.via).toBe('agent');
    const agentResolve = await events(() => resolveCommentCore(actor, commentId, false, 'agent'));
    expect(agentResolve[0].actor.via).toBe('agent');
  });

  it('an empty comment emits nothing', async () => {
    const { actor, screen } = await setup();
    const node = await createTestNode(screen.id);
    expect(await events(() => createCommentCore(actor, node.id, '   '))).toHaveLength(0);
  });
});

describe('review', () => {
  it('a transition -> review.changed; an expectedFingerprint caller is the agent; a refused one emits nothing', async () => {
    const user = await createTestUser({ role: 'admin' });
    const actor = actorFor(user);
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'review' });
    const ui = await events(() => transitionScreenStatusCore(actor, screen.id, 'reject', 'needs work'));
    expect(ui).toEqual([
      { projectId: project.id, screenId: screen.id, kind: 'review.changed', actor: { userId: user.id, via: 'ui' } },
    ]);
    const second = await createTestScreen(project.id, { status: 'review' });
    const fingerprint = (await screenFingerprint(second.id))!;
    const agent = await events(() => transitionScreenStatusCore(actor, second.id, 'reject', 'agent note', { expectedFingerprint: fingerprint }));
    expect(agent).toHaveLength(1);
    expect(agent[0]).toMatchObject({ kind: 'review.changed', actor: { via: 'agent' } });
    // draft -> approve is not a legal transition: refused, nothing published.
    const draft = await createTestScreen(project.id, { status: 'draft' });
    expect(await events(() => transitionScreenStatusCore(actor, draft.id, 'approve', undefined))).toHaveLength(0);
  });
});

describe('sections', () => {
  it('createSectionCore -> section.changed; an expectedFingerprint or explicit via is the agent; a duplicate emits nothing', async () => {
    const { user, actor, project, screen } = await setup();
    const ui = await events(() => createSectionCore(actor, screen.id, { code: 'S1', name: loc('One') }));
    expect(ui).toEqual([
      { projectId: project.id, screenId: screen.id, kind: 'section.changed', actor: { userId: user.id, via: 'ui' } },
    ]);
    const agent = await events(() => createSectionCore(actor, screen.id, { code: 'S2', name: loc('Two') }, { via: 'agent' }));
    expect(agent[0].actor.via).toBe('agent');
    expect(await events(() => createSectionCore(actor, screen.id, { code: 'S1', name: loc('Again') }))).toHaveLength(0);
  });
});

describe('screens', () => {
  it('createScreenCore and updateScreenCore -> screen.changed with the screen id', async () => {
    const { user, actor, project, screen } = await setup();
    let createdId = '';
    const created = await events(async () => {
      const r = await createScreenCore(actor, { projectId: project.id, screenCode: 'SCR-NEW', name: 'New' }, { via: 'agent' });
      if (r.success) createdId = r.data.screenDbId;
    });
    expect(created).toEqual([
      { projectId: project.id, screenId: createdId, kind: 'screen.changed', actor: { userId: user.id, via: 'agent' } },
    ]);
    const updated = await events(() => updateScreenCore(actor, { screenDbId: screen.id, screenCode: 'SCR-RENAMED', name: 'Renamed' }));
    expect(updated).toEqual([
      { projectId: project.id, screenId: screen.id, kind: 'screen.changed', actor: { userId: user.id, via: 'ui' } },
    ]);
    // duplicate code: the create fails and publishes nothing
    expect(await events(() => createScreenCore(actor, { projectId: project.id, screenCode: 'SCR-NEW', name: 'Dup' }))).toHaveLength(0);
  });
});

describe('designs', () => {
  let uploads: string;
  beforeAll(async () => {
    uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-publish-'));
    process.env.UPLOADS_DIR = uploads;
  });
  afterAll(async () => {
    delete process.env.UPLOADS_DIR;
    await rm(uploads, { recursive: true, force: true });
  });

  const ingest = (user: { id: string }) => ({
    actor: { userId: user.id, via: 'ui' as const },
    fileKey: 'file-key',
    prepared: prepareFrame(loginFrame()),
    image: Buffer.from('png'),
    label: '',
    hashes: null,
  });

  it('createDesignFromFrame -> design.changed (plus screen.changed for a new screen); resync -> design.changed and nodes.bulk only when anchors moved', async () => {
    const { user, project, screen } = await setup();
    let designId = '';
    const existing = await events(async () => {
      designId = (await createDesignFromFrame({ ...ingest(user), target: { kind: 'existing', screenId: screen.id } })).designId;
    });
    expect(existing).toEqual([
      { projectId: project.id, screenId: screen.id, kind: 'design.changed', actor: { userId: user.id, via: 'ui' } },
    ]);

    let newScreenId = '';
    const fresh = await events(async () => {
      newScreenId = (await createDesignFromFrame({ ...ingest(user), target: { kind: 'new', projectId: project.id, code: 'NEW-1', name: 'N' } })).screenId;
    });
    expect(fresh.map((e) => e.kind).sort()).toEqual(['design.changed', 'screen.changed']);
    expect(fresh.every((e) => e.screenId === newScreenId && e.projectId === project.id)).toBe(true);

    // no anchored node: design.changed only
    const plain = await events(() => resyncDesignFromFrame({ ...ingest(user), designId }));
    expect(plain.map((e) => e.kind)).toEqual(['design.changed']);

    // an anchored node whose figma node vanished from the pool is marked stale -> nodes.bulk
    const node = await createTestNode(screen.id, { anchorStatus: 'confirmed' });
    await prisma.node.update({ where: { id: node.id }, data: { designId, figmaNodeId: 'gone-from-pool', bbox: BBOX } });
    const bulk = await events(() => resyncDesignFromFrame({ ...ingest(user), designId }));
    expect(bulk.map((e) => e.kind).sort()).toEqual(['design.changed', 'nodes.bulk']);
    expect(bulk.every((e) => e.nodeIds === undefined && e.screenId === screen.id)).toBe(true);
  });

  it('a refused ingest (duplicate frame) emits nothing', async () => {
    const { user, screen } = await setup();
    await createDesignFromFrame({ ...ingest(user), target: { kind: 'existing', screenId: screen.id } });
    const again = await events(() => createDesignFromFrame({ ...ingest(user), target: { kind: 'existing', screenId: screen.id } }).catch(() => undefined));
    expect(again).toHaveLength(0);
  });

  // A stand-in for the renderer: one white PNG of the section's box per request.
  const fakeRender: NonNullable<NonNullable<Parameters<typeof createDesignsFromHtml>[1]>['render']> = async (_html, requests) =>
    Promise.all(
      requests.map(async (request, at) => {
        const rect = { x: 0, y: at * 100, w: request.width, h: 100 };
        const png = await sharp({ create: { width: rect.w * HTML_DEVICE_SCALE, height: rect.h * HTML_DEVICE_SCALE, channels: 3, background: '#fff' } })
          .png()
          .toBuffer();
        return { index: request.index, label: request.label, png, rect, elements: [] };
      }),
    );
  const HTML = Buffer.from('<!doctype html><html><head><meta charset="utf-8"></head><body><section data-design="A"><p>a</p></section><section data-design="B"><p>b</p></section></body></html>');

  it('createDesignsFromHtml -> one design.changed for the whole batch (plus screen.changed for a new screen); a refusal emits nothing', async () => {
    const { user, project, screen } = await setup();
    const actor = { userId: user.id, via: 'agent' as const };
    const html = (target: Parameters<typeof createDesignsFromHtml>[0]['target']) =>
      createDesignsFromHtml({ actor, target, html: HTML, fileName: null, width: 390, sectionIndexes: null }, { render: fakeRender });

    expect(await events(() => html({ kind: 'existing', screenId: screen.id }))).toEqual([
      { projectId: project.id, screenId: screen.id, kind: 'design.changed', actor },
    ]);

    let newScreenId = '';
    const fresh = await events(async () => {
      newScreenId = (await html({ kind: 'new', projectId: project.id, code: 'HTML-1', name: 'N' })).screenId;
    });
    expect(fresh.map((e) => e.kind).sort()).toEqual(['design.changed', 'screen.changed']);
    expect(fresh.every((e) => e.screenId === newScreenId && e.projectId === project.id)).toBe(true);

    const rejected = Buffer.from('<!doctype html><html><body><script>fetch("/x")</script></body></html>');
    const refused = await events(() =>
      createDesignsFromHtml({ actor, target: { kind: 'existing', screenId: screen.id }, html: rejected, fileName: null, width: 390, sectionIndexes: null }, { render: fakeRender }).catch(() => undefined),
    );
    expect(refused).toHaveLength(0);
  });

  it('createDesignFromImage -> design.changed; an invalid image emits nothing', async () => {
    const { user, project, screen } = await setup();
    const actor = { userId: user.id, via: 'ui' as const };
    const image = await sharp({ create: { width: 20, height: 10, channels: 3, background: '#fff' } }).png().toBuffer();

    expect(await events(() => createDesignFromImage({ actor, target: { kind: 'existing', screenId: screen.id }, image, label: 'x' }))).toEqual([
      { projectId: project.id, screenId: screen.id, kind: 'design.changed', actor },
    ]);
    const refused = await events(() =>
      createDesignFromImage({ actor, target: { kind: 'existing', screenId: screen.id }, image: Buffer.from('nope'), label: 'x' }).catch(() => undefined),
    );
    expect(refused).toHaveLength(0);
  });
});
