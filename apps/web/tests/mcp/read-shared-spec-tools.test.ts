// Integration tests for list_shared_specs / get_shared_spec, and for the sharedSpecId/
// sharedSpecCode fields get_screen_spec now carries (2026-08-30-mcp-authoring-gaps, phase 1).
//
// These tools exist to close a loop that used to have no entrance: before them, a
// `sharedSpecId` was reachable ONLY from create_shared_spec's own response, so an agent in a
// fresh session could never find an existing SharedSpec to reuse -- it could only mint another
// one. The closed-loop test below (`list -> updatedAt -> update_shared_spec`) is the direct
// regression guard for that.
//
// Seeds its OWN project/screen through the write tools rather than sharing
// FIXTURE.writeProjectId with write-shared-spec-tools.test.ts: `list_shared_specs` asserts on
// the complete, ordered contents of a project, which would be flaky if another file's
// throwaway shared specs could land in the same project. File name sorts after
// mcp-endpoint.test.ts (whose read-only sweep covers a different fixture graph entirely).
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, localeText, type FixtureHandoff, useThreeLanguages } from './fixtures';

let handoff: FixtureHandoff;
let editorClient: Client;

// Seeded once for the whole file (see the file comment on why this project is private to it).
let projectId: string;
let screenDbId: string;

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;

  editorClient = new Client({ name: 'read-shared-spec-tools-test-editor', version: '1.0.0' });
  await editorClient.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), {
      requestInit: { headers: { Authorization: `Bearer ${handoff.editorKeyPlaintext}` } },
    }),
  );

  const project = await editorClient.callTool({ name: 'create_project', arguments: { name: 'MCP Read Shared Spec Project' } });
  projectId = (project.structuredContent as { projectId: string }).projectId;
  await useThreeLanguages(projectId);

  const screen = await editorClient.callTool({
    name: 'create_screen',
    arguments: { projectId, screenCode: 'MCP_READ_SS_001', name: 'Read Shared Spec Screen' },
  });
  screenDbId = (screen.structuredContent as { screenDbId: string }).screenDbId;
});

test.afterAll(async () => {
  await editorClient.close();
});

function errorText(result: Awaited<ReturnType<Client['callTool']>>): string {
  return (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
}

async function currentFingerprint(): Promise<string> {
  const result = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId, format: 'json' } });
  return (result.structuredContent as { contentFingerprint: string }).contentFingerprint;
}

async function createNode(nameSuffix: string): Promise<string> {
  const result = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: {
      screenDbId,
      expectedFingerprint: await currentFingerprint(),
      itemName: localeText(`Read SS Item ${nameSuffix}`),
      itemType: 'Text',
    },
  });
  return (result.structuredContent as { nodeId: string }).nodeId;
}

async function createSharedSpec(name: string, logic: { vi: string; en: string; ja: string }) {
  const result = await editorClient.callTool({ name: 'create_shared_spec', arguments: { projectId, name, logic } });
  return result.structuredContent as { sharedSpecId: string; code: string; updatedAt: string };
}

interface ListedSharedSpec {
  id: string;
  code: string;
  name: string;
  updatedAt: string;
  consumerCount: number;
  logicPreview: string;
  logicPreviewLocaleUsed?: string;
  logicPreviewTruncated: boolean;
}

async function listSharedSpecs(locale?: string): Promise<ListedSharedSpec[]> {
  const result = await editorClient.callTool({ name: 'list_shared_specs', arguments: { projectId, ...(locale ? { locale } : {}) } });
  return (result.structuredContent as { sharedSpecs: ListedSharedSpec[] }).sharedSpecs;
}

// ---- tools/list ---------------------------------------------------------------------------

test('tools/list exposes both shared-spec read tools with input and output schemas', async () => {
  const { tools } = await editorClient.listTools();
  const byName = new Map(tools.map((t) => [t.name, t]));

  for (const name of ['list_shared_specs', 'get_shared_spec']) {
    const tool = byName.get(name);
    expect(tool, `${name} must be registered`).toBeTruthy();
    expect(tool!.inputSchema).toBeTruthy();
    expect(tool!.outputSchema).toBeTruthy();
  }

  // The whole point of the pair: an agent must be told to look before it creates.
  expect(byName.get('list_shared_specs')!.description).toContain('BEFORE');
  expect(byName.get('create_shared_spec')!.description).toContain('list_shared_specs');
});

// ---- list_shared_specs --------------------------------------------------------------------

test('lists every shared spec in the project, ordered by code, with live consumer counts', async () => {
  const first = await createSharedSpec('Timezone rule', localeText('All timestamps render in the user timezone.'));
  const second = await createSharedSpec('Currency rule', localeText('Amounts render with a thousands separator.'));

  const before = await listSharedSpecs();
  expect(before.map((s) => s.id)).toEqual([first.sharedSpecId, second.sharedSpecId]);
  expect(before.map((s) => s.code)).toEqual([...before.map((s) => s.code)].sort());
  expect(before.every((s) => s.consumerCount === 0)).toBe(true);

  const nodeId = await createNode('consumer');
  await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId, sharedSpecId: first.sharedSpecId } });

  const after = await listSharedSpecs();
  expect(after.find((s) => s.id === first.sharedSpecId)!.consumerCount).toBe(1);
  expect(after.find((s) => s.id === second.sharedSpecId)!.consumerCount).toBe(0);
});

test('logicPreview collapses whitespace, truncates long rules, and flags that it did', async () => {
  const long = `${'x'.repeat(400)}`;
  const created = await createSharedSpec('Long rule', localeText(`line one\n\n   line two ${long}`));

  const listed = (await listSharedSpecs()).find((s) => s.id === created.sharedSpecId)!;
  expect(listed.logicPreviewTruncated).toBe(true);
  expect(listed.logicPreview).not.toContain('\n');
  expect(listed.logicPreview.endsWith('…')).toBe(true);
  // The cap is what keeps a project-wide listing bounded -- a preview must never approach the
  // 20 000-char-per-locale ceiling `logicLocSchema` allows on the write side.
  expect(listed.logicPreview.length).toBeLessThanOrEqual(241);

  const shortOne = (await listSharedSpecs()).find((s) => s.name === 'Timezone rule')!;
  expect(shortOne.logicPreviewTruncated).toBe(false);
  expect(shortOne.logicPreview).toBe('All timestamps render in the user timezone.');
});

test('renders logicPreview in the requested locale and reports a fallback when it fires', async () => {
  const created = await createSharedSpec('Locale rule', { vi: 'quy tắc tiếng Việt', en: 'english rule', ja: 'japanese rule' });

  const ja = (await listSharedSpecs('ja')).find((s) => s.id === created.sharedSpecId)!;
  expect(ja.logicPreview).toBe('japanese rule');
  expect(ja.logicPreviewLocaleUsed).toBeUndefined();
});

test('unknown projectId is a business error, not a thrown protocol error', async () => {
  const result = await editorClient.callTool({ name: 'list_shared_specs', arguments: { projectId: 'no-such-project' } });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('unknown project id');
});

// ---- get_shared_spec ----------------------------------------------------------------------

test('returns all three locales plus the consumers an update would fan out to', async () => {
  const created = await createSharedSpec('Fanout rule', { vi: 'quy tắc', en: 'rule', ja: 'ルール' });
  const nodeId = await createNode('fanout');
  await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId, sharedSpecId: created.sharedSpecId } });

  const result = await editorClient.callTool({ name: 'get_shared_spec', arguments: { sharedSpecId: created.sharedSpecId } });
  const detail = result.structuredContent as {
    id: string;
    code: string;
    logic: { vi: string; en: string; ja: string };
    updatedAt: string;
    consumerCount: number;
    consumers: { nodeId: string; itemName: string; screenDbId: string; screenCode: string; screenStatus: string; included: boolean }[];
    consumersTruncated: boolean;
  };

  // All three locales, unlike get_screen_spec's single resolved string -- update_shared_spec
  // takes a complete Loc, so a single-locale read would make read-modify-write impossible.
  expect(detail.logic).toStrictEqual({ vi: 'quy tắc', en: 'rule', ja: 'ルール' });
  expect(detail.code).toBe(created.code);
  expect(detail.consumerCount).toBe(1);
  expect(detail.consumersTruncated).toBe(false);
  expect(detail.consumers).toHaveLength(1);
  expect(detail.consumers[0]).toMatchObject({
    nodeId,
    screenDbId,
    screenCode: 'MCP_READ_SS_001',
    screenStatus: 'draft',
    included: true,
  });
  expect(detail.consumers[0].itemName).toContain('Read SS Item fanout');
});

test('unknown sharedSpecId is a business error', async () => {
  const result = await editorClient.callTool({ name: 'get_shared_spec', arguments: { sharedSpecId: 'no-such-shared-spec' } });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toBe('unknown shared spec id');
});

// ---- get_screen_spec provenance fields ----------------------------------------------------

test('get_screen_spec marks linked items with sharedSpecId/sharedSpecCode and omits both when unlinked', async () => {
  const created = await createSharedSpec('Provenance rule', localeText('provenance rule text'));
  const linkedNodeId = await createNode('linked');
  const unlinkedNodeId = await createNode('unlinked');
  await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId: linkedNodeId, sharedSpecId: created.sharedSpecId } });

  const json = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId, format: 'json' } });
  const items = (json.structuredContent as { items: { id: string; sharedSpecId?: string; sharedSpecCode?: string }[] }).items;

  const linked = items.find((i) => i.id === linkedNodeId)!;
  expect(linked.sharedSpecId).toBe(created.sharedSpecId);
  expect(linked.sharedSpecCode).toBe(created.code);

  // Omitted, never null -- the "absent = not applicable" contract the whole json shape follows.
  const unlinked = items.find((i) => i.id === unlinkedNodeId)!;
  expect(unlinked).not.toHaveProperty('sharedSpecId');
  expect(unlinked).not.toHaveProperty('sharedSpecCode');

  const markdown = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId } });
  const text = (markdown.content?.[0] as { type: 'text'; text: string }).text;
  expect(text).toContain(`- Shared spec: ${created.code} (\`${created.sharedSpecId}\`)`);
  expect(text).toContain('change it via update_shared_spec, not update_spec_item');
});

// ---- The closed loop this phase exists to open --------------------------------------------

test('a session that never called create_shared_spec can still update one it discovers', async () => {
  const seeded = await createSharedSpec('Discoverable rule', localeText('discoverable rule text'));

  // Everything below uses ONLY ids/versions that came out of the read tools -- `seeded` is used
  // for nothing but locating the row, exactly as a fresh session would have to work.
  const listed = (await listSharedSpecs()).find((s) => s.name === 'Discoverable rule')!;
  const detail = (
    await editorClient.callTool({ name: 'get_shared_spec', arguments: { sharedSpecId: listed.id } })
  ).structuredContent as { updatedAt: string; logic: { vi: string; en: string; ja: string } };

  const updated = await editorClient.callTool({
    name: 'update_shared_spec',
    arguments: {
      sharedSpecId: listed.id,
      expectedSharedSpecVersion: detail.updatedAt,
      logic: localeText('rewritten from a discovered id'),
    },
  });
  expect(updated.isError).toBeFalsy();
  expect((updated.structuredContent as { sharedSpecId: string }).sharedSpecId).toBe(seeded.sharedSpecId);

  // list_shared_specs's own updatedAt is equally usable as the version token.
  const relisted = (await listSharedSpecs()).find((s) => s.id === listed.id)!;
  const second = await editorClient.callTool({
    name: 'update_shared_spec',
    arguments: { sharedSpecId: listed.id, expectedSharedSpecVersion: relisted.updatedAt, name: 'Discoverable rule (renamed)' },
  });
  expect(second.isError).toBeFalsy();

  // ...and the stale one is still rejected, so the loop closing did not weaken the gate.
  const stale = await editorClient.callTool({
    name: 'update_shared_spec',
    arguments: { sharedSpecId: listed.id, expectedSharedSpecVersion: detail.updatedAt, name: 'should not apply' },
  });
  expect(stale.isError).toBe(true);
});

// ---- Read-only posture --------------------------------------------------------------------

test('both read tools write nothing', async () => {
  const created = await createSharedSpec('Read-only probe', localeText('read-only probe text'));
  const nodeId = await createNode('probe');
  await editorClient.callTool({ name: 'link_shared_spec', arguments: { nodeId, sharedSpecId: created.sharedSpecId } });

  const db = await createTestDbClient();
  try {
    const snapshot = async () =>
      JSON.parse(
        JSON.stringify({
          sharedSpecs: (await db.query(`SELECT * FROM "SharedSpec" WHERE "projectId" = $1 ORDER BY id ASC`, [projectId])).rows,
          specs: (await db.query(`SELECT * FROM "Spec" WHERE "nodeId" = $1`, [nodeId])).rows,
          nodes: (await db.query(`SELECT * FROM "Node" WHERE "screenId" = $1 ORDER BY id ASC`, [screenDbId])).rows,
        }),
      );

    const before = await snapshot();
    await editorClient.callTool({ name: 'list_shared_specs', arguments: { projectId } });
    await editorClient.callTool({ name: 'get_shared_spec', arguments: { sharedSpecId: created.sharedSpecId } });
    await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId, format: 'json' } });
    const after = await snapshot();

    expect(after).toEqual(before);
  } finally {
    await db.end();
  }
});

// The language an agent reads in is a per-project fact now, not one of three constants baked
// into the tool schemas. These cover the parts an agent would otherwise have to guess at: what
// a project writes in, what it gets back when it asks for something else, and whether a value
// it reads is shaped like the value it is expected to send back.
test('list_projects says what each project writes spec content in', async () => {
  const result = await editorClient.callTool({ name: 'list_projects', arguments: {} });
  const projects = (result.structuredContent as { projects: { id: string; languages: string[]; primaryLanguage: string }[] }).projects;
  const mine = projects.find((p) => p.id === projectId);

  expect(mine?.languages).toEqual(['vi', 'en', 'ja']);
  expect(mine?.primaryLanguage).toBe('vi');
});

test('a language the project does not write in is refused, and the refusal names what it does', async () => {
  const result = await editorClient.callTool({ name: 'list_shared_specs', arguments: { projectId, locale: 'ko' } });

  // A bare rejection leaves an agent with nothing to try next.
  expect(errorText(result)).toContain('ko');
  expect(errorText(result)).toContain('vi, en, ja');
});

test('get_shared_spec returns every configured language, so a read-modify-write cannot drop one', async () => {
  // Created while the project still writes all three, then narrowed -- the point is what a read
  // returns once the configuration and the stored value disagree.
  const created = await editorClient.callTool({
    name: 'create_shared_spec',
    arguments: { projectId, name: 'Language padding', logic: localeText('padded rule') },
  });
  const sharedSpecId = (created.structuredContent as { sharedSpecId: string }).sharedSpecId;

  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Project" SET languages = ARRAY['vi','ja']::TEXT[], "primaryLanguage" = 'ja' WHERE id = $1`, [projectId]);
    await db.query(`UPDATE "SharedSpec" SET logic = '{"ja":"日本語だけ"}'::jsonb WHERE id = $1`, [sharedSpecId]);

    const read = await editorClient.callTool({ name: 'get_shared_spec', arguments: { sharedSpecId } });
    const logic = (read.structuredContent as { logic: Record<string, string> }).logic;

    expect(logic).toEqual({ vi: '', ja: '日本語だけ' });
    // Not padded with a language the project does not configure.
    expect(logic).not.toHaveProperty('en');

    // And a language the project has DROPPED keeps whatever it holds, rather than being blanked
    // or removed -- that is what makes re-adding the language restore the text.
    await db.query(`UPDATE "SharedSpec" SET logic = '{"ja":"日本語だけ","en":"kept"}'::jsonb WHERE id = $1`, [sharedSpecId]);
    const withDropped = await editorClient.callTool({ name: 'get_shared_spec', arguments: { sharedSpecId } });
    expect((withDropped.structuredContent as { logic: Record<string, string> }).logic).toEqual({
      vi: '',
      ja: '日本語だけ',
      en: 'kept',
    });
  } finally {
    await db.query(`UPDATE "Project" SET languages = ARRAY['vi','en','ja']::TEXT[], "primaryLanguage" = 'vi' WHERE id = $1`, [projectId]);
    await db.end();
  }
});
