'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Link, useRouter } from '@/i18n/navigation';
import { LocPreview, type LocPreviewLabels } from '@/components/loc-preview';
import { StatusBadge } from '@/components/ui/status-badge';
import { SourcePlaces } from '@/components/source-places';
import type { SourceFilePlaces } from '@/lib/reading/element-places';
import { useToast } from '@/components/ui/toast';
import { createFlow, deleteFlow, moveFlow } from '@/lib/actions/flows';
import { formatMessage } from '@/lib/format-message';
import type { FlowListRow } from '@/lib/flows/load-flows-page';

export function FlowList({
  projectId,
  rows,
  primaryLanguage,
  uiLanguage,
  canEdit,
  labels,
  locPreviewLabels,
  sources = {},
}: {
  projectId: string;
  rows: FlowListRow[];
  primaryLanguage: string;
  uiLanguage: string;
  canEdit: boolean;
  labels: Record<string, string>;
  locPreviewLabels: LocPreviewLabels;
  /** Flow id -> the source lines it comes from (an imported project only). */
  sources?: Record<string, SourceFilePlaces[]>;
}) {
  const router = useRouter();
  const toast = useToast();
  const tc = useTranslations('Common');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  /** Runs one server action with `busy` held; a thrown action never leaves it stuck. `keepBusy`
   * holds it past success (create navigates away, so the form stays locked until it does). */
  async function run<T>(fn: () => Promise<{ success: true; data: T } | { success: false; error: string }>, keepBusy = false): Promise<T | null> {
    setBusy(true);
    let ok = false;
    try {
      const r = await fn();
      if (!r.success) {
        toast(r.error, { tone: 'error' });
        return null;
      }
      ok = true;
      return r.data;
    } catch {
      toast(tc('errorGeneric'), { tone: 'error' });
      return null;
    } finally {
      if (!ok || !keepBusy) setBusy(false);
    }
  }

  async function move(id: string, direction: 'up' | 'down') {
    if ((await run(() => moveFlow(id, direction))) !== null) router.refresh();
  }

  async function remove(row: FlowListRow) {
    if (!window.confirm(formatMessage(labels.deleteConfirm, { code: row.code }))) return;
    if ((await run(() => deleteFlow(row.id))) !== null) router.refresh();
  }

  async function create() {
    if (!name.trim()) return;
    const created = await run(() => createFlow(projectId, { [primaryLanguage]: name.trim() }), true);
    if (created) router.push(`/projects/${projectId}/flows/${created.id}/edit`);
  }

  return (
    <div className="flex flex-col gap-4">
      {rows.length === 0 ? (
        <div className="empty-state">{labels.emptyFlows}</div>
      ) : (
        <div className="card overflow-x-auto px-4 py-2">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-ink-muted">
                <th className="py-2 pr-3">{labels.colCode}</th>
                <th className="py-2 pr-3">{labels.colName}</th>
                <th className="py-2 pr-3">{labels.colSteps}</th>
                <th className="py-2 pr-3">{labels.colStatus}</th>
                <th className="py-2 pr-3">{labels.colComplete}</th>
                <th className="py-2 pr-3">{labels.colCoverage}</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={row.id} className="border-t border-line">
                  <td className="py-2 pr-3 font-mono whitespace-nowrap">{row.code}</td>
                  <td className="py-2 pr-3">
                    <LocPreview loc={row.name} language={uiLanguage} primaryLanguage={primaryLanguage} labels={locPreviewLabels} />
                    <SourcePlaces files={sources[row.id]} className="mt-1" />
                  </td>
                  <td className="py-2 pr-3">{row.stepCount}</td>
                  <td className="py-2 pr-3">
                    <StatusBadge status={row.status} />
                  </td>
                  <td className="py-2 pr-3">
                    {row.completeness.written}/{row.completeness.total}
                  </td>
                  <td className="py-2 pr-3">
                    {row.coverage.languages.length === 0
                      ? '—'
                      : row.coverage.languages.map((l) => (
                          <span key={l.language} className="mr-2 whitespace-nowrap">
                            {l.language} {l.percent}%
                          </span>
                        ))}
                  </td>
                  <td className="py-2">
                    <div className="flex items-center justify-end gap-1">
                      <Link className="btn btn-sm btn-ghost" href={`/projects/${projectId}/flows/${row.id}`}>
                        {labels.view}
                      </Link>
                      {canEdit && (
                        <>
                          <Link className="btn btn-sm btn-ghost" href={`/projects/${projectId}/flows/${row.id}/edit`}>
                            {labels.edit}
                          </Link>
                          <button type="button" className="btn btn-sm btn-ghost" disabled={busy || i === 0} onClick={() => move(row.id, 'up')}>
                            {labels.moveUp}
                          </button>
                          <button type="button" className="btn btn-sm btn-ghost" disabled={busy || i === rows.length - 1} onClick={() => move(row.id, 'down')}>
                            {labels.moveDown}
                          </button>
                          <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => remove(row)}>
                            {labels.delete}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canEdit && (
        <form
          className="card flex flex-wrap items-center gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <span className="text-sm font-medium">{labels.newFlow}</span>
          <input className="input input-sm min-w-0 flex-1 sm:max-w-sm" placeholder={labels.newFlowName} aria-label={labels.newFlowName} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !name.trim()}>
            {labels.create}
          </button>
        </form>
      )}
    </div>
  );
}
