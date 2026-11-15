// Puts `screen-spec` and `sspec` on PATH. The machine-wide install keeps its commands in
// <runtime>/node_modules/.bin, which no shell searches; init, start and serve link both names into
// a directory that is already on this user's PATH, so they can be typed right after setup.
//
// It never creates a directory, never writes outside PATH, never edits a shell profile, and never
// replaces a file that is not one of its own links (an `npm -g` screen-spec, another tool called
// sspec). When no directory fits, it returns a line the user can run themselves.
import * as nodeFs from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { installedUnder } from './state.mjs';

export const COMMAND_NAMES = ['screen-spec', 'sspec'];
const OLD_RUNTIME = `${sep}.screen-spec${sep}runtime${sep}`;

const shQuote = (text) => `'${text.replace(/'/g, `'\\''`)}'`;
const errorText = (err) => err?.code ?? err?.message ?? String(err);

/** A command that adds a `sspec` alias to the user's shell startup file, to run once; the bare
 * alias line when that file is not known for their shell. */
function aliasHint({ target, home, env, platform }) {
  const short = target.startsWith(`${home}${sep}`) ? `~/${target.slice(home.length + 1)}` : target;
  const line = `alias sspec=${/^[\w./~+@%:,-]+$/.test(short) ? short : shQuote(target)}`;
  const shell = basename(env.SHELL ?? '');
  const profile = shell === 'zsh' ? '~/.zshrc' : shell === 'bash' ? (platform === 'darwin' ? '~/.bash_profile' : '~/.bashrc') : null;
  return profile ? `echo ${shQuote(line)} >> ${profile}` : line;
}

/**
 * Links `screen-spec` and `sspec` to <paths.runtime>/node_modules/.bin/screen-spec in the first of
 * ~/.local/bin, ~/bin, the directory of node, /opt/homebrew/bin and /usr/local/bin that is on
 * env.PATH, exists and is writable. Only the machine-wide install does this (`fromRuntime`, for
 * tests, stands in for that check); any other copy (npx, a checkout) touches nothing.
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
  fromRuntime,
} = {}) {
  const result = { dir: null, linked: [], skipped: [], hint: null };
  try {
    if (!(fromRuntime ?? installedUnder(paths.runtime))) return result;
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
    const target = join(binDir, 'screen-spec');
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
    for (const name of COMMAND_NAMES) {
      const link = join(dir, name);
      try {
        let stat = null;
        try {
          stat = fs.lstatSync(link);
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
        if (!stat) {
          fs.symlinkSync(target, link);
          result.linked.push(name);
          continue;
        }
        if (!stat.isSymbolicLink()) {
          result.skipped.push({ name, reason: `${link} is another program, not a link to this install; left as is` });
          continue;
        }
        const pointsTo = resolve(dir, fs.readlinkSync(link));
        const realLink = real(link);
        if (pointsTo === target || (realLink && realLink === realTarget)) continue; // in place
        if (realLink && !pointsTo.includes(OLD_RUNTIME)) {
          result.skipped.push({ name, reason: `${link} points to ${pointsTo}, not to this install; left as is` });
          continue;
        }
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

/** What to tell the user about linkCommands' result: nothing when everything was already in place. */
export function linkMessages({ linked = [], skipped = [], hint = null } = {}) {
  const lines = [];
  if (linked.includes('sspec')) {
    lines.push('You can now type "sspec" (short for screen-spec) in a terminal, e.g. "sspec status".');
  } else if (linked.length) {
    lines.push('You can now type "screen-spec" in a terminal, e.g. "screen-spec status".');
  }
  for (const { name, reason } of skipped) lines.push(`Did not add "${name}": ${reason}.`);
  if (hint) {
    lines.push(
      hint.startsWith('echo ')
        ? `To type "sspec" anywhere, run this once: ${hint}`
        : `To type "sspec" anywhere, add this line to your shell's startup file: ${hint}`,
    );
  }
  return lines;
}
