'use client';

import { useEffect, useState } from 'react';
import { listFlowStepTargets, type FlowStepTargetScreen } from '@/lib/actions/flows';
import type { StepTargetInput } from '@/lib/spec-write/flows-core';

export type StepTargetPickerLabels = {
  searchScreen: string;
  pickDesign: string;
  anyDesign: string;
  noScreens: string;
  loading: string;
  cancel: string;
  confirm: string;
};

/** Picks the screen (and optionally one of its designs) a flow step points at. Fetches the
 * project's screens on mount -- it lives inside a Popover, so mount means "just opened". */
export function StepTargetPicker({
  projectId,
  labels,
  onPick,
  onCancel,
}: {
  projectId: string;
  labels: StepTargetPickerLabels;
  onPick: (target: StepTargetInput) => void;
  onCancel: () => void;
}) {
  const [screens, setScreens] = useState<FlowStepTargetScreen[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<FlowStepTargetScreen | null>(null);
  const [designId, setDesignId] = useState('');

  useEffect(() => {
    let alive = true;
    listFlowStepTargets(projectId).then((r) => {
      if (!alive) return;
      if (r.success) setScreens(r.data.screens);
      else setError(r.error);
    });
    return () => {
      alive = false;
    };
  }, [projectId]);

  const q = query.trim().toLowerCase();
  const matches = (screens ?? []).filter((s) => !q || s.screenId.toLowerCase().includes(q) || s.name.toLowerCase().includes(q));

  return (
    <div className="flex flex-col gap-2 p-2">
      <input
        className="input input-sm"
        placeholder={labels.searchScreen}
        aria-label={labels.searchScreen}
        value={query}
        autoFocus
        onChange={(e) => setQuery(e.target.value)}
      />
      {error ? (
        <p className="px-1 text-sm text-danger-text">{error}</p>
      ) : screens === null ? (
        <p className="px-1 text-sm text-ink-muted">{labels.loading}</p>
      ) : matches.length === 0 ? (
        <p className="px-1 text-sm text-ink-muted">{labels.noScreens}</p>
      ) : (
        <ul className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
          {matches.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                aria-pressed={selected?.id === s.id}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-2 ${selected?.id === s.id ? 'bg-surface-2' : ''}`}
                onClick={() => {
                  setSelected(s);
                  setDesignId('');
                }}
              >
                {s.thumbnail ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={s.thumbnail} alt="" loading="lazy" className="h-10 w-16 shrink-0 rounded border border-line object-cover" />
                ) : (
                  <span className="h-10 w-16 shrink-0 rounded border border-dashed border-line" />
                )}
                <span className="min-w-0">
                  <span className="block font-mono text-xs text-ink-muted">{s.screenId}</span>
                  <span className="block truncate">{s.name}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected && selected.designs.length > 0 && (
        <label className="field">
          {labels.pickDesign}
          <select className="input input-sm" value={designId} onChange={(e) => setDesignId(e.target.value)}>
            <option value="">{labels.anyDesign}</option>
            {selected.designs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
          {labels.cancel}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={!selected}
          onClick={() => selected && onPick({ kind: 'screen', screenId: selected.id, designId: designId || null })}
        >
          {labels.confirm}
        </button>
      </div>
    </div>
  );
}
