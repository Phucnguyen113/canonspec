import { createContext } from 'preact';
import type { SpecBundle } from '@screen-spec/shared';
import type { ViewerLabels } from './i18n';

export interface RefsContextValue {
  bundle: SpecBundle;
  lang: string;
  // Whether chips and rule rows show their codes (BR-6, #12) after the name.
  showCodes: boolean;
  t: ViewerLabels;
  // Opens an item of THIS bundle: selects a hotspot, or scrolls to a business-logic item.
  openItem(nodeId: string): void;
  // The shareable app URL of an item (ViewerOptions.itemLink). Absent in the export, which
  // then shows no copy-link buttons.
  itemLink?: (nodeId: string) => string;
}

export const RefsContext = createContext<RefsContextValue | null>(null);
