import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import { copyText, type CopyResult } from '@screen-spec/shared';
import { RefsContext } from './refs-context';
import { IconLink } from './spec-icons';

// How long "Copied" stays before the button reads "Copy link" again.
const COPIED_MS = 2000;

/**
 * Renders nothing unless the host gave the viewer an `itemLink` -- the export never does, so a
 * customer's file has no button that would hand out an app URL they cannot open.
 *
 * Pointer and click events stop here: the button sits inside the callout's drag handle and
 * inside clickable table rows, and neither should react to it.
 */
export function CopyLinkButton({ nodeId }: { nodeId: string }) {
  const ctx = useContext(RefsContext);
  const [result, setResult] = useState<CopyResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (result !== 'copied') return;
    const timer = setTimeout(() => setResult(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [result]);
  useEffect(() => {
    if (result === 'failed') inputRef.current?.select();
  }, [result]);
  // A different item in the same card: start over rather than show the old item's state.
  useEffect(() => setResult(null), [nodeId]);

  if (!ctx?.itemLink) return null;
  const link = ctx.itemLink(nodeId);
  const stop = (e: JSX.TargetedEvent<HTMLElement>) => e.stopPropagation();

  return (
    // aria-live: the label flipping to "Copied" is the only confirmation, so it has to be announced.
    <span className="sv-copy-link" aria-live="polite" onPointerDown={stop} onClick={stop} onKeyDown={stop}>
      <button
        type="button"
        className={`sv-copy-link-btn${result === 'copied' ? ' done' : ''}`}
        onClick={async () => setResult(await copyText(link, globalThis.navigator?.clipboard))}
      >
        <IconLink /> {result === 'copied' ? ctx.t.linkCopied : ctx.t.copyLink}
      </button>
      {result === 'failed' && (
        <label className="sv-copy-link-fallback">
          {ctx.t.copyLinkFailed}
          <input ref={inputRef} type="text" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
        </label>
      )}
    </span>
  );
}
