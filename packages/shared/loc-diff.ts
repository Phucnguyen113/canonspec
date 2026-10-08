// Field-wise diff between two spec-item snapshots (Phase 6, 2026-08-13-audit-collaboration).
// Pure and network-free, same posture as completeness.ts. `SpecRevisionSnapshot` mirrors
// SpecRevision.data exactly -- keeping the two in sync is on the caller (apps/web), since a
// Json column can't enforce this at the DB level.
//
// Scalar/Loc field lists are read off the snapshot objects themselves (Object.keys), not
// hard-coded here, so a revision from before a future Spec field existed still diffs cleanly
// against one written after (plan.md risk: "Snapshot shape trôi khi Spec thêm field sau này").
import type { LocMap } from './loc-access';
import type { Loc, UiLocale } from './specbundle.schema';


// The two Loc-shaped fields in a snapshot -- diffed per-locale rather than as an opaque
// object, everything else is a plain scalar diff.
const LOC_FIELDS = new Set(['itemName', 'logic']);

export interface SpecRevisionSnapshot {
  itemName: LocMap;
  itemType: string;
  sectionId: string | null;
  status: string;
  // 'node' | 'screen'. Reclassifying an item changes nothing else in this snapshot, so
  // without this field a scope conversion writes a revision byte-identical to its
  // predecessor and the history panel renders "no changes" for it. Optional because
  // revisions written before this field existed have no key for it -- diffLevel reads keys
  // off the objects themselves for exactly this reason (see the header note).
  specScope?: string;
  spec: {
    required: boolean;
    min: string | null;
    max: string | null;
    default: string | null;
    formatPlaceholder: string | null;
    logic: LocMap;
  };
}

export interface ScalarFieldDiff {
  field: string; // e.g. 'itemType', 'sectionId', 'spec.required'
  before: unknown;
  after: unknown;
}

export interface LocFieldDiff {
  field: string; // e.g. 'itemName', 'spec.logic'
  locales: { locale: string; before: string; after: string }[]; // only languages that changed
}

export interface SpecRevisionDiff {
  scalarChanges: ScalarFieldDiff[];
  locChanges: LocFieldDiff[];
}

// Only ever reached for a field already known to carry one (LOC_FIELDS below), so "a plain
// object" is enough -- and it has to be, now that a project's languages are its own: probing for
// a vi/en/ja key would not recognise a value written only in Korean, and would report the whole
// field as unchanged rather than as a translation someone added.
function isLocLike(value: unknown): value is LocMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Diffs one flat object level (top-level fields, or the nested `spec` object) -- `prefix` is
// prepended to each field name so a `spec.*` diff and a top-level diff of the same field name
// (there are none today, but nothing stops it) never collide in the result.
function diffLevel(before: Record<string, unknown>, after: Record<string, unknown>, prefix: string): SpecRevisionDiff {
  const scalarChanges: ScalarFieldDiff[] = [];
  const locChanges: LocFieldDiff[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);

  for (const key of keys) {
    const field = prefix ? `${prefix}.${key}` : key;
    const beforeValue = before[key];
    const afterValue = after[key];

    if (LOC_FIELDS.has(key) && (isLocLike(beforeValue) || isLocLike(afterValue))) {
      const beforeLoc = (beforeValue as LocMap | undefined) ?? {};
      const afterLoc = (afterValue as LocMap | undefined) ?? {};
      // The union of what each side actually holds, not the project's current language list: a
      // revision records what was there at the time, and removing a language from the project
      // must not erase it from the history that captured it.
      const changedLocales = [...new Set([...Object.keys(beforeLoc), ...Object.keys(afterLoc)])].filter(
        (l) => (beforeLoc[l] ?? '') !== (afterLoc[l] ?? ''),
      );
      if (changedLocales.length > 0) {
        locChanges.push({
          field,
          locales: changedLocales.map((locale) => ({ locale, before: beforeLoc[locale] ?? '', after: afterLoc[locale] ?? '' })),
        });
      }
      continue;
    }

    // `spec` itself is recursed into by the caller, not diffed as an opaque scalar here.
    if (key === 'spec' && typeof beforeValue === 'object' && typeof afterValue === 'object') continue;

    if (beforeValue !== afterValue) {
      scalarChanges.push({ field, before: beforeValue, after: afterValue });
    }
  }

  return { scalarChanges, locChanges };
}

export function diffSpecRevisions(before: SpecRevisionSnapshot, after: SpecRevisionSnapshot): SpecRevisionDiff {
  const top = diffLevel(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>, '');
  const specLevel = diffLevel(
    (before.spec ?? {}) as unknown as Record<string, unknown>,
    (after.spec ?? {}) as unknown as Record<string, unknown>,
    'spec',
  );
  return {
    scalarChanges: [...top.scalarChanges, ...specLevel.scalarChanges],
    locChanges: [...top.locChanges, ...specLevel.locChanges],
  };
}
