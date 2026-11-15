// The web compare page's data (spec §4): the pair resolveRevisionPair picks (approved ↔ newest by
// default), put in order — a `from` newer than `to` is swapped and says so, so added / removed
// never come out backwards — then diffed and mapped to spec items.
import 'server-only';
import { diffDesignRevisions, type DesignChange, type DesignChangeKind } from '@screen-spec/shared';
import { mapChangesToItems } from './since-approval';
import { resolveRevisionPair } from './mcp-read';

export interface ComparedSide {
  number: number;
  width: number;
  height: number;
}

export type ComparedChange = DesignChange & { nodeId?: string; itemName?: string };

export type DesignComparison =
  | { status: 'only-one-version' }
  | { status: 'unknown-revision'; unknown: number; available: number[] }
  | { status: 'same-version'; number: number }
  | {
      status: 'ok';
      /** The numbers were given newest first and were swapped. */
      swapped: boolean;
      from: ComparedSide;
      to: ComparedSide;
      changes: ComparedChange[];
      counts: Record<DesignChangeKind, number>;
      uncomparable: { from: number; to: number };
    };

export async function compareDesignRevisions(
  screenId: string,
  designId: string,
  locale: 'vi' | 'en' | 'ja',
  opts: { from?: number; to?: number },
): Promise<DesignComparison> {
  const pair = await resolveRevisionPair(screenId, designId, opts);
  if (!pair.ok) return pair.reason === 'only-one-version' ? { status: 'only-one-version' } : { status: 'unknown-revision', unknown: pair.unknown, available: pair.available };
  if (pair.from.number === pair.to.number) return { status: 'same-version', number: pair.from.number };
  const swapped = pair.from.number > pair.to.number;
  const [from, to] = swapped ? [pair.to, pair.from] : [pair.from, pair.to];
  const diff = diffDesignRevisions(from, to);
  const changes = await mapChangesToItems(screenId, designId, diff, locale);
  const side = (r: typeof from): ComparedSide => ({ number: r.number, width: r.width, height: r.height });
  return { status: 'ok', swapped, from: side(from), to: side(to), changes, counts: diff.counts, uncomparable: diff.uncomparable };
}

/** A `?from=` / `?to=` value as a revision number, or undefined when absent or not a number. */
export function revisionParam(value: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw && /^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : undefined;
}
