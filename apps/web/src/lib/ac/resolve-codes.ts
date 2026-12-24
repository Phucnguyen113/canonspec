// Turn the AC codes an agent typed into criteria of one screen. A criterion with an original ID
// (imported, e.g. `AC-9`) matches that ID, in any case; its generated number is not shown, so a
// number code (`AC-5`, `5`) only reaches criteria without an original ID.
export function resolveAcCodes<A extends { number: number; externalKey: string | null }>(
  all: readonly A[],
  codes: readonly string[],
): { found: A[]; unknown: string[] } {
  const byKey = new Map(all.filter((a) => a.externalKey).map((a) => [a.externalKey!.toLowerCase(), a]));
  const byNumber = new Map(all.filter((a) => !a.externalKey).map((a) => [a.number, a]));
  const found: A[] = [];
  const unknown: string[] = [];
  for (const code of codes) {
    const n = /^\s*(?:AC-?)?(\d+)\s*$/i.exec(code)?.[1];
    const hit = byKey.get(code.trim().toLowerCase()) ?? (n === undefined ? undefined : byNumber.get(Number(n)));
    if (!hit) unknown.push(code);
    else if (!found.includes(hit)) found.push(hit);
  }
  return { found, unknown };
}
