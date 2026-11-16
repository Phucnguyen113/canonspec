// A `test` that skips on Windows: for files asserting file modes, symlinks, or Linux-only tooling
// (Caddy, systemd). Windows has shortcuts-win.test.mjs.
import { test as nodeTest } from 'node:test';

const POSIX_ONLY = process.platform === 'win32' ? 'POSIX only' : false;

export const test = (name, opts, fn) =>
  typeof opts === 'function' ? nodeTest(name, { skip: POSIX_ONLY }, opts) : nodeTest(name, { ...opts, skip: opts.skip || POSIX_ONLY }, fn);
