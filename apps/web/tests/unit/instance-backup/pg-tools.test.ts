import { describe, expect, it } from 'vitest';
import { BackupError } from '../../../src/lib/instance-backup/errors';
import { formatToolFailure, parseDatabaseUrl, parsePgToolMajor, passwordlessUrl } from '../../../src/lib/instance-backup/pg-tools';

describe('parseDatabaseUrl', () => {
  it('decodes a percent-encoded password and drops the query', () => {
    expect(parseDatabaseUrl('postgresql://u:a%2Fb%2Bc@localhost:5433/db?schema=public')).toEqual({
      cleanUrl: 'postgresql://u:a%2Fb%2Bc@localhost:5433/db',
      user: 'u',
      password: 'a/b+c',
      database: 'db',
    });
  });
  it('rejects an unparseable URL', () => {
    expect(() => parseDatabaseUrl('not a url')).toThrow(BackupError);
  });
  it('rejects a URL without user or database', () => {
    expect(() => parseDatabaseUrl('postgresql://localhost:5432/db')).toThrow(BackupError);
    expect(() => parseDatabaseUrl('postgresql://u:p@localhost:5432/')).toThrow(BackupError);
  });
});

describe('parsePgToolMajor', () => {
  it('parses tool versions', () => {
    expect(parsePgToolMajor('pg_dump (PostgreSQL) 17.6')).toBe(17);
    expect(parsePgToolMajor('pg_restore (PostgreSQL) 16.10 (Homebrew)')).toBe(16);
  });
  it('throws on unrecognised output', () => {
    expect(() => parsePgToolMajor('garbage')).toThrow(BackupError);
  });
});

describe('secrets and failure messages', () => {
  it('rejects a malformed percent-escape', () => {
    expect(() => parseDatabaseUrl('postgresql://u:a%zz@localhost:5432/db')).toThrow(BackupError);
  });
  it('strips the password but keeps user, host, port and database', () => {
    const { cleanUrl } = parseDatabaseUrl('postgresql://u:s3cr%2Ft@db.example:5433/mydb?schema=public');
    expect(passwordlessUrl(cleanUrl)).toBe('postgresql://u@db.example:5433/mydb');
  });
  it('never leaks err.message (which holds the command line) when stderr is empty', () => {
    const err = Object.assign(new Error('Command failed: pg_dump --dbname=postgresql://u:SECRET@h/db'), { code: 1 });
    const e = formatToolFailure('pg_dump', err, '  ');
    expect(e).toBeInstanceOf(BackupError);
    expect(e.message).toContain('pg_dump');
    expect(e.message).toContain('exit code 1');
    expect(e.message).not.toContain('SECRET');
  });
  it('names a missing docker binary as Docker, not --docker-container', () => {
    const e = formatToolFailure('docker', { code: 'ENOENT' }, '');
    expect(e.message).toMatch(/docker/);
    expect(e.message).not.toContain('--docker-container');
  });
  it('suggests --docker-container when a pg tool is missing', () => {
    expect(formatToolFailure('pg_dump', { code: 'ENOENT' }, '').message).toContain('--docker-container');
  });
});
