// Main thread: the only side that can read the document. It never talks to the server -- it
// answers the UI's requests for selection, frame trees and PNG exports, and keeps settings in
// figma.clientStorage (per user, per machine).
import { exceedsExportLimit, MAX_EXPORT_SIDE } from './logic';
import type { FrameRead, MainToUi, PluginSettings, SelectedFrame, UiToMain } from './messages';
import { resolveScreenRoot, type RootSourceNode } from './root';
import { diffIdSnapshots, formatIdSnapshotReport, takeIdSnapshot, type IdSnapshotEntry } from './snapshot';
import { hashFrame } from './check';
import { buildFrameTree, type SourceNode } from './tree';

const SETTINGS_KEY = 'xfs-settings-v1';

// Plugin code runs on Figma's own main thread; a macrotask break lets the editor repaint between
// chunks of a long read instead of freezing for its whole duration.
const yieldToFigma = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function post(msg: MainToUi): void {
  figma.ui.postMessage(msg);
}

function currentSelection(): { frames: SelectedFrame[]; skipped: number } {
  const frames = new Map<string, SelectedFrame>();
  let skipped = 0;
  for (const node of figma.currentPage.selection) {
    const root = resolveScreenRoot(node as unknown as RootSourceNode) as unknown as SceneNode | null;
    const box = root && 'absoluteBoundingBox' in root ? root.absoluteBoundingBox : null;
    if (!root || !box) {
      skipped++;
      continue;
    }
    frames.set(root.id, { id: root.id, name: root.name, width: box.width, height: box.height });
  }
  return { frames: [...frames.values()], skipped };
}

async function readFrame(frameNodeId: string, withImage: boolean): Promise<Omit<FrameRead, 'type' | 'requestId'>> {
  const node = await figma.getNodeByIdAsync(frameNodeId);
  if (!node || node.type === 'DOCUMENT' || node.type === 'PAGE') {
    return { tree: null, image: null, error: 'Frame not found in this file.' };
  }
  const scene = node as SceneNode;
  const box = 'absoluteBoundingBox' in scene ? scene.absoluteBoundingBox : null;
  if (!box) return { tree: null, image: null, error: 'Frame not found in this file.' };

  const tree = await buildFrameTree(scene as unknown as SourceNode, { pause: yieldToFigma });
  if (!withImage) return { tree, image: null };
  if (exceedsExportLimit(box.width, box.height)) {
    return { tree, image: null, error: `This frame is too large to export at 2x (max ${MAX_EXPORT_SIDE}px per side).` };
  }
  const image = await scene.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 2 }, useAbsoluteBounds: true });
  return { tree, image };
}

async function focusFrame(frameNodeId: string): Promise<void> {
  const node = await figma.getNodeByIdAsync(frameNodeId);
  if (!node || node.type === 'DOCUMENT' || node.type === 'PAGE') return;
  let page: BaseNode | null = node.parent;
  while (page && page.type !== 'PAGE') page = page.parent;
  if (page && page.type === 'PAGE' && page.id !== figma.currentPage.id) await figma.setCurrentPageAsync(page as PageNode);
  figma.viewport.scrollAndZoomIntoView([node as SceneNode]);
}

let settingsPosted = false;
/** The UI drops answers for any check but its latest, so an older check stops hashing. */
let latestCheckId = '';

async function handle(msg: UiToMain): Promise<void> {
  switch (msg.type) {
    case 'load-settings': {
      settingsPosted = false;
      const settings = ((await figma.clientStorage.getAsync(SETTINGS_KEY)) as PluginSettings | undefined) ?? null;
      // figma.fileKey exists only for private/development plugins with enablePrivatePluginApi.
      post({ type: 'settings', settings, fileKey: figma.fileKey ?? null });
      settingsPosted = true;
      post({ type: 'selection', ...currentSelection() });
      return;
    }
    case 'save-settings':
      await figma.clientStorage.setAsync(SETTINGS_KEY, msg.settings);
      return;
    case 'check-frames': {
      latestCheckId = msg.checkId;
      for (const frameNodeId of msg.frameNodeIds) {
        if (msg.checkId !== latestCheckId) break;
        try {
          const node = await figma.getNodeByIdAsync(frameNodeId);
          const found = node && node.type !== 'DOCUMENT' && node.type !== 'PAGE' ? (node as SceneNode) : null;
          const hashes = found ? await hashFrame(found as unknown as SourceNode, { pause: yieldToFigma }) : null;
          post({ type: 'frame-checked', checkId: msg.checkId, frameNodeId, hashes });
        } catch (error) {
          // One unreadable frame must not hold up the rest of the list.
          post({ type: 'frame-checked', checkId: msg.checkId, frameNodeId, hashes: null, error: error instanceof Error ? error.message : String(error) });
        }
        await yieldToFigma();
      }
      post({ type: 'frames-checked', requestId: msg.requestId });
      return;
    }
    case 'read-frame': {
      try {
        post({ type: 'frame-read', requestId: msg.requestId, ...(await readFrame(msg.frameNodeId, msg.withImage)) });
      } catch (error) {
        post({ type: 'frame-read', requestId: msg.requestId, tree: null, image: null, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    case 'focus-frame':
      await focusFrame(msg.frameNodeId);
      return;
    case 'open-url':
      if (/^https?:\/\//i.test(msg.url)) figma.openExternal(msg.url);
      return;
  }
}

/** Every request that expects a reply gets one even when reading the document throws; otherwise
 * the UI would sit on "Checking…" / "Loading…" forever. */
async function handleSafe(msg: UiToMain): Promise<void> {
  try {
    await handle(msg);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (msg.type === 'read-frame') {
      post({ type: 'frame-read', requestId: msg.requestId, tree: null, image: null, error: message });
    } else if (msg.type === 'check-frames') {
      post({ type: 'frames-checked', requestId: msg.requestId });
    } else if (msg.type === 'load-settings') {
      if (!settingsPosted) {
        let fileKey: string | null = null;
        try {
          fileKey = figma.fileKey ?? null;
        } catch {
          // fileKey unavailable; the UI shows its own banner for null.
        }
        post({ type: 'settings', settings: null, fileKey });
      } else {
        // Settings already went out; a second one would wipe them while the UI connects.
        post({ type: 'selection', frames: [], skipped: 0 });
      }
    } else {
      console.error(message);
    }
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function runIdSnapshot(): Promise<void> {
  try {
    const [frame] = currentSelection().frames;
    if (!frame) {
      figma.closePlugin('Select a frame first.');
      return;
    }
    const { tree } = await readFrame(frame.id, false);
    if (!tree) {
      figma.closePlugin('Frame not found.');
      return;
    }
    const storageKey = `xfs-id-snapshot:${frame.id}`;
    const next = takeIdSnapshot(tree);
    const previous = (await figma.clientStorage.getAsync(storageKey)) as IdSnapshotEntry[] | undefined;
    await figma.clientStorage.setAsync(storageKey, next);
    const report = previous
      ? formatIdSnapshotReport(diffIdSnapshots(previous, next))
      : `Baseline saved: ${next.length} nodes in "${frame.name}". Make the change, then run this command again.`;
    console.log(`[xfs] ${frame.name}\n${report}`);
    figma.showUI(`<pre style="font:11px/1.4 monospace;white-space:pre-wrap;margin:8px">${escapeHtml(report)}</pre>`, { width: 480, height: 400 });
  } catch (error) {
    // A failure must not leave a plugin with no UI and no way to close it.
    figma.closePlugin('Snapshot failed: ' + (error instanceof Error ? error.message : String(error)));
  }
}

if (figma.command === 'snapshot-ids') {
  void runIdSnapshot();
} else {
  // Hidden layers inside instances are dropped by extractNodes on the server anyway; not visiting
  // them is Figma's own recommended speed-up for reading instance-heavy files.
  figma.skipInvisibleInstanceChildren = true;
  figma.showUI(__html__, { width: 420, height: 640, themeColors: true });
  figma.on('selectionchange', () => post({ type: 'selection', ...currentSelection() }));
  figma.ui.onmessage = (msg: UiToMain) => {
    void handleSafe(msg);
  };
}
