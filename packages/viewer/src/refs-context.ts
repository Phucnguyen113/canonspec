import { createContext } from 'preact';
import type { SpecBundle } from '@canonspec/shared';
import type { ViewerLabels } from './i18n';

export interface RefsContextValue {
  bundle: SpecBundle;
  lang: string;
  // Whether chips and rule rows show their codes (BR-6, #12) after the name.
  showCodes: boolean;
  t: ViewerLabels;
  // Opens an item of THIS bundle: selects a hotspot, or scrolls to a business-logic item.
  openItem(nodeId: string): void;
  // How many peek bodies (popover or expanded block) this text sits inside. 0 on the page; at
  // MAX_PEEK_DEPTH (refs.ts) chips are plain -- no popover, no expansion -- and a click follows.
  peekDepth: number;
  // Like openItem, but remembers where the reader was so the "back" pill can return there.
  followFromPeek(nodeId: string): void;
  // The shareable app URL of an item (ViewerOptions.itemLink). Absent in the export, which
  // then shows no copy-link buttons.
  itemLink?: (nodeId: string) => string;
  // Draws Mermaid (ViewerOptions.mountDiagram). Absent in the export, which shows the code.
  mountDiagram?: (el: HTMLElement, source: string) => () => void;
}

export const RefsContext = createContext<RefsContextValue | null>(null);
