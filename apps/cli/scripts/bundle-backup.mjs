// Bundles the web app's instance backup library (backup-entry.mjs) into one ESM file for
// `screen-spec backup` / `restore`. pg stays external: it is one of the CLI's npm dependencies.
// Everything else it uses (zod, pg-copy-streams) is bundled, so its licence goes in
// THIRD_PARTY_NOTICES.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, '../../..');

/** Writes the bundle to `outfile`; returns its input paths (esbuild metafile, relative to the
 * repository root), for the notices. */
export async function bundleBackup(outfile) {
  const { metafile } = await build({
    entryPoints: [join(here, 'backup-entry.mjs')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['pg'],
    absWorkingDir: REPO,
    // Bundled CommonJS dependencies (pg-copy-streams) call require() for Node built-ins.
    banner: { js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);" },
    logLevel: 'warning',
    metafile: true,
  });
  return Object.keys(metafile.inputs);
}
