// Prefixes a root-relative path with NEXT_PUBLIC_BASE_PATH for the raw string URLs Next's
// own basePath rewriting doesn't cover (next/link, next/image, and router.push get it
// automatically -- everything else, like a URL read out of the database, does not).
export function withBasePath(path: string): string {
  return `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}${path}`;
}
