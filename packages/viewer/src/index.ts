import { h, render } from 'preact';
import type { ReadFilter, SpecBundle } from '@canonspec/shared';
import { App } from './App';
import { injectStyles } from './styles';

export interface ViewerHandle {
  update(bundle: SpecBundle): void;
  unmount(): void;
}

export interface ViewerOptions {
  // Item to open on (a `?item=` deep-link). Applied once at mount; later update() calls keep
  // whatever the reader has since selected. Absent in the standalone export, which never has one.
  initialNodeId?: string;
  // The app's shareable URL for an item. When given, the item card, table rows and business-logic
  // items show a copy-link button; the export passes none, so a customer's file has no such button.
  itemLink?: (nodeId: string) => string;
  // Called when the reader selects or deselects an item (not at mount), so the host can mirror
  // it into the address bar.
  onActiveItemChange?: (nodeId: string | null) => void;
  // Open in Table instead of the bundle's own mode. Applied once at mount, like initialNodeId.
  initialMode?: 'table';
  // Table opens filtered to the cards with a stale / not-rewritten element.
  readFilter?: ReadFilter;
  // Draws a Mermaid diagram into `el`, which the host then owns, and returns the cleanup. The
  // library is the host's: bundled here it would be inlined into every export, which passes none
  // and shows the diagram's code.
  mountDiagram?: (el: HTMLElement, source: string) => () => void;
}

// The one entry point consumed outside this package -- by apps/web (Phase 5, imports the
// built ESM output) and by Phase 6's export template (loads the built IIFE, which exposes
// this as `SpecViewer.mountSpecViewer`). Keep this file's public surface in sync with
// ../types.d.ts, which hand-declares it for consumers that only import the compiled output.
export function mountSpecViewer(el: HTMLElement, bundle: SpecBundle, options: ViewerOptions = {}): ViewerHandle {
  injectStyles(el.ownerDocument ?? document);

  function draw(b: SpecBundle) {
    render(
      h(App, {
        bundle: b,
        initialNodeId: options.initialNodeId,
        itemLink: options.itemLink,
        onActiveItemChange: options.onActiveItemChange,
        initialMode: options.initialMode,
        readFilter: options.readFilter,
        mountDiagram: options.mountDiagram,
      }),
      el,
    );
  }

  draw(bundle);

  return {
    update: draw,
    unmount() {
      render(null, el);
    },
  };
}
