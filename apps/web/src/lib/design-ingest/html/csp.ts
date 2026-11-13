// Layer 2 of the HTML design security model (spec §4): the Content-Security-Policy put at the top
// of the page before Chromium loads it. Scripts, styles, fonts and images may come inline/data: or
// from the https allowlist; nothing else (no fetch/XHR/WebSocket, frames, objects, <base>, forms).
// A policy the file declares itself stays in place: the browser enforces both, so the result is
// never looser than this one.

// One DNS name, nothing that could end the directive or add a source (`;`, spaces, `*`, quotes).
export const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;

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

/** Puts the CSP <meta> right after a doctype that opens the page (behind only HTML whitespace),
 * so the page keeps its standards mode; otherwise at the very start. Either way it
 * precedes every element that could load something, and the parser places it in <head>.
 * Nothing else is skipped: the tokenizer ends comments in ways a simple scan gets wrong (`<!-->`,
 * `<!--->`, `--!>`), and a scan that misjudges one would put the meta after attacker content. A
 * page that puts a comment before its doctype only loses standards mode. */
export function injectCsp(html: string, csp: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">`;
  const at = afterDoctype(html);
  return html.slice(0, at) + meta + html.slice(at);
}

/** Index just past a `<!doctype …>` behind HTML whitespace only, or 0. Not behind a U+FEFF: in a
 * decoded string the tree builder takes it as body text, so a meta after it would land in <body>
 * (ignored). The decoder strips one BOM; a second one only costs standards mode here. */
function afterDoctype(html: string): number {
  const doctype = /[\t\n\f\r ]*<!doctype\b[^>]*>/iy;
  return doctype.test(html) ? doctype.lastIndex : 0;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
