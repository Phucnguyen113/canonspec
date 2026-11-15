// Stands in for Docker and Caddy in the team launcher tests (no real docker or caddy runs). Each
// call appends a line to <home>/stub-events, so a test can check what ran and in which order;
// a stop also notes whether this home's embedded Postgres was still up at that moment.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnLogged } from '../../lib/child.mjs';

export function teamStubs(paths) {
  const record = (line) => appendFileSync(join(paths.home, 'stub-events'), `${line}\n`);
  const postgres = () => (existsSync(join(paths.pgData, 'postmaster.pid')) ? 'postgres-up' : 'postgres-down');
  return {
    docker: () => ({ ok: true }),
    dockerRenderer: async (_paths, { image, port }) => {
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
