// Pure diff of two agent-spec contents (snapshot vs. current, or snapshot vs. snapshot).
// Same posture as loc-diff.ts/render-agent-spec.ts: no Prisma/node-API imports. Items,
// sections and designs are matched by id, so array order never matters; text is compared
// as resolved in ONE locale, so an edit in another language is not a visible change.
import {
  resolveLoc,
  type AgentSpecInput,
  type AgentSpecItem,
  type AgentSpecJsonSpec,
} from './render-agent-spec';
import type { SpecDetail, SpecSection } from './specbundle.schema';

export type AgentSpecContent = Omit<AgentSpecInput, 'generatedAt' | 'contentFingerprint'>;

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface AgentSpecDiff {
  screen: FieldChange[];
  sections: {
    added: { id: string; code: string; name: string }[];
    removed: { id: string; code: string; name: string }[];
    changed: { id: string; code: string; name: string; fields: FieldChange[] }[];
  };
  designs: { added: { id: string; label: string }[]; removed: { id: string; label: string }[] };
  items: {
    addedIds: string[];
    removed: { id: string; badge: number; name: string; sectionId?: string }[];
    changed: { id: string; badge: number; name: string; fields: FieldChange[] }[];
  };
  counts: { added: number; removed: number; changed: number };
  empty: boolean; // no change visible in this locale
}

// Key-order independent: snapshots round-trip through jsonb, which reorders object keys.
function sameValue(a: unknown, b: unknown): boolean {
  return deepEqual(a ?? null, b ?? null);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  if (ak.length !== Object.keys(bo).length) return false;
  return ak.every((k) => Object.prototype.hasOwnProperty.call(bo, k) && deepEqual(ao[k], bo[k]));
}

function pushIfChanged(out: FieldChange[], field: string, before: unknown, after: unknown): void {
  if (!sameValue(before, after)) out.push({ field, before: before ?? null, after: after ?? null });
}

const byBadgeThenId = (a: { badge: number; id: string }, b: { badge: number; id: string }) =>
  a.badge - b.badge || a.id.localeCompare(b.id);

function byId<T extends { id: string }>(list: T[]): Map<string, T> {
  return new Map(list.map((x) => [x.id, x]));
}

// Same shape buildAgentSpecJson produces for AgentSpecJsonSpec: only defined optionals present.
function resolveSpec(spec: SpecDetail, locale: string, languages: readonly string[]): AgentSpecJsonSpec {
  const resolved = resolveLoc(spec.logic, locale, '', languages);
  const out: AgentSpecJsonSpec = { required: spec.required, logic: resolved.text };
  if (spec.min !== undefined) out.min = spec.min;
  if (spec.max !== undefined) out.max = spec.max;
  if (spec.default !== undefined) out.default = spec.default;
  if (spec.formatPlaceholder !== undefined) out.formatPlaceholder = spec.formatPlaceholder;
  if (resolved.localeUsed) out.logicLocaleUsed = resolved.localeUsed;
  return out;
}

function diffItem(before: AgentSpecItem, after: AgentSpecItem, locale: string, langs: readonly string[]): FieldChange[] {
  const fields: FieldChange[] = [];
  pushIfChanged(fields, 'badge', before.badge, after.badge);
  pushIfChanged(fields, 'ruleNumber', before.ruleNumber, after.ruleNumber);
  pushIfChanged(fields, 'itemType', before.itemType, after.itemType);
  pushIfChanged(fields, 'name', resolveLoc(before.name, locale, '', langs).text, resolveLoc(after.name, locale, '', langs).text);
  pushIfChanged(fields, 'sectionId', before.sectionId, after.sectionId);
  pushIfChanged(fields, 'designId', before.designId, after.designId);
  pushIfChanged(fields, 'anchorStatus', before.anchorStatus, after.anchorStatus);
  pushIfChanged(fields, 'status', before.status, after.status);
  pushIfChanged(fields, 'specScope', before.specScope ?? 'node', after.specScope ?? 'node');
  pushIfChanged(fields, 'sharedSpecId', before.sharedSpecId, after.sharedSpecId);
  pushIfChanged(fields, 'figmaNodeId', before.figmaNodeId, after.figmaNodeId);
  pushIfChanged(fields, 'bbox', before.bbox, after.bbox);

  if (!before.spec || !after.spec) {
    const resolve = (s: SpecDetail | undefined) => (s ? resolveSpec(s, locale, langs) : null);
    if (before.spec || after.spec) fields.push({ field: 'spec', before: resolve(before.spec), after: resolve(after.spec) });
  } else {
    pushIfChanged(fields, 'spec.required', before.spec.required, after.spec.required);
    pushIfChanged(fields, 'spec.min', before.spec.min, after.spec.min);
    pushIfChanged(fields, 'spec.max', before.spec.max, after.spec.max);
    pushIfChanged(fields, 'spec.default', before.spec.default, after.spec.default);
    pushIfChanged(fields, 'spec.formatPlaceholder', before.spec.formatPlaceholder, after.spec.formatPlaceholder);
    pushIfChanged(
      fields,
      'spec.logic',
      resolveLoc(before.spec.logic, locale, '', langs).text,
      resolveLoc(after.spec.logic, locale, '', langs).text,
    );
  }
  return fields;
}

function diffSection(before: SpecSection, after: SpecSection, locale: string, langs: readonly string[]): FieldChange[] {
  const fields: FieldChange[] = [];
  pushIfChanged(fields, 'code', before.code, after.code);
  pushIfChanged(fields, 'name', resolveLoc(before.name, locale, '', langs).text, resolveLoc(after.name, locale, '', langs).text);
  pushIfChanged(fields, 'order', before.order, after.order);
  return fields;
}

export function diffAgentSpecInputs(before: AgentSpecContent, after: AgentSpecContent, locale: string): AgentSpecDiff {
  const langs = after.project.languages;
  const sectionName = (s: SpecSection) => resolveLoc(s.name, locale, '', langs).text;

  const screen: FieldChange[] = [];
  pushIfChanged(screen, 'name', before.screen.name, after.screen.name);
  pushIfChanged(screen, 'description', before.screen.description, after.screen.description);
  pushIfChanged(screen, 'status', before.screen.status, after.screen.status);

  const beforeSections = byId(before.sections);
  const afterSections = byId(after.sections);
  const sections: AgentSpecDiff['sections'] = { added: [], removed: [], changed: [] };
  for (const s of [...after.sections].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))) {
    const prev = beforeSections.get(s.id);
    if (!prev) {
      sections.added.push({ id: s.id, code: s.code, name: sectionName(s) });
      continue;
    }
    const fields = diffSection(prev, s, locale, langs);
    if (fields.length) sections.changed.push({ id: s.id, code: s.code, name: sectionName(s), fields });
  }
  for (const s of [...before.sections].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))) {
    if (!afterSections.has(s.id)) sections.removed.push({ id: s.id, code: s.code, name: sectionName(s) });
  }

  const beforeDesigns = byId(before.designs);
  const afterDesigns = byId(after.designs);
  const designs: AgentSpecDiff['designs'] = {
    added: after.designs.filter((d) => !beforeDesigns.has(d.id)).map((d) => ({ id: d.id, label: d.label })),
    removed: before.designs.filter((d) => !afterDesigns.has(d.id)).map((d) => ({ id: d.id, label: d.label })),
  };

  const beforeItems = byId(before.items);
  const afterItems = byId(after.items);
  const items: AgentSpecDiff['items'] = { addedIds: [], removed: [], changed: [] };
  for (const item of [...after.items].sort(byBadgeThenId)) {
    const prev = beforeItems.get(item.id);
    if (!prev) {
      items.addedIds.push(item.id);
      continue;
    }
    const fields = diffItem(prev, item, locale, langs);
    if (fields.length) {
      items.changed.push({ id: item.id, badge: item.badge, name: resolveLoc(item.name, locale, '', langs).text, fields });
    }
  }
  for (const item of [...before.items].sort(byBadgeThenId)) {
    if (afterItems.has(item.id)) continue;
    items.removed.push({
      id: item.id,
      badge: item.badge,
      name: resolveLoc(item.name, locale, '', langs).text,
      ...(item.sectionId !== undefined ? { sectionId: item.sectionId } : {}),
    });
  }

  const counts = { added: items.addedIds.length, removed: items.removed.length, changed: items.changed.length };
  const empty =
    screen.length === 0 &&
    sections.added.length === 0 &&
    sections.removed.length === 0 &&
    sections.changed.length === 0 &&
    designs.added.length === 0 &&
    designs.removed.length === 0 &&
    counts.added === 0 &&
    counts.removed === 0 &&
    counts.changed === 0;

  return { screen, sections, designs, items, counts, empty };
}
