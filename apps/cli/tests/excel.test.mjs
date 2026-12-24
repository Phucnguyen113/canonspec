import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parseKinds, parseLanguages, runExcel, runQaImport, runTestImport, safeFileName } from '../lib/excel.mjs';
import { McpHttpError } from '../lib/mcp-http.mjs';
import { systemEnv } from '../lib/app-env.mjs';
import { startFakeMcp, runAsync } from './helpers/fake-mcp.mjs';

const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'canonspec.mjs');

function repo(config) {
  const root = mkdtempSync(join(tmpdir(), 'cs-excel-'));
  writeFileSync(join(root, '.canonspec.json'), JSON.stringify(config));
  return root;
}

test('parseKinds: default and all give every book, one kind gives one, anything else is refused', () => {
  assert.deepEqual(parseKinds(undefined), ['spec', 'test', 'qa']);
  assert.deepEqual(parseKinds('all'), ['spec', 'test', 'qa']);
  assert.deepEqual(parseKinds('test'), ['test']);
  assert.equal(parseKinds('pdf'), null);
});

test('safeFileName keeps a Japanese name and refuses paths or other extensions', () => {
  assert.equal(safeFileName('経費精算_画面設計書_20261120.xlsx'), '経費精算_画面設計書_20261120.xlsx');
  assert.equal(safeFileName('../../etc/evil.xlsx'), 'evil.xlsx');
  assert.equal(safeFileName('..\\..\\etc\\evil.xlsx'), 'evil.xlsx');
  assert.equal(safeFileName('a:b.xlsx'), 'a_b.xlsx');
  assert.equal(safeFileName('run.sh'), null);
  assert.equal(safeFileName(undefined), null);
});

test('runExcel writes one file per project and kind, asking for the file itself', async () => {
  const root = repo({ server: 'http://x', projects: ['p1', 'p2'] });
  const calls = [];
  const lines = [];
  try {
    const code = await runExcel({
      cwd: root,
      kinds: ['spec', 'test'],
      out: 'out',
      connect: async () => ({ endpoint: 'e', key: 'k' }),
      call: async (_c, name, args) => {
        calls.push({ name, args });
        return { fileName: `${args.projectId}_${args.kind}.xlsx`, base64: Buffer.from(`${args.projectId}-${args.kind}`).toString('base64'), screens: 2, rows: 5 };
      },
      print: (l) => lines.push(l),
    });
    assert.equal(code, 0);
    assert.deepEqual(calls.map((c) => c.args), [
      { projectId: 'p1', kind: 'spec', includeFile: true },
      { projectId: 'p1', kind: 'test', includeFile: true },
      { projectId: 'p2', kind: 'spec', includeFile: true },
      { projectId: 'p2', kind: 'test', includeFile: true },
    ]);
    assert.equal(readFileSync(join(root, 'out', 'p2_test.xlsx'), 'utf8'), 'p2-test');
    assert.match(lines[0], /Wrote .*p1_spec\.xlsx \(2 screens, 5 items and rules\)/);
    assert.match(lines[1], /p1_test\.xlsx \(2 screens, 5 test cases\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runExcel --open-only asks for open questions on the Q&A sheet only', async () => {
  const root = repo({ server: 'http://x', projects: ['p1'] });
  const calls = [];
  try {
    await runExcel({
      cwd: root,
      kinds: ['spec', 'qa'],
      openOnly: true,
      connect: async () => ({}),
      call: async (_c, _n, args) => (calls.push(args), { fileName: `${args.kind}.xlsx`, base64: 'AA==', screens: 1, rows: 1 }),
      print: () => {},
    });
    assert.deepEqual(calls, [
      { projectId: 'p1', kind: 'spec', includeFile: true },
      { projectId: 'p1', kind: 'qa', includeFile: true, openOnly: true },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runExcel --lang narrows the question columns of the Q&A sheet only', async () => {
  const root = repo({ server: 'http://x', projects: ['p1'] });
  const calls = [];
  try {
    await runExcel({
      cwd: root,
      kinds: ['test', 'qa'],
      languages: parseLanguages('ja, '),
      connect: async () => ({}),
      call: async (_c, _n, args) => (calls.push(args), { fileName: `${args.kind}.xlsx`, base64: 'AA==', screens: 1, rows: 1 }),
      print: () => {},
    });
    assert.deepEqual(calls, [
      { projectId: 'p1', kind: 'test', includeFile: true },
      { projectId: 'p1', kind: 'qa', includeFile: true, languages: ['ja'] },
    ]);
    assert.deepEqual([parseLanguages(undefined), parseLanguages(true), parseLanguages('ja,vi')], [undefined, undefined, ['ja', 'vi']]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runExcel: a failing project is reported and the others are still written (exit 2)', async () => {
  const root = repo({ server: 'http://x', projects: ['bad', 'good'] });
  const errors = [];
  try {
    const code = await runExcel({
      cwd: root,
      kinds: ['spec'],
      connect: async () => ({ endpoint: 'e', key: 'k' }),
      call: async (_c, _n, args) => {
        if (args.projectId === 'bad') throw new McpHttpError('tool', 'unknown project id');
        return { fileName: 'good.xlsx', base64: 'AA==', screens: 1, rows: 1 };
      },
      print: () => {},
      printError: (l) => errors.push(l),
    });
    assert.equal(code, 2);
    assert.deepEqual(errors, ['canonspec excel: project bad (spec): unknown project id']);
    assert.ok(existsSync(join(root, 'good.xlsx')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runExcel without a .canonspec.json says so and writes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-excel-none-'));
  const errors = [];
  try {
    const code = await runExcel({ cwd: dir, kinds: ['spec'], connect: async () => ({}), print: () => {}, printError: (l) => errors.push(l) });
    assert.equal(code, 2);
    assert.match(errors[0], /no \.canonspec\.json/);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('canonspec excel --kind spec in a team repo writes the workbook the server returns', async () => {
  const server = await startFakeMcp({ fileName: 'Demo_画面設計書_20261120.xlsx', base64: Buffer.from('xlsx').toString('base64'), screens: 1, rows: 3 });
  const home = mkdtempSync(join(tmpdir(), 'cs-excelhome-'));
  const root = repo({ server: server.url, projects: ['p1'] });
  try {
    const run = await runAsync(process.execPath, [bin, 'excel', '--kind', 'spec', '--out', 'docs'], {
      cwd: root,
      env: { ...systemEnv(), CANONSPEC_HOME: home, SPEC_TOOL_KEY: 'secret-key' },
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(join(root, 'docs', 'Demo_画面設計書_20261120.xlsx'), 'utf8'), 'xlsx');
    assert.equal(server.requests[0].body.params.name, 'export_excel');
    assert.deepEqual(server.requests[0].body.params.arguments, { projectId: 'p1', kind: 'spec', includeFile: true });
    assert.equal(server.requests[0].auth, 'Bearer secret-key');
    const bad = await runAsync(process.execPath, [bin, 'excel', '--kind', 'pdf'], { cwd: root, env: { ...systemEnv(), CANONSPEC_HOME: home }, encoding: 'utf8' });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /unknown --kind pdf/);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('runQaImport sends the file of the only linked project and prints the result', async () => {
  const root = repo({ server: 'http://x', projects: ['p1'] });
  writeFileSync(join(root, 'answers.xlsx'), 'xlsx-bytes');
  const lines = [];
  let sent;
  try {
    const code = await runQaImport({
      cwd: root,
      file: 'answers.xlsx',
      connect: async () => ({ endpoint: 'e', key: 'k' }),
      call: async (_c, name, args) => {
        sent = { name, args };
        return { updated: ['Q-1', 'Q-3'], unchanged: ['Q-2'], unknown: ['Q-9'] };
      },
      print: (l) => lines.push(l),
    });
    assert.equal(code, 0);
    assert.deepEqual(sent, { name: 'import_question_answers', args: { projectId: 'p1', fileBase64: Buffer.from('xlsx-bytes').toString('base64') } });
    assert.deepEqual(lines, ['Answers recorded: 2 updated (Q-1, Q-3), 1 unchanged, 1 not found (Q-9)']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runQaImport names the closed questions the client changed the answer of', async () => {
  const root = repo({ server: 'http://x', projects: ['p1'] });
  writeFileSync(join(root, 'answers.xlsx'), 'xlsx-bytes');
  const lines = [];
  try {
    const code = await runQaImport({
      cwd: root,
      file: 'answers.xlsx',
      connect: async () => ({ endpoint: 'e', key: 'k' }),
      call: async () => ({ updated: ['Q-4'], unchanged: [], unknown: [], reopened: ['Q-4'] }),
      print: (l) => lines.push(l),
    });
    assert.equal(code, 0);
    assert.deepEqual(lines, [
      'Answers recorded: 1 updated (Q-4), 0 unchanged, 0 not found',
      'Reopened (closed, but the client changed the answer; check what was done with the old one): Q-4',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runQaImport needs --project when several projects are linked, and a readable file', async () => {
  const root = repo({ server: 'http://x', projects: ['p1', 'p2'] });
  const errors = [];
  const base = { cwd: root, connect: async () => ({}), call: async () => assert.fail('no call'), print: () => {}, printError: (l) => errors.push(l) };
  try {
    assert.equal(await runQaImport({ ...base, file: 'a.xlsx' }), 2);
    assert.equal(await runQaImport({ ...base, file: 'a.xlsx', project: 'p9' }), 2);
    assert.equal(await runQaImport({ ...base, file: 'missing.xlsx', project: 'p2' }), 2);
    assert.match(errors[0], /several projects; name one with --project/);
    assert.match(errors[1], /p9 is not one of the projects/);
    assert.match(errors[2], /cannot read .*missing\.xlsx/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runTestImport sends the workbook to import_test_results and prints the totals', async () => {
  const root = repo({ server: 'http://x', projects: ['p1'] });
  writeFileSync(join(root, 'tests.xlsx'), 'bytes');
  const lines = [];
  let sent;
  try {
    const code = await runTestImport({
      cwd: root,
      file: 'tests.xlsx',
      connect: async () => ({}),
      call: async (_c, name, args) => {
        sent = { name, projectId: args.projectId };
        return { updated: ['EXP_001 AC-1'], unchanged: 2, unknown: 0, invalid: ['EXP_001 AC-4: "maybe"'], older: ['EXP_001 AC-5'], totals: { ok: 2, ng: 1, hold: 0, na: 0 } };
      },
      print: (l) => lines.push(l),
    });
    assert.equal(code, 0);
    assert.deepEqual(sent, { name: 'import_test_results', projectId: 'p1' });
    assert.deepEqual(lines, [
      'Test results recorded: 1 updated, 2 unchanged, 0 no longer in the project',
      'Now: OK 2, NG 1, on hold 0, n/a 0',
      'Not a result, skipped: EXP_001 AC-4: "maybe"',
      'Tested before the result already recorded, kept as it was: EXP_001 AC-5',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
