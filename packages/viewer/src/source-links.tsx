import type { JSX } from 'preact';
import { useContext, useState } from 'preact/hooks';
import type { ReadingMeta, ReadingPiece } from '@canonspec/shared';
import type { ViewerLabels } from './i18n';
import { RefsContext } from './refs-context';
import { cardMetaById, sourceRefs } from './source-refs';
import { IconSource } from './spec-icons';

// Links shown before "+n": a rule written from a dozen rows must not bury its own heading.
const SHOWN = 3;

/**
 * The places of the source an element was written from, each a link to its lines at the commit.
 * Nothing when no piece has a link.
 *
 * Pointer, click and key events stop here, as in CopyLinkButton: the links sit inside clickable
 * table rows, whose Enter handler would otherwise swallow the link's own.
 */
export function SourceLinks({ meta, pieces, t }: { meta: ReadingMeta; pieces: Record<string, ReadingPiece>; t: ViewerLabels }) {
  const [all, setAll] = useState(false);
  const refs = sourceRefs(meta, pieces);
  if (refs.length === 0) return null;
  const shown = all ? refs : refs.slice(0, SHOWN);
  const hidden = refs.length - shown.length;
  const stop = (e: JSX.TargetedEvent<HTMLElement>) => e.stopPropagation();
  return (
    <span className="sv-source-links" onPointerDown={stop} onClick={stop} onKeyDown={stop}>
      <IconSource />
      {shown.map((r) => (
        <a key={r.url} href={r.url} target="_blank" rel="noopener noreferrer" title={r.title} aria-label={t.openSource(r.title)}>
          {r.label}
        </a>
      ))}
      {hidden > 0 && (
        <button type="button" aria-label={t.moreSources(hidden)} title={t.moreSources(hidden)} onClick={() => setAll(true)}>
          +{hidden}
        </button>
      )}
    </span>
  );
}

/** The same links for an item or rule outside Table's cards (the callout card, the rules panel). */
export function ItemSourceLinks({ nodeId }: { nodeId: string }) {
  const ctx = useContext(RefsContext);
  const meta = ctx && cardMetaById(ctx.bundle, nodeId);
  if (!ctx || !meta) return null;
  // Keyed: another item in the same card starts with its extra links folded.
  return <SourceLinks key={nodeId} meta={meta} pieces={ctx.bundle.reading!.pieces} t={ctx.t} />;
}
