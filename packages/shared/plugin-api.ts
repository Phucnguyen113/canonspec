// Wire contract between the Figma plugin (apps/figma-plugin) and /api/plugin/* (apps/web), so
// the two cannot drift apart silently. Types and limits only -- the server validates with zod.
import type { DriftSummary } from './diff-snapshot';
import type { PluginBuildInfo } from './plugin-version';

export type { DriftSummary } from './diff-snapshot';

export const PLUGIN_ERROR_CODES = [
  'unauthorized',
  'forbidden',
  'not_found',
  'invalid_request',
  'screen_locked',
  'duplicate',
  'screen_code_taken',
  'pool_changed',
  'busy',
  'no_candidates',
  'image_size_mismatch',
  'image_too_large',
  'rate_limited',
  'internal',
] as const;
export type PluginErrorCode = (typeof PLUGIN_ERROR_CODES)[number];

export interface PluginErrorBody {
  error: { code: PluginErrorCode; message: string };
}

export interface PluginMe {
  id: string;
  name: string;
  role: string;
  /** The plugin build this server offers for download; null when none is built on the server. */
  latestPlugin: PluginBuildInfo | null;
}

export interface PluginProject {
  id: string;
  name: string;
}

export interface PluginScreen {
  id: string;
  /** Screen.screenId, e.g. "Ad_CL_001". */
  code: string;
  name: string;
  status: string;
}

export interface PluginDesignSummary {
  designId: string;
  label: string;
  screen: PluginScreen;
  /** FigmaSnapshot.frameNodeId -- the root actually resolved at import time. */
  frameNodeId: string;
  structureHash: string | null;
  visualHash: string | null;
  /** ISO timestamp; sent back as expectedPoolVersion. */
  poolVersion: string;
  driftSummary: DriftSummary | null;
}

export interface PluginPreviewResponse {
  summary: DriftSummary;
  poolVersion: string;
}

export type PluginCreateTarget = { screenId: string } | { newScreen: { code: string; name: string } };

export interface PluginCreateMeta {
  projectId: string;
  fileKey: string;
  frameNodeId: string;
  label: string;
  target: PluginCreateTarget;
}

export interface PluginCreateResponse {
  designId: string;
  screenId: string;
  candidateCount: number;
}

export interface PluginSyncMeta {
  expectedPoolVersion: string;
}

export interface PluginSyncResponse {
  bboxUpdated: number;
  rematchedToSuggested: number;
  stale: number;
  candidateCount: number;
  poolVersion: string;
}

export const PLUGIN_MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const PLUGIN_MAX_TREE_NODES = 20_000;
