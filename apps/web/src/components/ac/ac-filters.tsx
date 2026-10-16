'use client';

import { useSearchParams } from 'next/navigation';
import { usePathname, useRouter } from '@/i18n/navigation';
import { locTextOrAny } from '@screen-spec/shared';
import { NO_SECTION_FILTER, type AcFilter } from '@/lib/ac/ac-view';
import type { AcLabels, AcRuleRef } from './ac-types';

export function AcFilters({
  filter,
  sections,
  rules,
  extraNode,
  lang,
  labels,
}: {
  filter: AcFilter;
  sections: { id: string; label: string }[];
  rules: AcRuleRef[];
  /** The filtered node when it is not a rule (an item, via the spec panel's "View all"). */
  extraNode?: { id: string; label: string } | null;
  lang: string;
  labels: AcLabels;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();

  // The URL is the state: every change rewrites the query (keeping tab/design/…) so the link is shareable.
  function set(key: string, value: string) {
    const next = new URLSearchParams(search.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`${pathname}?${next.toString()}`);
  }
  function clear() {
    const next = new URLSearchParams(search.toString());
    for (const key of ['section', 'nodeId', 'status', 'verify']) next.delete(key);
    router.replace(`${pathname}?${next.toString()}`);
  }
  const active = Object.keys(filter).length > 0;

  const select = (key: string, label: string, value: string | undefined, options: [string, string][]) => (
    <label className="field text-xs text-ink-muted">
      {label}
      <select className="input input-sm" value={value ?? ''} onChange={(e) => set(key, e.target.value)}>
        <option value="">{labels.filterAll}</option>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="flex flex-wrap items-end gap-3">
      {select('section', labels.filterSection, filter.sectionId, [[NO_SECTION_FILTER, labels.noSection], ...sections.map((s): [string, string] => [s.id, s.label])])}
      {select('nodeId', labels.filterRule, filter.nodeId, [
        ...rules.map((r): [string, string] => [r.id, `${locTextOrAny(r.name, lang) || r.code} (${r.code})`]),
        ...(extraNode && !rules.some((r) => r.id === extraNode.id) ? [[extraNode.id, extraNode.label] as [string, string]] : []),
      ])}
      {select('status', labels.filterStatus, filter.status, [['suggested', labels.statusSuggested], ['confirmed', labels.statusConfirmed]])}
      {select('verify', labels.filterVerify, filter.verify, [['auto', labels.verifyAuto], ['manual', labels.verifyManual]])}
      {active && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={clear}>
          {labels.clearFilters}
        </button>
      )}
    </div>
  );
}
