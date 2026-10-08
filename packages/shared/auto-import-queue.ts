// Pure decision logic for the bulk-import form's opt-in auto mode: which pasted lines become
// rows on the auto path vs. the manual "Add to list" path, which rows auto mode is allowed to
// run, and what the textarea should keep after a blur. Kept here (not in
// apps/web/src/lib/figma/) because apps/web/tests/unit/ requires a live Postgres via
// prisma migrate deploy and is NOT wired into root `pnpm test` -- the guard this module exists
// to provide would go untested by CI if it lived there. See plan.md decision 10.
//
// The auto path and the manual "Add to list" path deliberately diverge on what counts as a
// valid line: manual keeps every non-empty line (including a Figma URL missing node-id) so the
// server's specific guidance message still reaches the user; auto only ever materializes a line
// it's confident is a real, complete frame URL, because materializing one fires a real request
// a second later.

import { figmaFrameKey } from './figma-url';

/** Minimal row shape this module needs -- callers pass their real row type through the
 * generic on pickAutoRunnable, so this stays a structural subset rather than the app's
 * full ImportRow. */
export type QueueRow = {
  url: string;
  status: string;
  autoOrigin?: boolean;
};

export type NewRowSeed = { url: string; key: string | null };

const FIGMA_HOSTS = new Set(['figma.com']);

/** True for an https URL on figma.com or a figma.com subdomain. Used only on the auto path --
 * the manual path accepts anything the user pastes and lets the server explain why a given URL
 * doesn't work. */
export function isFigmaUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  return FIGMA_HOSTS.has(parsed.hostname) || [...FIGMA_HOSTS].some((host) => parsed.hostname.endsWith(`.${host}`));
}

// normalizeFigmaNodeId (packages/shared/figma-url.ts) splits on the first dash without
// validating either side, so a still-being-typed "45617-4" normalizes to "45617:4" without
// ever returning null. A plain "both sides are digits" check can't tell that apart from a
// genuine short id -- "4" is digits too. Every figmaNodeId currently in the database has at
// least 3 digits on each side (checked directly against the DB before picking this number), so
// requiring 2+ digits rejects an obviously-still-typing single digit without rejecting any real
// id seen so far. This is a heuristic, not a guarantee: debounce (phase 2) is what actually
// stops a fully-plausible-looking short id from firing early, same as it's the only guard for
// any node-id shape this check doesn't happen to catch.
const MIN_NODE_ID_DIGITS = 2;

function hasCompleteDigitNodeId(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const raw = parsed.searchParams.get('node-id');
  if (!raw) return false;
  const decoded = decodeURIComponent(raw);
  const [left, right] = decoded.includes(':') ? decoded.split(':') : decoded.split('-');
  const digits = new RegExp(`^\\d{${MIN_NODE_ID_DIGITS},}$`);
  return digits.test(left ?? '') && digits.test(right ?? '');
}

type ParsedLine = { raw: string; key: string | null };

/** Split the textarea into trimmed, non-blank lines and compute each one's frame identity
 * once. Shared by both collectors so they can never drift on what a "line" is -- only on
 * what they do with a line whose key is null. */
function parseLines(bulkText: string): ParsedLine[] {
  return bulkText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((raw) => ({ raw, key: figmaFrameKey(raw) }));
}

function existingKeys(rows: readonly QueueRow[]): Set<string> {
  const keys = new Set<string>();
  for (const row of rows) {
    const key = figmaFrameKey(row.url);
    if (key) keys.add(key);
  }
  return keys;
}

/** Auto path: from the textarea, only lines confident enough to fire a real request
 * unattended. Drops lines that don't parse into a frame key, lines outside figma.com, lines
 * whose node-id isn't fully typed yet, lines that already have a row (any status, including
 * done/failed), lines whose key was dismissed, and duplicates within the same batch. */
export function collectAutoRows(
  bulkText: string,
  rows: readonly QueueRow[],
  dismissedKeys: ReadonlySet<string>,
): NewRowSeed[] {
  const seen = existingKeys(rows);
  const out: NewRowSeed[] = [];

  for (const { raw, key } of parseLines(bulkText)) {
    if (!key) continue;
    if (!isFigmaUrl(raw) || !hasCompleteDigitNodeId(raw)) continue;
    if (seen.has(key) || dismissedKeys.has(key)) continue;
    seen.add(key);
    out.push({ url: raw, key });
  }

  return out;
}

/** Manual "Add to list" path: keep every non-empty line, including ones the server will
 * reject with a specific message (a figma.com URL missing node-id, garbage text). Only
 * dedupes -- by frame key when one exists, by the trimmed raw string otherwise -- and skips
 * lines that already have a row. Does NOT consult dismissedKeys: a manual click is an explicit
 * action and should never be silently blocked by an earlier auto-mode dismissal. */
export function collectManualRows(bulkText: string, rows: readonly QueueRow[]): NewRowSeed[] {
  const seenKeys = existingKeys(rows);
  const seenRaw = new Set(rows.map((row) => row.url.trim()).filter((url) => url !== ''));
  const batchRaw = new Set<string>();
  const out: NewRowSeed[] = [];

  for (const { raw, key } of parseLines(bulkText)) {
    if (key) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
    } else {
      if (seenRaw.has(raw) || batchRaw.has(raw)) continue;
      batchRaw.add(raw);
    }
    out.push({ url: raw, key });
  }

  return out;
}

/** Rows auto mode is allowed to run right now, filtered by ORIGIN, not status. Written as an
 * allow-list on purpose: a deny-list would silently let any future RowStatus default to
 * runnable. Only a row collectAutoRows itself created (autoOrigin === true) and that is still
 * idle with a non-empty url qualifies -- a prefilled defaultUrl row and a row being hand-typed
 * both stay excluded because they were never tagged autoOrigin. */
export function pickAutoRunnable<T extends QueueRow>(rows: readonly T[]): T[] {
  return rows.filter((row) => row.autoOrigin === true && row.status === 'idle' && row.url.trim() !== '');
}

/** What the textarea should keep after a blur: lines that haven't become a row yet AND
 * haven't been dismissed. A line that materialized into a row, or whose key is in
 * dismissedKeys, is dropped -- everything else (including still-incomplete lines) survives
 * verbatim, in order. */
export function stripMaterializedLines(
  bulkText: string,
  rows: readonly QueueRow[],
  dismissedKeys: ReadonlySet<string>,
): string {
  const seen = existingKeys(rows);
  const lines = bulkText.split('\n');
  const kept = lines.filter((line) => {
    const trimmed = line.trim();
    if (trimmed === '') return true;
    const key = figmaFrameKey(trimmed);
    if (!key) return true;
    return !seen.has(key) && !dismissedKeys.has(key);
  });
  return kept.join('\n');
}
