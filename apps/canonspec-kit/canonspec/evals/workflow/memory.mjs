// Where Claude Code keeps a project's auto-memory: <config dir>/projects/<real repo path with every
// non-alphanumeric character as '-'>/memory. configDir null means ~/.claude.
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function memoryDirOf(configDir, repoDir) {
  return join(configDir ?? join(homedir(), '.claude'), 'projects', realpathSync(repoDir).replace(/[^A-Za-z0-9]/g, '-'), 'memory');
}

// Every file under dir as { rel, bytes }, sorted by rel; [] when the folder is missing.
export function listMemory(dir) {
  const out = [];
  const walk = (d, prefix) => {
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), rel);
      else out.push({ rel, bytes: statSync(join(d, e.name)).size });
    }
  };
  walk(dir, '');
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}
