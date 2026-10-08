// An operator-facing failure: the message already names the failed step and what to do next,
// so the CLI prints it as-is and exits non-zero without a stack trace.
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

// Runs one numbered step of an export/import and rethrows any failure as a BackupError whose
// message starts with that step's name. Building blocks already say what to do next; for any
// other error a generic retry hint is added. `after` is appended to every failure message.
export async function step<T>(name: string, fn: () => Promise<T>, after = ''): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const next = err instanceof BackupError ? '' : ' Fix the cause above and retry.';
    throw new BackupError(`${name} failed: ${msg}${next}${after}`);
  }
}
