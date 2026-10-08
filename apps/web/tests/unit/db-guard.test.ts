// Foundation test for the core-unit harness (2026-08-27-mcp-write-tools, phase 2 step 1):
// proves the harness itself works before any real core is extracted -- the DB-name guard
// rejects the wrong database, and a real Prisma client (imported the same way apps/web's own
// code does, through the `@/lib/prisma` singleton) can round-trip a row inside a
// `$transaction`, which is exactly what the fingerprint-gate contract (phase 1) requires every
// write-tool core to do.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { assertUnitTestDatabase, UNIT_TEST_DATABASE_URL } from './support/db';
import { resetUnitTestDb } from './support/reset-db';

describe('core-unit harness DB guard', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('rejects a database whose name does not end in _unit_test', () => {
    expect(() => assertUnitTestDatabase('postgresql://x:y@localhost:5432/screenspec')).toThrow(/_unit_test/);
    expect(() => assertUnitTestDatabase('postgresql://x:y@localhost:5432/screenspec_test')).toThrow(/_unit_test/);
    expect(() => assertUnitTestDatabase(UNIT_TEST_DATABASE_URL)).not.toThrow();
  });

  it('round-trips a row through the real Prisma client inside a $transaction', async () => {
    const created = await prisma.$transaction(async (tx) => tx.project.create({ data: { id: 'unit-test-db-guard-project', name: 'DB Guard Project' } }));
    expect(created.name).toBe('DB Guard Project');

    const found = await prisma.project.findUnique({ where: { id: 'unit-test-db-guard-project' } });
    expect(found?.name).toBe('DB Guard Project');
  });
});
