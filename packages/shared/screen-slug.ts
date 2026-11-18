// Turns a screen's business id (Screen.screenId, e.g. "Ad_CL_001") into a filename for the
// project export bundle. Pure and fs-free -- see render-index-html.ts / zip-stream.ts for the
// rest of the DB-free half of the export.
//
// screenId is hand-typed by authors, so it is untrusted input on a path: a value like
// "../../etc/passwd" must not survive as a traversal once the bundle is extracted.

// Everything outside this set becomes '_'. Deliberately narrow: the resulting name has to
// survive a round trip through a zip archive and three filesystems, not just look nice.
const SAFE_CHARS = /[^A-Za-z0-9._-]+/g;

// Long enough for any real screen id, short enough to stay under the 255-byte name limit that
// ext4/APFS enforce once a '-2' collision suffix and the '.html' extension are appended.
const MAX_SLUG_LENGTH = 120;

export function toScreenSlug(screenId: string): string {
  const safe = screenId.replace(SAFE_CHARS, '_');
  // A run of dots reads as a parent-directory reference to an extractor; collapse before
  // trimming so '../..' cannot survive as '..' in the middle of the name.
  const singleDots = safe.replace(/\.{2,}/g, '.');
  // Leading separators would produce a hidden file (or a name most tools refuse); a trailing
  // dot is invalid on Windows.
  const trimmed = singleDots.replace(/^[._-]+/, '').replace(/\.+$/, '').slice(0, MAX_SLUG_LENGTH);
  return trimmed.length > 0 ? trimmed : 'screen';
}

export function assignScreenSlugs<T extends { screenId: string }>(screens: T[]): Array<T & { slug: string }> {
  const taken = new Set<string>();
  return screens.map((screen) => {
    const base = toScreenSlug(screen.screenId);
    let slug = base;
    let suffix = 2;
    // Compared case-insensitively: screenId is unique per project in Postgres, but extracting
    // the bundle on macOS or Windows lands every file in one case-insensitive directory, where
    // 'a_1.html' would silently overwrite 'A_1.html'.
    while (taken.has(slug.toLowerCase())) {
      slug = `${base}-${suffix}`;
      suffix += 1;
    }
    taken.add(slug.toLowerCase());
    return { ...screen, slug };
  });
}
