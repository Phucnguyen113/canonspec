import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { BundleRefsOptions, SpecBundle, SpecDesign } from '@screen-spec/shared';
import { buildBundle } from '@/lib/build-bundle';
import { loadProjectSpecGraph } from '@/lib/spec-graph/load-graph';
import { renderExportHtml, type ExportNav } from './render-html';

// Mirrors UPLOADS_ROOT in the background route and lib/actions/{figma-import,designs}.ts --
// the export builder reads the same on-disk PNGs directly (it already runs server-side) instead
// of round-tripping through that HTTP route.
const UPLOADS_ROOT = path.join(process.cwd(), 'uploads');

// process.cwd()-relative, not require.resolve('@screen-spec/viewer/iife') -- keeps this file
// free of any require/import.meta resolution trick tied to a specific module system.
// Not traced by Next's file-tracing (it's a runtime fs.readFile on a computed path, invisible
// to static analysis) -- fine today since next.config.ts has no `output: 'standalone'`, but if
// that ever gets added, this path (and UPLOADS_ROOT above) would need an explicit
// outputFileTracingIncludes entry or this will silently start failing in production only.
const VIEWER_IIFE_PATH = path.join(process.cwd(), 'node_modules', '@screen-spec', 'viewer', 'dist', 'viewer.iife.js');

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
      const buffer = await readFile(path.join(UPLOADS_ROOT, screenId, `${design.id}.png`));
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
): Promise<ExportResult> {
  const bundle = await buildBundle(screenId, { lang, mode: 'explore', refs });
  const designs = await inlineDesignImages(bundle.designs, screenId);
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');

  const html = renderExportHtml({ ...bundle, designs }, viewerScript, nav);
  const sizeBytes = Buffer.byteLength(html, 'utf-8');
  const sizeMb = sizeBytes / (1024 * 1024);
  const warnings =
    sizeBytes > SIZE_BUDGET_BYTES
      ? [`Export size (${sizeMb.toFixed(1)}MB) exceeds the ${SIZE_BUDGET_BYTES / (1024 * 1024)}MB budget — consider trimming design images.`]
      : [];

  return { html, sizeBytes, warnings };
}
