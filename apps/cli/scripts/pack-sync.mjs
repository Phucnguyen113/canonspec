// `node scripts/pack-sync.mjs <destDir>`: assembles the canonspec-sync package in a temp folder
// and runs `npm pack` into destDir. The last line printed is the tarball's absolute path.
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { npmCommand } from '../lib/npm.mjs';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..');
const destDir = process.argv[2] ? resolve(process.argv[2]) : null;
if (!destDir) {
  process.stderr.write('Usage: node scripts/pack-sync.mjs <destDir>\n');
  process.exit(2);
}

const { version } = JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8'));
const stage = mkdtempSync(join(tmpdir(), 'canonspec-sync-pack-'));
try {
  mkdirSync(join(stage, 'bin'));
  mkdirSync(join(stage, 'lib'));
  const template = readFileSync(join(cli, 'sync-package', 'package.json.tmpl'), 'utf8');
  writeFileSync(join(stage, 'package.json'), template.replace('__VERSION__', version));
  copyFileSync(join(cli, 'sync-package', 'bin', 'canonspec-sync.mjs'), join(stage, 'bin', 'canonspec-sync.mjs'));
  copyFileSync(join(cli, 'sync-package', 'README.md'), join(stage, 'README.md'));
  copyFileSync(join(cli, 'LICENSE'), join(stage, 'LICENSE'));
  for (const file of ['sync.mjs', 'mcp-http.mjs', 'excel.mjs', 'agent.mjs', 'checklist.mjs', 'skills-install.mjs']) copyFileSync(join(cli, 'lib', file), join(stage, 'lib', file));
  // What `canonspec-sync skills install` copies (skillsSource() finds it at ../skills).
  cpSync(join(cli, '..', 'skills', 'plugin', 'skills'), join(stage, 'skills'), { recursive: true });

  mkdirSync(destDir, { recursive: true });
  const { command, args } = npmCommand();
  const run = spawnSync(command, [...args, 'pack', '--json', '--pack-destination', destDir], {
    cwd: stage,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (run.status !== 0) {
    process.stderr.write(`npm pack failed (${run.status ?? run.error?.message})\n`);
    process.exit(1);
  }
  const [{ filename }] = JSON.parse(run.stdout);
  console.log(join(destDir, filename));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
