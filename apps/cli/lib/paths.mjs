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
    // Team mode: its presence is what makes this home a team server (`screen-spec serve`).
    teamFile: join(home, 'team.json'),
    caddy: join(home, 'caddy'),
    bin: join(home, 'bin'),
  };
}
