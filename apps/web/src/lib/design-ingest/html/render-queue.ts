// One HTML render at a time on the whole server, with at most RENDER_QUEUE_MAX_WAITING more waiting
// in arrival order (spec §4 layer 4). A full queue refuses at once with renderer_busy rather than
// letting work pile up behind a slow render.
//
// In-process state, like lib/rate-limit.ts: prod is one Node process. Kept on globalThis so every
// bundle of this module that Next loads (route handlers, server actions, dev hot reloads) shares
// the one queue.
import { IngestError } from '../errors';
import { RENDER_QUEUE_MAX_WAITING } from './limits';

type QueueState = { running: boolean; waiting: (() => void)[] };

const KEY = Symbol.for('screen-spec.html-render-queue');
const globals = globalThis as typeof globalThis & { [KEY]?: QueueState };
const state: QueueState = (globals[KEY] ??= { running: false, waiting: [] });

export async function runRenderExclusive<T>(fn: () => Promise<T>): Promise<T> {
  if (state.running) {
    if (state.waiting.length >= RENDER_QUEUE_MAX_WAITING) {
      throw new IngestError('renderer_busy', 'The design renderer is busy with other designs. Try again in a minute.');
    }
    // The finishing turn hands its place straight to us, so `running` never drops in between.
    await new Promise<void>((resolve) => state.waiting.push(resolve));
  } else {
    state.running = true;
  }
  try {
    return await fn();
  } finally {
    const next = state.waiting.shift();
    if (next) next();
    else state.running = false;
  }
}
