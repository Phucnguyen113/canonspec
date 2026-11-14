import { homedir } from 'node:os';
import { join } from 'node:path';

export function screenSpecHome(env = process.env) {
  return env.SCREEN_SPEC_HOME || join(homedir(), '.screen-spec');
}

export function homePaths(home) {
  return {
    home,
    runtime: join(home, 'runtime'),
    pgData: join(home, 'pgdata'),
    uploads: join(home, 'uploads'),
    logs: join(home, 'logs'),
    browsers: join(home, 'browsers'),
    stateFile: join(home, 'server.json'),
    lockFile: join(home, 'launcher.lock'),
    rendererStatusFile: join(home, 'renderer-status'),
  };
}
