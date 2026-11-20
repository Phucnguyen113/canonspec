import { describe, expect, it } from 'vitest';
import {
  changeRequestCode,
  MEMBER_OF_CHANGE_REQUEST_PATTERN,
  memberLockKey,
  OPEN_CHANGE_REQUEST_STATUSES,
  parseChangeRequestCode,
  resolveChangeRequestAction,
} from '../change-request';

describe('change request code', () => {
  it('round-trips', () => {
    expect(changeRequestCode(12)).toBe('CR-12');
    expect(parseChangeRequestCode('cr-12')).toBe(12);
    expect(parseChangeRequestCode('CR-12')).toBe(12);
  });
  it('rejects bad codes', () => {
    expect(parseChangeRequestCode('CR-0')).toBeNull();
    expect(parseChangeRequestCode('CR-x')).toBeNull();
    expect(parseChangeRequestCode('CR-1.5')).toBeNull();
    expect(parseChangeRequestCode('12')).toBeNull();
  });
});

describe('memberLockKey', () => {
  it('joins kind and target', () => {
    expect(memberLockKey('screen', 'abc')).toBe('screen:abc');
  });
});

describe('resolveChangeRequestAction', () => {
  it('open statuses', () => {
    expect([...OPEN_CHANGE_REQUEST_STATUSES]).toEqual(['proposed', 'open', 'in_review']);
  });
  it('role failures', () => {
    expect(resolveChangeRequestAction('approve', ['editor'], 'in_review')).toEqual({ allowed: false, reason: 'role' });
    expect(resolveChangeRequestAction('cancel', [], 'open')).toEqual({ allowed: false, reason: 'role' });
  });
  it('status failures', () => {
    expect(resolveChangeRequestAction('approve', ['reviewer'], 'open')).toEqual({ allowed: false, reason: 'status' });
    expect(resolveChangeRequestAction('cancel', ['maintainer'], 'in_review')).toEqual({ allowed: false, reason: 'status' });
    expect(resolveChangeRequestAction('edit_text', ['editor'], 'approved')).toEqual({ allowed: false, reason: 'status' });
  });
  it('transitions', () => {
    expect(resolveChangeRequestAction('approve', ['reviewer'], 'in_review')).toEqual({ allowed: true, to: 'approved' });
    expect(resolveChangeRequestAction('reject', new Set(['reviewer']), 'in_review')).toEqual({ allowed: true, to: 'open' });
    expect(resolveChangeRequestAction('approve_scope', ['maintainer'], 'proposed')).toEqual({ allowed: true, to: 'open' });
    expect(resolveChangeRequestAction('submit', ['editor'], 'open')).toEqual({ allowed: true, to: 'in_review' });
    expect(resolveChangeRequestAction('cancel', ['maintainer'], 'proposed')).toEqual({ allowed: true, to: 'cancelled' });
  });
  it('no status change', () => {
    expect(resolveChangeRequestAction('edit_text', ['editor'], 'in_review')).toEqual({ allowed: true });
    expect(resolveChangeRequestAction('add_members', ['editor'], 'proposed')).toEqual({ allowed: true });
    expect(resolveChangeRequestAction('approve_expansion', ['maintainer'], 'open')).toEqual({ allowed: true });
    expect(resolveChangeRequestAction('create', ['editor'], 'approved')).toEqual({ allowed: true });
  });
});

describe('MEMBER_OF_CHANGE_REQUEST_PATTERN', () => {
  it('matches the MemberOfChangeRequestError text and captures the code', () => {
    const text = 'This is part of CR-12 -- change its status from the change request.';
    expect(text.match(MEMBER_OF_CHANGE_REQUEST_PATTERN)?.[1]).toBe('CR-12');
    expect(`create[3]: ${text}`.match(MEMBER_OF_CHANGE_REQUEST_PATTERN)?.[1]).toBe('CR-12');
    expect('something else.').not.toMatch(MEMBER_OF_CHANGE_REQUEST_PATTERN);
  });
});
