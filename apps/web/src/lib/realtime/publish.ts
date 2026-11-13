// Publishes a screen event on the Postgres `screen_events` channel. Called INSIDE the write's
// transaction: pg_notify is transactional, so listeners get nothing if the write rolls back.
// Relative imports only -- the standalone realtime process's tests import this file.
import { buildStoredEvent, type StoredScreenEvent } from './protocol';

/** Anything with a tagged-template `$executeRaw`: the prisma client or a transaction client. */
export interface RawExecutor {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<unknown>;
}

export async function publishScreenEvent(db: RawExecutor, event: StoredScreenEvent): Promise<void> {
  const payload = buildStoredEvent(event);
  await db.$executeRaw`SELECT pg_notify('screen_events', ${payload})`;
}

/**
 * Who made a write. An explicit `via` wins; otherwise the agent-API signals (a fingerprint gate
 * or `machineWrite`) mean 'agent'. A UI-only path that passes `expectedFingerprint` internally
 * (linkPlainRuleCodesCore) must pass `via: 'ui'`.
 */
export function viaOf(options: { expectedFingerprint?: string; machineWrite?: boolean; via?: 'ui' | 'agent' }): 'ui' | 'agent' {
  if (options.via) return options.via;
  return options.expectedFingerprint !== undefined || options.machineWrite ? 'agent' : 'ui';
}
