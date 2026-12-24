// A spec issue found while rewriting (design 2026-12-22-spec-rewrite §5.6): each quoted side is
// checked against the source piece it names, and pinned to where it is (commit, file, lines, hash),
// so a reader can open the quote as it was. Runs inside the caller's transaction.
import 'server-only';
import type { ReadingIssue, ReadingIssueSide } from '@canonspec/shared';
import type { PrismaTx } from '@/lib/prisma';
import { BusinessError } from '@/lib/spec-write/errors';
import { resolveSources } from './resolve-sources';
import { piecePins } from './status';
import type { IssueInput } from './write-schema';

/** Text with every run of whitespace as one space, trimmed; `lineOf[i]`: the 0-based line of its i-th character in the original. */
function normalise(text: string): { text: string; lineOf: number[] } {
  let out = '';
  const lineOf: number[] = [];
  let line = 0;
  let space = false;
  for (const ch of text) {
    if (/\s/.test(ch)) {
      if (out.length) space = true;
    } else {
      if (space) {
        out += ' ';
        lineOf.push(line);
        space = false;
      }
      out += ch;
      for (let i = 0; i < ch.length; i++) lineOf.push(line);
    }
    if (ch === '\n') line++;
  }
  return { text: out, lineOf };
}

/** The quote's first and last line in `text` (0-based), whitespace-normalised on both sides; null when it is not there. */
export function findQuote(text: string, quote: string): { first: number; last: number } | null {
  const hay = normalise(text);
  const needle = normalise(quote).text;
  const at = needle ? hay.text.indexOf(needle) : -1;
  if (at < 0) return null;
  return { first: hay.lineOf[at], last: hay.lineOf[at + needle.length - 1] };
}

/**
 * The issue as stored (`Question.issue`): a `piece` side must name a piece of the screen (or the
 * project) still in the file, whose current text holds the quote (whitespace-normalised); it gets
 * the commit of the import that wrote the piece's current text (`piecePins`: null when that import
 * read uncommitted files), the piece's path and hash, and its lines there: the lines of the piece's
 * text the quote runs over when that text is the file's lines one for one, else the piece's whole
 * range (a table row, a piece built from lines with gaps). A `url` side is kept as given.
 * `box.designKey` must name a design of the screen. `label`: the entry, for the error messages.
 */
export async function resolveIssue(
  tx: PrismaTx,
  projectId: string,
  screenId: string,
  input: IssueInput,
  sync: { id: string; commit: string | null },
  label = 'issue',
): Promise<ReadingIssue> {
  const sideLabel = (j: number) => `${label}.sides[${j}]`;
  const keys = input.sides.flatMap((s) => ('piece' in s ? [s.piece] : []));
  const labelOf = (key: string) => sideLabel(input.sides.findIndex((s) => 'piece' in s && s.piece === key));
  const resolved = await resolveSources(tx, projectId, screenId, keys, labelOf);
  const pieces = new Map(
    (await tx.sourcePiece.findMany({ where: { id: { in: [...resolved.values()].map((p) => p.id) } }, select: { id: true, path: true, text: true, hash: true } })).map((p) => [
      p.id,
      p,
    ]),
  );
  const pins = await piecePins(tx, [...pieces.keys()]);

  const sides = input.sides.map((s, j): ReadingIssueSide => {
    if (!('piece' in s)) return { label: s.label, quote: s.quote, url: s.url };
    const piece = pieces.get(resolved.get(s.piece)!.id)!;
    const { commit, lineStart, lineEnd } = pins.get(piece.id)!;
    const found = findQuote(piece.text, s.quote);
    if (!found) throw new BusinessError(`${sideLabel(j)}: the quote is not in ${s.piece} at ${sync.commit ? sync.commit.slice(0, 7) : 'the last import'}`);
    // Per line only when the text is the file's lines one for one: a table row (one line, several
    // text lines) or a piece the CLI built from lines with gaps (blank runs folded, claimed lines
    // skipped) is pinned to its whole range.
    const perLine = piece.text.split('\n').length === lineEnd - lineStart + 1;
    return {
      label: s.label,
      quote: s.quote,
      piece: s.piece,
      commit,
      path: piece.path,
      lineStart: perLine ? lineStart + found.first : lineStart,
      lineEnd: perLine ? lineStart + found.last : lineEnd,
      hash: piece.hash,
    };
  });

  if (input.box) {
    const design = await tx.design.findFirst({ where: { screen: { projectId, screenId }, externalKey: input.box.designKey }, select: { id: true } });
    if (!design) throw new BusinessError(`${label}.box: no design "${input.box.designKey}" on this screen`);
  }
  return { title: input.title, ...(input.box ? { box: input.box } : {}), context: input.context, sides, impact: input.impact };
}
