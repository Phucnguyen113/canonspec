import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadWebEnv, resolveFromInvocation } from '../../../src/lib/instance-backup/cli';
import { BackupError } from '../../../src/lib/instance-backup/errors';

describe('resolveFromInvocation', () => {
  it('resolves against INIT_CWD (where pnpm was invoked), not the package directory', () => {
    const env = { INIT_CWD: path.resolve('/repo') };
    expect(resolveFromInvocation('backups', env, path.resolve('/repo/apps/web'))).toBe(path.resolve('/repo/backups'));
    expect(resolveFromInvocation(undefined, env, path.resolve('/repo/apps/web'))).toBe(path.resolve('/repo'));
  });
  it('falls back to the process cwd without INIT_CWD', () => {
    expect(resolveFromInvocation('a.tar.gz', {}, path.resolve('/here'))).toBe(path.resolve('/here/a.tar.gz'));
    expect(resolveFromInvocation(undefined, {}, path.resolve('/here'))).toBe(path.resolve('/here'));
  });
  it('keeps an absolute path', () => {
    const abs = path.resolve('/backups/x.tar.gz');
    expect(resolveFromInvocation(abs, { INIT_CWD: path.resolve('/repo') }, path.resolve('/here'))).toBe(abs);
  });
});

describe('loadWebEnv', () => {
  let tmp: string;
  const KEY = 'INSTANCE_BACKUP_CLI_TEST_VAR';
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-test-'));
    delete process.env[KEY];
  });
  afterEach(async () => {
    delete process.env[KEY];
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('explains a missing .env instead of throwing a raw ENOENT', () => {
    let caught: unknown;
    try {
      loadWebEnv(path.join(tmp, '.env'));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(BackupError);
    expect((caught as Error).message).toMatch(/apps\/web\/\.env not found.*docs\/deployment\.md/);
  });

  it('loads the file without overriding variables already set', async () => {
    const file = path.join(tmp, '.env');
    await fs.writeFile(file, `${KEY}=from-file\n`);
    loadWebEnv(file);
    expect(process.env[KEY]).toBe('from-file');
    process.env[KEY] = 'from-shell';
    loadWebEnv(file);
    expect(process.env[KEY]).toBe('from-shell');
  });
});
