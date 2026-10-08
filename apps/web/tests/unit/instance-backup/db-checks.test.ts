import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import {
  appliedMigrations,
  countRows,
  listDesigns,
  listPublicTables,
  otherConnectionCount,
  serverVersion,
  snapshotStats,
  withClient,
} from '../../../src/lib/instance-backup/db-checks';
import { BackupError } from '../../../src/lib/instance-backup/errors';
import { assertPgToolVersion } from '../../../src/lib/instance-backup/pg-tools';
import { UNIT_TEST_DATABASE_URL, assertUnitTestDatabase } from '../support/db';
import { createTestDesign, createTestProject, createTestScreen } from '../support/fixtures';
import { testPgTarget } from '../support/pg-target';
import { resetUnitTestDb } from '../support/reset-db';

const target = testPgTarget();

beforeEach(async () => {
  assertUnitTestDatabase(UNIT_TEST_DATABASE_URL);
  await resetUnitTestDb();
});

describe('db-checks', () => {
  it('reports the server major version', async () => {
    const v = await withClient(UNIT_TEST_DATABASE_URL, serverVersion);
    expect(v.major).toBe(17);
    expect(v.full).toMatch(/^17\./);
  });

  it('counts rows per table, excluding _prisma_migrations', async () => {
    await createTestProject();
    const counts = await withClient(UNIT_TEST_DATABASE_URL, countRows);
    expect(counts.Project).toBe(1);
    expect(counts).not.toHaveProperty('_prisma_migrations');
  });

  it('lists public tables including _prisma_migrations', async () => {
    const tables = await withClient(UNIT_TEST_DATABASE_URL, listPublicTables);
    expect(tables).toContain('_prisma_migrations');
    expect(tables).toContain('Project');
  });

  it('lists applied migrations', async () => {
    const names = await withClient(UNIT_TEST_DATABASE_URL, appliedMigrations);
    expect(names).toContain('20260711075615_init');
  });

  it('reads migrations and row counts together', async () => {
    await createTestProject();
    const stats = await withClient(UNIT_TEST_DATABASE_URL, snapshotStats);
    expect(stats.migrations).toEqual(await withClient(UNIT_TEST_DATABASE_URL, appliedMigrations));
    expect(stats.rowCounts).toEqual(await withClient(UNIT_TEST_DATABASE_URL, countRows));
    expect(stats.rowCounts.Project).toBe(1);
  });

  it('lists designs', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await createTestDesign(screen.id);
    const designs = await withClient(UNIT_TEST_DATABASE_URL, listDesigns);
    expect(designs).toEqual([{ id: design.id, screenId: screen.id }]);
  });

  it('counts other connections', async () => {
    await prisma.$queryRaw`SELECT 1`;
    expect(await withClient(UNIT_TEST_DATABASE_URL, otherConnectionCount)).toBeGreaterThanOrEqual(1);
  });
});

describe.skipIf(!target)('assertPgToolVersion', () => {
  it('accepts a tool at or above the server major', async () => {
    await expect(assertPgToolVersion(target!, 'pg_dump', 17)).resolves.toBeUndefined();
  });
  it('rejects a tool older than the server', async () => {
    await expect(assertPgToolVersion(target!, 'pg_dump', 99)).rejects.toBeInstanceOf(BackupError);
  });
});
