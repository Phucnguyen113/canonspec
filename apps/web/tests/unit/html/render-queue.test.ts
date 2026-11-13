// Layer 4 of the HTML design security model: one render at a time on the whole server, at most
// RENDER_QUEUE_MAX_WAITING more waiting; a full queue refuses with renderer_busy.
import { describe, expect, it } from 'vitest';
import { runRenderExclusive } from '@/lib/design-ingest/html/render-queue';
import { RENDER_QUEUE_MAX_WAITING } from '@/lib/design-ingest/html/limits';
import { IngestError } from '@/lib/design-ingest/errors';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('runRenderExclusive', () => {
  it('runs one turn at a time, in arrival order', async () => {
    const log: string[] = [];
    let running = 0;
    let maxRunning = 0;
    const gates = Array.from({ length: 1 + RENDER_QUEUE_MAX_WAITING }, deferred);
    const turns = gates.map((gate, i) =>
      runRenderExclusive(async () => {
        running++;
        maxRunning = Math.max(maxRunning, running);
        log.push(`start ${i}`);
        await gate.promise;
        log.push(`end ${i}`);
        running--;
        return i;
      }),
    );
    await tick();
    expect(log).toEqual(['start 0']);
    // Finish them out of order: a later gate opening early must not let its turn jump the queue.
    gates[2].resolve();
    gates[1].resolve();
    await tick();
    expect(log).toEqual(['start 0']);
    gates[0].resolve();
    gates[3].resolve();
    expect(await Promise.all(turns)).toEqual([0, 1, 2, 3]);
    expect(maxRunning).toBe(1);
    expect(log).toEqual(['start 0', 'end 0', 'start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
  });

  it(`refuses the turn after one running and ${RENDER_QUEUE_MAX_WAITING} waiting with renderer_busy`, async () => {
    const gate = deferred();
    const accepted = Array.from({ length: 1 + RENDER_QUEUE_MAX_WAITING }, () => runRenderExclusive(() => gate.promise));
    let ran = false;
    const refused = runRenderExclusive(async () => {
      ran = true;
    });
    await expect(refused).rejects.toBeInstanceOf(IngestError);
    await expect(refused).rejects.toMatchObject({ code: 'renderer_busy' });
    gate.resolve();
    await Promise.all(accepted);
    expect(ran).toBe(false);
  });

  it('admits new turns again once the queue drains', async () => {
    const gate = deferred();
    const accepted = Array.from({ length: 1 + RENDER_QUEUE_MAX_WAITING }, () => runRenderExclusive(() => gate.promise));
    gate.resolve();
    await Promise.all(accepted);
    await expect(runRenderExclusive(async () => 'again')).resolves.toBe('again');
  });

  it('passes the next turn on when one fails, and reports the failure to its caller', async () => {
    const gate = deferred();
    const failing = runRenderExclusive(async () => {
      await gate.promise;
      throw new Error('render crashed');
    });
    const next = runRenderExclusive(async () => 'next ran');
    gate.resolve();
    await expect(failing).rejects.toThrow('render crashed');
    await expect(next).resolves.toBe('next ran');
  });

  it('survives a turn that throws synchronously', async () => {
    const boom = runRenderExclusive((() => {
      throw new Error('sync boom');
    }) as () => Promise<never>);
    await expect(boom).rejects.toThrow('sync boom');
    await expect(runRenderExclusive(async () => 1)).resolves.toBe(1);
  });
});
