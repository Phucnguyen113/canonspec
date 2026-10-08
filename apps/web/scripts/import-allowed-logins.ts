// One-off phase-3 migration (2026-10-02-organization-teams-design): makes the database agree with
// ALLOWED_GITHUB_LOGINS, which the app stops reading in this release. Dry run by default.
//
// Usage (from apps/web, with the deployment's .env in place):
//   pnpm exec tsx scripts/import-allowed-logins.ts          # print what would change
//   pnpm exec tsx scripts/import-allowed-logins.ts --apply  # do it
//
// Idempotent. Run it with the app stopped, after `prisma migrate deploy` and before starting the
// new build, then delete ALLOWED_GITHUB_LOGINS from .env. It also lists ADMIN_GITHUB_LOGINS
// entries that would newly get in (see AllowlistImportPlan.adminOnly) but never changes them.
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { applyAllowlistImport, planAllowlistImport } from '../src/lib/org-users-core';

async function main() {
  const apply = process.argv.includes('--apply');
  let db: PrismaClient | undefined;
  try {
    process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    const plan = await planAllowlistImport(db, process.env.ALLOWED_GITHUB_LOGINS, process.env.ADMIN_GITHUB_LOGINS);
    console.log(`Create (listed, never signed in): ${plan.create.join(', ') || '(none)'}`);
    console.log(`Deactivate (has a row, not listed): ${plan.deactivate.map((d) => d.githubLogin).join(', ') || '(none)'}`);
    // Report only, in both modes: this script never changes them. Trim ADMIN_GITHUB_LOGINS
    // before restarting if any of these should not get in.
    console.log(
      `Will be able to sign in as admin via ADMIN_GITHUB_LOGINS but are NOT on ALLOWED_GITHUB_LOGINS: ${plan.adminOnly.join(', ') || '(none)'}`,
    );
    if (!apply) {
      console.log('\nDry run. Re-run with --apply to make these changes.');
    } else {
      const result = await applyAllowlistImport(db, plan);
      console.log(`\nCreated ${result.created.length}, deactivated ${result.deactivated.length}.`);
      if (result.skipped.length > 0) {
        console.error('\nWARNING: these users are NOT on the list but stay ACTIVE, because deactivating them was refused:');
        for (const s of result.skipped) console.error(`  ${s.githubLogin}: ${s.reason}${s.reason === 'last-admin' ? ' (the last active admin cannot be deactivated; make another admin first, then re-run)' : ''}`);
        process.exitCode = 1;
      }
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await db?.$disconnect();
  }
}

void main();
