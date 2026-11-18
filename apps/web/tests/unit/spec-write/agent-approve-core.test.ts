import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { SUBMIT_BLOCKED_ERROR, SUBMIT_NEEDS_ACK_ERROR } from '@canonspec/shared';
import { APPROVE_AFTER_SUBMIT_FAILED, approveScreenByAgentCore } from '@/lib/spec-write/agent-approve-core';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { actorFor, createTestUser, screenWith } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('approveScreenByAgentCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  async function status(id: string) {
    return (await prisma.screen.findUniqueOrThrow({ where: { id } })).status;
  }

  it('draft -> approved in two agent events (submit, approve)', async () => {
    const admin = await createTestUser({ role: 'admin' });
    const screen = await screenWith([{ written: true, confirmed: true }]);
    const fp = (await screenFingerprint(screen.id))!;
    const result = await approveScreenByAgentCore(actorFor(admin), screen.id, { expectedFingerprint: fp });
    expect(result).toMatchObject({ success: true, data: { status: 'approved' } });
    const events = await prisma.reviewEvent.findMany({ where: { screenId: screen.id }, orderBy: { createdAt: 'asc' } });
    expect(events.map((e) => e.action)).toEqual(['submit', 'approve']);
    expect(events.every((e) => e.via === 'agent')).toBe(true);
  });

  it('an incomplete screen without ack is refused and stays draft', async () => {
    const admin = await createTestUser({ role: 'admin' });
    const screen = await screenWith([{ written: true, confirmed: false }]);
    const fp = (await screenFingerprint(screen.id))!;
    const result = await approveScreenByAgentCore(actorFor(admin), screen.id, { expectedFingerprint: fp });
    expect(result).toMatchObject({ success: false, error: SUBMIT_NEEDS_ACK_ERROR });
    expect(await status(screen.id)).toBe('draft');
  });

  it('an incomplete screen with ack is approved', async () => {
    const admin = await createTestUser({ role: 'admin' });
    const screen = await screenWith([{ written: true, confirmed: false }]);
    const fp = (await screenFingerprint(screen.id))!;
    const result = await approveScreenByAgentCore(actorFor(admin), screen.id, { expectedFingerprint: fp, acknowledgeIncomplete: true });
    expect(result).toMatchObject({ success: true, data: { status: 'approved' } });
  });

  it('a blocked screen is refused even with ack', async () => {
    const admin = await createTestUser({ role: 'admin' });
    const screen = await screenWith([{ written: false, confirmed: false }]);
    const fp = (await screenFingerprint(screen.id))!;
    const result = await approveScreenByAgentCore(actorFor(admin), screen.id, { expectedFingerprint: fp, acknowledgeIncomplete: true });
    expect(result).toMatchObject({ success: false, error: SUBMIT_BLOCKED_ERROR });
  });

  it('approve failing after submit reports it and leaves the screen in review', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const screen = await screenWith([{ written: true, confirmed: true }]);
    const fp = (await screenFingerprint(screen.id))!;
    const result = await approveScreenByAgentCore(actorFor(editor), screen.id, { expectedFingerprint: fp });
    expect(result).toMatchObject({ success: false, error: APPROVE_AFTER_SUBMIT_FAILED });
    expect(await status(screen.id)).toBe('review');
  });
});
