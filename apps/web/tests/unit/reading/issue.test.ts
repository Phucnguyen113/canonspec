// resolveIssue (design 2026-12-22-spec-rewrite §5.6, plan part 2–3 Task 7): a spec issue's quotes
// are found in the pieces they name, whitespace aside, and pinned to their lines.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { findQuote, resolveIssue } = await import('@/lib/reading/issue');
const { formatInputError, readingScreenInputSchema } = await import('@/lib/reading/write-schema');
const { newestFinishedSync, scopeSource } = await import('@/lib/reading/status');
const { importProjectBundle } = await import('@/lib/spec-import/apply-project');
const { makeProjectBundle } = await import('../spec-import/helpers');
const { actorFor, createTestProject, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { atCommit, base, C1, C2, run } = await import('./screen-fixture');

type IssueInput = import('@/lib/reading/write-schema').IssueInput;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-reading-issue-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

let projectId: string;
let user: Awaited<ReturnType<typeof createTestUser>>;
let first: Awaited<ReturnType<typeof atCommit>>;
/**
 * BR-1 as a three-line rule from line 40; `item:B1` as one table row (several `header: cell` lines,
 * one line of the file); `text:hang-muc` as the CLI builds a text piece around a table: heading at
 * 10, blank 11, (table 12–14 claimed by other pieces), blank 15, note 16–17, the blank run folded.
 */
beforeEach(async () => {
  await resetUnitTestDb();
  user = await createTestUser();
  projectId = (await createTestProject()).id;
  const b = atCommit(await base(), C1, {
    extra: ['data:B1', 'display:B1', 'text:hang-muc'],
    texts: {
      'BR-1': '- **BR-1. AND filter**\n  Both the title and\n  the author must match.',
      'item:B1': 'No: B1\nName: Từ khoá\nMax: 100 ký tự',
      'text:hang-muc': '## Hạng mục\n\nNote a\nNote b',
    },
  });
  for (const p of b.pieces) {
    if (p.key === 'BR-1') Object.assign(p, { lineStart: 40, lineEnd: 42 });
    if (p.key === 'item:B1') Object.assign(p, { lineStart: 12, lineEnd: 12 });
    if (p.key === 'text:hang-muc') Object.assign(p, { lineStart: 10, lineEnd: 17 });
  }
  first = b;
  await run(user, projectId, b);
});

/** As the write calls it: with the newest finished import. */
const resolve = (input: Omit<IssueInput, 'title' | 'context' | 'impact'>) =>
  prisma.$transaction(async (tx) => {
    const sync = (await newestFinishedSync(tx, projectId))!;
    return resolveIssue(tx, projectId, 'sc1', { title: 't', context: 'c', impact: 'i', ...input }, sync, 'questions[2].issue');
  });
const url = { label: 'Figma', quote: 'max 50', url: 'https://figma.example/x' };

describe('resolveIssue', () => {
  it('finds a quote with other spacing and a line break inside, and gives the lines it runs over in a multi-line rule', async () => {
    const issue = await resolve({ sides: [{ label: 'Quy tắc', quote: 'title   and the\n author', piece: 'BR-1' }, url] });
    const piece = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, key: 'BR-1' } });
    expect(issue.sides[0]).toEqual({ label: 'Quy tắc', quote: 'title   and the\n author', piece: 'BR-1', commit: C1, path: piece.path, lineStart: 41, lineEnd: 42, hash: piece.hash });
    const one = await resolve({ sides: [{ label: 'Quy tắc', quote: 'AND filter', piece: 'BR-1' }, url] });
    expect(one.sides[0]).toMatchObject({ lineStart: 40, lineEnd: 40 });
  });

  it('a table row piece gives its one line; a url side keeps the url only', async () => {
    const issue = await resolve({ sides: [{ label: 'Bảng', quote: 'Max: 100 ký tự', piece: 'item:B1' }, url] });
    expect(issue.sides[0]).toMatchObject({ piece: 'item:B1', lineStart: 12, lineEnd: 12 });
    expect(issue.sides[1]).toEqual(url);
    expect(issue).toEqual({ title: 't', context: 'c', impact: 'i', sides: issue.sides });
  });

  it('a piece built from lines with gaps (its text has fewer lines than its range) pins the whole range', async () => {
    const issue = await resolve({ sides: [{ label: 'Ghi chú', quote: 'Note b', piece: 'text:hang-muc' }, url] });
    expect(issue.sides[0]).toMatchObject({ piece: 'text:hang-muc', lineStart: 10, lineEnd: 17 });
  });

  it('a quote not in the piece is refused with the entry, the key and the commit', async () => {
    await expect(resolve({ sides: [url, { label: 'Quy tắc', quote: 'the publisher must match', piece: 'BR-1' }] })).rejects.toThrow(
      'questions[2].issue.sides[1]: the quote is not in BR-1 at aaaaaaa',
    );
  });

  it('an unknown piece is refused like a source', async () => {
    await expect(resolve({ sides: [url, { label: 'x', quote: 'y', piece: 'BR-9' }] })).rejects.toThrow('questions[2].issue.sides[1]: unknown source piece "BR-9"');
  });

  it('pins the commit of the import that wrote the piece, not a newer one that did not send the screen', async () => {
    // Sync 2: a project import at C2, the newest finished one; it never read sc1's file.
    const project = makeProjectBundle({ sharedSpecs: [{ key: '_common/loan', name: 'Loan', logic: 'Loan rules' }] });
    await importProjectBundle(actorFor(user), projectId, { ...project, sync: { ...project.sync, commit: C2 } }, {});
    await prisma.sourceSync.updateMany({ where: { projectId, finishedAt: null }, data: { finishedAt: new Date() } });
    const issue = await resolve({ sides: [{ label: 'Quy tắc', quote: 'AND filter', piece: 'BR-1' }, url] });
    expect(issue.sides[0]).toMatchObject({ commit: C1, lineStart: 40, lineEnd: 40 });
  });

  it('a piece a later import moved without changing keeps the commit and lines that hold its text', async () => {
    const moved = { ...first, sync: { ...first.sync, runId: crypto.randomUUID(), commit: C2 } };
    moved.pieces = first.pieces.map((p) => (p.key === 'BR-1' ? { ...p, lineStart: 50, lineEnd: 52 } : p));
    await run(user, projectId, moved);
    expect((await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, key: 'BR-1' } })).lineStart).toBe(50);
    const issue = await resolve({ sides: [{ label: 'Quy tắc', quote: 'AND filter', piece: 'BR-1' }, url] });
    expect(issue.sides[0]).toMatchObject({ commit: C1, lineStart: 40, lineEnd: 40 });
  });

  it('a piece last written by an import of uncommitted files has no commit: the side and the get_source pin hold null', async () => {
    const dirty = { ...first, sync: { ...first.sync, runId: crypto.randomUUID(), commit: C2, dirty: true } };
    dirty.pieces = first.pieces.map((p) => (p.key === 'BR-1' ? { ...p, text: `${p.text}\n  Dirty line.` , lineEnd: 43 } : p));
    await run(user, projectId, dirty);
    const issue = await resolve({ sides: [{ label: 'Quy tắc', quote: 'Dirty line', piece: 'BR-1' }, url] });
    expect(issue.sides[0]).toMatchObject({ commit: null, lineStart: 43, lineEnd: 43 });
    const { pieces } = await prisma.$transaction((tx) => scopeSource(tx, { projectId, scope: 'sc1' }));
    expect(pieces.find((p) => p.key === 'BR-1')!.pin).toEqual({ commit: null, lineStart: 40, lineEnd: 43 });
    // A piece the dirty import did not change keeps the commit that wrote it.
    expect(pieces.find((p) => p.key === 'item:B1')!.pin).toEqual({ commit: C1, lineStart: 12, lineEnd: 12 });
  });

  it('findQuote: whitespace-normalised on both sides; null when absent', () => {
    expect(findQuote('a  b\n\nc d', 'b c')).toEqual({ first: 0, last: 2 });
    expect(findQuote('a b', 'a  c')).toBeNull();
  });
});

describe('issue side url (write schema)', () => {
  const parse = (sideUrl: string) =>
    readingScreenInputSchema.safeParse({
      projectId: 'p1',
      screen: 'sc1',
      questions: [{ key: 'I-1', body: 'b', issue: { title: 't', context: 'c', impact: 'i', sides: [url, { label: 'Nơi khác', quote: 'q', url: sideUrl }] } }],
    });

  it('accepts an http(s) url', () => {
    expect(parse('https://figma.example/y').success).toBe(true);
    expect(parse('http://intranet.example/doc').success).toBe(true);
  });

  it('refuses javascript:, data: and other schemes with a message saying so', () => {
    for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///etc/passwd', 'mailto:a@b.c']) {
      const r = parse(bad);
      expect(r.success, bad).toBe(false);
      expect(formatInputError(r.error!)).toBe('questions[0].issue.sides[1].url: must be an http(s) URL (http:// or https://)');
    }
  });
});
