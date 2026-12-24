import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { CHECK_USAGE, formatCheck, runCheck } from '../lib/check.mjs';
import { McpHttpError } from '../lib/mcp-http.mjs';

const dirs = [];
function repo(projects) {
  const root = mkdtempSync(join(tmpdir(), 'cs-check-'));
  dirs.push(root);
  if (projects) writeFileSync(join(root, '.canonspec.json'), JSON.stringify({ version: 1, mode: 'local', projects }));
  return root;
}
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const counts = { cards: 12, parts: 3, acs: 8, acsTestableNow: 5, issues: 1, stale: 0, staleDropped: 1, notShown: 2, notRewritten: 13, acksWaitingReview: 1 };
const coverage = Array.from({ length: 12 }, (_, i) => ({ check: 'coverage', key: `item:C${i + 1}`, message: 'shown only verbatim: rewrite it into an element or drop it' }));
const RESULT = {
  errors: [{ check: 'own-pieces', key: 'B1', message: 'B1 is not written from its own piece item:B1: name it in sources' }],
  warnings: [...coverage.slice(0, 1), { check: 'item-box', key: 'C9', message: 'no box on the design and no noBox reason: draw its box or say why it has none' }, ...coverage.slice(1)],
  counts,
};

async function run(args, { cwd = repo(['p1']), flags = {}, answer = RESULT, fail } = {}) {
  const calls = [];
  const out = [];
  const err = [];
  const code = await runCheck({
    cwd,
    args,
    flags,
    connect: async (config) => ({ config }),
    call: async (connection, tool, input, fetchImpl, options) => {
      calls.push({ connection, tool, input, options });
      if (fail) throw fail;
      return { content: [{ type: 'text', text: JSON.stringify(answer) }], structuredContent: answer };
    },
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
  });
  return { code, calls, out, err };
}

test('one error: exit 2, the counts, then the findings grouped by check, at most 10 per check', async () => {
  const r = await run(['sc0101']);
  assert.equal(r.code, 2);
  assert.deepEqual(r.calls.map((c) => [c.tool, c.input]), [['check_reading', { projectId: 'p1', screen: 'sc0101' }]]);
  assert.equal(r.calls[0].options.timeoutMs, 300_000);
  assert.deepEqual(r.out, [
    'sc0101: 12 cards, 3 parts, 8 ACs (5 testable now), 1 spec issue',
    'source: 0 stale, 1 dropped but changed in the file, 2 not shown, 13 not rewritten; 1 ack waiting for review',
    'Errors (1)',
    '  own-pieces (1)',
    '    B1: B1 is not written from its own piece item:B1: name it in sources',
    'Warnings (13)',
    '  coverage (12)',
    ...coverage.slice(0, 10).map((f) => `    ${f.key}: ${f.message}`),
    '    … and 2 more',
    '  item-box (1)',
    '    C9: no box on the design and no noBox reason: draw its box or say why it has none',
  ]);
  assert.deepEqual(r.err, []);
});

test('no errors: exit 0; the project parts when no screen is named; --project without .canonspec.json', async () => {
  const clean = { errors: [], warnings: [], counts: { ...counts, cards: 0, parts: 0, acs: 0, acsTestableNow: 0, issues: 0, acksWaitingReview: 2 } };
  const r = await run([], { cwd: repo(null), flags: { project: 'p9' }, answer: clean });
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls[0].input, { projectId: 'p9' });
  assert.deepEqual(r.out, ['project parts:', 'source: 0 stale, 1 dropped but changed in the file, 2 not shown, 13 not rewritten; 2 acks waiting for review', 'No errors or warnings.']);
});

test('--json prints the result as the server gave it, exit code by its errors', async () => {
  const r = await run(['sc0101'], { flags: { json: true } });
  assert.equal(r.code, 2);
  assert.deepEqual(JSON.parse(r.out.join('\n')), RESULT);
  const clean = await run(['sc0101'], { flags: { json: true }, answer: { ...RESULT, errors: [] } });
  assert.equal(clean.code, 0);
});

test('errors in red and warnings in yellow on a terminal', () => {
  const lines = formatCheck({ ...RESULT, warnings: RESULT.warnings.slice(1, 2) }, { screen: 'sc0101', color: true });
  assert.ok(lines.includes('\x1b[31mErrors (1)\x1b[39m'));
  assert.ok(lines.includes('\x1b[31m  own-pieces (1)\x1b[39m'));
  assert.ok(lines.includes('\x1b[33m  item-box (1)\x1b[39m'));
});

test('usage errors exit 1 with the usage line; a server failure exits 2', async () => {
  const unknown = await run([], { flags: { force: true } });
  assert.equal(unknown.code, 1);
  assert.deepEqual(unknown.err, ['canonspec check: unknown option --force for check', CHECK_USAGE]);
  const two = await run(['a', 'b']);
  assert.equal(two.code, 1);
  assert.equal(two.err[0], 'canonspec check: check takes at most one screen id');
  const none = await run(['sc0101'], { cwd: repo(null) });
  assert.equal(none.code, 1);
  assert.equal(none.err[0], 'canonspec check: no .canonspec.json here or above: name a project with --project <id>');
  const several = await run(['sc0101'], { cwd: repo(['p1', 'p2']) });
  assert.equal(several.code, 1);
  assert.match(several.err[0], /links several projects \(p1, p2\)/);
  const server = await run(['nope'], { fail: new McpHttpError('tool', 'unknown screen "nope" in this project') });
  assert.equal(server.code, 2);
  assert.deepEqual(server.err, ['canonspec check: unknown screen "nope" in this project']);
});
