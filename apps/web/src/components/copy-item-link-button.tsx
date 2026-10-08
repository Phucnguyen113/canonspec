'use client';

import { useEffect, useRef, useState } from 'react';
import { copyText, type CopyResult } from '@screen-spec/shared';

// How long "Copied" stays before the button reads "Copy link" again.
const COPIED_MS = 2000;

/**
 * The curate board's copy-link button (the viewer has its own, packages/viewer copy-link-button).
 * `path` is root-relative and already base-path-prefixed; the origin is added at click time so the
 * server render and the first client render agree.
 */
export function CopyItemLinkButton({
  path,
  labels,
}: {
  path: string;
  labels: { copy: string; copied: string; failed: string };
}) {
  const [result, setResult] = useState<CopyResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState(path);

  useEffect(() => {
    if (result !== 'copied') return;
    const timer = setTimeout(() => setResult(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [result]);
  useEffect(() => {
    if (result === 'failed') inputRef.current?.select();
  }, [result]);

  async function copy() {
    const absolute = new URL(path, window.location.origin).href;
    setLink(absolute);
    setResult(await copyText(absolute, navigator.clipboard));
  }

  return (
    // `contents` so the button and the fallback field lay out in the caller's flex row; the field
    // is order-last + full-width so it drops below the row. aria-live: the label flipping to
    // "Copied" is the only confirmation, so it has to be announced.
    <span aria-live="polite" className="contents">
      <button type="button" onClick={copy} className="btn btn-sm btn-ghost">
        {result === 'copied' ? labels.copied : labels.copy}
      </button>
      {result === 'failed' && (
        <label className="field order-last basis-full text-xs text-ink-muted">
          {labels.failed}
          <input
            ref={inputRef}
            type="text"
            readOnly
            value={link}
            onFocus={(e) => e.currentTarget.select()}
            className="input font-mono text-xs"
          />
        </label>
      )}
    </span>
  );
}
