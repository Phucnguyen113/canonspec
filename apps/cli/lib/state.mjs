import { execFileSync } from 'node:child_process';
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

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// When a process started, as `ps` prints it (one-second resolution), or null where `ps` cannot
// tell (no ps, no such process). Fixed locale and zone, so every reader prints the same text.
function processStartTime(pid) {
  try {
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C', TZ: 'UTC' },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    });
    return out.trim().replace(/\s+/g, ' ') || null;
  } catch {
    return null;
  }
}

// A lock-style file: the holder's pid, then its start time when ps could tell it.
function readHolder(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const [pidLine, started = ''] = text.split('\n');
  const pid = Number.parseInt(pidLine, 10);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return { pid, started: started.trim() || null, text };
}

// Whether the process that wrote this holder record still runs. A live pid with another start
// time is a different process that got the same pid (after a reboot, say). Without a recorded
// or readable start time, a live pid is all there is to go on.
function holderAlive(holder) {
  if (!holder || !pidAlive(holder.pid)) return false;
  if (!holder.started) return true;
  const now = processStartTime(holder.pid);
  return now === null || now === holder.started;
}

/** The pid of the live process holding launcher.lock, or null when the lock is free or stale. */
export function liveLockHolder(paths) {
  const holder = readHolder(paths.lockFile);
  return holderAlive(holder) ? holder.pid : null;
}

/**
 * Takes launcher.lock for this process, or returns null while a live process holds it.
 *
 * The lock holds this process's pid and start time, and never exists without them: they are
 * written to a private file first, which is then hard-linked into place (link fails when the
 * name exists). A lock is stale when its process is gone, or when its pid now belongs to a
 * process that started at another time. Only one process at a time may remove a stale lock:
 * the one whose link creates the takeover marker for that pid. It removes the lock only if it
 * still reads the same, so a lock taken since is never removed.
 */
export function acquireLock(paths) {
  mkdirSync(paths.home, { recursive: true });
  const mine = `${paths.lockFile}.${process.pid}.${randomBytes(6).toString('hex')}`;
  const ownText = `${process.pid}\n${processStartTime(process.pid) ?? ''}\n`;
  writeFileSync(mine, ownText);
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        linkSync(mine, paths.lockFile);
        return {
          release() {
            if (readHolder(paths.lockFile)?.text !== ownText) return;
            try {
              unlinkSync(paths.lockFile);
            } catch {}
          },
        };
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
      const holder = readHolder(paths.lockFile);
      if (holder === null) continue; // vanished since the link failed
      if (holderAlive(holder)) return null;
      const marker = `${paths.lockFile}.takeover-${holder.pid}`;
      try {
        linkSync(mine, marker);
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        const taker = readHolder(marker);
        if (taker === null) continue; // that takeover just finished
        if (holderAlive(taker)) return null; // it is taking over right now
        try {
          unlinkSync(marker); // left by a process that died taking over
        } catch {}
        continue;
      }
      try {
        if (readHolder(paths.lockFile)?.text === holder.text) unlinkSync(paths.lockFile);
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
