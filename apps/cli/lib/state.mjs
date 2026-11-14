import { readFileSync, writeFileSync, mkdirSync, chmodSync, unlinkSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function readState(paths) {
  try {
    return JSON.parse(readFileSync(paths.stateFile, 'utf8'));
  } catch {
    return null;
  }
}

export function writeState(paths, patch) {
  const next = { ...(readState(paths) ?? {}), ...patch };
  mkdirSync(paths.home, { recursive: true });
  const tmp = `${paths.stateFile}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, paths.stateFile);
  return next;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

export function acquireLock(paths) {
  mkdirSync(paths.home, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(paths.lockFile, String(process.pid), { flag: 'wx' });
      return {
        release() {
          try {
            unlinkSync(paths.lockFile);
          } catch {}
        },
      };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let holder;
      try {
        holder = Number.parseInt(readFileSync(paths.lockFile, 'utf8'), 10);
      } catch {
        continue; // lock vanished between create and read; retry
      }
      if (pidAlive(holder)) return null;
      try {
        unlinkSync(paths.lockFile);
      } catch {}
    }
  }
  return null;
}

export function packageVersion() {
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  return JSON.parse(readFileSync(file, 'utf8')).version;
}
