import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { MAX_FILE_BYTES, readRows, readUpdates, readUpload, resolveProfilePath, runChecklist } from '../lib/checklist.mjs';
import { McpHttpError } from '../lib/mcp-http.mjs';

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const PROFILE = { name: 'admin-cl', header: { match: ['ID', 'Expected'] }, columns: { id: 'ID' }, runs: [{ result: 'Result' }], results: { pass: ['Pass'], fail: ['Fail'] } };
// Bytes that are not valid UTF-8, so a text round trip would change them.
const WORKBOOK = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00, 0x80, 0x81, 0x0a]);

function repo(projects = ['p1']) {
  const root = mkdtempSync(join(tmpdir(), 'cs-checklist-'));
  dirs.push(root);
  writeFileSync(join(root, '.canonspec.json'), JSON.stringify({ version: 1, mode: 'local', projects }));
  mkdirSync(join(root, '.canonspec', 'qa'), { recursive: true });
  writeFileSync(join(root, '.canonspec', 'qa', 'admin-cl.profile.json'), JSON.stringify(PROFILE));
  writeFileSync(join(root, 'cl.xlsx'), WORKBOOK);
  return root;
}

const capture = () => {
  const out = [];
  const err = [];
  return { out, err, print: (l) => out.push(l), printError: (l) => err.push(l) };
};
const connect = async () => ({ endpoint: 'http://x/api/mcp', key: 'k' });
const reply = (text, structuredContent) => ({ content: [{ type: 'text', text }], structuredContent });
const recorder = (answer) => {
  const calls = [];
  const call = async (_c, name, args, _f, opts) => {
    calls.push({ name, args, opts });
    return typeof answer === 'function' ? answer(name, args) : answer;
  };
  return { calls, call };
};

describe('resolveProfilePath', () => {
  const ctx = { cwd: '/work/sub', root: '/work' };
  it('takes a name to .canonspec/qa/<name>.profile.json at the repo root', () => {
    assert.equal(resolveProfilePath('admin-cl', ctx), join('/work', '.canonspec', 'qa', 'admin-cl.profile.json'));
  });
  it('takes a path (folder part or .json) relative to the working folder', () => {
    assert.equal(resolveProfilePath('p.json', ctx), resolve('/work/sub', 'p.json'));
    assert.equal(resolveProfilePath('../x/p', ctx), resolve('/work', 'x', 'p'));
  });
  it('refuses a name with odd characters', () => {
    assert.throws(() => resolveProfilePath('a b', ctx), /neither a file nor a profile name/);
  });
});

describe('file helpers', () => {
  it('readUpload base64-encodes the bytes and keeps the file name', () => {
    const root = repo();
    const up = readUpload('cl.xlsx', root);
    assert.equal(up.fileName, 'cl.xlsx');
    assert.deepEqual(Buffer.from(up.fileBase64, 'base64'), WORKBOOK);
  });

  it('readUpload refuses other types and files over 14 MB', () => {
    const root = repo();
    writeFileSync(join(root, 'x.pdf'), 'x');
    assert.throws(() => readUpload('x.pdf', root), /not a \.xlsx or \.csv file/);
    writeFileSync(join(root, 'big.csv'), '');
    truncateSync(join(root, 'big.csv'), MAX_FILE_BYTES + 1);
    assert.throws(() => readUpload('big.csv', root), /up to 14 MB/);
    assert.throws(() => readUpload('missing.xlsx', root), /cannot read/);
  });

  it('readRows wants { rows: [objects] }', () => {
    const root = repo();
    writeFileSync(join(root, 'ok.json'), JSON.stringify({ rows: [{ group: 'G' }, { id: 'A-1', ac: [1] }] }));
    assert.equal(readRows('ok.json', root).length, 2);
    writeFileSync(join(root, 'arr.json'), JSON.stringify([{ id: 1 }]));
    assert.throws(() => readRows('arr.json', root), /must be \{ "rows"/);
    writeFileSync(join(root, 'bad.json'), JSON.stringify({ rows: [1] }));
    assert.throws(() => readRows('bad.json', root), /rows\[0\] is not an object/);
  });

  it('readUpdates takes a list or { updates }, each with id and result', () => {
    const root = repo();
    writeFileSync(join(root, 'u1.json'), JSON.stringify([{ id: 'A-1', result: 'Pass' }]));
    writeFileSync(join(root, 'u2.json'), JSON.stringify({ updates: [{ id: 3, result: 'Fail', run: 2 }] }));
    assert.equal(readUpdates('u1.json', root).length, 1);
    assert.equal(readUpdates('u2.json', root)[0].run, 2);
    writeFileSync(join(root, 'u3.json'), JSON.stringify([{ id: 'A-1' }]));
    assert.throws(() => readUpdates('u3.json', root), /has no result/);
    writeFileSync(join(root, 'u4.json'), JSON.stringify({ updates: [] }));
    assert.throws(() => readUpdates('u4.json', root), /has no results/);
  });
});

describe('checklist inspect', () => {
  it('sends the file and, by name, the profile; prints the text report', async () => {
    const root = repo();
    const { calls, call } = recorder(reply('2 sheets, header on row 8', { sheets: [] }));
    const io = capture();
    const code = await runChecklist({ cwd: root, sub: 'inspect', args: ['cl.xlsx'], flags: { profile: 'admin-cl', sheet: '^Ad_' }, connect, call, ...io });
    assert.equal(code, 0, io.err.join('\n'));
    assert.equal(calls[0].name, 'checklist_inspect');
    const { args } = calls[0];
    assert.equal(args.projectId, 'p1');
    assert.equal(args.fileName, 'cl.xlsx');
    assert.deepEqual(Buffer.from(args.fileBase64, 'base64'), WORKBOOK);
    assert.deepEqual(args.profile, PROFILE);
    assert.equal(args.sheet, '^Ad_');
    assert.deepEqual(io.out, ['2 sheets, header on row 8']);
  });

  it('works without a profile, and --json prints the structured result', async () => {
    const root = repo();
    const { calls, call } = recorder(reply('report', { sheets: [{ name: 'A' }] }));
    const io = capture();
    assert.equal(await runChecklist({ cwd: root, sub: 'inspect', args: ['cl.xlsx'], flags: { json: true }, connect, call, ...io }), 0);
    assert.equal('profile' in calls[0].args, false);
    assert.deepEqual(JSON.parse(io.out[0]), { sheets: [{ name: 'A' }] });
  });

  it('usage errors exit 1 before any call', async () => {
    const root = repo();
    const cases = [
      { sub: 'inspect', args: [] },
      { sub: 'inspect', args: ['cl.xlsx', 'more.xlsx'] },
      { sub: 'inspect', args: ['cl.xlsx'], flags: { sheet: '(' } },
      { sub: 'inspect', args: ['cl.xlsx'], flags: { profile: 'nope' } },
      { sub: 'inspect', args: ['cl.xlsx'], flags: { bogus: true } },
      { sub: 'frob', args: [] },
      { sub: undefined, args: [] },
    ];
    for (const c of cases) {
      const { calls, call } = recorder(reply('x', {}));
      const io = capture();
      assert.equal(await runChecklist({ cwd: root, flags: {}, ...c, connect, call, ...io }), 1, JSON.stringify(c));
      assert.equal(calls.length, 0);
      assert.match(io.err.at(-1), /Usage:/);
    }
  });

  it('a profile given as a path is read from there', async () => {
    const root = repo();
    writeFileSync(join(root, 'mine.json'), JSON.stringify({ ...PROFILE, name: 'mine' }));
    const { calls, call } = recorder(reply('x', {}));
    assert.equal(await runChecklist({ cwd: root, sub: 'inspect', args: ['cl.xlsx'], flags: { profile: './mine.json' }, connect, call, ...capture() }), 0);
    assert.equal(calls[0].args.profile.name, 'mine');
  });
});

describe('checklist import', () => {
  it('needs --profile and passes dryRun', async () => {
    const root = repo();
    const none = capture();
    assert.equal(await runChecklist({ cwd: root, sub: 'import', args: ['cl.xlsx'], flags: {}, connect, call: async () => reply('', {}), ...none }), 1);
    assert.match(none.err[0], /needs --profile/);
    const { calls, call } = recorder(reply('EXP_001: 12 rows, AC-1 ok', { screens: [] }));
    const io = capture();
    assert.equal(await runChecklist({ cwd: root, sub: 'import', args: ['cl.xlsx'], flags: { profile: 'admin-cl', 'dry-run': true }, connect, call, ...io }), 0);
    assert.equal(calls[0].name, 'checklist_import');
    assert.equal(calls[0].args.dryRun, true);
    assert.deepEqual(io.out, ['EXP_001: 12 rows, AC-1 ok']);
  });

  it('several linked projects need --project; a wrong one exits 1', async () => {
    const root = repo(['p1', 'p2']);
    const io = capture();
    assert.equal(await runChecklist({ cwd: root, sub: 'import', args: ['cl.xlsx'], flags: { profile: 'admin-cl' }, connect, call: async () => reply('', {}), ...io }), 1);
    assert.match(io.err[0], /several projects/);
    const bad = capture();
    assert.equal(await runChecklist({ cwd: root, sub: 'import', args: ['cl.xlsx'], flags: { profile: 'admin-cl', project: 'p9' }, connect, call: async () => reply('', {}), ...bad }), 1);
    const { calls, call } = recorder(reply('ok', {}));
    assert.equal(await runChecklist({ cwd: root, sub: 'import', args: ['cl.xlsx'], flags: { profile: 'admin-cl', project: 'p2' }, connect, call, ...capture() }), 0);
    assert.equal(calls[0].args.projectId, 'p2');
  });

  it('a server or tool error exits 2 with the message on stderr', async () => {
    const root = repo();
    const call = async () => {
      throw new McpHttpError('tool', 'the profile has no result column');
    };
    const io = capture();
    assert.equal(await runChecklist({ cwd: root, sub: 'import', args: ['cl.xlsx'], flags: { profile: 'admin-cl' }, connect, call, ...io }), 2);
    assert.deepEqual(io.err, ['canonspec checklist import: the profile has no result column']);
  });

  it('no .canonspec.json exits 2', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cs-checklist-none-'));
    dirs.push(root);
    const io = capture();
    assert.equal(await runChecklist({ cwd: root, sub: 'import', args: ['cl.xlsx'], flags: { profile: 'admin-cl' }, connect, call: async () => reply('', {}), ...io }), 2);
  });
});

describe('checklist export', () => {
  const built = Buffer.from([0x50, 0x4b, 0x05, 0x06, 0xff, 0x00, 0x7f]);
  const exported = reply('1 sheet, 4 rows', { fileName: 'checklist.xlsx', sheets: 1, rows: 4, warnings: [], base64: built.toString('base64') });

  it('sends the rows, writes the returned workbook byte for byte and prints one Wrote line', async () => {
    const root = repo();
    writeFileSync(join(root, 'rows.json'), JSON.stringify({ rows: [{ group: 'Normal' }, { screen: 'EXP_001', id: 'EXP001-AC-01', ac: [1] }] }));
    const { calls, call } = recorder(exported);
    const io = capture();
    const code = await runChecklist({ cwd: root, sub: 'export', flags: { profile: 'admin-cl', rows: 'rows.json', out: 'out/new.xlsx' }, connect, call, ...io });
    assert.equal(code, 0, io.err.join('\n'));
    const { args } = calls[0];
    assert.equal(calls[0].name, 'checklist_export');
    assert.equal(args.includeFile, true);
    assert.equal(args.rows.length, 2);
    assert.equal('fromAc' in args, false);
    const path = join(root, 'out', 'new.xlsx');
    assert.deepEqual(readFileSync(path), built);
    assert.deepEqual(io.out, ['1 sheet, 4 rows', `Wrote ${path} (${built.length} bytes)`]);
  });

  it('--from-ac with --screens, a template with --into and --template-sheet', async () => {
    const root = repo();
    writeFileSync(join(root, 'template.xlsx'), WORKBOOK);
    const { calls, call } = recorder(exported);
    const flags = { profile: 'admin-cl', 'from-ac': true, screens: 'A, B', template: 'template.xlsx', 'template-sheet': 'Ad_Template', into: true, out: 'new.xlsx' };
    assert.equal(await runChecklist({ cwd: root, sub: 'export', flags, connect, call, ...capture() }), 0);
    const { args } = calls[0];
    assert.deepEqual(args.fromAc, { screens: ['A', 'B'] });
    assert.deepEqual(Buffer.from(args.templateBase64, 'base64'), WORKBOOK);
    assert.equal(args.templateSheet, 'Ad_Template');
    assert.equal(args.into, true);
    const plain = recorder(exported);
    await runChecklist({ cwd: root, sub: 'export', flags: { profile: 'admin-cl', 'from-ac': true, out: 'x.xlsx' }, connect, call: plain.call, ...capture() });
    assert.deepEqual(plain.calls[0].args.fromAc, {});
  });

  it('refuses to write over the template', async () => {
    const root = repo();
    writeFileSync(join(root, 'template.xlsx'), WORKBOOK);
    const { calls, call } = recorder(exported);
    const io = capture();
    const flags = { profile: 'admin-cl', 'from-ac': true, template: 'template.xlsx', out: './sub/../template.xlsx' };
    assert.equal(await runChecklist({ cwd: root, sub: 'export', flags, connect, call, ...io }), 1);
    assert.match(io.err[0], /is the template itself/);
    assert.equal(calls.length, 0);
    assert.deepEqual(readFileSync(join(root, 'template.xlsx')), WORKBOOK);
  });

  it('checks the flag combinations and the rows file', async () => {
    const root = repo();
    writeFileSync(join(root, 'rows.json'), JSON.stringify({ rows: [] }));
    writeFileSync(join(root, 'bad.json'), JSON.stringify({ items: [] }));
    const cases = [
      { profile: 'admin-cl', out: 'x.xlsx' },
      { profile: 'admin-cl', rows: 'rows.json', 'from-ac': true, out: 'x.xlsx' },
      { profile: 'admin-cl', rows: 'rows.json', screens: 'A', out: 'x.xlsx' },
      { profile: 'admin-cl', rows: 'rows.json', into: true, out: 'x.xlsx' },
      { profile: 'admin-cl', rows: 'rows.json' },
      { profile: 'admin-cl', rows: 'bad.json', out: 'x.xlsx' },
      { rows: 'rows.json', out: 'x.xlsx' },
    ];
    for (const flags of cases) {
      const { calls, call } = recorder(exported);
      assert.equal(await runChecklist({ cwd: root, sub: 'export', flags, connect, call, ...capture() }), 1, JSON.stringify(flags));
      assert.equal(calls.length, 0);
    }
  });

  it('no file in the answer exits 2; --json leaves the base64 out', async () => {
    const root = repo();
    const io = capture();
    assert.equal(await runChecklist({ cwd: root, sub: 'export', flags: { profile: 'admin-cl', 'from-ac': true, out: 'x.xlsx' }, connect, call: async () => reply('r', { fileName: 'x.xlsx' }), ...io }), 2);
    assert.match(io.err[0], /returned no file/);
    assert.equal(existsSync(join(root, 'x.xlsx')), false);
    const js = capture();
    assert.equal(await runChecklist({ cwd: root, sub: 'export', flags: { profile: 'admin-cl', 'from-ac': true, out: 'y.xlsx', json: true }, connect, call: async () => exported, ...js }), 0);
    assert.equal('base64' in JSON.parse(js.out[0]), false);
    assert.equal(JSON.parse(js.out[0]).rows, 4);
  });
});

describe('checklist update', () => {
  const filled = Buffer.from([0x50, 0x4b, 0x07, 0x08, 0xfe, 0x01]);

  function setup() {
    const root = repo();
    writeFileSync(join(root, 'results.json'), JSON.stringify([{ id: 'EXP001-AC-01', result: 'Pass', tester: 'AI', date: '2026-11-25' }]));
    return root;
  }

  it('writes <file>.bak with the original, then replaces the file and warns about Excel', async () => {
    const root = setup();
    const { calls, call } = recorder(reply('1 row updated', { updated: 1, notFound: [], base64: filled.toString('base64') }));
    const io = capture();
    const code = await runChecklist({ cwd: root, sub: 'update', args: ['cl.xlsx'], flags: { profile: 'admin-cl', results: 'results.json' }, connect, call, ...io });
    assert.equal(code, 0, io.err.join('\n'));
    assert.equal(calls[0].name, 'checklist_update');
    assert.deepEqual(calls[0].args.updates, [{ id: 'EXP001-AC-01', result: 'Pass', tester: 'AI', date: '2026-11-25' }]);
    assert.deepEqual(Buffer.from(calls[0].args.fileBase64, 'base64'), WORKBOOK);
    assert.deepEqual(readFileSync(join(root, 'cl.xlsx.bak')), WORKBOOK);
    assert.deepEqual(readFileSync(join(root, 'cl.xlsx')), filled);
    assert.equal(io.out[0], '1 row updated');
    assert.ok(io.out.some((l) => l.includes('cl.xlsx.bak')));
    assert.ok(io.out.some((l) => l.startsWith('Wrote ')));
    assert.match(io.err.join('\n'), /close it without saving/);
  });

  it('nothing updated: no backup, file untouched', async () => {
    const root = setup();
    const io = capture();
    const call = async () => reply('0 rows updated; not found: X', { updated: 0, notFound: ['X'], base64: filled.toString('base64') });
    assert.equal(await runChecklist({ cwd: root, sub: 'update', args: ['cl.xlsx'], flags: { profile: 'admin-cl', results: 'results.json' }, connect, call, ...io }), 0);
    assert.equal(existsSync(join(root, 'cl.xlsx.bak')), false);
    assert.deepEqual(readFileSync(join(root, 'cl.xlsx')), WORKBOOK);
    assert.match(io.out.at(-1), /left as it was/);
  });

  it('a tool error leaves the file alone and exits 2', async () => {
    const root = setup();
    const call = async () => {
      throw new McpHttpError('tool', 'sheet not found');
    };
    assert.equal(await runChecklist({ cwd: root, sub: 'update', args: ['cl.xlsx'], flags: { profile: 'admin-cl', results: 'results.json' }, connect, call, ...capture() }), 2);
    assert.equal(existsSync(join(root, 'cl.xlsx.bak')), false);
    assert.deepEqual(readFileSync(join(root, 'cl.xlsx')), WORKBOOK);
  });

  it('needs --results with valid entries', async () => {
    const root = setup();
    writeFileSync(join(root, 'bad.json'), JSON.stringify([{ result: 'Pass' }]));
    for (const flags of [{ profile: 'admin-cl' }, { profile: 'admin-cl', results: 'bad.json' }, { profile: 'admin-cl', results: 'missing.json' }]) {
      const { calls, call } = recorder(reply('', {}));
      assert.equal(await runChecklist({ cwd: root, sub: 'update', args: ['cl.xlsx'], flags, connect, call, ...capture() }), 1, JSON.stringify(flags));
      assert.equal(calls.length, 0);
    }
  });
});
