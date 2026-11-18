import type { SpecRefTarget } from '@canonspec/shared';

export { toScreenSlug, assignScreenSlugs } from '@canonspec/shared';
import { toScreenSlug } from '@canonspec/shared';

// The single-screen download used to be named after the database id ("cmt9q....html") -- a
// customer receiving it could not tell which screen it was. Same slug rules as the ZIP entries.
export function screenExportFilename(screenCode: string): string {
  return `${toScreenSlug(screenCode)}.html`;
}

/** A flow page's filename stem. Same rules as a screen's: FL-xx is generated, but a code is still
 * a string from the database, and the bundle trusts no string on a path. Codes are unique per
 * project, so no collision suffix is needed. */
export function toFlowSlug(code: string): string {
  return toScreenSlug(code);
}

/** Where a ref leads inside a project export, relative to a page under screens/: a sibling screen
 * file, or a flow page under flows/. Only targets the reader can see and whose file made it into
 * the bundle get a link -- anything else stays a label, since a link to a missing file is worse
 * than no link. Actors have no page of their own in the bundle. */
export function exportRefHref(
  slugByScreenId: ReadonlyMap<string, string>,
  target: SpecRefTarget,
  flowSlugById?: ReadonlyMap<string, string>,
): string | undefined {
  if (target.kind === 'actor') return undefined;
  if (target.kind === 'flow') {
    const slug = flowSlugById?.get(target.id);
    return slug ? `../flows/${slug}.html` : undefined;
  }
  if (target.kind === 'shared' || !target.exported || !target.screenId) return undefined;
  const slug = slugByScreenId.get(target.screenId);
  if (!slug) return undefined;
  return target.kind === 'node' ? `./${slug}.html?item=${encodeURIComponent(target.id)}` : `./${slug}.html`;
}

/** exportRefHref answers relative to screens/. A flow page (flows/, a sibling directory) and the
 * index (the bundle root) need the same file from where they stand. */
export function rebaseExportHref(href: string, from: 'flows' | 'root'): string {
  if (href.startsWith('./')) return from === 'flows' ? `../screens/${href.slice(2)}` : `./screens/${href.slice(2)}`;
  if (href.startsWith('../')) return from === 'flows' ? href : `./${href.slice(3)}`;
  return href;
}
