// The two halves of reading a Figma URL, kept here rather than inside the web app's
// server-only Figma client so both sides can share one implementation: the server parses a
// pasted URL to decide what to fetch, and the bulk-import row list parses the same URL in the
// browser to tell whether two rows point at the same frame. Duplicating the regex in a client
// component would let the two drift, and a drifted dedupe silently sends a second request for
// a frame the server is certain to reject.
//
// Both return null instead of throwing: the caller decides whether an unreadable URL is an
// error (the server action, which has a specific message per failure) or simply "can't compare
// this one" (the row list).

/** Figma file key inside a URL pathname, e.g. "/design/ABC123/My-File" -> "ABC123". */
export function figmaFileKeyOf(pathname: string): string | null {
  const match = pathname.match(/\/(?:design|file|proto)\/([a-zA-Z0-9]+)/);
  return match ? match[1] : null;
}

/** A `node-id` query value in the API's `:` form, e.g. "239-3454" -> "239:3454".
 * Already-colon-formatted ids pass through; anything else is unrecognized. */
export function normalizeFigmaNodeId(raw: string): string | null {
  const decoded = decodeURIComponent(raw);
  if (decoded.includes(':')) return decoded;
  const dashIndex = decoded.indexOf('-');
  if (dashIndex === -1) return null;
  return `${decoded.slice(0, dashIndex)}:${decoded.slice(dashIndex + 1)}`;
}

/** Stable `(fileKey, nodeId)` identity of a Figma frame URL, or null when the URL doesn't
 * carry both halves. Two URLs with the same key address the same frame, so exactly one of
 * them should ever be imported into a given screen. */
export function figmaFrameKey(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const fileKey = figmaFileKeyOf(parsed.pathname);
  const rawNodeId = parsed.searchParams.get('node-id');
  if (!fileKey || !rawNodeId) return null;

  const nodeId = normalizeFigmaNodeId(rawNodeId);
  return nodeId ? `${fileKey}:${nodeId}` : null;
}
