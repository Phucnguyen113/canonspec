import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { BundleRefsOptions, SpecBundle, SpecDesign } from '@canonspec/shared';
import { buildBundle } from '@/lib/build-bundle';
import { designImagePath } from '@/lib/uploads-path';
import { loadProjectSpecGraph } from '@/lib/spec-graph/load-graph';
import { renderExportHtml, type ExportExtras, type ExportNav } from './render-html';

// process.cwd()-relative, not require.resolve('@canonspec/viewer/iife') -- keeps this file
// free of any require/import.meta resolution trick tied to a specific module system.
// Not traced by Next's file-tracing (it's a runtime fs.readFile on a computed path, invisible
// to static analysis), so the CLI's standalone build has no copy at that path: it ships the
// IIFE in its own dist/ and points CANONSPEC_VIEWER_IIFE at it (apps/cli/lib/app-env.mjs).
// Unset (from source), the path is the workspace package's build output as before.
const VIEWER_IIFE_PATH =
  process.env.CANONSPEC_VIEWER_IIFE || path.join(process.cwd(), 'node_modules', '@canonspec', 'viewer', 'dist', 'viewer.iife.js');

// Not a hard cap -- crossing it only adds a warning surfaced before download (see phase-06
// scope decision: v1 always inlines images as dataURI, no separate "ship image alongside"
// packaging mode).
const SIZE_BUDGET_BYTES = 5 * 1024 * 1024;

/** Refs for an exported file: always the customer audience.
 * Fails closed: without refs, buildBundle skips scrubSharedRefLabels and the file would ship raw
 * logic carrying shared-spec codes/names to a customer. So an unloadable graph aborts the export
 * (route -> error response, preview page -> caught, zip -> stream fails) instead of degrading. */
export async function customerRefs(projectId: string, hrefFor: BundleRefsOptions['hrefFor']): Promise<BundleRefsOptions> {
  const loaded = await loadProjectSpecGraph(projectId);
  if (!loaded) throw new Error(`Project ${projectId} not found -- cannot build a customer export`);
  return { graph: loaded.graph, languages: loaded.input.languages, audience: 'customer', hrefFor };
}

export interface ExportResult {
  html: string;
  sizeBytes: number;
  warnings: string[];
}

async function inlineDesignImages(designs: SpecDesign[], screenId: string): Promise<SpecDesign[]> {
  return Promise.all(
    designs.map(async (design) => {
      // design.id is the on-disk filename (see lib/actions/figma-import.ts) -- imageUrl is the
      // app's HTTP route path and isn't usable as a filesystem path.
      // Reads the same on-disk PNG the background route serves (designImagePath honours
      // UPLOADS_DIR, which the CLI sets) instead of round-tripping through that HTTP route.
      const buffer = await readFile(designImagePath(screenId, design.id));
      return { ...design, imageUrl: `data:image/png;base64,${buffer.toString('base64')}` };
    }),
  );
}

// Builds the self-contained export: same SpecBundle shape + same viewer engine as the app
// (packages/viewer's IIFE build), just with images inlined and no host page around it.
//
// `nav` is set only when this screen ships inside a project-wide bundle, where it links back
// to index.html and to the neighbouring screens (see build-project-zip.ts). Left out, the
// output is byte-for-byte what the single-screen download has always produced -- locked by
// __tests__/nav-renderer.test.ts.
export async function buildExportHtml(
  screenId: string,
  lang: SpecBundle['lang'],
  nav?: ExportNav,
  refs?: BundleRefsOptions,
  extras?: ExportExtras,
  opts?: { reading?: boolean },
): Promise<ExportResult> {
  const built = await buildBundle(screenId, { lang, mode: 'explore', refs, reading: opts?.reading ? 'export' : undefined });
  // The dev/QA copy opens in Table, where the ACs sit on their cards, so the separate AC section
  // goes. Decided by what was built: a screen with no source layer is exported as usual.
  const bundle: SpecBundle = built.reading ? { ...built, mode: 'table' } : built;
  const pageExtras = built.reading ? { ...extras, acceptanceCriteria: undefined } : extras;
  const designs = await inlineDesignImages(bundle.designs, screenId);
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');

  const html = renderExportHtml({ ...bundle, designs }, viewerScript, nav, pageExtras);
  const sizeBytes = Buffer.byteLength(html, 'utf-8');
  const sizeMb = sizeBytes / (1024 * 1024);
  const warnings =
    sizeBytes > SIZE_BUDGET_BYTES
      ? [`Export size (${sizeMb.toFixed(1)}MB) exceeds the ${SIZE_BUDGET_BYTES / (1024 * 1024)}MB budget — consider trimming design images.`]
      : [];

  return { html, sizeBytes, warnings };
}
