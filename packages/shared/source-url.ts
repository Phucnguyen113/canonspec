const HTTP_URL_RE = /^https?:\/\//i;

/**
 * Whether a URL may become an `href`: http(s) only. A stored URL can come from an agent or an old
 * row, and anything else (`javascript:`, `data:`) would run in the reader's page.
 */
export function isHttpUrl(url: string | null | undefined): url is string {
  return typeof url === 'string' && HTTP_URL_RE.test(url);
}

/** A line anchor as GitHub writes it: `L5` for one line, `L5-L7` for a range. */
export function sourceLines(lineStart: number, lineEnd: number): string {
  return lineStart === lineEnd ? `L${lineStart}` : `L${lineStart}-L${lineEnd}`;
}

/**
 * The GitHub-style link to lines of a source file at a commit; null when either is unknown.
 * GitHub renders a Markdown file, and the rendered page has no lines to jump to, so those ask for
 * the raw view (`?plain=1`).
 */
export function sourceUrl(args: { repoUrl: string | null; commit: string | null; path: string; lineStart: number; lineEnd: number }): string | null {
  const file = sourceFileUrl(args);
  if (file === null) return null;
  const plain = /\.(md|markdown)$/i.test(args.path) ? '?plain=1' : '';
  return `${file}${plain}#${sourceLines(args.lineStart, args.lineEnd)}`;
}

/** The same for a whole file, as GitHub shows it (a Markdown file rendered). */
export function sourceFileUrl({ repoUrl, commit, path }: { repoUrl: string | null; commit: string | null; path: string }): string | null {
  // The repo URL comes from a checkout's `origin`: anything but http(s) is not a safe or working href.
  if (!isHttpUrl(repoUrl) || !commit) return null;
  return `${repoUrl}/blob/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
