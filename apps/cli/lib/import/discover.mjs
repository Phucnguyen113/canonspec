// Finds the files of a spec folder. Plain fs; no parsing beyond the `depends_on` frontmatter of one file.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseFrontmatter } from './markdown.mjs';

const IGNORED = [
  (n) => /\.html?$/i.test(n),
  (n) => /\.(csv|txt)$/i.test(n),
  (n) => /_source-docs\.[^.]+$/i.test(n),
  (n) => /^annotated-.*\.png$/i.test(n),
  (n) => n === 'annotation-map.json' || /_annotation-map\.json$/i.test(n),
];

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function listFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out.sort();
}

function screenFilesFor(specPath, root) {
  const dir = dirname(specPath);
  const screenId = basename(specPath).replace(/_SPEC\.md$/i, '');
  const qa = join(dir, `${screenId}_QA.md`);
  const boxes = join(dir, 'assets', `${screenId}_annotation-boxes.json`);
  return {
    screenId,
    root,
    spec: specPath,
    qa: existsSync(qa) ? qa : null,
    boxes: existsSync(boxes) ? boxes : null,
  };
}

/** Root = the folder that holds `specs/` and/or `docs/`, found by walking up from `start`. */
export function findRoot(start) {
  let dir = start;
  for (;;) {
    if (isDir(join(dir, 'specs')) || isDir(join(dir, 'docs'))) return dir;
    if (basename(dir) === 'specs') return dirname(dir);
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * Discover a spec folder, or a single `_SPEC.md`. All returned paths are absolute, except `skipped`
 * (ignored files, relative to `root`, for the report). `notes` carries discovery problems
 * (a `depends_on` file that does not exist) in the same `{ kind, detail }` shape as the parsers.
 * `options.root` is the import root `resolveSource` settled on (`readRoot`): used when it holds `path` (and, for a
 * folder, a `specs/` or `docs/`), so discovery never walks up past the repository.
 */
export function discoverSpecFolder(path, { root: given = null } = {}) {
  const abs = resolve(path);
  const rel = given === null ? null : relative(resolve(given), abs);
  const holds = rel !== null && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  if (!existsSync(abs)) throw new Error(`Not found: ${path}`);
  if (!isDir(abs)) {
    if (!/_SPEC\.md$/i.test(abs)) throw new Error(`Expected a folder or a <screen>_SPEC.md file, got: ${path}`);
    const root = holds ? resolve(given) : (findRoot(dirname(abs)) ?? dirname(abs));
    const { data } = parseFrontmatter(readFileSync(abs, 'utf8'));
    const deps = Array.isArray(data.depends_on) ? data.depends_on : [];
    const common = [];
    const notes = [];
    for (const dep of deps) {
      const p = resolve(dirname(abs), dep);
      if (!existsSync(p)) notes.push({ kind: 'missing-file', detail: `${basename(abs)}: depends_on ${dep} not found` });
      else if (!common.includes(p)) common.push(p);
    }
    return { root, screens: [screenFilesFor(abs, root)], common, docs: [], skipped: [], notes };
  }
  const usable = holds && (isDir(join(given, 'specs')) || isDir(join(given, 'docs')));
  const root = usable ? resolve(given) : isDir(join(abs, 'specs')) || isDir(join(abs, 'docs')) ? abs : basename(abs) === 'specs' ? dirname(abs) : null;
  if (!root) throw new Error(`${path} has neither a specs/ nor a docs/ folder, and is not a _SPEC.md file`);
  const specsDir = join(root, 'specs');
  const docsDir = join(root, 'docs');
  const screens = [];
  if (isDir(specsDir)) {
    for (const entry of readdirSync(specsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name === '_common') continue;
      const dir = join(specsDir, entry.name);
      for (const f of readdirSync(dir).sort()) {
        if (/_SPEC\.md$/i.test(f)) screens.push(screenFilesFor(join(dir, f), root));
      }
    }
  }
  const mdIn = (dir) =>
    isDir(dir)
      ? readdirSync(dir)
          .filter((f) => /\.md$/i.test(f) && statSync(join(dir, f)).isFile())
          .sort()
          .map((f) => join(dir, f))
      : [];
  const common = mdIn(join(specsDir, '_common'));
  const docs = mdIn(docsDir);
  const skipped = [specsDir, docsDir]
    .filter(isDir)
    .flatMap(listFiles)
    .filter((p) => IGNORED.some((test) => test(basename(p))))
    .map((p) => relative(root, p).split('\\').join('/'));
  return { root, screens, common, docs, skipped, notes: [] };
}
