// Pure diff of two agent-spec contents (snapshot vs. current, or snapshot vs. snapshot).
// Same posture as loc-diff.ts/render-agent-spec.ts: no Prisma/node-API imports. Items,
// sections and designs are matched by id, so array order never matters; text is compared
// as resolved in ONE locale, so an edit in another language is not a visible change.
import {
  readingSpecJson,
  resolveLoc,
  type AgentSpecInput,
  type AgentSpecItem,
  type AgentSpecJsonItem,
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
    // `code`: the original ID of an imported item (`B6`), present only when it has one.
    removed: { id: string; badge: number; code?: string; name: string; sectionId?: string }[];
    changed: { id: string; badge: number; code?: string; name: string; fields: FieldChange[] }[];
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

const codeOf = (item: AgentSpecItem): { code?: string } => (item.externalKey ? { code: item.externalKey } : {});
/** How the Markdown names an item: its original ID when imported (`B6`), else `#badge`. */
const titleOf = (i: { badge: number; code?: string }) => i.code ?? `#${i.badge}`;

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
  return { ...out, ...readingSpecJson(spec, locale, languages) };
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
    // Reading layer: '' when nothing is written in any language.
    for (const field of ['facts', 'gaps'] as const) {
      pushIfChanged(fields, `spec.${field}`, resolveLoc(before.spec[field] ?? {}, locale, '', langs).text, resolveLoc(after.spec[field] ?? {}, locale, '', langs).text);
    }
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
      items.changed.push({ id: item.id, badge: item.badge, ...codeOf(item), name: resolveLoc(item.name, locale, '', langs).text, fields });
    }
  }
  for (const item of [...before.items].sort(byBadgeThenId)) {
    if (afterItems.has(item.id)) continue;
    items.removed.push({
      id: item.id,
      badge: item.badge,
      ...codeOf(item),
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

// What diff_screen_spec returns: the pure diff plus the baseline it was taken against, with
// added items rendered in full (as get_screen_spec shows them) and a url on added/changed ones.
export interface DiffScreenSpecResult {
  baseline: { fingerprint: string; createdAt: string; pinned: boolean };
  currentFingerprint: string;
  unchanged: boolean;
  note?: string;
  screen: FieldChange[];
  sections: AgentSpecDiff['sections'];
  designs: AgentSpecDiff['designs'];
  items: {
    added: (AgentSpecJsonItem & { url?: string })[];
    removed: AgentSpecDiff['items']['removed'];
    changed: (AgentSpecDiff['items']['changed'][number] & { url?: string })[];
  };
  counts: AgentSpecDiff['counts'];
}

/** Fields printed as Before / After blocks (Markdown text). */
const BLOCK_FIELDS = new Set(['spec.logic', 'spec.facts', 'spec.gaps']);
const fmt = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v ?? null));

function fieldLines(fields: FieldChange[]): string[] {
  const out: string[] = [];
  for (const f of fields) {
    const multiline = BLOCK_FIELDS.has(f.field) || [f.before, f.after].some((v) => typeof v === 'string' && v.includes('\n'));
    if (multiline) {
      out.push(`- ${f.field}:`, '', 'Before:', '```', fmt(f.before), '```', '', 'After:', '```', fmt(f.after), '```');
    } else {
      out.push(`- ${f.field}: ${fmt(f.before)} → ${fmt(f.after)}`);
    }
  }
  return out;
}

export function renderAgentSpecDiffMarkdown(result: DiffScreenSpecResult, screen: { screenCode: string; name: string }): string {
  const lines: string[] = [
    `# Changes to ${screen.screenCode} — ${screen.name}`,
    '',
    `Baseline: ${result.baseline.fingerprint}${result.baseline.pinned ? ' (approved)' : ''}, ${result.baseline.createdAt}`,
    `Current fingerprint: ${result.currentFingerprint}`,
  ];
  const { sections, designs, items, counts } = result;
  const sectionsChanged = sections.added.length + sections.removed.length + sections.changed.length > 0;
  const designsChanged = designs.added.length + designs.removed.length > 0;
  const nothing =
    result.screen.length === 0 && !sectionsChanged && !designsChanged && counts.added + counts.removed + counts.changed === 0;
  if (nothing) {
    lines.push('', 'No changes.');
    if (result.note) lines.push('', result.note);
    return lines.join('\n');
  }
  if (result.note) lines.push('', result.note);
  if (result.screen.length) lines.push('', '## Screen', ...fieldLines(result.screen));
  if (sectionsChanged) {
    lines.push('', '## Sections');
    for (const s of sections.added) lines.push(`- added ${s.code}: ${s.name}`);
    for (const s of sections.removed) lines.push(`- removed ${s.code}: ${s.name}`);
    for (const s of sections.changed) lines.push(`- changed ${s.code}: ${s.name}`, ...fieldLines(s.fields).map((l) => `  ${l}`));
  }
  if (designsChanged) {
    lines.push('', '## Designs');
    for (const d of designs.added) lines.push(`- added: ${d.label}`);
    for (const d of designs.removed) lines.push(`- removed: ${d.label}`);
  }
  if (items.added.length) {
    lines.push('', '## Added');
    for (const i of items.added) {
      lines.push('', `### ${titleOf(i)} ${i.itemType} — ${i.name}`, '');
      lines.push(`- Status: ${i.status}`);
      if (i.url) lines.push(`- Link: ${i.url}`);
      if (i.sectionId) lines.push(`- Section: \`${i.sectionId}\``);
      if (i.designId) lines.push(`- Design: \`${i.designId}\``);
      if (!i.spec) {
        lines.push('- Spec: unspecified');
      } else {
        lines.push(`- Required: ${i.spec.required ? 'yes' : 'no'}`);
        lines.push(`- Min: ${i.spec.min ?? '—'}`);
        lines.push(`- Max: ${i.spec.max ?? '—'}`);
        lines.push(`- Default: ${i.spec.default ?? '—'}`);
        lines.push(`- Format placeholder: ${i.spec.formatPlaceholder ?? '—'}`);
        lines.push('', 'Logic:', '', i.spec.logic);
        if (i.spec.facts) lines.push('', 'Facts:', '', i.spec.facts);
        if (i.spec.gaps) lines.push('', 'Spec gap:', '', i.spec.gaps);
      }
    }
  }
  if (items.removed.length) {
    lines.push('', '## Removed');
    for (const i of items.removed) lines.push(`- ${titleOf(i)} ${i.name} (${i.id})`);
  }
  if (items.changed.length) {
    lines.push('', '## Changed');
    for (const i of items.changed) {
      lines.push('', `### ${titleOf(i)} ${i.name}${i.url ? ` ${i.url}` : ''}`, ...fieldLines(i.fields));
    }
  }
  return lines.join('\n');
}
