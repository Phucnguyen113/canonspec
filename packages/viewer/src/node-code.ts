import type { SpecNode } from '@canonspec/shared';

// The code a reader sees for an item: the ID written in an imported spec (`B6`, `UI-6`) when it
// has one, else its badge number.
export function nodeCode(node: Pick<SpecNode, 'badge' | 'externalKey'>): string {
  return node.externalKey ? node.externalKey : String(node.badge);
}

/** The chip's classes: an original ID (`BR-12`) is wider than a number, so only it may grow into a pill;
 * a numbered chip stays the 18px circle the badge layout measures. */
export function badgeClass(node: Pick<SpecNode, 'externalKey'>): string {
  return node.externalKey ? 'sv-badge sv-badge-code' : 'sv-badge';
}
