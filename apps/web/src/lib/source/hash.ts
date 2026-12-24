// The hash of a source piece (design 2026-12-22-spec-rewrite §5.2). Line endings, blanks at the
// end of a line and blank lines around the piece do not count; every other difference does.
import { createHash } from 'node:crypto';

/** Drops trailing spaces and tabs. A loop: `/[ \t]+$/` backtracks badly on long runs inside a line. */
function trimLineEnd(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--;
  return line.slice(0, end);
}

export function sourcePieceHash(text: string): string {
  const lines = text.split(/\r\n|\r|\n/).map(trimLineEnd);
  const from = lines.findIndex((l) => l !== '');
  const to = lines.findLastIndex((l) => l !== '');
  const normalized = from < 0 ? '' : lines.slice(from, to + 1).join('\n');
  return createHash('sha256').update(normalized).digest('hex');
}
