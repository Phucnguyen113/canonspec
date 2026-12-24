// Edit detection for spec import (design 7.6): every keyed row stores the hash of the content its
// last import wrote. The hash covers the imported fields only, in a canonical form (sorted keys),
// because Postgres jsonb does not keep key order and a row read back must hash like the content
// that was written.
import { createHash } from 'node:crypto';

export type ImportRowKind = 'screen' | 'section' | 'node' | 'ac' | 'question' | 'shared' | 'actor' | 'overview';

function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

export function importRowHash(kind: ImportRowKind, content: unknown): string {
  return createHash('sha256').update(`${kind}\n${canonical(content)}`).digest('hex');
}

export type ImportRowRef = { kind: string; key: string };

