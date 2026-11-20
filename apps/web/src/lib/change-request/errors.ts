import { BusinessError } from '@/lib/spec-write/errors';

export class ChangeRequestConflictError extends BusinessError {
  constructor(conflicts: { targetName: string; code: string }[]) {
    super(conflicts.map((c) => `already in ${c.code}: ${c.targetName}`).join('; '));
    this.name = 'ChangeRequestConflictError';
  }
}

export class MemberOfChangeRequestError extends BusinessError {
  constructor(code: string) {
    super(`This is part of ${code} -- change its status from the change request.`);
    this.name = 'MemberOfChangeRequestError';
  }
}

export class NeedsChangeRequestError extends BusinessError {
  constructor() {
    super('This was approved before -- reopen it (or add it to a change request) to change it.');
    this.name = 'NeedsChangeRequestError';
  }
}

export class ChangeRequestHasChangesError extends BusinessError {
  constructor(targetNames: string[]) {
    super(`Cannot cancel: changed since the change request started: ${targetNames.join(', ')}`);
    this.name = 'ChangeRequestHasChangesError';
  }
}

export class ChangeRequestNotFoundError extends BusinessError {
  constructor() {
    super('Change request not found.');
    this.name = 'ChangeRequestNotFoundError';
  }
}
