// Post-deploy repair for business-rule codes (2026-10-16-business-rules-readable-refs): gives a
// BR number to every rule that has none. A rule created by the previous build during the deploy
// window, or by an older build after a rollback, is stored without one. Existing numbers never
// change. See src/lib/spec-write/fill-rule-numbers.ts for the SQL.
//
// Usage (from apps/web, with the deployment's .env in place):
//   pnpm exec tsx scripts/backfill-rule-numbers.ts
//
// Idempotent and safe while the app runs: it takes the same per-screen lock as a rule create,
// and a second run reports 0.
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { fillNullRuleNumbers } from '../src/lib/spec-write/fill-rule-numbers';

async function main() {
  let db: PrismaClient | undefined;
  try {
    process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    const filled = await fillNullRuleNumbers(db);
    console.log(`Numbered ${filled} business rule(s) that had no BR code.`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await db?.$disconnect();
  }
}

void main();
