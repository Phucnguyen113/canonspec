'use client';

import { locTextOrAny, stripRefMarkdown } from '@screen-spec/shared';
import { AcRuleChip } from './ac-rule-chip';
import type { AcLabels, AcRowData } from './ac-types';

export function AcRow({ row, showCodes, lang, labels }: { row: AcRowData; showCodes: boolean; lang: string; labels: AcLabels }) {
  const [first, ...more] = row.targets;
  const moreTitle = more.map((t) => locTextOrAny(t.name, lang) || t.code).join('\n');
  const fields: [string, string][] = [
    [labels.given, row.given],
    [labels.when, row.when],
    [labels.then, row.then],
  ];
  return (
    <li className="px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-medium">{row.code}</span>
        {first ? (
          <>
            <AcRuleChip name={locTextOrAny(first.name, lang)} code={first.code} showCodes={showCodes} />
            {more.length > 0 && (
              <span className="tag tag-neutral tabular-nums" title={moreTitle}>
                +{more.length}
              </span>
            )}
          </>
        ) : (
          <span className="text-xs text-ink-faint">{labels.noTarget}</span>
        )}
        <span className="tag tag-neutral">{row.verify === 'auto' ? labels.verifyAuto : labels.verifyManual}</span>
        {row.status === 'suggested' && <span className="tag tag-warning">{labels.suggestedBadge}</span>}
      </div>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
        {fields.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-ink-muted">{label}</dt>
            <dd className="whitespace-pre-wrap break-words">{stripRefMarkdown(value)}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}
