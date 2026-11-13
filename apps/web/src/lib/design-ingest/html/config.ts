// Deployment settings for HTML designs, read from the environment on every call so tests (and a
// restart-free env change in dev) see the current values.
//   HTML_DESIGN_ALLOWED_HOSTS      comma-separated hosts a design may load over https (exact match)
//   RENDERER_WS_URL                Playwright server in the renderer container
//   HTML_DESIGN_RENDER_TIMEOUT_MS  budget for one whole render pass
import { HOST } from './csp';
import { HTML_RENDER_TIMEOUT_MS } from './limits';

export const DEFAULT_ALLOWED_HOSTS: readonly string[] = [
  'cdn.tailwindcss.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
];

const DEFAULT_RENDERER_WS_URL = 'ws://127.0.0.1:3100';

export interface HtmlDesignConfig {
  allowedHosts: string[];
  rendererWsUrl: string;
  timeoutMs: number;
}

export function htmlDesignConfig(): HtmlDesignConfig {
  return {
    allowedHosts: allowedHosts(process.env.HTML_DESIGN_ALLOWED_HOSTS),
    rendererWsUrl: process.env.RENDERER_WS_URL?.trim() || DEFAULT_RENDERER_WS_URL,
    timeoutMs: timeoutMs(process.env.HTML_DESIGN_RENDER_TIMEOUT_MS),
  };
}

/** Entries already warned about, so a bad setting is logged once, not on every render. */
const warnedHosts = new Set<string>();

// Blank means "not configured", not "allow nothing": an env file usually carries the key empty.
// An entry that is not a plain host name (a wildcard, scheme, port, path or space) is dropped with a
// warning, so buildCsp never meets it; a list of only such entries allows no host at all.
function allowedHosts(raw: string | undefined): string[] {
  const entries = (raw ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  if (entries.length === 0) return [...DEFAULT_ALLOWED_HOSTS];
  return entries.filter((host) => {
    if (HOST.test(host)) return true;
    if (!warnedHosts.has(host)) {
      warnedHosts.add(host);
      console.warn(`[html-design] ignoring "${host}" in HTML_DESIGN_ALLOWED_HOSTS: expected a plain host name (no scheme, port, path or wildcard)`);
    }
    return false;
  });
}

function timeoutMs(raw: string | undefined): number {
  if (!raw?.trim()) return HTML_RENDER_TIMEOUT_MS;
  const value = Number(raw);
  if (Number.isInteger(value) && value > 0) return value;
  console.warn(`[html-design] ignoring HTML_DESIGN_RENDER_TIMEOUT_MS="${raw}": expected a positive integer`);
  return HTML_RENDER_TIMEOUT_MS;
}
