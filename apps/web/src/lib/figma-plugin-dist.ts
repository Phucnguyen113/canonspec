// The Figma plugin build this server offers (apps/figma-plugin/dist, written by its build script).
// Read on every request rather than cached: rebuilding the plugin on the server must show up
// without restarting the app. FIGMA_PLUGIN_DIST_DIR exists for the unit harness; production
// leaves it unset, which resolves to the monorepo's dist next to apps/web.
import 'server-only';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { PluginBuildInfo } from '@screen-spec/shared';
import { z } from 'zod';

/** What Figma's "Import plugin from manifest" needs; version.json stays on the server. */
export const PLUGIN_DIST_FILES = ['manifest.json', 'code.js', 'ui.html'] as const;

const buildInfoSchema = z.object({
  version: z.string().min(1),
  buildId: z.string().min(1),
  // The page formats it as a date; an unparseable one would throw while rendering.
  builtAt: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
});

export function pluginDistDir(): string {
  return process.env.FIGMA_PLUGIN_DIST_DIR || path.resolve(process.cwd(), '../figma-plugin/dist');
}

/** null when the plugin is not built here or version.json is unreadable. */
export async function readPluginBuildInfo(): Promise<PluginBuildInfo | null> {
  try {
    const raw = JSON.parse(await readFile(path.join(pluginDistDir(), 'version.json'), 'utf8'));
    return buildInfoSchema.parse(raw);
  } catch {
    return null;
  }
}

/** The build info and its files, or null when any of them is missing. */
export async function readPluginBundle(): Promise<{ info: PluginBuildInfo; files: Record<string, Uint8Array> } | null> {
  const info = await readPluginBuildInfo();
  if (!info) return null;
  try {
    const contents = await Promise.all(PLUGIN_DIST_FILES.map((name) => readFile(path.join(pluginDistDir(), name))));
    return { info, files: Object.fromEntries(PLUGIN_DIST_FILES.map((name, i) => [name, new Uint8Array(contents[i])])) };
  } catch {
    return null;
  }
}

/**
 * A packaged build is compiled against a placeholder origin (FIGMA_PLUGIN_SERVER_URL) because the
 * port is only known at runtime; the download swaps it for this server's origin. Only the three
 * shipped files change: version.json and the buildId stay as built.
 */
export function rebaseBundle(files: Record<string, Uint8Array>, fromOrigin: string, toOrigin: string): Record<string, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  return Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [name, encoder.encode(decoder.decode(bytes).split(fromOrigin).join(toOrigin))]),
  );
}
