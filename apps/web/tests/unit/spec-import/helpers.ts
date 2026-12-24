// Shared by the spec-import unit tests.
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';

const { screenBundleSchema, projectBundleSchema } = await import('@/lib/spec-import/bundle-schema');

export type Bundle = ReturnType<typeof screenBundleSchema.parse>;

type Unpieced<T> = T extends { pieces: string[] } ? Omit<T, 'pieces'> & { pieces?: string[] } : T;
/** What `makeBundle` overrides: elements need not name pieces, `withPieces` does it. */
export type BundleOver = { [K in keyof Bundle]?: Bundle[K] extends (infer E)[] ? Unpieced<E>[] : Unpieced<Bundle[K]> };

export const png = (color: string) => sharp({ create: { width: 200, height: 100, channels: 3, background: color } }).png().toBuffer();
export async function design(key: string, color = '#fff') {
  const bytes = await png(color);
  return { key, label: key, imageBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex') };
}

const testSync = () => ({ runId: randomUUID(), dirty: false });

/** One piece per key, verbatim text made from the key. */
const piecesFor = (keys: string[], path: string) =>
  [...new Set(keys)].map((k, i) => ({ key: k, kind: k.split(':')[0], path, lineStart: i + 1, lineEnd: i + 1, text: `source of ${k}` }));

type RawElement = Record<string, unknown>;
const named = <T extends object>(list: T[], keyOf: (e: T) => string[]) => list.map((e) => ({ ...e, pieces: keyOf(e) }));

/** Makes a raw screen bundle version 2: every element names its pieces (computed from the elements, replacing any given). */
export function withPieces(raw: RawElement) {
  const b = raw as {
    source: { path: string };
    screen: { version?: string };
    sections: { code: string }[];
    items: { key: string }[];
    rules: { key: string }[];
    acs: { key: string }[];
    questions: { key: string }[];
  };
  const q = (e: { key: string }) => e.key.replace(/^.*\//, '');
  const tableRule: Record<string, string> = { MESSAGES: 'msg:1', STATES: 'state:1' };
  const out = {
    ...raw,
    formatVersion: 2,
    sync: testSync(),
    // `meta:version` holds the frontmatter's version line, when the screen has a version.
    screen: { ...b.screen, pieces: b.screen.version != null ? ['meta', 'meta:version'] : ['meta'] },
    sections: named(b.sections, (s) => [`area:${s.code}`]),
    items: named(b.items, (i) => [`item:${i.key}`]),
    rules: named(b.rules, (r) => [tableRule[r.key] ?? r.key]),
    acs: named(b.acs, (a) => [a.key]),
    questions: named(b.questions, (e) => [q(e), `${q(e)}#state`]),
  };
  const keys = [out.screen, ...out.sections, ...out.items, ...out.rules, ...out.acs, ...out.questions].flatMap((e) => e.pieces);
  const pieces = piecesFor(keys, b.source.path).map((p) => (p.key === 'meta:version' ? { ...p, text: `version: ${b.screen.version}` } : p));
  return { ...out, pieces };
}

/**
 * A version-2 project bundle from its shared specs and overview, pieces included. Piece text
 * follows the content, so a changed file changes its pieces: shared spec `<key>` → `<key>#top`
 * (name + logic); the overview → `docs/project-overview#top` (body) and every `#role:<name>` (one
 * per actor, its roles-table row); each actor → its own `#role:<name>`. `extraPieces` are added as
 * given (`docs/screen-flow#top`, …); `files` defaults to every piece's path.
 */
export function makeProjectBundle(
  raw: {
    sharedSpecs: { key: string; name: string; logic: string }[];
    overview?: { body: string; actors: { name: string; description?: string }[] };
  },
  opts: { extraPieces?: { key: string; path: string; text: string }[]; complete?: boolean; files?: string[] } = {},
) {
  const top = 'docs/project-overview#top';
  const role = (a: { name: string }) => `docs/project-overview#role:${a.name.trim().toLowerCase()}`;
  const sharedSpecs = named(raw.sharedSpecs, (s) => [`${s.key}#top`]);
  const overview = raw.overview && { ...raw.overview, pieces: [top, ...new Set(raw.overview.actors.map(role))], actors: named(raw.overview.actors, (a) => [role(a)]) };
  const pathOf = (k: string) => `${k.split('#')[0]}.md`;
  const piece = (key: string, text: string) => ({ key, kind: 'shared', path: pathOf(key), lineStart: 1, lineEnd: 1, text });
  const pieces = [
    ...raw.sharedSpecs.map((s) => piece(`${s.key}#top`, `# ${s.name}\n${s.logic}`)),
    ...(raw.overview
      ? [piece(top, raw.overview.body), ...raw.overview.actors.map((a) => piece(role(a), `| ${a.name} | ${a.description ?? ''} |`))]
      : []),
    ...(opts.extraPieces ?? []).map((p) => ({ ...p, kind: 'shared', lineStart: 1, lineEnd: 1 })),
  ];
  return projectBundleSchema.parse({
    sharedSpecs,
    ...(overview ? { overview } : {}),
    sync: testSync(),
    pieces,
    files: opts.files ?? [...new Set(pieces.map((p) => p.path))],
    complete: opts.complete ?? true,
  });
}

export async function makeBundle(over: BundleOver = {}): Promise<Bundle> {
  return screenBundleSchema.parse(withPieces({
    format: 'ssot',
    source: { path: 'specs/sc1/sc1_SPEC.md', sha256: 'a'.repeat(64) },
    screen: { screenId: 'sc1', name: 'Search', version: '0.2.0', designUrl: 'https://figma.example/x', description: 'About **search**' },
    designs: [await design('list')],
    sections: [{ code: 'A', name: 'Header' }, { code: 'B', name: 'Filters' }],
    items: [
      { key: 'A1', section: 'A', name: { vi: 'Tìm', ja: '検索' }, type: 'Button', designKey: 'list', bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, spec: { logic: 'Goes to [@UI-6 Open](key:UI-6)', max: 100, required: true } },
      { key: 'B1', section: 'B', name: { vi: 'Từ khoá' }, type: 'Textbox', designKey: 'list', bbox: { x: 0.4, y: 0.1, w: 0.2, h: 0.2 }, spec: { logic: 'See [@BR-1 Rule](key:BR-1) and [@Q](key:NOPE)' } },
    ],
    rules: [
      { key: 'BR-1', name: 'AND filter', logic: 'Both match' },
      { key: 'UI-6', name: 'Open button', logic: 'Shared: [@loan](key:shared/_common/loan)' },
      { key: 'MESSAGES', name: 'Messages', logic: '| a | b |' },
    ],
    acs: [],
    questions: [],
    ...over,
  }));
}

