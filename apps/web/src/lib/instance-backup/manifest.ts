// manifest.json is the first entry of every backup archive and the contract between export and
// import. Import refuses any formatVersion it does not know rather than guessing at a layout.
import { z } from 'zod';
import { BackupError } from './errors';

/** The format export writes. Import reads every format in SUPPORTED_FORMAT_VERSIONS. */
export const MANIFEST_FORMAT_VERSION = 2;
const SUPPORTED_FORMAT_VERSIONS = [1, 2];

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const bytes = z.number().int().nonnegative();
const count = z.number().int().nonnegative();
const manifestFile = z.object({ path: z.string(), sha256, bytes });

// Format 1: one `pg_dump -Fc` file (db.dump).
const manifestV1Schema = z.object({
  formatVersion: z.literal(1),
  createdAt: z.string(),
  postgresServerVersion: z.string(),
  liveExport: z.boolean(),
  migrations: z.array(z.string()),
  rowCounts: z.record(z.string(), count),
  dbDump: z.object({ sha256, bytes }),
  uploads: z.array(manifestFile),
  warnings: z.array(z.string()),
});

// Format 2: one COPY text file per table, data/<name>.copy, read in one snapshot. The table name
// becomes a file name on import, so it may not hold a path separator or be `.`/`..`.
const tableEntry = z
  .object({
    name: z.string().regex(/^[^/\\\0]+$/).refine((n) => n !== '.' && n !== '..', 'not a file name'),
    columns: z.array(z.string()),
    rows: count,
    file: z.string(),
    sha256,
    bytes,
  })
  .refine((t) => t.file === `data/${t.name}.copy`, { message: 'file must be data/<name>.copy', path: ['file'] });

const manifestV2Schema = z.object({
  formatVersion: z.literal(2),
  createdAt: z.string(),
  postgresServerVersion: z.string(),
  migrations: z.array(z.string()),
  tables: z.array(tableEntry),
  uploads: z.array(manifestFile),
  warnings: z.array(z.string()),
});

const manifestSchema = z.discriminatedUnion('formatVersion', [manifestV1Schema, manifestV2Schema]);

export type ManifestV1 = z.infer<typeof manifestV1Schema>;
export type ManifestV2 = z.infer<typeof manifestV2Schema>;
export type Manifest = ManifestV1 | ManifestV2;
export type ManifestFile = z.infer<typeof manifestFile>;
export type TableEntry = z.infer<typeof tableEntry>;

export function parseManifest(json: string): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new BackupError('manifest.json is not valid JSON: this is not a Screen-Spec backup archive.');
  }
  if (
    typeof raw === 'object' && raw !== null && 'formatVersion' in raw &&
    !SUPPORTED_FORMAT_VERSIONS.includes(raw.formatVersion as number)
  ) {
    throw new BackupError(
      `Unsupported backup formatVersion ${String(raw.formatVersion)}: this tool supports versions ${SUPPORTED_FORMAT_VERSIONS.join(' and ')}. Use a matching Screen-Spec release to import it.`,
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
