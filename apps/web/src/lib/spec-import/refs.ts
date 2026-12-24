// `[@label](key:<externalKey>)` in imported text -> `[@label](spec:node/<id>)` (design 5, 7.2).
// `key:shared/<externalKey>` points at a shared spec. A key that resolves to nothing becomes the
// plain label (without the `@`) and is returned in `unresolved`. A `key:` link the pattern cannot
// read (a `]` inside its label) is left as it is and returned as `<key> (unreadable link)`.
import { specRefHref } from '@canonspec/shared';

export type KeyTargets = Map<string, { kind: 'node' | 'shared'; id: string }>;

const KEY_LINK = /\[([^\]]*)\]\(key:([^)\s]+)\)/g;
const LEFTOVER_KEY_HREF = /\]\(key:([^)\s]+)\)/g;

export function resolveKeyRefs(text: string, keys: KeyTargets): { text: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const out = text.replace(KEY_LINK, (_m, label: string, key: string) => {
    const target = keys.get(key);
    if (target) return `[${label}](${specRefHref(target.kind, target.id)})`;
    if (!unresolved.includes(key)) unresolved.push(key);
    return label.replace(/^@/, '');
  });
  for (const m of out.matchAll(LEFTOVER_KEY_HREF)) {
    const entry = `${m[1]} (unreadable link)`;
    if (!unresolved.includes(entry)) unresolved.push(entry);
  }
  return { text: out, unresolved };
}
