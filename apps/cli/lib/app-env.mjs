// The environment of the two app children (Next and realtime), for local and team mode. Pure:
// it reads only its arguments and PATH/HOME from process.env. The children get exactly this
// (no inherited variables), so nothing from the launcher's own environment leaks into the app.
import { join } from 'node:path';

const LOOPBACK = '127.0.0.1';
// The plugin's build-time origin; the download route rebases it onto NEXTAUTH_URL's origin.
const PLUGIN_BUILD_ORIGIN = 'http://canonspec-origin.invalid';

// Strings only, and a variable that is unset (PATH or HOME) is left out rather than passed as
// "undefined".
function strings(env) {
  return Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
}

const WINDOWS_VARS = [
  'SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATHEXT',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'TEMP', 'TMP',
];

/**
 * The system variables every child needs: PATH and HOME, plus on Windows the ones Node's networking
 * and crypto and Chromium fail without (SystemRoot, the profile and temp folders). Unset ones are
 * left out.
 */
export function systemEnv({ env = process.env, platform = process.platform } = {}) {
  const names = platform === 'win32' ? ['PATH', ...WINDOWS_VARS] : ['PATH', 'HOME'];
  return strings(Object.fromEntries(names.filter((n) => env[n] !== undefined).map((n) => [n, env[n]])));
}

/**
 * `{ next, realtime }` env for the children. Local mode (`team` null): signed in through the UI
 * token, NEXTAUTH_URL on the front port. Team mode (`team` a TeamConfig): GitHub sign-in on
 * https://<domain>; never CANONSPEC_LOCAL or the UI token, and only Next gets the GitHub values.
 */
export function appEnvironment({ paths, distDir, secrets, ports, databaseUrl, team = null, system = systemEnv() }) {
  const shared = {
    ...system,
    NODE_ENV: 'production',
    HOSTNAME: LOOPBACK,
    DATABASE_URL: databaseUrl,
    // NEXTAUTH_URL must name the origin browsers reach Next on: the local sign-in route, Server
    // Actions and realtime's Origin check compare it with the Host header.
    NEXTAUTH_URL: team ? `https://${team.domain}` : `http://${LOOPBACK}:${ports.front}`,
    NEXTAUTH_SECRET: secrets.nextauthSecret,
    FIGMA_TOKEN_ENCRYPTION_KEY: secrets.figmaKey,
    ...(team ? {} : { CANONSPEC_LOCAL: '1' }),
    UPLOADS_DIR: paths.uploads,
    RENDERER_WS_URL: `ws://${LOOPBACK}:${ports.renderer}`,
    RENDERER_STATUS_FILE: paths.rendererStatusFile,
    FIGMA_PLUGIN_DIST_DIR: join(distDir, 'figma-plugin'),
    FIGMA_PLUGIN_BUILD_ORIGIN: PLUGIN_BUILD_ORIGIN,
    REALTIME_PORT: ports.realtime,
    // The proxy in front (Caddy, or the operator's nginx) terminates TLS and overwrites
    // X-Forwarded-Proto, so MCP may trust it for the domain.
    ...(team ? { MCP_ALLOWED_HOSTS: team.domain, MCP_TRUST_PROXY_HTTPS_HEADER: '1' } : {}),
  };
  const next = {
    ...shared,
    PORT: ports.next,
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: secrets.actionsKey,
    // The viewer bundle the HTML export inlines; the standalone app has no node_modules copy of it.
    CANONSPEC_VIEWER_IIFE: join(distDir, 'viewer', 'viewer.iife.js'),
    ...(team
      ? {
          GITHUB_CLIENT_ID: team.githubClientId,
          GITHUB_CLIENT_SECRET: team.githubClientSecret,
          ADMIN_GITHUB_LOGINS: team.adminLogins.join(','),
        }
      : {
          // Next alone signs browsers in (/api/local-session); realtime never needs it.
          CANONSPEC_UI_TOKEN: secrets.uiToken,
        }),
  };
  return { next: strings(next), realtime: strings(shared) };
}
