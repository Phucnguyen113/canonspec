import { CUSTOMER_SHARED_REF_LABEL, refKey, type SpecGraph, type SpecRefKind } from '@canonspec/shared';

/** How refs inside overview/flow/AC Markdown read in a customer file: the target's current label in
 * the export language, a broken ref's stored label, and never a shared spec's code or name. */
export function customerRefLabel(graph: SpecGraph, language: string) {
  return (kind: SpecRefKind, id: string, fallback: string): string => {
    if (kind === 'shared') return CUSTOMER_SHARED_REF_LABEL;
    return graph.describe(refKey(kind, id), language)?.label ?? fallback;
  };
}
