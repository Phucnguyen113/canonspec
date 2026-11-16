// Puts `canonspec` and `cspec` on PATH. The machine-wide install keeps its commands in
// <runtime>/node_modules/.bin, which no shell searches; init, start and serve link both names into
// a directory that is already on this user's PATH, so they can be typed right after setup.
//
// It never creates a directory, never writes outside PATH, never edits a shell profile, never runs
// as root, and never replaces a file that is not one of this user's canonspec links (an `npm -g`
// canonspec, another tool called cspec, another user's link). When no directory fits, it returns
// a line the user can run themselves.
import * as nodeFs from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { installedUnder } from './state.mjs';
import { linkCommandsWindows } from './shortcuts-win.mjs';

export const COMMAND_NAMES = ['canonspec', 'cspec'];
// A machine-wide install's link, whatever its CANONSPEC_HOME: by the link's own text
// (<home>/runtime/node_modules/.bin/<name>), or by the file it leads to. An `npm -g` install leads
// to <prefix>/lib/node_modules/canonspec/..., without the runtime directory: not ours.
const RUNTIME_LINK = /\/runtime\/node_modules\/\.bin\/(canonspec|cspec)$/;
const RUNTIME_SCRIPT = /\/runtime\/node_modules\/canonspec\/bin\/canonspec\.mjs$/;
const DANGLING = new Set(['ENOENT', 'ENOTDIR']);

const shQuote = (text) => `'${text.replace(/'/g, `'\\''`)}'`;
const errorText = (err) => err?.code ?? err?.message ?? String(err);

/** A command that adds a `cspec` alias to the user's shell startup file, to run once; the bare
 * alias line when that file is not known for their shell. */
function aliasHint({ target, home, env, platform }) {
  const short = target.startsWith(`${home}${sep}`) ? `~/${target.slice(home.length + 1)}` : target;
  const line = `alias cspec=${/^[\w./~+@%:,-]+$/.test(short) ? short : shQuote(target)}`;
  const shell = basename(env.SHELL ?? '');
  const profile = shell === 'zsh' ? '~/.zshrc' : shell === 'bash' ? (platform === 'darwin' ? '~/.bash_profile' : '~/.bashrc') : null;
  return profile ? `echo ${shQuote(line)} >> ${profile}` : line;
}

/**
 * Links `canonspec` and `cspec` to <paths.runtime>/node_modules/.bin/canonspec in the first of
 * ~/.local/bin, ~/bin, the directory of node, /opt/homebrew/bin and /usr/local/bin that is on
 * env.PATH, exists and is writable. Only the machine-wide install does this (`fromRuntime`, for
 * tests, stands in for that check); any other copy (npx, a checkout) touches nothing.
 *
 * A link already there is replaced only when it is this user's (`uid`) and either dangling or a
 * link to a machine-wide install (an older or another CANONSPEC_HOME). As root (uid 0) it does
 * nothing at all: links made by `sudo` would be root's.
 *
 * Returns { dir, linked, skipped, hint }: the directory used (null if none), the names linked or
 * re-linked in this run, the names left alone with a plain reason, and a command for the user to
 * run when no directory fits. Never throws: a filesystem error is a `skipped` entry.
 */
export function linkCommands({
  paths,
  env = process.env,
  execPath = process.execPath,
  home = homedir(),
  platform = process.platform,
  fs = nodeFs,
  uid = process.getuid?.(),
  fromRuntime,
} = {}) {
  const result = { dir: null, linked: [], skipped: [], hint: null };
  try {
    if (platform === 'win32') {
      return fromRuntime ?? installedUnder(paths.runtime) ? linkCommandsWindows({ paths, env, execPath, fs }) : result;
    }
    if (uid === 0 || !(fromRuntime ?? installedUnder(paths.runtime))) return result;
    const real = (p) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return null;
      }
    };
    const onPath = new Set(
      (env.PATH ?? '').split(delimiter).filter((p) => p && isAbsolute(p)).map(real).filter(Boolean),
    );
    const binDir = join(paths.runtime, 'node_modules', '.bin');
    const target = join(binDir, 'canonspec');
    // Someone put the install's own .bin on PATH: both names already work.
    if (onPath.has(real(binDir))) return { ...result, dir: binDir };

    const candidates = [join(home, '.local', 'bin'), join(home, 'bin'), dirname(execPath), '/opt/homebrew/bin', '/usr/local/bin'];
    const dir = candidates.find((candidate) => {
      const r = real(candidate);
      if (!r || !onPath.has(r)) return false;
      try {
        if (!fs.statSync(r).isDirectory()) return false;
        fs.accessSync(r, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    });
    if (!dir) return { ...result, hint: aliasHint({ target, home, env, platform }) };
    result.dir = dir;

    const realTarget = real(target);
    // What is at `link` now: 'absent', 'in-place', 'replace', or a reason to leave it alone.
    const examine = (link) => {
      let stat;
      try {
        stat = fs.lstatSync(link);
      } catch (err) {
        if (err.code === 'ENOENT') return 'absent';
        throw err;
      }
      if (!stat.isSymbolicLink()) return `${link} is another program, not a link to this install; left as is`;
      const pointsTo = resolve(dir, fs.readlinkSync(link));
      let realLink = null;
      let realError = null;
      try {
        realLink = fs.realpathSync(link);
      } catch (err) {
        realError = err;
      }
      if (pointsTo === target || (realLink && realLink === realTarget)) return 'in-place';
      if (realError && !DANGLING.has(realError.code)) {
        return `cannot see where ${link} leads (${errorText(realError)}); left as is`;
      }
      const ours = RUNTIME_LINK.test(pointsTo) || (realLink !== null && RUNTIME_SCRIPT.test(realLink));
      if (realLink && !ours) return `${link} points to ${pointsTo}, not to a canonspec install; left as is`;
      if (stat.uid !== uid) return `${link} belongs to another user; left as is`;
      return 'replace';
    };

    for (const name of COMMAND_NAMES) {
      const link = join(dir, name);
      try {
        const found = examine(link);
        if (found === 'in-place') continue;
        if (found === 'absent') {
          try {
            fs.symlinkSync(target, link);
          } catch (err) {
            if (err.code !== 'EEXIST') throw err;
            // Another run (another terminal, the agent) linked it first.
            const now = examine(link);
            if (now === 'in-place') continue;
            throw err;
          }
        } else if (found === 'replace') {
          // Dangling, or an older install's: swap in a new link in one rename.
          const tmp = join(dir, `.${name}.${process.pid}.${Date.now()}.tmp`);
          try {
            fs.symlinkSync(target, tmp);
            fs.renameSync(tmp, link);
          } catch (err) {
            try {
              fs.unlinkSync(tmp);
            } catch {}
            throw err;
          }
        } else {
          result.skipped.push({ name, reason: found });
          continue;
        }
        result.linked.push(name);
      } catch (err) {
        result.skipped.push({ name, reason: `could not link ${link} (${errorText(err)})` });
      }
    }
    return result;
  } catch (err) {
    return {
      ...result,
      linked: [],
      skipped: COMMAND_NAMES.map((name) => ({ name, reason: `could not check where to link it (${errorText(err)})` })),
    };
  }
}

/** What to tell the user about linkCommands' result: nothing when everything was already in place.
 * Without `setup` (a plain `start`), only what was linked: skipped names and the hint are for the
 * setup commands (init, serve), not repeated on every start. */
export function linkMessages({ linked = [], skipped = [], hint = null } = {}, { setup = true, platform = process.platform } = {}) {
  const lines = [];
  if (linked.includes('cspec')) {
    lines.push('You can now type "cspec" (short for canonspec) in a terminal, e.g. "cspec status".');
  } else if (linked.length) {
    lines.push('You can now type "canonspec" in a terminal, e.g. "canonspec status".');
  }
  if (!setup) return lines;
  for (const { name, reason } of skipped) lines.push(`Did not add "${name}": ${reason}.`);
  if (hint && platform === 'win32') {
    lines.push(`To run canonspec from any terminal, use: ${hint} (for example: ${hint} status)`);
  } else if (hint) {
    // The command comes last, alone, so copying to the end of the line copies only it.
    lines.push(
      hint.startsWith('echo ')
        ? `To type "cspec" anywhere, run this once, then open a new terminal: ${hint}`
        : `To type "cspec" anywhere, add this line to your shell's startup file, then open a new terminal: ${hint}`,
    );
  }
  return lines;
}
