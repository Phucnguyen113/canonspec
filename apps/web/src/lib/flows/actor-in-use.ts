// The "actor still used by steps" refusal from deleteActorCore. The core keeps a plain English
// message (MCP callers read it as-is); the overview editor recognises it here and shows its own
// translated text, since a raw English string in a vi/ja toast is what users would otherwise see.

export function actorInUseMessage(count: number): string {
  return `Actor is used by ${count} step(s)`;
}

/** The step count of an actor-in-use refusal, or null for any other error. */
export function parseActorInUse(error: string): number | null {
  const m = /^Actor is used by (\d+) step\(s\)$/.exec(error);
  return m ? Number(m[1]) : null;
}
