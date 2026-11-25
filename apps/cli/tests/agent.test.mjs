import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  CommandError,
  formatToolDetail,
  formatToolList,
  parseCommandLine,
  readCallInput,
  renderSchema,
  runBrief,
  runCall,
  runTools,
  suggestNames,
} from '../lib/agent.mjs';
import { McpHttpError } from '../lib/mcp-http.mjs';

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo(config) {
  const root = mkdtempSync(join(tmpdir(), 'cs-agent-'));
  dirs.push(root);
  if (config) writeFileSync(join(root, '.canonspec.json'), JSON.stringify(config));
  return root;
}
const local = (projects) => ({ version: 1, mode: 'local', projects });

const TOOLS = [
  {
    name: 'get_screen',
    title: 'Read one screen',
    description: 'Returns one screen. Use it before editing.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'A project id from list_projects[].id.' },
        screenCode: { type: 'string', description: 'The screen code.' },
        include: { type: 'array', items: { type: 'string', enum: ['items', 'rules'] } },
        filter: {
          type: 'object',
          description: 'Narrow it.',
          properties: { status: { type: 'string', enum: ['draft', 'approved'] }, limit: { type: 'integer', default: 20 } },
          required: ['status'],
        },
      },
      required: ['projectId', 'screenCode'],
    },
  },
  { name: 'list_projects', description: 'Lists the projects you can see. Each has an id.', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_screen_history', annotations: { title: 'Screen history' }, inputSchema: { type: 'object', properties: { projectId: { type: 'string' } } } },
];

const capture = () => {
  const out = [];
  const err = [];
  return { out, err, print: (l) => out.push(l), printError: (l) => err.push(l) };
};
const connection = { endpoint: 'http://x/api/mcp', key: 'k' };
const connect = async () => connection;
const textResult = (text, structuredContent) => ({ content: [{ type: 'text', text }], ...(structuredContent !== undefined && { structuredContent }) });

describe('parseCommandLine', () => {
  it('separates value flags, boolean flags and positionals', () => {
    assert.deepEqual(parseCommandLine(['get_screen', '{"a":1}', '--out', 'x.json', '--json', '--profile=p'], ['out', 'profile']), {
      flags: { out: 'x.json', json: true, profile: 'p' },
      args: ['get_screen', '{"a":1}'],
    });
    assert.deepEqual(parseCommandLine(['-'], []).args, ['-']);
  });

  it('refuses a value flag with no value', () => {
    assert.throws(() => parseCommandLine(['--out'], ['out']), CommandError);
    assert.throws(() => parseCommandLine(['--out', '--json'], ['out']), /--out needs a value/);
  });
});

describe('tool formatting', () => {
  it('lists one line per tool, sorted, with a title from title, annotations or the description', () => {
    assert.deepEqual(formatToolList(TOOLS), [
      'get_screen — Read one screen',
      'get_screen_history — Screen history',
      'list_projects — Lists the projects you can see.',
    ]);
  });

  it('renders the input schema compactly, nested objects indented', () => {
    assert.deepEqual(renderSchema(TOOLS[0].inputSchema), [
      '  projectId: string, required — A project id from list_projects[].id.',
      '  screenCode: string, required — The screen code.',
      '  include: array of ("items" | "rules")',
      '  filter: object — Narrow it.',
      '    status: "draft" | "approved", required',
      '    limit: integer, default 20',
    ]);
  });

  it('describes one tool with its description and input', () => {
    const lines = formatToolDetail(TOOLS[0]);
    assert.equal(lines[0], 'get_screen — Read one screen');
    assert.ok(lines.includes('Returns one screen. Use it before editing.'));
    assert.ok(lines.includes('Input:'));
    assert.deepEqual(formatToolDetail(TOOLS[1]).at(-1), 'Input: none');
  });

  it('renders unions, nullable types and arrays of objects', () => {
    const lines = renderSchema({
      properties: {
        a: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        b: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
        c: { type: ['string', 'number'] },
      },
    });
    assert.deepEqual(lines, ['  a: string | null', '  b: array of object', '    id: string, required', '  c: string | number']);
  });

  it('suggests close names', () => {
    const names = TOOLS.map((t) => t.name);
    assert.deepEqual(suggestNames('get_scren', names), ['get_screen']);
    assert.ok(suggestNames('screen', names).includes('get_screen'));
    assert.deepEqual(suggestNames('zzzzzz', names), []);
  });
});

describe('runTools', () => {
  it('lists the tools, or JSON with --json', async () => {
    const root = repo(local(['p1']));
    const io = capture();
    assert.equal(await runTools({ cwd: root, connect, list: async () => TOOLS, ...io }), 0);
    assert.deepEqual(io.out, formatToolList(TOOLS));
    const js = capture();
    assert.equal(await runTools({ cwd: root, flags: { json: true }, connect, list: async () => TOOLS, ...js }), 0);
    assert.deepEqual(JSON.parse(js.out[0]).map((t) => t.name), ['get_screen', 'get_screen_history', 'list_projects']);
  });

  it('works with no .canonspec.json (connect gets null)', async () => {
    const root = repo(null);
    let got;
    const io = capture();
    assert.equal(await runTools({ cwd: root, connect: async (c) => ((got = c), connection), list: async () => TOOLS, ...io }), 0);
    assert.equal(got, null);
  });

  it('describes one tool', async () => {
    const io = capture();
    assert.equal(await runTools({ cwd: repo(null), args: ['get_screen'], connect, list: async () => TOOLS, ...io }), 0);
    assert.deepEqual(io.out, formatToolDetail(TOOLS[0]));
  });

  it('an unknown name suggests close ones and exits 1', async () => {
    const io = capture();
    assert.equal(await runTools({ cwd: repo(null), args: ['get_scren'], connect, list: async () => TOOLS, ...io }), 1);
    assert.match(io.err[0], /no operation named get_scren; did you mean get_screen\?/);
  });

  it('an unknown option exits 1, an unreachable server 2', async () => {
    const io = capture();
    assert.equal(await runTools({ cwd: repo(null), flags: { bogus: true }, connect, list: async () => TOOLS, ...io }), 1);
    const down = capture();
    const list = async () => {
      throw new McpHttpError('unreachable', 'could not reach x (ECONNREFUSED)');
    };
    assert.equal(await runTools({ cwd: repo(null), connect, list, ...down }), 2);
    assert.match(down.err[0], /ECONNREFUSED/);
  });
});

describe('readCallInput', () => {
  it('reads nothing, inline JSON, @file and stdin', async () => {
    const root = repo(null);
    writeFileSync(join(root, 'args.json'), '﻿{"screenCode":"A"}');
    assert.deepEqual(await readCallInput(undefined, { cwd: root }), {});
    assert.deepEqual(await readCallInput('{"a":1}', { cwd: root }), { a: 1 });
    assert.deepEqual(await readCallInput('@args.json', { cwd: root }), { screenCode: 'A' });
    assert.deepEqual(await readCallInput('-', { cwd: root, readStdin: async () => '{"s":true}' }), { s: true });
  });

  it('refuses what is not a JSON object', async () => {
    const root = repo(null);
    await assert.rejects(readCallInput('[1]', { cwd: root }), /must be a JSON object/);
    await assert.rejects(readCallInput('{nope', { cwd: root }), /not valid JSON/);
    await assert.rejects(readCallInput('@missing.json', { cwd: root }), /cannot read/);
  });
});

describe('runCall', () => {
  const fakeCall = (result, seen) => async (conn, name, args, _fetch, opts) => {
    seen.push({ conn, name, args, opts });
    return typeof result === 'function' ? result(name, args) : result;
  };

  it('fills projectId when the tool takes one and one project is linked; prints the text', async () => {
    const root = repo(local(['p1']));
    const seen = [];
    const io = capture();
    const code = await runCall({ cwd: root, args: ['get_screen', '{"screenCode":"A"}'], connect, call: fakeCall(textResult('Screen A'), seen), list: async () => TOOLS, ...io });
    assert.equal(code, 0);
    assert.deepEqual(seen[0].args, { screenCode: 'A', projectId: 'p1' });
    assert.equal(seen[0].name, 'get_screen');
    assert.equal(seen[0].conn, connection);
    assert.ok(seen[0].opts.timeoutMs >= 60_000);
    assert.deepEqual(io.out, ['Screen A']);
  });

  it('keeps a given projectId and does not list the tools', async () => {
    const root = repo(local(['p1', 'p2']));
    const seen = [];
    let listed = false;
    const io = capture();
    const list = async () => ((listed = true), TOOLS);
    assert.equal(await runCall({ cwd: root, args: ['get_screen', '{"projectId":"p2"}'], connect, call: fakeCall(textResult('ok'), seen), list, ...io }), 0);
    assert.equal(seen[0].args.projectId, 'p2');
    assert.equal(listed, false);
  });

  it('does not add projectId to a tool that does not take one', async () => {
    const root = repo(local(['p1']));
    const seen = [];
    assert.equal(await runCall({ cwd: root, args: ['list_projects'], connect, call: fakeCall(textResult('[]'), seen), list: async () => TOOLS, ...capture() }), 0);
    assert.deepEqual(seen[0].args, {});
  });

  it('several linked projects and no projectId: exit 1, nothing called', async () => {
    const root = repo(local(['p1', 'p2']));
    const seen = [];
    const io = capture();
    assert.equal(await runCall({ cwd: root, args: ['get_screen'], connect, call: fakeCall(textResult('x'), seen), list: async () => TOOLS, ...io }), 1);
    assert.equal(seen.length, 0);
    assert.match(io.err[0], /several projects \(p1, p2\); give "projectId"/);
  });

  it('an unknown tool in a linked repo suggests names and exits 1', async () => {
    const root = repo(local(['p1']));
    const io = capture();
    assert.equal(await runCall({ cwd: root, args: ['get_scren'], connect, call: fakeCall(textResult('x'), []), list: async () => TOOLS, ...io }), 1);
    assert.match(io.err[0], /did you mean get_screen/);
  });

  it('without .canonspec.json: no projectId added, the call goes through', async () => {
    const root = repo(null);
    const seen = [];
    assert.equal(await runCall({ cwd: root, args: ['list_projects'], connect, call: fakeCall(textResult('none'), seen), list: async () => TOOLS, ...capture() }), 0);
    assert.deepEqual(seen[0].args, {});
  });

  it('reads @file and stdin', async () => {
    const root = repo(local(['p1']));
    writeFileSync(join(root, 'a.json'), '{"screenCode":"F"}');
    const seen = [];
    await runCall({ cwd: root, args: ['get_screen', '@a.json'], connect, call: fakeCall(textResult('x'), seen), list: async () => TOOLS, ...capture() });
    await runCall({ cwd: root, args: ['get_screen', '-'], readStdin: async () => '{"screenCode":"S"}', connect, call: fakeCall(textResult('x'), seen), list: async () => TOOLS, ...capture() });
    assert.deepEqual(seen.map((s) => s.args.screenCode), ['F', 'S']);
  });

  it('--json prints the structured content, or the text parsed, or { text }', async () => {
    const root = repo(null);
    for (const [result, expected] of [
      [textResult('ignored', { a: 1 }), { a: 1 }],
      [textResult('{"b":2}'), { b: 2 }],
      [textResult('plain'), { text: 'plain' }],
    ]) {
      const io = capture();
      assert.equal(await runCall({ cwd: root, args: ['t'], flags: { json: true }, connect, call: async () => result, ...io }), 0);
      assert.deepEqual(JSON.parse(io.out[0]), expected);
    }
  });

  it('--out writes the text (or JSON) and prints one line', async () => {
    const root = repo(null);
    const io = capture();
    assert.equal(await runCall({ cwd: root, args: ['t'], flags: { out: 'sub/r.txt' }, connect, call: async () => textResult('hello'), ...io }), 0);
    const path = join(root, 'sub', 'r.txt');
    assert.equal(readFileSync(path, 'utf8'), 'hello\n');
    assert.deepEqual(io.out, [`Wrote ${path} (6 bytes)`]);
    const js = capture();
    assert.equal(await runCall({ cwd: root, args: ['t'], flags: { out: 'r.json', json: true }, connect, call: async () => textResult('x', { n: 1 }), ...js }), 0);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'r.json'), 'utf8')), { n: 1 });
    assert.equal(js.out.length, 1);
    assert.match(js.out[0], /^Wrote .*r\.json \(\d+ bytes\)$/);
  });

  it('a tool error goes to stderr with exit 2', async () => {
    const io = capture();
    const call = async () => {
      throw new McpHttpError('tool', 'unknown screen code');
    };
    assert.equal(await runCall({ cwd: repo(null), args: ['t'], connect, call, ...io }), 2);
    assert.deepEqual(io.out, []);
    assert.match(io.err[0], /^canonspec call: unknown screen code$/);
  });

  it('usage errors exit 1', async () => {
    for (const args of [[], ['t', '{}', 'extra'], ['t', 'not json']]) {
      const io = capture();
      assert.equal(await runCall({ cwd: repo(null), args, connect, call: async () => textResult('x'), ...io }), 1, JSON.stringify(args));
    }
  });
});

describe('runBrief', () => {
  const BRIEF = { openQuestions: 2, lines: ['2 open questions (Q-1, Q-4)', '1 NG test: EXP_001 AC-2'] };
  const briefCall = (seen = []) => async (_c, name, args, _f, opts) => {
    seen.push({ name, args, opts });
    if (name === 'list_projects') return textResult('', { projects: [{ id: 'p1', name: 'Shop' }, { id: 'p2', name: 'Admin' }] });
    return textResult(BRIEF.lines.join('\n'), { ...BRIEF, project: args.projectId });
  };

  it('prints each linked project under a header with its name', async () => {
    const root = repo(local(['p1', 'p2']));
    const io = capture();
    assert.equal(await runBrief({ cwd: root, connect, call: briefCall(), ...io }), 0);
    assert.deepEqual(io.out, [
      'Canonspec project Shop (p1):',
      '  2 open questions (Q-1, Q-4)',
      '  1 NG test: EXP_001 AC-2',
      'Canonspec project Admin (p2):',
      '  2 open questions (Q-1, Q-4)',
      '  1 NG test: EXP_001 AC-2',
    ]);
  });

  it('falls back to the id when list_projects fails, and --json prints the briefs', async () => {
    const root = repo(local(['p1']));
    const call = async (_c, name, args) => {
      if (name === 'list_projects') throw new McpHttpError('tool', 'nope');
      return textResult('', { lines: [], project: args.projectId });
    };
    const io = capture();
    assert.equal(await runBrief({ cwd: root, connect, call, ...io }), 0);
    assert.deepEqual(io.out, ['Canonspec project p1:', '  Nothing open.']);
    const js = capture();
    assert.equal(await runBrief({ cwd: root, flags: { json: true }, connect, call, ...js }), 0);
    assert.deepEqual(JSON.parse(js.out[0]), { projects: [{ projectId: 'p1', lines: [], project: 'p1' }] });
  });

  it('without --quiet: no config exits 2, a failing project exits 2 after printing the others', async () => {
    const io = capture();
    assert.equal(await runBrief({ cwd: repo(null), connect, call: briefCall(), ...io }), 2);
    assert.match(io.err[0], /no \.canonspec\.json/);
    const root = repo(local(['p1', 'p2']));
    const call = async (c, name, args, f, o) => {
      if (name === 'get_project_brief' && args.projectId === 'p2') throw new McpHttpError('tool', 'unknown project id');
      return briefCall()(c, name, args, f, o);
    };
    const two = capture();
    assert.equal(await runBrief({ cwd: root, connect, call, ...two }), 2);
    assert.equal(two.out[0], 'Canonspec project Shop (p1):');
    assert.match(two.err[0], /project p2: unknown project id/);
  });

  it('connects with start: true normally and start: false in quiet mode', async () => {
    const root = repo(local(['p1']));
    const starts = [];
    const spy = async (_config, opts) => (starts.push(opts.start), connection);
    await runBrief({ cwd: root, connect: spy, call: briefCall(), ...capture() });
    await runBrief({ cwd: root, flags: { quiet: true }, connect: spy, call: briefCall(), ...capture() });
    assert.deepEqual(starts, [true, false]);
  });

  describe('--quiet', () => {
    const quiet = { quiet: true };

    it('prints the brief when the server answers, every call bounded by the budget', async () => {
      const root = repo(local(['p1']));
      const seen = [];
      const io = capture();
      assert.equal(await runBrief({ cwd: root, flags: quiet, connect, call: briefCall(seen), ...io }), 0);
      assert.equal(io.out[0], 'Canonspec project Shop (p1):');
      for (const s of seen) assert.ok(s.opts.timeoutMs <= 4000, `${s.name} timeout ${s.opts.timeoutMs}`);
    });

    it('is silent with exit 0 when there is no .canonspec.json', async () => {
      const io = capture();
      let connected = false;
      assert.equal(await runBrief({ cwd: repo(null), flags: quiet, connect: async () => ((connected = true), connection), call: briefCall(), ...io }), 0);
      assert.deepEqual([io.out, io.err, connected], [[], [], false]);
    });

    it('is silent with exit 0 when the server is not running or unreachable', async () => {
      const root = repo(local(['p1']));
      const notRunning = capture();
      const connectFails = async () => {
        throw new Error('the local server is not running');
      };
      assert.equal(await runBrief({ cwd: root, flags: quiet, connect: connectFails, call: briefCall(), ...notRunning }), 0);
      assert.deepEqual([notRunning.out, notRunning.err], [[], []]);
      const unreachable = capture();
      const call = async () => {
        throw new McpHttpError('unreachable', 'could not reach x');
      };
      assert.equal(await runBrief({ cwd: root, flags: quiet, connect, call, ...unreachable }), 0);
      assert.deepEqual([unreachable.out, unreachable.err], [[], []]);
    });

    it('is silent with exit 0 on an invalid .canonspec.json or any thrown error', async () => {
      const root = repo(null);
      writeFileSync(join(root, '.canonspec.json'), '{ not json');
      const io = capture();
      assert.equal(await runBrief({ cwd: root, flags: quiet, connect, call: briefCall(), ...io }), 0);
      const boom = capture();
      const call = async () => {
        throw new TypeError('bug');
      };
      assert.equal(await runBrief({ cwd: repo(local(['p1'])), flags: quiet, connect, call, ...boom }), 0);
      assert.deepEqual([io.out, io.err, boom.out, boom.err], [[], [], [], []]);
    });

    it('gives up silently once the budget has passed, even if a call never returns', async () => {
      const root = repo(local(['p1']));
      const io = capture();
      const hang = () => new Promise(() => {});
      const started = Date.now();
      assert.equal(await runBrief({ cwd: root, flags: quiet, connect: hang, call: briefCall(), quietMs: 100, ...io }), 0);
      assert.ok(Date.now() - started < 2000);
      assert.deepEqual([io.out, io.err], [[], []]);
      const slow = capture();
      assert.equal(await runBrief({ cwd: root, flags: quiet, connect, call: hang, quietMs: 100, ...slow }), 0);
      assert.deepEqual([slow.out, slow.err], [[], []]);
    });

    it('skips a project whose brief fails and prints the others', async () => {
      const root = repo(local(['p1', 'p2']));
      const call = async (c, name, args, f, o) => {
        if (name === 'get_project_brief' && args.projectId === 'p1') throw new McpHttpError('tool', 'forbidden');
        return briefCall()(c, name, args, f, o);
      };
      const io = capture();
      assert.equal(await runBrief({ cwd: root, flags: quiet, connect, call, ...io }), 0);
      assert.equal(io.out[0], 'Canonspec project Admin (p2):');
      assert.deepEqual(io.err, []);
    });
  });
});

describe('connections in a nested folder', () => {
  it('finds .canonspec.json above the working folder', async () => {
    const root = repo(local(['p1']));
    const sub = join(root, 'a', 'b');
    mkdirSync(sub, { recursive: true });
    const seen = [];
    assert.equal(
      await runCall({ cwd: sub, args: ['get_screen'], connect, call: async (_c, _n, args) => (seen.push(args), textResult('x')), list: async () => TOOLS, ...capture() }),
      0,
    );
    assert.equal(seen[0].projectId, 'p1');
  });
});
