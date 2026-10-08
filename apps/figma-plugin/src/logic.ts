// Pure decisions behind the plugin UI, kept out of ui.ts so they can be tested without a DOM.
import type { FrameSyncStatus } from '@screen-spec/shared/frame-hash';
import type { DriftSummary } from '@screen-spec/shared/plugin-api';
import { formatPluginVersion, isPluginOutdated, type PluginBuildInfo } from '@screen-spec/shared/plugin-version';

export type DesignStatus = FrameSyncStatus | 'missing' | 'checking';
export type UpdatePlan = 'none' | 'sync' | 'preview';

/** Structure (or unknown) changes can move anchors, so they go through a preview; a visual-only
 * change leaves the pool as it is and only needs a new image. */
export function planUpdate(status: DesignStatus): UpdatePlan {
  switch (status) {
    case 'content_change':
    case 'unknown':
      return 'preview';
    // The visual hash does not cover every visual edit (corner radius, line height, rotation, vectors),
    // so an in-sync row can still hold a stale image. Equal structure means the pool is unchanged,
    // so a no-preview sync is safe.
    case 'visual_change':
    case 'in_sync':
      return 'sync';
    default:
      return 'none';
  }
}

export const STATUS_LABEL: Record<DesignStatus, string> = {
  checking: 'Checking…',
  in_sync: 'In sync',
  visual_change: 'Visual change',
  content_change: 'Content change',
  unknown: 'Unknown',
  missing: 'Missing from file',
};

export function formatPreview(summary: DriftSummary): string {
  const parts: string[] = [];
  if (summary.willGoStale) parts.push(`${summary.willGoStale} will go stale`);
  if (summary.moved) parts.push(`${summary.moved} will move`);
  if (summary.textChanged) parts.push(`${summary.textChanged} text changed`);
  if (summary.manualNeedsReview) parts.push(`${summary.manualNeedsReview} hand-drawn to review`);
  if (summary.newArea) parts.push(`${summary.newArea} new areas`);
  if (summary.frameResized) parts.push('frame resized');
  return parts.length > 0 ? `Anchors: ${parts.join(' · ')}` : 'No anchor is affected.';
}

// Server limits (app/api/plugin/designs/route.ts): code <= 100, name <= 200.
const CODE_MAX = 100;
const NAME_MAX = 200;

/** Frames are often named "[Ad_L_001] Login" or "Ad_CL_001| Table" -- the code is already there. */
export function newScreenDefaults(frameName: string): { code: string; name: string } {
  const trimmed = frameName.trim();
  const match = /^\[([^\]]+)\]\s*(.*)$/.exec(trimmed) ?? /^([A-Za-z0-9_-]+)\s*\|\s*(.+)$/.exec(trimmed);
  if (match && match[1].trim()) {
    return { code: match[1].trim().slice(0, CODE_MAX), name: (match[2].trim() || trimmed).slice(0, NAME_MAX) };
  }
  return { code: trimmed.slice(0, CODE_MAX), name: trimmed.slice(0, NAME_MAX) };
}

/** Working limit, to be replaced by the measured export maximum (README "To verify"). */
export const MAX_EXPORT_SIDE = 16_000;

export function exceedsExportLimit(width: number, height: number, scale = 2): boolean {
  return Math.ceil(width * scale) > MAX_EXPORT_SIDE || Math.ceil(height * scale) > MAX_EXPORT_SIDE;
}

const FRIENDLY: Record<string, string> = {
  screen_locked: 'This screen is approved. Reopen it in the app first.',
  duplicate: 'This frame is already a design of that screen.',
  screen_code_taken: 'That screen code is already used in this project.',
  image_too_large: 'The frame image is too large to upload (25 MB max).',
  image_size_mismatch: 'The exported image does not match the frame size. Try again.',
  no_candidates: 'Nothing in this frame can be anchored.',
  busy: 'Someone is updating this design right now. Try again in a moment.',
  network: 'Cannot reach the server. Check the server URL and your connection, then retry.',
};

export function friendlyError(code: string, fallback: string): string {
  return FRIENDLY[code] ?? fallback;
}

/** A load result is only valid while it is still the latest load for the same project. */
export function isCurrentLoad(started: { gen: number; projectId: string }, now: { gen: number; projectId: string }): boolean {
  return started.gen === now.gen && started.projectId === now.projectId;
}

/** A reload limited to `only` frames keeps a shown row's last status rather than hashing its frame
 * again; a row it never showed, or whose check a newer load cut off, is still checked. */
export function keepsStatus(row: { frameNodeId: string; status: DesignStatus }, shown: boolean, only: ReadonlySet<string> | null): boolean {
  return only !== null && shown && !only.has(row.frameNodeId) && row.status !== 'checking';
}

/** The project to open: the one saved for this file only while the key can still edit it
 * (access is per project and can be revoked), otherwise the first editable project. */
export function pickProjectId(saved: string | undefined, projects: ReadonlyArray<{ id: string }>): string {
  if (saved && projects.some((p) => p.id === saved)) return saved;
  return projects[0]?.id || '';
}

/** Banner text when the server offers a different build than the one running, else null. */
export function updateNotice(running: Pick<PluginBuildInfo, 'version' | 'buildId'>, latest: PluginBuildInfo | null): string | null {
  if (!latest || !isPluginOutdated(running.buildId, latest)) return null;
  return `A newer plugin is available: ${formatPluginVersion(latest)}. You are running ${formatPluginVersion(running)}.`;
}
