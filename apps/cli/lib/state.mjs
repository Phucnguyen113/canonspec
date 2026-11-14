import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, chmodSync, linkSync, unlinkSync, renameSync } from 'node:fs';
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

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function readPid(file) {
  try {
    const pid = Number.parseInt(readFileSync(file, 'utf8'), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** The pid written in launcher.lock, alive or not, or null when there is no lock. */
export function lockHolder(paths) {
  return readPid(paths.lockFile);
}

/**
 * Takes launcher.lock for this process, or returns null while a live process holds it.
 *
 * The lock never exists without its pid: the pid is written to a private file first, which is
 * then hard-linked into place (link fails when the name exists). Only one process at a time may
 * remove a stale lock (dead pid): the one whose link creates the takeover marker for that pid.
 * It removes the lock only if that pid is still in it, so a lock taken since is never removed.
 */
export function acquireLock(paths) {
  mkdirSync(paths.home, { recursive: true });
  const mine = `${paths.lockFile}.${process.pid}.${randomBytes(6).toString('hex')}`;
  writeFileSync(mine, String(process.pid));
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        linkSync(mine, paths.lockFile);
        return {
          release() {
            if (lockHolder(paths) !== process.pid) return;
            try {
              unlinkSync(paths.lockFile);
            } catch {}
          },
        };
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
      const holder = lockHolder(paths);
      if (holder === null) continue; // vanished since the link failed
      if (pidAlive(holder)) return null;
      const marker = `${paths.lockFile}.takeover-${holder}`;
      try {
        linkSync(mine, marker);
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        const taker = readPid(marker);
        if (taker === null) continue; // that takeover just finished
        if (pidAlive(taker)) return null; // it is taking over right now
        try {
          unlinkSync(marker); // left by a process that died taking over
        } catch {}
        continue;
      }
      try {
        if (lockHolder(paths) === holder) unlinkSync(paths.lockFile);
      } finally {
        try {
          unlinkSync(marker);
        } catch {}
      }
    }
    return null;
  } finally {
    try {
      unlinkSync(mine);
    } catch {}
  }
}

export function packageVersion() {
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  return JSON.parse(readFileSync(file, 'utf8')).version;
}
