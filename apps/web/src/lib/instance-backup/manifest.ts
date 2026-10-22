// manifest.json is the first entry of every backup archive and the contract between export and
// import. Import refuses any formatVersion it does not know rather than guessing at a layout.
import { z } from 'zod';
import { BackupError } from './errors';

export const MANIFEST_FORMAT_VERSION = 1;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const bytes = z.number().int().nonnegative();

export const manifestSchema = z.object({
  formatVersion: z.literal(MANIFEST_FORMAT_VERSION),
  createdAt: z.string(),
  postgresServerVersion: z.string(),
  liveExport: z.boolean(),
  migrations: z.array(z.string()),
  rowCounts: z.record(z.string(), z.number().int().nonnegative()),
  dbDump: z.object({ sha256, bytes }),
  uploads: z.array(z.object({ path: z.string(), sha256, bytes })),
  warnings: z.array(z.string()),
});

export type Manifest = z.infer<typeof manifestSchema>;
export type ManifestFile = Manifest['uploads'][number];

export function parseManifest(json: string): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new BackupError('manifest.json is not valid JSON: this is not a Screen-Spec backup archive.');
  }
  if (
    typeof raw === 'object' && raw !== null && 'formatVersion' in raw &&
    raw.formatVersion !== MANIFEST_FORMAT_VERSION
  ) {
    throw new BackupError(
      `Unsupported backup formatVersion ${String(raw.formatVersion)}: this tool supports only version ${MANIFEST_FORMAT_VERSION}. Use a matching Screen-Spec release to import it.`,
    );
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BackupError(
      `manifest.json is not a valid Screen-Spec backup manifest (${parsed.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ')}).`,
    );
  }
  return parsed.data;
}

// UTC so archives and moved-aside directories from different machines sort consistently.
export function utcStamp(now: Date): string {
  const s = now.toISOString(); // 2026-10-08T06:05:09.000Z
  return `${s.slice(0, 10).replaceAll('-', '')}-${s.slice(11, 19).replaceAll(':', '')}`;
}

export function backupFileName(now: Date): string {
  return `screenspec-backup-${utcStamp(now)}.tar.gz`;
}

// Migrations the backup has but this code lacks mean the backup is from a newer release;
// the reverse (newer code, older backup) is fine because migrate deploy catches up.
export function findUnknownMigrations(backup: string[], available: string[]): string[] {
  const have = new Set(available);
  return backup.filter((m) => !have.has(m));
}

export type RowCountDiff = { table: string; expected: number | null; actual: number | null };

// null means the table is absent on that side. Only differing tables are returned, sorted by name.
export function diffRowCounts(
  expected: Record<string, number>,
  actual: Record<string, number>,
): RowCountDiff[] {
  const tables = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  const diffs: RowCountDiff[] = [];
  for (const table of tables) {
    const e = table in expected ? expected[table] : null;
    const a = table in actual ? actual[table] : null;
    if (e !== a) diffs.push({ table, expected: e, actual: a });
  }
  return diffs;
}
