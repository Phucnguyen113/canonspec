import type { LocMap } from './loc-access';

// Per-item code shown on the canvas and in lists. Business rules (specScope='screen') carry a
// per-screen number `BR-n`; nodes keep their badge `#n`. Pure: callers pass the row fields in.

export interface ItemCodeInput {
  specScope: string;
  badge: number;
  ruleNumber?: number | null;
  // The ID written in an imported spec (`B6`, `UI-6`). Shown instead of the generated code.
  externalKey?: string | null;
}

// `BR-?` is a rule row with no number yet (created by an older build during a deploy or after a
// rollback; apps/web/scripts/backfill-rule-numbers.ts fills it). It must never fall back to a `BL-`
// prefix, which is the retired scheme.
export function itemCodeLabel(item: ItemCodeInput): string {
  if (item.externalKey) return item.externalKey;
  if (item.specScope !== 'screen') return `#${item.badge}`;
  return item.ruleNumber == null ? 'BR-?' : `BR-${item.ruleNumber}`;
}

// Only a whole query of `BR`, an optional `-` or space, then digits. A rule code glued to other
// text (`ABR-6`, `BR-6x`) is not a rule code, so search does not treat it as one.
const RULE_CODE_QUERY = /^br[-\s]?(\d+)$/i;

export function parseRuleCodeQuery(query: string): number | null {
  const match = RULE_CODE_QUERY.exec(query.trim());
  return match ? Number(match[1]) : null;
}

// A rule name is what the reader sees on a chip, so it should be a few words. Soft limit: the
// editor warns, it never blocks a save. Counted by code point so Japanese and emoji count once.
export const RULE_NAME_MAX_CHARS = 60;

export function isRuleNameTooLong(name: LocMap, primaryLanguage: string): boolean {
  return [...(name[primaryLanguage] ?? '').trim()].length > RULE_NAME_MAX_CHARS;
}
