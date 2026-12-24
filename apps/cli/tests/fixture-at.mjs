// The ssot fixture at version 1 or 2, in a fresh temp dir (the caller removes it).
// Version 2 = `fixtures/ssot` + the files of the `fixtures/ssot-v2` overlay, minus the paths listed in its
// `DELETED` file (one path per line, relative to the fixture root; blank lines and `#` comments ignored).
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const V1 = join(FIXTURES, 'ssot');
const V2 = join(FIXTURES, 'ssot-v2');

/** @param {1 | 2} version @returns {string} the fixture root (holds `specs/` and `docs/`) */
export function fixtureAt(version) {
  if (version !== 1 && version !== 2) throw new Error(`fixtureAt: unknown version ${version}`);
  const dir = mkdtempSync(join(tmpdir(), `canonspec-ssot-v${version}-`));
  cpSync(V1, dir, { recursive: true });
  if (version === 2) {
    const deletedList = join(V2, 'DELETED');
    cpSync(V2, dir, { recursive: true, filter: (src) => src !== deletedList });
    const deleted = readFileSync(deletedList, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    for (const rel of deleted) rmSync(join(dir, rel), { recursive: true, force: true });
  }
  return dir;
}
