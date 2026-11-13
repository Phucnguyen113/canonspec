// get_screen_spec by screenCode, outline / partial views and snapshot-on-read
// (2026-11-13-mcp-lookup-partial-diff, task 5), run via `pnpm test:mcp`. Seeds its own projects.
// Project B's grant is toggled per test (workers: 1, serial), so "no access to B" is exercised
// against the same user.
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, type FixtureHandoff } from './fixtures';
import { grantLegacyRoles } from './global-setup';

test.describe.configure({ mode: 'serial' });

const P = { a: 'mcp-lookup-project-a', b: 'mcp-lookup-project-b' } as const;
const SCREEN = { a1: 'mcp-lookup-screen-a1', b1: 'mcp-lookup-screen-b1', only: 'mcp-lookup-screen-only', onlyB: 'mcp-lookup-screen-onlyb' } as const;
const SECTION = { s1: 'mcp-lookup-sec-1', s2: 'mcp-lookup-sec-2' } as const;
const nodeId = (section: 1 | 2, n: number) => `mcp-lookup-node-${section}-${n}`;

let client: Client;
const loc = (vi: string) => JSON.stringify({ vi, en: '', ja: '' });

async function withDb<T>(fn: (db: Awaited<ReturnType<typeof createTestDbClient>>) => Promise<T>): Promise<T> {
  const db = await createTestDbClient();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

async function setGrantOnB(granted: boolean) {
  await withDb(async (db) => {
    await db.query(`DELETE FROM "ProjectMemberGrant" WHERE "projectId" = $1`, [P.b]);
    if (granted) await grantLegacyRoles(db, P.b);
  });
}

test.beforeAll(async () => {
  const handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;
  await withDb(async (db) => {
    for (const [id, name] of [[P.a, 'Lookup Project A'], [P.b, 'Lookup Project B']]) {
      await db.query(`INSERT INTO "Project" (id, name) VALUES ($1, $2)`, [id, name]);
    }
    await grantLegacyRoles(db, P.a);
    const screen = `INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, $3, $4, 'draft')`;
    await db.query(screen, [SCREEN.a1, P.a, 'LOOKUP_1', 'Lookup one A']);
    await db.query(screen, [SCREEN.b1, P.b, 'LOOKUP_1', 'Lookup one B']);
    await db.query(screen, [SCREEN.only, P.a, 'LOOKUP_ONLY', 'Lookup only']);
    await db.query(screen, [SCREEN.onlyB, P.b, 'LOOKUP_B_ONLY', 'Lookup only B']);
    await db.query(`INSERT INTO "Section" (id, "screenId", code, name, "order") VALUES ($1, $2, 'S1', $3::jsonb, 0)`, [SECTION.s1, SCREEN.only, loc('Một')]);
    await db.query(`INSERT INTO "Section" (id, "screenId", code, name, "order") VALUES ($1, $2, 'S2', $3::jsonb, 1)`, [SECTION.s2, SCREEN.only, loc('Hai')]);
    let badge = 1;
    for (const [secNo, secId] of [[1, SECTION.s1], [2, SECTION.s2]] as const) {
      for (let n = 1; n <= 3; n++, badge++) {
        const id = nodeId(secNo, n);
        await db.query(
          `INSERT INTO "Node" (id, "screenId", "sectionId", "zOrder", "badgeNumber", "itemName", "itemType", include, "anchorStatus", status, "specScope")
           VALUES ($1, $2, $3, $4, $4, $5::jsonb, 'Text', true, 'none', 'draft', 'node')`,
          [id, SCREEN.only, secId, badge, loc(`Item ${badge}`)],
        );
        await db.query(`INSERT INTO "Spec" (id, "nodeId", logic) VALUES ($1, $2, $3::jsonb)`, [`${id}-spec`, id, loc(`Logic ${badge}`)]);
      }
    }
  });
  client = new Client({ name: 'screen-lookup-view-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${handoff.allowedKeyPlaintext}` } } }),
  );
});

test.afterAll(async () => {
  await client.close();
});

type Result = Awaited<ReturnType<Client['callTool']>>;
const get = (args: Record<string, unknown>): Promise<Result> => client.callTool({ name: 'get_screen_spec', arguments: args });
const textOf = (r: Result) => (r.content?.[0] as { text?: string } | undefined)?.text ?? '';
type Spec = {
  screen: { id: string };
  contentFingerprint: string;
  counts: { total: number };
  items: Array<Record<string, unknown>>;
  view: { partial: boolean; outline: boolean; shownItems: number; totalItems: number };
};
const specOf = (r: Result) => r.structuredContent as unknown as Spec;

test('by screenCode, unique', async () => {
  await setGrantOnB(false);
  const r = await get({ screenCode: 'LOOKUP_ONLY', format: 'json' });
  expect(r.isError).toBeFalsy();
  expect(specOf(r).screen.id).toBe(SCREEN.only);
});

test('trims screenCode', async () => {
  const r = await get({ screenCode: ' LOOKUP_ONLY ', format: 'json' });
  expect(specOf(r).screen.id).toBe(SCREEN.only);
});

test('ambiguous code lists candidates, projectId disambiguates', async () => {
  await setGrantOnB(true);
  const r = await get({ screenCode: 'LOOKUP_1' });
  expect(r.isError).toBe(true);
  for (const part of [P.a, P.b, SCREEN.a1, SCREEN.b1]) expect(textOf(r)).toContain(part);
  const again = await get({ screenCode: 'LOOKUP_1', projectId: P.b, format: 'json' });
  expect(again.isError).toBeFalsy();
  expect(specOf(again).screen.id).toBe(SCREEN.b1);
});

test('code in an inaccessible project reads as unknown', async () => {
  await setGrantOnB(false);
  const r = await get({ screenCode: 'LOOKUP_1', format: 'json' });
  expect(r.isError).toBeFalsy();
  expect(specOf(r).screen.id).toBe(SCREEN.a1);
  const hidden = await get({ screenCode: 'LOOKUP_B_ONLY' });
  expect(hidden.isError).toBe(true);
  expect(textOf(hidden)).toContain('unknown screen code');
  const hiddenProject = await get({ screenCode: 'LOOKUP_1', projectId: P.b });
  expect(hiddenProject.isError).toBe(true);
  expect(textOf(hiddenProject)).toContain('unknown project id');
});

test('exactly one of screenDbId / screenCode', async () => {
  for (const args of [{}, { screenDbId: SCREEN.only, screenCode: 'LOOKUP_ONLY' }]) {
    const r = await get(args);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('pass exactly one of screenDbId or screenCode');
  }
});

test('outline drops spec/bbox and keeps the whole-screen fingerprint', async () => {
  const full = specOf(await get({ screenDbId: SCREEN.only, format: 'json' }));
  const r = await get({ screenDbId: SCREEN.only, outline: true, format: 'json' });
  expect(r.isError).toBeFalsy();
  const out = specOf(r);
  expect(out.items).toHaveLength(6);
  for (const item of out.items) {
    expect(item).not.toHaveProperty('spec');
    expect(item).not.toHaveProperty('bbox');
    expect(item.hasSpec).toBe(true);
  }
  expect(out.view).toEqual({ partial: false, outline: true, shownItems: 6, totalItems: 6 });
  expect(out.contentFingerprint).toBe(full.contentFingerprint);
  expect(full.view).toEqual({ partial: false, outline: false, shownItems: 6, totalItems: 6 });
});

test('filter by section code + badge', async () => {
  const full = specOf(await get({ screenDbId: SCREEN.only, format: 'json' }));
  const r = await get({ screenDbId: SCREEN.only, sections: ['S1'], items: [6], format: 'json' });
  const part = specOf(r);
  expect(part.items).toHaveLength(4);
  expect(part.counts.total).toBe(6);
  expect(part.contentFingerprint).toBe(full.contentFingerprint);
  expect(part.view).toEqual({ partial: true, outline: false, shownItems: 4, totalItems: 6 });
  const md = await get({ screenDbId: SCREEN.only, sections: ['S1'], items: [6] });
  expect(textOf(md)).toContain('View: partial');
});

test('unknown section lists the valid ones', async () => {
  const r = await get({ screenDbId: SCREEN.only, sections: ['NOPE'] });
  expect(r.isError).toBe(true);
  expect(textOf(r)).toContain('S1');
  expect(textOf(r)).toContain('S2');
});

test('records a snapshot on read', async () => {
  const fingerprint = specOf(await get({ screenDbId: SCREEN.only, format: 'json' })).contentFingerprint;
  await expect
    .poll(async () =>
      withDb(async (db) => (await db.query(`SELECT 1 FROM "ScreenSnapshot" WHERE "screenId" = $1 AND fingerprint = $2`, [SCREEN.only, fingerprint])).rowCount),
    )
    .toBe(1);
});
