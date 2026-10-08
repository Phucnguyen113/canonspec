import { describe, expect, it } from 'vitest';
import { BackupError } from '../../../src/lib/instance-backup/errors';
import { parseDatabaseUrl, parsePgToolMajor } from '../../../src/lib/instance-backup/pg-tools';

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
