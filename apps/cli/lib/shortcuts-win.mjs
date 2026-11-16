// `canonspec` and `cspec` on Windows: a .cmd shim (cmd.exe, PowerShell) and an extensionless sh
// shim (Git Bash) in a directory that is already on this user's PATH. Windows has no symlinks
// without admin rights or Developer Mode, so each shim runs `node <script>` instead. Same rules as
// shortcuts.mjs: never create a directory, never edit PATH, never replace a file that is not ours
// (told apart by the `canonspec-shim:` marker line).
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

export function linkCommandsWindows({ paths, env = process.env, execPath = process.execPath, fs = nodeFs } = {}) {
  const result = { dir: null, linked: [], skipped: [], hint: null };
  const script = runtimeScript(paths);
  try {
    const onPath = new Set((env.PATH ?? env.Path ?? '').split(';').filter(Boolean).map(sameKey));
    const candidates = [env.APPDATA && joinLike(env.APPDATA, 'npm'), dirnameLike(execPath)].filter(Boolean);
    const dir = candidates.find((candidate) => {
      if (!onPath.has(sameKey(candidate))) return false;
      try {
        if (!fs.statSync(candidate).isDirectory()) return false;
        fs.accessSync(candidate, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    });
    if (!dir) return { ...result, hint: `node "${script}"` };
    result.dir = dir;

    const cmdText = `@echo off\r\nrem ${MARKER} ${paths.home}\r\nnode "${script}" %*\r\n`;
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
