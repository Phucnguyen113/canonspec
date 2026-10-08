// Protocol between the main thread (code.ts: reads the document, owns clientStorage) and the UI
// iframe (ui.ts: owns every network call). Requests that expect a reply carry a requestId.
import type { FrameHashes, PluginFrameNode } from '@screen-spec/shared/frame-hash';

export interface PluginSettings {
  /** Includes any base path, e.g. https://example.com/screen-spec */
  serverUrl: string;
  apiKey: string;
  /** Last project chosen per Figma file key. */
  projectByFile: Record<string, string>;
}

export interface SelectedFrame {
  id: string;
  name: string;
  width: number;
  height: number;
}

export type UiToMain =
  | { type: 'load-settings' }
  | { type: 'save-settings'; settings: PluginSettings }
  // Status check for the overview: answered frame by frame with `frame-checked`, then once with
  // `frames-checked`. `checkId` lets the UI drop answers for a load it has since replaced.
  | { type: 'check-frames'; requestId: string; checkId: string; frameNodeIds: string[] }
  | { type: 'read-frame'; requestId: string; frameNodeId: string; withImage: boolean }
  | { type: 'focus-frame'; frameNodeId: string }
  // The iframe cannot open a browser tab itself; figma.openExternal can.
  | { type: 'open-url'; url: string };

export interface FrameRead {
  type: 'frame-read';
  requestId: string;
  tree: PluginFrameNode | null;
  image: Uint8Array | null;
  error?: string;
}

export type MainToUi =
  | { type: 'settings'; settings: PluginSettings | null; fileKey: string | null }
  | { type: 'selection'; frames: SelectedFrame[]; skipped: number }
  | { type: 'frame-checked'; checkId: string; frameNodeId: string; hashes: FrameHashes | null; error?: string }
  | { type: 'frames-checked'; requestId: string }
  | FrameRead;
