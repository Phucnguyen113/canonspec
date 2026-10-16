'use client';

import { useEffect, useRef, useState } from 'react';
import { buildAcTsv, copyText, locTextOrAny, type CopyResult } from '@screen-spec/shared';
import { groupAcBySection, type AcFilter } from '@/lib/ac/ac-view';
import { AcFilters } from './ac-filters';
import { AcFixture } from './ac-fixture';
import { AcRow } from './ac-row';
import { AcRuleChip } from './ac-rule-chip';
import type { AcLabels, AcRowData, AcRuleRef } from './ac-types';

const COPIED_MS = 2000;

function formatMessage(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce((acc, [key, value]) => acc.replaceAll(`{${key}}`, String(value)), template);
}

export function AcPanel({
  baseHref,
  filter,
  items,
  totalCount,
  fixture,
  uncoveredRules,
  allRules,
  lastEditedAt,
  sections,
  lang,
  locale,
  labels,
}: {
  /** Curate URL with `?tab=ac` and the non-AC params already applied; filter links append to it. */
  baseHref: string;
  filter: AcFilter;
  /** Already filtered, server order. */
  items: AcRowData[];
  totalCount: number;
  fixture: { body: string; updatedAt: string } | null;
  uncoveredRules: AcRuleRef[];
  allRules: AcRuleRef[];
  lastEditedAt: string | null;
  sections: { id: string; label: string }[];
  lang: string;
  locale: string;
  labels: AcLabels;
}) {
  // Internal page: codes on by default, like the board.
  const [showCodes, setShowCodes] = useState(true);
  const [copy, setCopy] = useState<CopyResult | null>(null);
  const [tsv, setTsv] = useState('');
  const areaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (copy !== 'copied') return;
    const timer = setTimeout(() => setCopy(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);
  useEffect(() => {
    if (copy === 'failed') areaRef.current?.select();
  }, [copy]);

  async function copyForQa() {
    const text = buildAcTsv(
      items.map((r) => ({
        code: r.code,
        rules: r.targets.map((t) => ({ name: locTextOrAny(t.name, lang), code: t.code })),
        given: r.given,
        when: r.when,
        then: r.then,
        verify: r.verify === 'auto' ? ('auto' as const) : ('manual' as const),
      })),
      { showCodes, headers: labels.tsvHeaders, verifyLabels: { auto: labels.verifyAuto, manual: labels.verifyManual } },
    );
    setTsv(text);
    setCopy(await copyText(text, navigator.clipboard));
  }

  const groups = groupAcBySection(items, sections, labels.noSection);
  const filterHref = (nodeId: string) => `${baseHref}${baseHref.includes('?') ? '&' : '?'}nodeId=${encodeURIComponent(nodeId)}`;

  return (
    <div className="flex flex-col gap-4">
      <AcFixture fixture={fixture} defaultOpen={totalCount === 0} labels={labels} />

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {uncoveredRules.length > 0 ? (
          <>
            <strong>{formatMessage(labels.uncoveredLine, { n: uncoveredRules.length })}</strong>
            {uncoveredRules.map((r) => (
              <AcRuleChip key={r.id} name={locTextOrAny(r.name, lang)} code={r.code} showCodes={showCodes} href={filterHref(r.id)} />
            ))}
          </>
        ) : (
          <span className="text-ink-muted">{labels.allCovered}</span>
        )}
        <label className="ml-auto inline-flex items-center gap-1.5 text-xs text-ink-muted">
          <input type="checkbox" checked={showCodes} onChange={(e) => setShowCodes(e.target.checked)} />
          {labels.showCodes}
        </label>
      </div>

      <AcFilters filter={filter} sections={sections} rules={allRules} lang={lang} labels={labels} />

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
        <span aria-live="polite">
          {formatMessage(labels.countLine, { shown: items.length, total: totalCount })}
          {lastEditedAt && (
            <>
              {' · '}
              <span suppressHydrationWarning>{formatMessage(labels.lastEdited, { time: new Date(lastEditedAt).toLocaleString(locale) })}</span>
            </>
          )}
        </span>
        <span aria-live="polite" className="inline-flex items-center gap-2">
          <button type="button" className="btn btn-sm btn-outline" onClick={copyForQa} disabled={items.length === 0}>
            {copy === 'copied' ? labels.copied : labels.copyForQa}
          </button>
        </span>
      </div>
      {copy === 'failed' && (
        <label className="field text-xs text-ink-muted">
          {labels.copyFailed}
          <textarea ref={areaRef} readOnly value={tsv} rows={6} onFocus={(e) => e.currentTarget.select()} className="input font-mono text-xs" />
        </label>
      )}

      {items.length === 0 ? (
        <p className="empty-state">{totalCount === 0 ? labels.empty : labels.noMatch}</p>
      ) : (
        groups.map((g) => (
          <section key={g.sectionId ?? 'none'}>
            <h2 className="mb-1 text-sm font-semibold">{g.label}</h2>
            <ul className="card divide-y divide-line">
              {g.items.map((row) => (
                <AcRow key={row.id} row={row} showCodes={showCodes} lang={lang} labels={labels} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
