// Partial / outline views of an agent spec (2026-11-13-mcp-lookup-partial-diff, task 2). Pure,
// same posture as render-agent-spec.ts. The view only narrows WHAT is shown; counts, header and
// fingerprint always describe the whole screen.
import { parseRuleCodeQuery } from './item-code';
import { resolveLoc, type AgentSpecInput, type AgentSpecJsonItem, type AnchorState } from './render-agent-spec';

export interface AgentSpecViewRequest {
  outline?: boolean;
  sections?: string[];
  items?: (number | string)[];
}

export interface AgentSpecView {
  itemIds: Set<string> | null; // null = every item
  outline: boolean;
}

export interface AgentSpecOutlineItem {
  id: string;
  badge: number;
  code?: string;
  ruleCode?: string;
  itemType: string;
  name: string;
  nameLocaleUsed?: string;
  sectionId?: string;
  anchorStatus: AnchorState;
  status: string;
  specScope?: string;
  url?: string;
  hasSpec: boolean;
}

export function resolveAgentSpecView(
  input: AgentSpecInput,
  req: AgentSpecViewRequest,
  locale: string,
): { ok: true; view: AgentSpecView } | { ok: false; error: string } {
  const outline = req.outline === true;
  const wantedSections = req.sections ?? [];
  const wantedItems = req.items ?? [];
  if (wantedSections.length === 0 && wantedItems.length === 0) {
    return { ok: true, view: { itemIds: null, outline } };
  }

  const itemIds = new Set<string>();

  if (wantedSections.length > 0) {
    const sectionIds = new Set<string>();
    for (const wanted of wantedSections) {
      const section = input.sections.find((s) => s.id === wanted) ?? input.sections.find((s) => s.code === wanted);
      if (!section) {
        const available = input.sections
          .map((s) => `${s.code} (${resolveLoc(s.name, locale, '(untitled section)', input.project.languages).text})`)
          .join(', ');
        return { ok: false, error: `Unknown section "${wanted}". Available sections: ${available || '(none)'}.` };
      }
      sectionIds.add(section.id);
    }
    for (const item of input.items) {
      if (item.sectionId && sectionIds.has(item.sectionId)) itemIds.add(item.id);
    }
  }

  for (const wanted of wantedItems) {
    let matched: string[] = [];
    if (typeof wanted === 'string') {
      const byId = input.items.find((i) => i.id === wanted);
      if (byId) matched = [byId.id];
    }
    // The shown code first: an imported item's original ID (`B6`, `BR-3`), case-insensitive.
    if (matched.length === 0 && typeof wanted === 'string') {
      const key = wanted.trim().toLowerCase();
      if (key) matched = input.items.filter((i) => i.externalKey && i.externalKey.toLowerCase() === key).map((i) => i.id);
    }
    // The numeric fallbacks only cover items without an original ID: a keyed item's number is not shown.
    if (matched.length === 0 && typeof wanted === 'string') {
      const rule = parseRuleCodeQuery(wanted);
      if (rule !== null) matched = input.items.filter((i) => !i.externalKey && i.specScope === 'screen' && i.ruleNumber === rule).map((i) => i.id);
    }
    if (matched.length === 0) {
      const badge = typeof wanted === 'number' ? wanted : /^\d+$/.test(wanted) ? Number(wanted) : null;
      if (badge !== null) matched = input.items.filter((i) => !i.externalKey && i.badge === badge).map((i) => i.id);
    }
    if (matched.length === 0) {
      // A keyed item is named by its code, not its badge: say which code the number belongs to.
      const badge = typeof wanted === 'number' ? wanted : /^\d+$/.test(wanted) ? Number(wanted) : null;
      const keyedCodes = badge === null ? [] : input.items.filter((i) => i.externalKey && i.badge === badge).map((i) => `"${i.externalKey}"`);
      const hint = keyedCodes.length ? ` Item #${badge} was imported from a spec folder: pass its code ${keyedCodes.join(' or ')} instead.` : '';
      return {
        ok: false,
        error:
          `Unknown item "${wanted}".${hint} Pass a node id, the item's code (\`code\` in the JSON, e.g. B6, for an imported item), a badge number ` +
          '(items without a code) or a rule code like BR-3; call again with outline: true to list the items on this screen.',
      };
    }
    for (const id of matched) itemIds.add(id);
  }

  return { ok: true, view: { itemIds, outline } };
}

export function toOutlineItem(item: AgentSpecJsonItem & { url?: string }): AgentSpecOutlineItem {
  const out: AgentSpecOutlineItem = {
    id: item.id,
    badge: item.badge,
    itemType: item.itemType,
    name: item.name,
    anchorStatus: item.anchorStatus,
    status: item.status,
    hasSpec: item.spec !== undefined,
  };
  if (item.code) out.code = item.code;
  if (item.ruleCode) out.ruleCode = item.ruleCode;
  if (item.nameLocaleUsed) out.nameLocaleUsed = item.nameLocaleUsed;
  if (item.sectionId) out.sectionId = item.sectionId;
  if (item.specScope) out.specScope = item.specScope;
  if (item.url) out.url = item.url;
  return out;
}
