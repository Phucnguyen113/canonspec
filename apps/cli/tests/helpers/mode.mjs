// POSIX permission bits. Windows has none (fs.chmod only toggles read-only, and stat reports 0o666
// or 0o777): there the data home is private through %USERPROFILE%'s default ACL instead (design
// 2026-11-16-cli-windows §7.5), so these checks hold on macOS and Linux only.
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';

export const POSIX_MODES = process.platform !== 'win32';

/** Asserts `path`'s permission bits are `mode`; a no-op on Windows. */
export function assertMode(path, mode, message) {
  if (!POSIX_MODES) return;
  assert.equal(statSync(path).mode & 0o777, mode, message);
}
