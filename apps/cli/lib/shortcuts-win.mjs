// `canonspec` and `cspec` on Windows: a .cmd shim (cmd.exe, PowerShell) and an extensionless sh
// shim (Git Bash) in a directory on this user's PATH. Windows has no symlinks without admin rights
// or Developer Mode, so each shim runs `node <script>` instead. Same rules as shortcuts.mjs: never
// edit PATH, never replace a file that is not ours (told apart by the `canonspec-shim:` marker
// line). Unlike there, a directory may be created: one that is on PATH but does not exist yet
// (an MSI Node lists %APPDATA%\npm before the first `npm -g` makes it).
import { spawnSync } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { win32 } from 'node:path';
import { runtimeScript } from './self-install.mjs';

const COMMAND_NAMES = ['canonspec', 'cspec'];
const MARKER = 'canonspec-shim:';
const errorText = (err) => err?.code ?? err?.message ?? String(err);

// Windows path comparison: case-insensitive, either slash, no trailing slash. Tests on other
// systems pass POSIX temp directories, which this treats the same way.
const sameKey = (p) => p.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
const joinLike = (base, name) => (base.includes('\\') ? win32.join(base, name) : `${base.replace(/\/+$/, '')}/${name}`);
const dirnameLike = (p) => (p.includes('\\') ? win32.dirname(p) : p.slice(0, Math.max(p.lastIndexOf('/'), 0)) || '/');

// %NAME% expanded from env, the name matched without regard to case as Windows does; an unknown
// name stays as written.
function expandVars(text, env) {
  return text.replace(/%([^%;]+)%/g, (whole, name) => {
    const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
    return key === undefined ? whole : env[key];
  });
}

// Reads HKCU\Environment's Path unexpanded. PowerShell rather than reg.exe: reg prints in the
// console code page, which garbles a non-ASCII user name; this prints JSON with every non-ASCII
// character as \uXXXX, which survives any code page.
const USER_PATH_SCRIPT = [
  "$p = (Get-Item -LiteralPath 'HKCU:\\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
  "if ($p -eq $null) { $p = '' }",
  '$j = ConvertTo-Json -InputObject ([string]$p) -Compress',
  "[Console]::Out.Write([regex]::Replace($j, '[^\\x00-\\x7f]', { param($m) '\\u{0:x4}' -f [int][char]$m.Value }))",
].join('; ');

/** This user's saved Path (HKCU\Environment), unexpanded, or null when it cannot be read. A
 * harness started before install-node.ps1 added a folder there still has the old PATH. */
export function readUserPathWindows({ run = spawnSync } = {}) {
  try {
    const res = run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(USER_PATH_SCRIPT, 'utf16le').toString('base64')],
      { encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    if (res?.error || res?.status !== 0) return null;
    const value = JSON.parse(String(res.stdout).trim());
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

// A path as a .cmd file must hold it. cmd.exe reads batch files in the OEM code page, so a path
// under USERPROFILE is written as %USERPROFILE%\..., which cmd expands in UTF-16; a % that is
// part of the path is doubled so cmd does not expand it.
function cmdPath(path, env) {
  const profile = (env.USERPROFILE ?? '').replace(/[\\/]+$/, '');
  const head = path.slice(0, profile.length);
  if (profile && sameKey(head) === sameKey(profile) && /^[\\/]/.test(path.slice(profile.length))) {
    return `%USERPROFILE%${path.slice(profile.length).replace(/%/g, '%%')}`;
  }
  return path.replace(/%/g, '%%');
}

/**
 * Writes the shims into the first of %APPDATA%\npm and the directory of node that is on PATH and
 * writable, creating it when it does not exist yet. "On PATH" is this process's PATH or, read only
 * when that has neither, the user's saved Path (`userPath`, the registry): `init --json` often runs
 * in a harness started before the Node install added %APPDATA%\npm, and the shims are for the
 * terminals opened after it.
 */
export function linkCommandsWindows({
  paths,
  env = process.env,
  execPath = process.execPath,
  fs = nodeFs,
  userPath = readUserPathWindows,
} = {}) {
  const result = { dir: null, linked: [], skipped: [], hint: null };
  const script = runtimeScript(paths);
  try {
    const onPath = new Set((env.PATH ?? env.Path ?? '').split(';').filter(Boolean).map(sameKey));
    let saved = null; // the registry's Path entries, read at most once
    const onSavedPath = (key) => {
      if (saved === null) {
        const raw = userPath() ?? '';
        saved = new Set(raw.split(';').filter((p) => p.trim()).map((p) => sameKey(expandVars(p.trim(), env))));
      }
      return saved.has(key);
    };
    const candidates = [env.APPDATA && joinLike(env.APPDATA, 'npm'), dirnameLike(execPath)].filter(Boolean);
    const usable = (candidate) => {
      try {
        if (!fs.existsSync(candidate)) fs.mkdirSync(candidate, { recursive: true });
        if (!fs.statSync(candidate).isDirectory()) return false;
        fs.accessSync(candidate, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    };
    const dir =
      candidates.find((c) => onPath.has(sameKey(c)) && usable(c)) ??
      candidates.find((c) => !onPath.has(sameKey(c)) && onSavedPath(sameKey(c)) && usable(c));
    if (!dir) return { ...result, hint: `node "${script}"` };
    result.dir = dir;

    const cmdText = `@echo off\r\nrem ${MARKER} ${cmdPath(paths.home, env)}\r\nnode "${cmdPath(script, env)}" %*\r\n`;
    const shText = `#!/bin/sh\n# ${MARKER} ${paths.home}\nexec node "${script.replace(/\\/g, '/')}" "$@"\n`;
    for (const name of COMMAND_NAMES) {
      for (const [file, text] of [[joinLike(dir, `${name}.cmd`), cmdText], [joinLike(dir, name), shText]]) {
        try {
          let current = null;
          try {
            current = fs.readFileSync(file, 'utf8');
          } catch (err) {
            if (err.code !== 'ENOENT') throw err;
          }
          if (current !== null && !current.includes(MARKER)) {
            result.skipped.push({ name, reason: `${file} is another program, not this install's command; left as is` });
            break;
          }
          if (current !== text) fs.writeFileSync(file, text);
        } catch (err) {
          result.skipped.push({ name, reason: `could not write ${file} (${errorText(err)})` });
          break;
        }
        if (file.endsWith(name) && !result.skipped.some((s) => s.name === name)) result.linked.push(name);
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
