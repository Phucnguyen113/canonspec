// Pure helpers for the AC tab UI. No server-only imports: used by both the page and client panels.

import { AC_CONFLICT, AC_EMPTY_FIELD, AC_INVALID_INPUT, AC_TARGET_OUTSIDE_SCREEN } from './ac-errors';

export type AcFilter = {
  sectionId?: string;
  nodeId?: string;
  status?: 'suggested' | 'confirmed';
  verify?: 'auto' | 'manual';
};

/** Filter value that selects only the ACs without a section. */
export const NO_SECTION_FILTER = 'none';

/** Editors only; independent of review status. */
export function acPermissions(roles: ReadonlySet<string>): { canEdit: boolean } {
  // Deliberately not given the screen status: an approved screen still takes AC edits.
  return { canEdit: roles.has('editor') };
}

type SearchLike = URLSearchParams | Record<string, string | string[] | undefined>;

function first(search: SearchLike, key: string): string | undefined {
  const raw = search instanceof URLSearchParams ? search.get(key) : search[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value ? value : undefined;
}

/** Reads `section`, `nodeId`, `status`, `verify`; unknown values are dropped. */
export function parseAcFilter(search: SearchLike): AcFilter {
  const out: AcFilter = {};
  const section = first(search, 'section');
  const nodeId = first(search, 'nodeId');
  const status = first(search, 'status');
  const verify = first(search, 'verify');
  if (section) out.sectionId = section;
  if (nodeId) out.nodeId = nodeId;
  if (status === 'suggested' || status === 'confirmed') out.status = status;
  if (verify === 'auto' || verify === 'manual') out.verify = verify;
  return out;
}

type Filterable = { sectionId: string | null; status: string; verify: string; targetIds: string[] };

export function applyAcFilter<T extends Filterable>(items: readonly T[], filter: AcFilter): T[] {
  return items.filter((i) => {
    if (filter.sectionId !== undefined) {
      if (filter.sectionId === NO_SECTION_FILTER ? i.sectionId !== null : i.sectionId !== filter.sectionId) return false;
    }
    if (filter.nodeId && !i.targetIds.includes(filter.nodeId)) return false;
    if (filter.status && i.status !== filter.status) return false;
    if (filter.verify && i.verify !== filter.verify) return false;
    return true;
  });
}

/** Groups in section order; empty sections are skipped; no-section (and unknown section ids) last. */
export function groupAcBySection<T extends { sectionId: string | null }>(
  items: readonly T[],
  sections: readonly { id: string; label: string }[],
  noSectionLabel = '',
): { sectionId: string | null; label: string; items: T[] }[] {
  const known = new Set(sections.map((s) => s.id));
  const groups = sections
    .map((s) => ({ sectionId: s.id as string | null, label: s.label, items: items.filter((i) => i.sectionId === s.id) }))
    .filter((g) => g.items.length > 0);
  const rest = items.filter((i) => i.sectionId === null || !known.has(i.sectionId));
  if (rest.length > 0) groups.push({ sectionId: null, label: noSectionLabel, items: rest });
  return groups;
}

/**
 * The rows to list while one is being edited: that row stays in the group it was opened in, and
 * stays listed when a refresh filtered it out or deleted it (from the snapshot, at the end), so
 * its edit form never remounts and loses the draft. The live copy wins while it exists.
 */
export function pinEditingRow<T extends { id: string; sectionId: string | null }>(
  items: readonly T[],
  pinned: { row: T; sectionId: string | null } | null,
): readonly T[] {
  if (!pinned) return items;
  let found = false;
  const out = items.map((i) => {
    if (i.id !== pinned.row.id) return i;
    found = true;
    return { ...i, sectionId: pinned.sectionId };
  });
  if (!found) out.push({ ...pinned.row, sectionId: pinned.sectionId });
  return out;
}

/** Inserts `refMarkdown` at `caret` (clamped to the text); the returned caret sits right after it. */
export function insertRefAt(text: string, caret: number, refMarkdown: string): { text: string; caret: number } {
  const at = Math.min(Math.max(Number.isFinite(caret) ? caret : text.length, 0), text.length);
  return { text: text.slice(0, at) + refMarkdown + text.slice(at), caret: at + refMarkdown.length };
}

/** Maps an action's error token to the UI wording; unknown errors get the generic message. */
export function acErrorMessage(
  error: string,
  msgs: { conflict: string; target: string; empty: string; invalid: string; generic: string },
): string {
  switch (error) {
    case AC_CONFLICT:
      return msgs.conflict;
    case AC_TARGET_OUTSIDE_SCREEN:
      return msgs.target;
    case AC_EMPTY_FIELD:
      return msgs.empty;
    case AC_INVALID_INPUT:
      return msgs.invalid;
    default:
      return msgs.generic;
  }
}

/** The `expectedUpdatedAt` an edit form sends: the stamp from when it opened, so a change made
 * since then (seen via a later refresh) conflicts instead of being silently overwritten. */
export function expectedStamp(openedWith: string | undefined, current: string): string {
  return openedWith ?? current;
}

type FixtureCopy = { body: string; updatedAt: string };

/** The fixture an editor should open on: the copy this editor just saved wins until the
 * refreshed prop catches up, so reopening right after a save never conflicts with itself.
 * ISO stamps from the same clock compare correctly as strings. */
export function latestFixture(prop: FixtureCopy | null, saved: FixtureCopy | null): FixtureCopy | null {
  if (!prop) return saved;
  if (!saved) return prop;
  return saved.updatedAt > prop.updatedAt ? saved : prop;
}

export type AcNodeOption = { id: string; code: string; name: string; isRule: boolean };

/** Target choices from the screen's own nodes: rules first, then items; name-first label plus
 * code; `query` matches name or code, case-insensitively. */
export function targetOptions(nodes: readonly AcNodeOption[], query: string): (AcNodeOption & { label: string })[] {
  const q = query.trim().toLowerCase();
  const match = (n: AcNodeOption) => !q || n.name.toLowerCase().includes(q) || n.code.toLowerCase().includes(q);
  const withLabel = (n: AcNodeOption) => ({ ...n, label: `${n.name} ${n.code}`.trim() });
  return [...nodes.filter((n) => n.isRule && match(n)), ...nodes.filter((n) => !n.isRule && match(n))].map(withLabel);
}

/** The error wording subset of the AC labels, in the shape `acErrorMessage` takes. */
export function acErrorMsgs(l: { errConflict: string; errTarget: string; errEmpty: string; errInvalid: string; errGeneric: string }) {
  return { conflict: l.errConflict, target: l.errTarget, empty: l.errEmpty, invalid: l.errInvalid, generic: l.errGeneric };
}
