// Gives a BR number to every business rule that has none, and touches nothing else.
//
// The migration's one-time backfill numbered every rule that existed when it ran. A rule can
// still end up NULL afterwards: one created by the previous build while the deploy was rolling
// out, or after a rollback to a build that does not know `ruleNumber`. Those read as `BR-?` in the app and `BL-<badge>`
// in the viewer until they get a number. This is the repair, run after a deploy
// (docs/deployment.md, scripts/backfill-rule-numbers.ts).
//
// Idempotent: only NULL rows of specScope='screen' are written, each screen continuing after its
// current max (over every node that still holds a number, like nextRuleNumber), in badge order.
// A second run finds no NULL rows and changes nothing.
//
// No '@/' imports and no 'server-only': the tsx script imports this file directly. The client
// type is structural so both the app's extended client and the script's plain one fit.
interface RawSqlTx {
  $queryRawUnsafe(sql: string): Promise<unknown>;
  $executeRawUnsafe(sql: string): Promise<number>;
}
export interface FillRuleNumbersDb {
  $transaction<R>(fn: (tx: RawSqlTx) => Promise<R>): Promise<R>;
}

// Same lock the app takes before allocating a number (assertScreenEditable), so a rule created
// while this runs cannot take the same number.
const LOCK_SCREENS_SQL = `
SELECT s.id FROM "Screen" s
WHERE s.id IN (SELECT DISTINCT "screenId" FROM "Node" WHERE "specScope" = 'screen' AND "ruleNumber" IS NULL)
ORDER BY s.id
FOR UPDATE`;

export const FILL_NULL_RULE_NUMBERS_SQL = `
UPDATE "Node" n SET "ruleNumber" = r.base + r.rn
FROM (
  SELECT x.id,
         ROW_NUMBER() OVER (PARTITION BY x."screenId" ORDER BY x."badgeNumber", x.id) AS rn,
         COALESCE((SELECT MAX(m."ruleNumber") FROM "Node" m WHERE m."screenId" = x."screenId"), 0) AS base
  FROM "Node" x
  WHERE x."specScope" = 'screen' AND x."ruleNumber" IS NULL
) r
WHERE n.id = r.id`;

/** Returns how many rules got a number. */
export async function fillNullRuleNumbers(db: FillRuleNumbersDb): Promise<number> {
  return db.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(LOCK_SCREENS_SQL);
    return tx.$executeRawUnsafe(FILL_NULL_RULE_NUMBERS_SQL);
  });
}
