'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { withItemParam, type ReadFilter, type SpecBundle } from '@canonspec/shared';
import { mountSpecViewer, type ViewerHandle } from '@canonspec/viewer';
import { mountDiagram } from '@/lib/mermaid-diagram';

// Thin bridge between the Next/React page and the Preact-rendered engine -- mounts once
// into an owned div (Preact renders inside it, React never looks inside), then hands later
// bundle changes to the SAME instance via `update()` instead of unmount+remount, matching
// mountSpecViewer's contract (packages/viewer/src/index.ts).
export function ViewerMount({
  bundle,
  initialNodeId,
  initialMode,
  readFilter,
}: {
  bundle: SpecBundle;
  initialNodeId?: string;
  initialMode?: 'table';
  readFilter?: ReadFilter;
}) {
  const diagramError = useTranslations('SpecMarkdown')('diagramError');
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ViewerHandle | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    viewerRef.current = mountSpecViewer(containerRef.current, bundle, {
      initialNodeId,
      initialMode,
      readFilter,
      mountDiagram: (el, source) => mountDiagram(el, source, diagramError),
      // The viewer only ever holds exported items, and an exported item's link is this very page
      // (itemLinkTarget). location.pathname already carries the base path and locale.
      itemLink: (nodeId) => `${location.origin}${location.pathname}${withItemParam('', nodeId)}`,
      // replaceState, not pushState: Back should leave the screen, not step through every click.
      // Next's App Router (>= 14.1) picks a native replaceState up into useSearchParams.
      onActiveItemChange: (nodeId) =>
        window.history.replaceState(window.history.state, '', `${location.pathname}${withItemParam(location.search, nodeId)}`),
    });
    return () => {
      viewerRef.current?.unmount();
      viewerRef.current = null;
    };
    // Intentionally mount-once ([] deps) -- the effect below handles bundle changes via
    // update() so the viewer never needlessly unmounts/remounts (which would reset its
    // internal mode/lang/active-node state) just because the page re-rendered with a new
    // bundle reference, and initialNodeId, initialMode and readFilter only matter at mount (a new
    // locale is a new page).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    viewerRef.current?.update(bundle);
  }, [bundle]);

  // `sv-host-themed` tells the viewer's stylesheet it is running inside a themed host and
  // should follow the app's light/dark setting instead of its own pinned dark. The class
  // lives here rather than inside the viewer because only the host knows it is a host --
  // the same viewer build is also shipped as a standalone export, which must stay dark.
  return <div ref={containerRef} className="sv-host-themed" />;
}
