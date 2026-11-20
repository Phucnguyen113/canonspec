import { SUBMIT_BLOCKED_ERROR, SUBMIT_NEEDS_ACK_ERROR } from '@canonspec/shared';
import { BusinessError } from '@/lib/spec-write/errors';

export class ChangeRequestConflictError extends BusinessError {
  constructor(conflicts: { targetName: string; code: string }[]) {
    super(conflicts.map((c) => `already in ${c.code}: ${c.targetName}`).join('; '));
    this.name = 'ChangeRequestConflictError';
  }
}

const MEMBER_OF_CHANGE_REQUEST_TAIL = ' -- change its status from the change request.';
/** Matches the MemberOfChangeRequestError text (also behind a batch entry's `create[3]: ` prefix). */
export const MEMBER_OF_CHANGE_REQUEST_PATTERN = /This is part of CR-\d+ -- change its status from the change request\.$/;

/** UI-neutral: the app shows it too. mapCoreError adds the MCP tool to look at. */
export class MemberOfChangeRequestError extends BusinessError {
  constructor(code: string) {
    super(`This is part of ${code}${MEMBER_OF_CHANGE_REQUEST_TAIL}`);
    this.name = 'MemberOfChangeRequestError';
  }
}

export class NeedsChangeRequestError extends BusinessError {
  constructor() {
    // Raised for a draft (a submit): reopening does not apply, a change request does.
    super('This was approved before -- put it in a change request to submit it.');
    this.name = 'NeedsChangeRequestError';
  }
}

export class ChangeRequestHasChangesError extends BusinessError {
  constructor(targetNames: string[]) {
    super(`Cannot cancel: changed since the change request started: ${targetNames.join(', ')}`);
    this.name = 'ChangeRequestHasChangesError';
  }
}

/** A CR submit refused: one part per reason, each naming its members. Readiness parts start with the
 * same tokens as a screen submit (SUBMIT_BLOCKED_ERROR / SUBMIT_NEEDS_ACK_ERROR); pending members
 * (scope expansion not approved yet) come last. */
export class ChangeRequestSubmitError extends BusinessError {
  constructor(blocked: string[], needsAck: string[], pending: string[] = []) {
    const parts: string[] = [];
    if (blocked.length > 0) parts.push(`${SUBMIT_BLOCKED_ERROR}: ${blocked.join(', ')}`);
    if (needsAck.length > 0) parts.push(`${SUBMIT_NEEDS_ACK_ERROR}: ${needsAck.join(', ')}`);
    if (pending.length > 0) parts.push(`approve or remove pending members first: ${pending.join(', ')}`);
    super(parts.join('; '));
    this.name = 'ChangeRequestSubmitError';
  }
}

export class ChangeRequestNotFoundError extends BusinessError {
  constructor() {
    super('Change request not found.');
    this.name = 'ChangeRequestNotFoundError';
  }
}
