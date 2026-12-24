// Hand-written declaration for `package.json`'s "types" field -- apps/web imports this
// package's *built* dist output (see vite.config.ts's comment on why), not raw source, so
// there's no source .ts for the compiler to derive types from automatically. Keep this in
// sync with src/index.ts's actual exports; the surface is intentionally tiny.
import type { ReadFilter, SpecBundle } from '@canonspec/shared';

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

export declare function mountSpecViewer(el: HTMLElement, bundle: SpecBundle, options?: ViewerOptions): ViewerHandle;
