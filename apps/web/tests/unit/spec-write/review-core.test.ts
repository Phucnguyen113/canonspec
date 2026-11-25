// Source-derived contract tests for review-core.ts (2026-08-27-mcp-write-tools, phase 2),
// written against lib/actions/review.ts's pre-extraction behavior plus the new fingerprint
// gate that only engages when a caller (MCP's submit_screen_for_review, phase 5) supplies
// expectedFingerprint. Submit is also gated on readiness (2026-09-23-eval-remediation, phase
// 1) -- every test below that submits now needs a screen with at least one complete item;
// `screenWith` is the one place that builds one, so the readiness rules can't drift between
// this file's ordinary submit tests and its dedicated "submit readiness gate" describe block.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import { AGENT_REOPEN_REFUSED_MESSAGE } from '@/lib/agent-reopen';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { actorFor, createTestNode, createTestProject, createTestScreen, createTestUser, screenWith } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('transitionScreenStatusCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('submit (editor) transitions draft -> review and writes a ReviewEvent attributed to the actor', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const screen = await screenWith([{ written: true, confirmed: true }]);

    const result = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined);
    expect(result).toMatchObject({ success: true, data: { status: 'review' } });

    const updated = await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } });
    expect(updated.status).toBe('review');

    const events = await prisma.reviewEvent.findMany({ where: { screenId: screen.id } });
    expect(events).toHaveLength(1);
    expect(events[0].actorId).toBe(editor.id);
    expect(events[0].action).toBe('submit');
  });

  it('records via on the ReviewEvent: ui by default, agent when passed', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const a = await screenWith([{ written: true, confirmed: true }]);
    await transitionScreenStatusCore(actorFor(editor), a.id, 'submit', undefined);
    const b = await screenWith([{ written: true, confirmed: true }]);
    await transitionScreenStatusCore(actorFor(editor), b.id, 'submit', undefined, { via: 'agent' });

    const ea = await prisma.reviewEvent.findMany({ where: { screenId: a.id } });
    const eb = await prisma.reviewEvent.findMany({ where: { screenId: b.id } });
    expect(ea[0].via).toBe('ui');
    expect(eb[0].via).toBe('agent');
  });

  it('an agent approve leaves agent-confirmed anchors as agent; a ui approve upgrades them', async () => {
    const reviewer = await createTestUser({ role: 'reviewer' });
    const project = await createTestProject();
    const mk = async () => {
      const screen = await createTestScreen(project.id, { status: 'review' });
      const made = await createTestNode(screen.id, { anchorStatus: 'confirmed' });
      const node = await prisma.node.update({ where: { id: made.id }, data: { anchorConfirmedVia: 'agent' } });
      return { screen, node };
    };
    const one = await mk();
    const two = await mk();
    await transitionScreenStatusCore(actorFor(reviewer), one.screen.id, 'approve', undefined, { via: 'agent' });
    await transitionScreenStatusCore(actorFor(reviewer), two.screen.id, 'approve', undefined);

    expect((await prisma.node.findUniqueOrThrow({ where: { id: one.node.id } })).anchorConfirmedVia).toBe('agent');
    expect((await prisma.node.findUniqueOrThrow({ where: { id: two.node.id } })).anchorConfirmedVia).toBe('human');
  });

  it('approve (reviewer) transitions review -> approved; reject (reviewer) bounces to draft with a note', async () => {
    const reviewer = await createTestUser({ role: 'reviewer' });
    const project = await createTestProject();

    const approveScreen = await createTestScreen(project.id, { status: 'review' });
    const approved = await transitionScreenStatusCore(actorFor(reviewer), approveScreen.id, 'approve', undefined);
    expect(approved).toMatchObject({ success: true, data: { status: 'approved' } });

    const rejectScreen = await createTestScreen(project.id, { status: 'review' });
    const rejected = await transitionScreenStatusCore(actorFor(reviewer), rejectScreen.id, 'reject', 'not ready');
    expect(rejected).toMatchObject({ success: true, data: { status: 'draft' } });
    const events = await prisma.reviewEvent.findMany({ where: { screenId: rejectScreen.id } });
    expect(events[0].note).toBe('not ready');
  });

  it('reject without a note is rejected with the exact validation message', async () => {
    const reviewer = await createTestUser({ role: 'reviewer' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'review' });

    const result = await transitionScreenStatusCore(actorFor(reviewer), screen.id, 'reject', undefined);
    expect(result).toEqual({ success: false, error: 'A note is required to reject.' });
  });

  it('approve pins a snapshot of the approved content', async () => {
    const reviewer = await createTestUser({ role: 'reviewer' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'review' });
    const result = await transitionScreenStatusCore(actorFor(reviewer), screen.id, 'approve', undefined);
    expect(result).toMatchObject({ success: true, data: { status: 'approved' } });
    const pinned = await prisma.screenSnapshot.findMany({ where: { screenId: screen.id, pinned: true } });
    expect(pinned).toHaveLength(1);
    expect(pinned[0].fingerprint).toBe(await screenFingerprint(screen.id));
    expect((pinned[0].data as { screen: { status: string } }).screen.status).toBe('approved');
  });

  it('reject does not pin', async () => {
    const reviewer = await createTestUser({ role: 'reviewer' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'review' });
    await transitionScreenStatusCore(actorFor(reviewer), screen.id, 'reject', 'no');
    expect(await prisma.screenSnapshot.count({ where: { screenId: screen.id, pinned: true } })).toBe(0);
  });

  it('reopen (admin) transitions approved -> draft WITHOUT the screen-editable lock rejecting it', async () => {
    const admin = await createTestUser({ role: 'admin' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });

    const result = await transitionScreenStatusCore(actorFor(admin), screen.id, 'reopen', undefined);
    expect(result).toMatchObject({ success: true, data: { status: 'draft' } });
  });

  it('requireAgentReopenAllowed refuses a reopen inside the transaction while the project switch is off', async () => {
    const admin = await createTestUser({ role: 'admin' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });
    const options = { via: 'agent' as const, requireAgentReopenAllowed: true };

    const refused = await transitionScreenStatusCore(actorFor(admin), screen.id, 'reopen', undefined, options);
    expect(refused).toEqual({ success: false, error: AGENT_REOPEN_REFUSED_MESSAGE });
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } })).status).toBe('approved');

    await prisma.project.update({ where: { id: project.id }, data: { allowAgentReopen: true } });
    const allowed = await transitionScreenStatusCore(actorFor(admin), screen.id, 'reopen', undefined, options);
    expect(allowed).toMatchObject({ success: true, data: { status: 'draft' } });
  });

  it('role matrix: editor cannot approve/reject/reopen; reviewer cannot submit or reopen', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const reviewer = await createTestUser({ role: 'reviewer' });
    const project = await createTestProject();

    const s1 = await createTestScreen(project.id, { status: 'review' });
    expect(await transitionScreenStatusCore(actorFor(editor), s1.id, 'approve', undefined)).toEqual({
      success: false,
      error: 'Your role does not allow this transition.',
    });

    const s2 = await createTestScreen(project.id, { status: 'draft' });
    expect(await transitionScreenStatusCore(actorFor(reviewer), s2.id, 'submit', undefined)).toEqual({
      success: false,
      error: 'Your role does not allow this transition.',
    });

    const s3 = await createTestScreen(project.id, { status: 'approved' });
    expect(await transitionScreenStatusCore(actorFor(reviewer), s3.id, 'reopen', undefined)).toEqual({
      success: false,
      error: 'Your role does not allow this transition.',
    });
  });

  it('rejects a transition whose expected `from` status no longer matches, with the stale-transition message', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const screen = await screenWith([{ written: true, confirmed: true }]);
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'review' } }); // not 'draft'

    const result = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined);
    expect(result).toEqual({ success: false, error: 'This screen’s status has already changed. Reload and try again.' });
  });

  it('expectedFingerprint gates submit (only MCP path that ever passes one); a stale one is rejected and a match succeeds, changing the fingerprint since the transition changes Screen.status', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const screen = await screenWith([{ written: true, confirmed: true }]);
    const before = (await screenFingerprint(screen.id))!;

    const stale = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined, { expectedFingerprint: '0000000000000000' });
    expect(stale).toEqual({ success: false, error: 'stale_fingerprint' });

    const result = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined, { expectedFingerprint: before });
    expect(result.success).toBe(true);
    if (!result.success) return;
    // Screen.status ('draft' -> 'review') is now part of AgentSpecInput.screen, which
    // contentFingerprint hashes -- a submit is exactly the kind of concurrent change the
    // staleness gate exists to make visible to whoever is holding the OLD fingerprint.
    expect(result.data.newFingerprint).not.toBe(before);
  });

  it('omitting expectedFingerprint never returns newFingerprint', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const screen = await screenWith([{ written: true, confirmed: true }]);

    const result = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.newFingerprint).toBeUndefined();
  });

  describe('submit readiness gate', () => {
    it('refuses to submit a screen where nothing is written', async () => {
      const editor = await createTestUser({ role: 'editor' });
      const screen = await screenWith([{ written: false, confirmed: false }, { written: false, confirmed: false }]);
      const result = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined, { acknowledgeIncomplete: true });
      expect(result).toEqual({ success: false, error: 'submit_blocked' });
      expect((await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } })).status).toBe('draft');
    });

    it('refuses an incomplete screen without acknowledgement', async () => {
      const editor = await createTestUser({ role: 'editor' });
      const screen = await screenWith([{ written: true, confirmed: true }, { written: true, confirmed: false }]);
      const result = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined);
      expect(result).toEqual({ success: false, error: 'submit_needs_ack' });
    });

    it('accepts an incomplete screen with acknowledgement', async () => {
      const editor = await createTestUser({ role: 'editor' });
      const screen = await screenWith([{ written: true, confirmed: true }, { written: true, confirmed: false }]);
      const result = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined, { acknowledgeIncomplete: true });
      expect(result).toMatchObject({ success: true, data: { status: 'review' } });
    });

    it('a code-first screen (no design) is complete without anchors and submits without acknowledgement', async () => {
      const editor = await createTestUser({ role: 'editor' });
      const screen = await screenWith([{ written: true, confirmed: false }]);
      await prisma.design.deleteMany({ where: { screenId: screen.id } });
      const result = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined);
      expect(result).toMatchObject({ success: true, data: { status: 'review' } });
    });

    it('accepts a complete screen without acknowledgement', async () => {
      const editor = await createTestUser({ role: 'editor' });
      const screen = await screenWith([{ written: true, confirmed: true }]);
      const result = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined);
      expect(result).toMatchObject({ success: true, data: { status: 'review' } });
    });

    it('does not gate approve/reject/reopen', async () => {
      const reviewer = await createTestUser({ role: 'reviewer' });
      const project = await createTestProject();
      const screen = await createTestScreen(project.id, { status: 'review' });
      const result = await transitionScreenStatusCore(actorFor(reviewer), screen.id, 'approve', undefined);
      expect(result).toMatchObject({ success: true, data: { status: 'approved' } });
    });

    // Readiness must be checked AFTER status, not before: a screen someone already moved out of
    // 'draft' (another submit, or a reviewer action) is a stale-transition case, not a readiness
    // one -- even when it's also incomplete. Reading readiness first would report submit_blocked/
    // submit_needs_ack instead of telling the caller its view of the screen is out of date.
    it('checks status before readiness: an incomplete screen already in review returns the stale-status message, not submit_needs_ack', async () => {
      const editor = await createTestUser({ role: 'editor' });
      const screen = await screenWith([{ written: true, confirmed: true }, { written: true, confirmed: false }]);
      await prisma.screen.update({ where: { id: screen.id }, data: { status: 'review' } }); // not 'draft'

      const result = await transitionScreenStatusCore(actorFor(editor), screen.id, 'submit', undefined);
      expect(result).toEqual({ success: false, error: 'This screen’s status has already changed. Reload and try again.' });
    });
  });
});
