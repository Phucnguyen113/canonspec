// Shared by the reading-layer write tests: screen `sc1` as the CLI sends it, imported and finished.
const { prisma } = await import('@/lib/prisma');
const { importScreenBundle } = await import('@/lib/spec-import/apply-screen');
const { makeBundle } = await import('../spec-import/helpers');
const { actorFor } = await import('../support/fixtures');

type Bundle = import('../spec-import/helpers').Bundle;
type User = Parameters<typeof actorFor>[0];

export const C1 = 'aaaaaaa1111';
export const C2 = 'bbbbbbb2222';
export const FOLDER = '/work/spec-folder';

/** The kind the CLI gives each piece key (the helper derives it from the key prefix only). */
function kindOf(key: string): string {
  if (key.startsWith('meta')) return 'meta';
  if (/^(BR|UI)-\d+$/.test(key)) return 'rule';
  if (/^AC-/.test(key)) return 'ac';
  if (/^Q\d+#state$/.test(key)) return 'question-state';
  if (/^Q\d+$/.test(key)) return 'question';
  return key.split(':')[0];
}

type QuestionOver = { key: string; body: string; priority: string; status: string; itemKey?: string; answer?: string };

/** Items A1 (section A) and B1 (section B), AC-1 → A1, AC-2 → B1, Q1 about B1 and Q3 about the screen. */
export async function base(opts: { questions?: QuestionOver[] } = {}): Promise<Bundle> {
  const b = await makeBundle({
    items: [
      { key: 'A1', section: 'A', name: { vi: 'Tìm', ja: '検索' }, type: 'Button', designKey: 'list', bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, spec: { logic: 'Search' } },
      { key: 'B1', section: 'B', name: { vi: 'Từ khoá', ja: 'キーワード' }, type: 'Textbox', designKey: 'list', bbox: { x: 0.4, y: 0.1, w: 0.2, h: 0.2 }, spec: { logic: 'Keyword', max: 100 } },
    ],
    acs: [
      { key: 'AC-1', section: 'A', given: 'g1', when: 'w1', then: 't1', targets: ['A1'] },
      { key: 'AC-2', section: 'B', given: 'g2', when: 'w2', then: 't2', targets: ['B1'] },
    ],
    questions: opts.questions ?? [
      { key: 'sc1/Q1', body: 'Which one?', priority: 'high', status: 'open', itemKey: 'B1' },
      { key: 'sc1/Q3', body: 'Max length?', priority: 'normal', status: 'open' },
    ],
  });
  b.items[1].pieces = ['item:B1', 'data:B1', 'display:B1'];
  return b;
}

/** The bundle as the CLI sends it at `commit`: real piece kinds, some texts replaced, the extra pieces, some pieces left out. */
export function atCommit(b: Bundle, commit: string, opts: { texts?: Record<string, string>; extra?: string[]; without?: string[] } = {}): Bundle {
  const { texts = {}, extra = ['data:B1', 'display:B1'], without = [] } = opts;
  const p = b.source.path;
  const have = new Set(b.pieces.map((x) => x.key));
  const pieces = [
    ...b.pieces.map((x) => ({ ...x, kind: kindOf(x.key), text: texts[x.key] ?? x.text })),
    ...extra.filter((k) => !have.has(k)).map((key, i) => ({ key, kind: kindOf(key), path: p, lineStart: 100 + i, lineEnd: 100 + i, text: texts[key] ?? `source of ${key}` })),
  ].filter((x) => !without.includes(x.key));
  // A piece left out of the file is named by no element either.
  const keep = <T extends { pieces?: string[] }>(e: T): T => (e.pieces ? { ...e, pieces: e.pieces.filter((k) => !without.includes(k)) } : e);
  return {
    ...b,
    sync: { ...b.sync, commit, folderPath: FOLDER },
    pieces,
    ...(without.length
      ? { screen: keep(b.screen), sections: b.sections.map(keep), items: b.items.map(keep), rules: b.rules.map(keep), acs: b.acs.map(keep), questions: b.questions.map(keep) }
      : {}),
  };
}

/** Imports the bundle and finishes its run, as `canonspec import` does. */
export async function run(user: User, projectId: string, bundle: Bundle) {
  const r = await importScreenBundle(actorFor(user), projectId, bundle, { force: false });
  await prisma.sourceSync.updateMany({ where: { projectId, finishedAt: null }, data: { finishedAt: new Date() } });
  return r;
}
