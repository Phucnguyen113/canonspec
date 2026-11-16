import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, chmodSync, linkSync, unlinkSync, realpathSync, renameSync, statSync } from 'node:fs';
import { uptime as osUptime } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export function readState(paths) {
  try {
    return JSON.parse(readFileSync(paths.stateFile, 'utf8'));
  } catch {
    return null;
  }
}

// Only this OS user may open the data home and what it keeps: database, uploads, logs, keys.
// Modes are ignored on Windows, where %USERPROFILE% is private to the user by its default ACL
// (spec 7.5).
const PRIVATE = 0o700;

/** Creates the data home and its private directories (logs, uploads, browsers) mode 0700, and
 * tightens any that an older version or `npm install --prefix` created more open. pgdata is
 * Postgres's own (initdb makes it 0700 and the server refuses anything looser); runtime/ holds
 * only the installed package. */
export function ensurePrivateDirs(paths) {
  for (const dir of [paths.home, paths.logs, paths.uploads, paths.browsers]) {
    mkdirSync(dir, { recursive: true, mode: PRIVATE });
    chmodSync(dir, PRIVATE);
  }
}

export function writeState(paths, patch) {
  const next = { ...(readState(paths) ?? {}), ...patch };
  mkdirSync(paths.home, { recursive: true, mode: PRIVATE });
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
// tell. Fixed locale and zone, so every reader prints the same text. On macOS this is the start
// time the kernel fixed at fork; on Linux procps derives it from the boot time, which moves when
// the wall clock is stepped, so Linux uses /proc instead.
function psStartTime(pid) {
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

const WIN_START_TTL_MS = 2000;
const winStartCache = new Map(); // pid -> { at, value }; the bridge polls liveLockHolder every 250 ms

/** When a Windows process started, as an ISO UTC string, or null (gone, or PowerShell failed).
 * Cached per pid for 2 s. */
export function windowsStartTime(pid) {
  const hit = winStartCache.get(pid);
  if (hit && Date.now() - hit.at < WIN_START_TTL_MS) return hit.value;
  let value = null;
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `(Get-Process -Id ${Number(pid)} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    value = out.trim() || null;
  } catch {
    value = null;
  }
  winStartCache.set(pid, { at: Date.now(), value });
  return value;
}

/** Field 22 of /proc/<pid>/stat (starttime, clock ticks after boot), or null. The command name
 * (field 2, in parentheses) may itself hold spaces and parentheses, so fields are counted from
 * the last ')'. */
export function parseProcStatStartTime(stat) {
  const close = stat.lastIndexOf(')');
  if (close === -1) return null;
  const fields = stat.slice(close + 1).trim().split(/\s+/); // fields[0] is field 3
  const starttime = fields[22 - 3];
  return /^\d+$/.test(starttime ?? '') ? starttime : null;
}

const readText = (file) => readFileSync(file, 'utf8');
const readTextOrNull = (file) => {
  try {
    return readText(file);
  } catch {
    return null;
  }
};

/**
 * What tells this process apart from a later one that gets the same pid, as `<scheme>:<value>`,
 * or null when it cannot be told. Linux: boot id and start ticks, neither of which a clock step
 * moves. Windows: the start time PowerShell reports. Elsewhere: the start time ps prints.
 */
export function processIdentity(pid, { platform = process.platform, readFile = readText, ps = psStartTime, winStart = windowsStartTime } = {}) {
  try {
    if (platform === 'linux') {
      const bootId = readFile('/proc/sys/kernel/random/boot_id').trim();
      const start = parseProcStatStartTime(readFile(`/proc/${pid}/stat`));
      return bootId && start ? `linux:${bootId}:${start}` : null;
    }
    if (platform === 'win32') {
      const started = winStart(pid);
      return started ? `win:${started}` : null;
    }
    const started = ps(pid);
    return started ? `ps:${started}` : null;
  } catch {
    return null;
  }
}

const schemeOf = (identity) => identity.slice(0, identity.indexOf(':'));

// A lock-style file: the holder's pid, then its identity when one could be read, and when the
// file was last written.
function readHolder(file) {
  let text;
  let mtimeMs = null;
  try {
    text = readFileSync(file, 'utf8');
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    if (text === undefined) return null;
  }
  const [pidLine, identity = ''] = text.split('\n');
  const pid = Number.parseInt(pidLine, 10);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return { pid, identity: identity.trim() || null, text, mtimeMs };
}

// The boot time is now minus the uptime, give or take the clock; a minute's margin keeps a lock
// written just after boot from looking older than it.
const BOOT_MARGIN_MS = 60_000;

// Whether the process that wrote this holder record still runs. A live pid with another identity
// is a different process that got the same pid (after a reboot, say). With no identity to
// compare like with like (none recorded, none readable now, another scheme), a live pid is all
// there is to go on. On Windows, where an identity costs a PowerShell run, a record last written
// before this boot is stale before any identity is read.
function holderAlive(
  holder,
  identity = processIdentity,
  { platform = process.platform, uptime = osUptime, now: clock = Date.now } = {},
) {
  if (!holder || !pidAlive(holder.pid)) return false;
  // Windows: a lock written before the last boot is stale, a check that needs no spawn. A clock
  // stepped forward makes a live lock look that old too, so an identity that can be read and
  // matches still wins; the boot check decides only where the identity cannot.
  const beforeBoot =
    platform === 'win32' && holder.mtimeMs !== null && holder.mtimeMs < clock() - uptime() * 1000 - BOOT_MARGIN_MS;
  if (!holder.identity) return !beforeBoot;
  const now = identity(holder.pid);
  if (now === null || schemeOf(now) !== schemeOf(holder.identity)) return !beforeBoot;
  return now === holder.identity;
}

// How long a lock that names no pid is given before it counts as junk. Every lock is complete
// when it appears (see acquireLock), so this is only caution; such a file comes from a power loss
// or a hand edit, and is far older by the time anyone looks.
const UNREADABLE_LOCK_STALE_MS = 10_000;

// A lock file that exists but names no pid: { text, stale }, or null when there is none (or it
// names a pid).
function unreadableLock(file) {
  try {
    const { mtimeMs } = statSync(file);
    const text = readFileSync(file, 'utf8');
    if (readHolder(file) !== null) return null;
    return { text, stale: Date.now() - mtimeMs > UNREADABLE_LOCK_STALE_MS };
  } catch {
    return null;
  }
}

/** The pid of the live process holding launcher.lock, or null when the lock is free or stale.
 * `options` ({ platform, uptime, now }) are for tests. */
export function liveLockHolder(paths, identity = processIdentity, options = {}) {
  const holder = readHolder(paths.lockFile);
  return holderAlive(holder, identity, options) ? holder.pid : null;
}

/**
 * Takes launcher.lock for this process, or returns null while a live process holds it.
 *
 * The lock holds this process's pid and identity (processIdentity), and never exists without
 * them: they are written to a private file first, which is then hard-linked into place (link
 * fails when the name exists). A lock is stale when its process is gone, or when its pid now
 * belongs to a process with another identity, or when it names no pid at all and is more than a
 * few seconds old (emptied by a power loss). Only one process at a time may remove a stale lock:
 * the one whose link creates the takeover marker for that pid. It removes the lock only if it
 * still reads the same, so a lock taken since is never removed.
 */
export function acquireLock(paths) {
  mkdirSync(paths.home, { recursive: true, mode: PRIVATE });
  const mine = `${paths.lockFile}.${process.pid}.${randomBytes(6).toString('hex')}`;
  const ownText = `${process.pid}\n${processIdentity(process.pid) ?? ''}\n`;
  writeFileSync(mine, ownText);
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        linkSync(mine, paths.lockFile);
        const held = () => readHolder(paths.lockFile)?.text === ownText;
        return {
          /** Whether the lock is still this one (another process may have judged it stale). */
          held,
          release() {
            if (!held()) return;
            try {
              unlinkSync(paths.lockFile);
            } catch {}
          },
        };
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
      let holder = readHolder(paths.lockFile);
      if (holder === null) {
        const junk = unreadableLock(paths.lockFile);
        if (junk === null) continue; // vanished since the link failed
        if (!junk.stale) return null;
        holder = { pid: 'unreadable', text: junk.text };
      } else if (holderAlive(holder)) return null;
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
        if (readTextOrNull(paths.lockFile) === holder.text) unlinkSync(paths.lockFile);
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

const libDir = dirname(fileURLToPath(import.meta.url));

/** Whether this copy of the CLI (its lib/ directory, or `dir`) sits inside the machine-wide
 * install under `runtime` (paths.runtime). */
export function installedUnder(runtime, dir = libDir) {
  try {
    const rel = relative(realpathSync(runtime), realpathSync(dir));
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}

export function packageVersion() {
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  return JSON.parse(readFileSync(file, 'utf8')).version;
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** -1, 0 or 1 as `a` comes before, equals or comes after `b` in semver precedence (build metadata
 * ignored), or null when either is not a version. */
export function compareVersions(a, b) {
  const [ma, mb] = [SEMVER.exec(String(a ?? '')), SEMVER.exec(String(b ?? ''))];
  if (!ma || !mb) return null;
  const sign = (n) => (n < 0 ? -1 : n > 0 ? 1 : 0);
  for (let i = 1; i <= 3; i++) {
    const d = Number(ma[i]) - Number(mb[i]);
    if (d) return sign(d);
  }
  const [pa, pb] = [ma[4], mb[4]];
  if (pa === pb) return 0;
  if (pa === undefined) return 1; // a release comes after its pre-releases
  if (pb === undefined) return -1;
  const [ia, ib] = [pa.split('.'), pb.split('.')];
  for (let i = 0; i < Math.min(ia.length, ib.length); i++) {
    const [x, y] = [ia[i], ib[i]];
    if (x === y) continue;
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (nx && ny) return sign(Number(x) - Number(y));
    if (nx !== ny) return nx ? -1 : 1; // numeric identifiers come first
    return x < y ? -1 : 1;
  }
  return sign(ia.length - ib.length);
}
