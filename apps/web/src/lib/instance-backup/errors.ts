// An operator-facing failure: the message already names the failed step and what to do next,
// so the CLI prints it as-is and exits non-zero without a stack trace.
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}
