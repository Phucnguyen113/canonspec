// Stands in for Docker and Caddy in the team launcher tests (no real docker or caddy runs). Each
// call appends a line to <home>/stub-events, so a test can check what ran and in which order;
// a stop also notes whether this home's embedded Postgres was still up at that moment.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnLogged } from '../../lib/child.mjs';

//
// Options: `caddyFails` makes ensureCaddy reject (as a failed download does); the renderer's
// "pull" then finishes just after that, before the launcher's cleanup is through, and the renderer runs a real child process (as `docker run`
// does), so a renderer left running would keep the launcher's process alive.
export function teamStubs(paths, { caddyFails = false } = {}) {
  const record = (line) => appendFileSync(join(paths.home, 'stub-events'), `${line}\n`);
  const postgres = () => (existsSync(join(paths.pgData, 'postmaster.pid')) ? 'postgres-up' : 'postgres-down');
  let caddyFailed = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return {
    docker: () => ({ ok: true }),
    dockerRenderer: async (_paths, { image, port }) => {
      if (caddyFails) {
        record('renderer:pull');
        // Done right after the failure, while the launcher is still cleaning up.
        while (!caddyFailed) await sleep(5);
        const proc = spawnLogged(paths, 'renderer', process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { PATH: process.env.PATH });
        record(`renderer:start ${image} ${port}`);
        return {
          exited: proc.exited,
          async stop() {
            record(`renderer:stop ${postgres()}`);
            await proc.stop();
          },
        };
      }
      record(`renderer:start ${image} ${port}`);
      writeFileSync(paths.rendererStatusFile, 'ready\n');
      return {
        exited: new Promise(() => {}),
        async stop() {
          record(`renderer:stop ${postgres()}`);
        },
      };
    },
    caddy: {
      async ensureCaddy() {
        record('caddy:ensure');
        if (caddyFails) {
          caddyFailed = true;
          throw new Error('Downloading Caddy failed: HTTP 503');
        }
        return process.execPath;
      },
      startCaddy(p, { binary, team }) {
        // A process that stays up until it is told to stop, like `caddy run`.
        const proc = spawnLogged(p, 'caddy', binary, ['-e', 'setInterval(() => {}, 1000)'], { PATH: process.env.PATH });
        record(`caddy:start ${team.domain} ${proc.child.pid}`);
        return {
          ...proc,
          async stop() {
            record(`caddy:stop ${postgres()}`);
            await proc.stop();
          },
        };
      },
    },
  };
}
