// Layer 2 of the HTML design security model (spec §4): the Content-Security-Policy put at the top
// of the page before Chromium loads it. Scripts, styles, fonts and images may come inline/data: or
// from the https allowlist; nothing else (no fetch/XHR/WebSocket, frames, objects, <base>, forms).
// A policy the file declares itself stays in place: the browser enforces both, so the result is
// never looser than this one.

// One DNS name, nothing that could end the directive or add a source (`;`, spaces, `*`, quotes).
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;

export function buildCsp(allowedHosts: readonly string[]): string {
  const sources = allowedHosts.map((host) => {
    if (!HOST.test(host)) throw new Error(`Cannot build the CSP: "${host}" is not a plain host name`);
    return ` https://${host.toLowerCase()}`;
  });
  const hosts = sources.join('');
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${hosts}`,
    `style-src 'unsafe-inline'${hosts}`,
    `font-src data:${hosts}`,
    `img-src data:${hosts}`,
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/** Puts the CSP <meta> right after the doctype (so the page keeps its standards mode), or at the
 * very start when there is none. Either way it precedes every element that could load something;
 * the parser moves it into <head>. */
export function injectCsp(html: string, csp: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">`;
  const at = afterDoctype(html);
  return html.slice(0, at) + meta + html.slice(at);
}

/** Index just past a leading `<!doctype …>` (behind an optional BOM, whitespace and comments), or
 * 0. A linear scan: a regex over repeated comments can backtrack on hostile input. */
function afterDoctype(html: string): number {
  let i = html.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (;;) {
    while (i < html.length && /\s/.test(html[i])) i++;
    if (!html.startsWith('<!--', i)) break;
    const end = html.indexOf('-->', i + 4);
    if (end === -1) return 0;
    i = end + 3;
  }
  const doctype = /<!doctype\b[^>]*>/iy;
  doctype.lastIndex = i;
  return doctype.test(html) ? doctype.lastIndex : 0;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
