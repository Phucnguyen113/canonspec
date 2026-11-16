// The machine-wide install: canonspec lives in <home>/runtime, where MCP configs, the systemd
// unit and the PATH links (shortcuts.mjs) point. A copy run from elsewhere (npx, `npm -g`)
// installs that one with npm and hands over to it: `serve` always, `init` when it is an npm copy.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { npmCommand } from './npm.mjs';
import { compareVersions, installedUnder } from './state.mjs';

const libDir = dirname(fileURLToPath(import.meta.url));

/** The machine-wide install's own command. */
export const runtimeBin = (paths) => join(paths.runtime, 'node_modules', '.bin', 'canonspec');

/** The installed copy's entry script: run with node on every platform (no .cmd shim needed). */
export const runtimeScript = (paths) => join(paths.runtime, 'node_modules', 'canonspec', 'bin', 'canonspec.mjs');

/** What `npm install` installs: canonspec@<version>. CANONSPEC_INSTALL_SPEC replaces it, for
 * tests only (a packed tarball, before that version is on the npm registry); never documented
 * for users. */
export const installSpec = (version, env = process.env) => env.CANONSPEC_INSTALL_SPEC || `canonspec@${version}`;

/** Whether this copy (its lib/ directory, or `dir`) is a package npm installed: its root is a
 * node_modules/canonspec directory (the npx cache, a global install), not a checkout. */
export function isNpmPackage(dir = libDir) {
  const root = dirname(dir);
  return basename(root) === 'canonspec' && basename(dirname(root)) === 'node_modules';
}

/** The version installed under paths.runtime, or null when there is none. */
export function readInstalledVersion(paths) {
  // A package whose command is missing is a broken install: report none, so npm runs again.
  if (!existsSync(join(paths.runtime, 'node_modules', '.bin', 'canonspec'))) return null;
  try {
    const pkg = JSON.parse(readFileSync(join(paths.runtime, 'node_modules', 'canonspec', 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

/**
 * Runs `npm install --prefix <runtime> <spec>`. On failure throws `failure({ command, why })`,
 * where `why` is like "exit 1". `stdio` is npm's (inherited unless the caller keeps stdout clean).
 */
export function installIntoRuntime({ paths, version, run = spawnSync, env = process.env, stdio = 'inherit', failure }) {
  const args = ['install', '--prefix', paths.runtime, installSpec(version, env)];
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  const { command, args: prefix } = npmCommand({ env });
  const npm = run(command, [...prefix, ...args], { stdio, windowsHide: true });
  if (npm.error || npm.status !== 0) {
    throw new Error(failure({ command: `npm ${args.join(' ')}`, why: npm.error?.message ?? `exit ${npm.status}` }));
  }
}

/** Runs the machine-wide install's canonspec with `argv` (stdio inherited, same data home) and
 * returns its exit code. */
export function runInstalled({ paths, argv, run = spawnSync, env = process.env }) {
  const child = run(process.execPath, [runtimeScript(paths), ...argv], {
    stdio: 'inherit',
    env: { ...env, CANONSPEC_HOME: paths.home },
    windowsHide: true,
  });
  if (child.error) throw new Error(`Could not run the canonspec installed in ${paths.runtime}: ${child.error.message}`);
  return child.status ?? 1;
}

const tilde = (path) => {
  const home = homedir();
  return path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path;
};

/**
 * `canonspec init` from an npm copy that is not the machine-wide install (`npx canonspec
 * init`): installs this version under paths.runtime, unless the same or a newer one is already
 * there, then runs init from there with the same arguments. Returns its exit code, or null when
 * this copy should go on itself (it is the machine-wide install, or a checkout). npm failing
 * throws one sentence. With `json`, npm's output and the progress line go to stderr, so stdout
 * carries only the installed init's JSON.
 * `run` is spawnSync's shape; `fromRuntime`, `npmPackage`, `installedVersion`, `print` and
 * `printError` are for tests.
 */
export function selfInstallForInit({
  paths,
  version,
  argv,
  json = false,
  run = spawnSync,
  env = process.env,
  fromRuntime = installedUnder(paths.runtime),
  npmPackage = isNpmPackage(),
  installedVersion = readInstalledVersion(paths),
  print = console.log,
  printError = (line) => process.stderr.write(`${line}\n`),
}) {
  if (fromRuntime || !npmPackage) return null;
  const upToDate = installedVersion !== null && (compareVersions(installedVersion, version) ?? -1) >= 0;
  if (!upToDate) {
    (json ? printError : print)(
      `Installing canonspec ${version} for this machine in ${tilde(paths.runtime)} (one time, a few minutes)...`,
    );
    installIntoRuntime({
      paths,
      version,
      run,
      env,
      stdio: json ? ['ignore', 2, 2] : 'inherit',
      failure: ({ command, why }) =>
        `Installing canonspec for this machine failed (npm ${why}); fix what npm printed and run "npx canonspec init" again, or install it yourself with: ${command}`,
    });
  }
  return runInstalled({ paths, argv, run, env });
}
