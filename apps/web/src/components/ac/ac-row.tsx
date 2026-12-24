'use client';

import { locTextOrAny } from '@canonspec/shared';
import { SpecText } from '@/components/spec-text';
import { AcRuleChip } from './ac-rule-chip';
import { AcEditForm } from './ac-edit-form';
import type { AcNodeOption } from '@/lib/ac/ac-view';
import type { AcLabels, AcRowData } from './ac-types';

export type AcRowEdit = {
  screenId: string;
  sections: { id: string; label: string }[];
  nodes: AcNodeOption[];
  /** A filter is active: swaps act on the full section, so reordering is off. */
  reorderDisabled: boolean;
  editing: boolean;
  /** The row being edited no longer exists (deleted elsewhere). */
  deleted: boolean;
  busy: boolean;
  isFirst: boolean;
  isLast: boolean;
  onEdit: () => void;
  onClose: () => void;
  onConfirm: () => void;
  onMove: (direction: 'up' | 'down') => void;
  onDelete: () => void;
};

export function AcRow({
  row,
  showCodes,
  lang,
  labels,
  edit,
}: {
  row: AcRowData;
  showCodes: boolean;
  lang: string;
  labels: AcLabels;
  /** Present only for editors. */
  edit?: AcRowEdit;
}) {
  if (edit?.editing) {
    return (
      <li>
        <AcEditForm screenId={edit.screenId} row={row} sections={edit.sections} nodes={edit.nodes} lang={lang} labels={labels} onClose={edit.onClose} deleted={edit.deleted} />
      </li>
    );
  }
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
        {row.specChangedAt && (
          <span className="tag tag-warning" title={`${labels.specChangedTitle} ${row.specChangedAt.slice(0, 16).replace('T', ' ')}`}>
            {labels.specChanged}
          </span>
        )}
        {row.lastResult && (
          <span
            className={`tag ${row.lastResult.result === 'ng' ? 'tag-danger' : row.lastResult.result === 'ok' ? 'tag-accent' : 'tag-neutral'}`}
            title={[row.lastResult.testedAt?.slice(0, 10), row.lastResult.tester, row.lastResult.bugId, row.lastResult.note].filter(Boolean).join(' · ')}
          >
            {labels.result[row.lastResult.result] ?? row.lastResult.result}
            {row.lastResult.bugId ? ` ${row.lastResult.bugId}` : ''}
          </span>
        )}
        {edit && (
          <span className="ml-auto inline-flex flex-wrap items-center gap-1">
            {row.status === 'suggested' && (
              <button type="button" className="btn btn-sm btn-outline" disabled={edit.busy} onClick={edit.onConfirm} aria-label={`${labels.confirmOne} ${row.code}`}>
                ✓ {labels.confirmOne}
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" disabled={edit.busy || edit.reorderDisabled || edit.isFirst} onClick={() => edit.onMove('up')} aria-label={`${labels.moveUp} ${row.code}`} title={edit.reorderDisabled ? labels.reorderHint : labels.moveUp}>
              ↑
            </button>
            <button type="button" className="btn btn-sm btn-ghost" disabled={edit.busy || edit.reorderDisabled || edit.isLast} onClick={() => edit.onMove('down')} aria-label={`${labels.moveDown} ${row.code}`} title={edit.reorderDisabled ? labels.reorderHint : labels.moveDown}>
              ↓
            </button>
            <button type="button" className="btn btn-sm btn-ghost" disabled={edit.busy} onClick={edit.onEdit} aria-label={`${labels.editAc} ${row.code}`}>
              {labels.editAc}
            </button>
            <button type="button" className="btn btn-sm btn-ghost text-danger-text" disabled={edit.busy} onClick={edit.onDelete} aria-label={`${labels.deleteAc} ${row.code}`}>
              {labels.deleteAc}
            </button>
          </span>
        )}
      </div>
      <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        {fields.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-ink-muted">{label}</dt>
            <dd>
              <SpecText text={value} />
            </dd>
          </div>
        ))}
      </dl>
    </li>
  );
}
