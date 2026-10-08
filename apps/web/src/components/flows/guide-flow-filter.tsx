'use client';

import { useState, type ReactNode } from 'react';

export interface GuideFilterFlow {
  id: string;
  actorIds: string[];
  /** The flow's card, rendered on the server. */
  card: ReactNode;
}

/** "Bạn làm phần nào?": actor chips that narrow the guide's flow list to the flows where that
 * actor acts. The cards are server-rendered and only shown or left out here, so the filter adds
 * no data of its own. The initial selection comes from `?actor=` -- an `@actor` ref opens this
 * page already filtered -- and a chip click writes it back with replaceState, which keeps the
 * filtered view shareable without a server round trip. An unknown actor id selects nothing. */
export function GuideFlowFilter({
  actors,
  flows,
  initialActorId,
  labels,
}: {
  actors: { id: string; label: string }[];
  flows: GuideFilterFlow[];
  initialActorId: string | null;
  labels: { whichPart: string; allActors: string; noMatch: string };
}) {
  const known = (id: string | null) => (id && actors.some((a) => a.id === id) ? id : null);
  const [selected, setSelected] = useState<string | null>(known(initialActorId));

  const select = (id: string | null) => {
    setSelected(id);
    try {
      const url = new URL(window.location.href);
      if (id) url.searchParams.set('actor', id);
      else url.searchParams.delete('actor');
      window.history.replaceState(null, '', url.toString());
    } catch {
      // The filter still works without the URL in sync.
    }
  };

  const visible = selected ? flows.filter((f) => f.actorIds.includes(selected)) : flows;

  return (
    <div className="flex flex-col gap-4">
      {actors.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-ink-muted">{labels.whichPart}</span>
          <button
            type="button"
            aria-pressed={selected === null}
            className={`tag cursor-pointer ${selected === null ? 'tag-accent' : 'tag-neutral'}`}
            onClick={() => select(null)}
          >
            {labels.allActors}
          </button>
          {actors.map((a) => (
            <button
              key={a.id}
              type="button"
              aria-pressed={selected === a.id}
              className={`tag cursor-pointer ${selected === a.id ? 'tag-accent' : 'tag-neutral'}`}
              onClick={() => select(a.id)}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
      {visible.length === 0 ? (
        <p className="empty-state">{labels.noMatch}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {visible.map((f) => (
            <li key={f.id}>{f.card}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
