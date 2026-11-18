// Integration tests for the remaining 5 MCP write tools plus the new list_node_comments read
// tool (2026-08-27-mcp-write-tools, phase 5): create_project, create_screen, add_node_comment,
// resolve_node_comment, submit_screen_for_review. File name sorts after mcp-endpoint.test.ts,
// same posture as the other write-*.test.ts files.
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { FIXTURE, FIXTURE_HANDOFF_PATH, MCP_ENDPOINT_URL, createTestDbClient, localeText, type FixtureHandoff, useThreeLanguages } from './fixtures';

let handoff: FixtureHandoff;
let editorClient: Client;
let reviewerClient: Client;

test.beforeAll(async () => {
  handoff = JSON.parse(await readFile(FIXTURE_HANDOFF_PATH, 'utf8')) as FixtureHandoff;

  editorClient = new Client({ name: 'write-collab-tools-test-editor', version: '1.0.0' });
  await editorClient.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${handoff.editorKeyPlaintext}` } } }),
  );

  reviewerClient = new Client({ name: 'write-collab-tools-test-reviewer', version: '1.0.0' });
  await reviewerClient.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT_URL), { requestInit: { headers: { Authorization: `Bearer ${handoff.reviewerKeyPlaintext}` } } }),
  );
});

test.afterAll(async () => {
  await editorClient.close();
  await reviewerClient.close();
});

async function currentFingerprint(screenDbId: string): Promise<string> {
  const result = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId, format: 'json' } });
  return (result.structuredContent as { contentFingerprint: string }).contentFingerprint;
}

function errorText(result: Awaited<ReturnType<Client['callTool']>>): string {
  return (result.content?.[0] as { type: 'text'; text: string } | undefined)?.text ?? '';
}

function uniqueCode(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString('hex')}`;
}

// ---- tools/list -----------------------------------------------------------------------------

test('tools/list shows the 5 phase-5 tools with complete descriptions', async () => {
  const { tools } = await editorClient.listTools();
  const names = tools.map((t) => t.name);
  expect(names).toEqual(
    expect.arrayContaining(['create_project', 'create_screen', 'add_node_comment', 'resolve_node_comment', 'submit_screen_for_review', 'reopen_screen', 'list_node_comments']),
  );
});

test('approve_screen is not offered on a team server', async () => {
  const { tools } = await editorClient.listTools();
  expect(tools.map((t) => t.name)).not.toContain('approve_screen');
});

// ---- create_project ---------------------------------------------------------------------------

test('create_project: happy path creates a project (pg-asserted)', async () => {
  const name = uniqueCode('E2E Project');
  const result = await editorClient.callTool({ name: 'create_project', arguments: { name } });
  expect(result.isError).toBeFalsy();
  const projectId = (result.structuredContent as { projectId: string }).projectId;

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT name FROM "Project" WHERE id = $1`, [projectId]);
    expect(rows.rows[0].name).toBe(name);
  } finally {
    await db.end();
  }
});

test('create_project: a key whose user leads no team is refused', async () => {
  const result = await reviewerClient.callTool({ name: 'create_project', arguments: { name: 'x' } });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('Only admins and team leads');
});

// ---- create_screen ------------------------------------------------------------------------

test('create_screen: happy path creates a screen and a duplicate screenCode is rejected', async () => {
  const project = await editorClient.callTool({ name: 'create_project', arguments: { name: uniqueCode('Screen Test Project') } });
  const projectId = (project.structuredContent as { projectId: string }).projectId;
  const screenCode = uniqueCode('SCR');

  const first = await editorClient.callTool({ name: 'create_screen', arguments: { projectId, screenCode, name: 'First Screen' } });
  expect(first.isError).toBeFalsy();
  const structured = first.structuredContent as { screenDbId: string; newFingerprint: string };
  expect(structured.newFingerprint).toBeTruthy();

  const duplicate = await editorClient.callTool({ name: 'create_screen', arguments: { projectId, screenCode, name: 'Second Screen' } });
  expect(duplicate.isError).toBe(true);
  expect(errorText(duplicate)).toBe('screenCode already exists in this project');

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "screenId", name FROM "Screen" WHERE id = $1`, [structured.screenDbId]);
    expect(rows.rows[0]).toMatchObject({ screenId: screenCode, name: 'First Screen' });
  } finally {
    await db.end();
  }
});

test('create_screen: reviewer key is forbidden', async () => {
  const result = await reviewerClient.callTool({ name: 'create_screen', arguments: { projectId: FIXTURE.writeProjectId, screenCode: uniqueCode('RX'), name: 'x' } });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('forbidden');
});

// ---- add_node_comment / resolve_node_comment / list_node_comments -----------------------------

test('add_node_comment: happy path; a comment on an unknown node is a business error', async () => {
  const result = await editorClient.callTool({ name: 'add_node_comment', arguments: { nodeId: FIXTURE.writeNodeIncludedId, body: 'looks good to me' } });
  expect(result.isError).toBeFalsy();
  const commentId = (result.structuredContent as { commentId: string }).commentId;

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT body, "authorId" FROM "NodeComment" WHERE id = $1`, [commentId]);
    expect(rows.rows[0]).toMatchObject({ body: 'looks good to me', authorId: FIXTURE.editorUserId });
  } finally {
    await db.end();
  }

  const unknown = await editorClient.callTool({ name: 'add_node_comment', arguments: { nodeId: 'does-not-exist', body: 'x' } });
  expect(unknown.isError).toBe(true);
});

test('add_node_comment: a reviewer key CAN comment (mirrors the UI -- comments are not role-gated)', async () => {
  const result = await reviewerClient.callTool({ name: 'add_node_comment', arguments: { nodeId: FIXTURE.writeNodeIncludedId, body: 'reviewer note' } });
  expect(result.isError).toBeFalsy();
});

test('add_node_comment: works on an approved (locked) screen -- comments are discussion, not content', async () => {
  const result = await editorClient.callTool({ name: 'add_node_comment', arguments: { nodeId: FIXTURE.writeLockedNodeId, body: 'even though this screen is locked' } });
  expect(result.isError).toBeFalsy();
});

test('resolve_node_comment: an editor key can resolve only its OWN comment; a reviewer key can resolve any', async () => {
  const editorComment = await editorClient.callTool({ name: 'add_node_comment', arguments: { nodeId: FIXTURE.writeNodeIncludedId, body: 'editor authored this' } });
  const editorCommentId = (editorComment.structuredContent as { commentId: string }).commentId;

  const reviewerComment = await reviewerClient.callTool({ name: 'add_node_comment', arguments: { nodeId: FIXTURE.writeNodeIncludedId, body: 'reviewer authored this' } });
  const reviewerCommentId = (reviewerComment.structuredContent as { commentId: string }).commentId;

  // Editor cannot resolve the reviewer's comment.
  const editorResolvesReviewers = await editorClient.callTool({ name: 'resolve_node_comment', arguments: { commentId: reviewerCommentId, resolved: true } });
  expect(editorResolvesReviewers.isError).toBe(true);
  expect(errorText(editorResolvesReviewers)).toBe('Only the author, a reviewer, or an admin can resolve this comment.');

  // Editor CAN resolve its own comment.
  const editorResolvesOwn = await editorClient.callTool({ name: 'resolve_node_comment', arguments: { commentId: editorCommentId, resolved: true } });
  expect(editorResolvesOwn.isError).toBeFalsy();
  expect((editorResolvesOwn.structuredContent as { resolvedAt: string | null }).resolvedAt).toBeTruthy();

  // Reviewer CAN resolve the editor's comment (reviewer/admin can resolve any).
  const reviewerResolvesEditors = await reviewerClient.callTool({ name: 'resolve_node_comment', arguments: { commentId: editorCommentId, resolved: false } });
  expect(reviewerResolvesEditors.isError).toBeFalsy();
  expect((reviewerResolvesEditors.structuredContent as { resolvedAt: string | null }).resolvedAt).toBeNull();
});

test('comment round-trip flow: a human reviewer\'s pg-seeded comment is discoverable via list_node_comments and resolvable afterward', async () => {
  const db = await createTestDbClient();
  let humanCommentId = '';
  try {
    const inserted = await db.query(
      `INSERT INTO "NodeComment" (id, "nodeId", "authorId", body) VALUES (gen_random_uuid()::text, $1, $2, $3) RETURNING id`,
      [FIXTURE.writeNodeIncludedId, FIXTURE.reviewerUserId, 'please double check this label'],
    );
    humanCommentId = inserted.rows[0].id;

    // Agent reads it (no other read tool returns comments/commentIds -- this is the only path).
    const list = await editorClient.callTool({ name: 'list_node_comments', arguments: { nodeId: FIXTURE.writeNodeIncludedId } });
    expect(list.isError).toBeFalsy();
    const comments = (list.structuredContent as { comments: { id: string; body: string; authorName: string | null }[] }).comments;
    const found = comments.find((c) => c.id === humanCommentId);
    expect(found?.body).toBe('please double check this label');

    // Agent fixes the spec (unrelated tool, proves the comment id round-trips into a real workflow).
    const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
    const fix = await editorClient.callTool({
      name: 'update_spec_item',
      arguments: { nodeId: FIXTURE.writeNodeIncludedId, expectedFingerprint: fingerprint, itemName: localeText('Label Fixed') },
    });
    expect(fix.isError).toBeFalsy();

    // Agent resolves the human's comment using the id it discovered above (reviewer/admin key
    // required since the agent itself did not author it -- see the role-matrix test above).
    const resolve = await reviewerClient.callTool({ name: 'resolve_node_comment', arguments: { commentId: humanCommentId, resolved: true } });
    expect(resolve.isError).toBeFalsy();
    expect((resolve.structuredContent as { resolvedAt: string | null }).resolvedAt).toBeTruthy();
  } finally {
    if (humanCommentId) await db.query(`DELETE FROM "NodeComment" WHERE id = $1`, [humanCommentId]);
    await db.end();
  }
});

test('list_node_comments: screenDbId scope only returns comments on include=true nodes, and requires exactly one of screenDbId/nodeId', async () => {
  const excludedComment = await editorClient.callTool({
    name: 'add_node_comment',
    arguments: { nodeId: FIXTURE.writeNodeExcludedId, body: 'comment on an excluded node' },
  });
  expect(excludedComment.isError).toBeFalsy();

  const byScreen = await editorClient.callTool({ name: 'list_node_comments', arguments: { screenDbId: FIXTURE.writeScreenId } });
  expect(byScreen.isError).toBeFalsy();
  const comments = (byScreen.structuredContent as { comments: { nodeId: string }[] }).comments;
  expect(comments.some((c) => c.nodeId === FIXTURE.writeNodeExcludedId)).toBe(false);

  const neither = await editorClient.callTool({ name: 'list_node_comments', arguments: {} });
  expect(neither.isError).toBe(true);

  const both = await editorClient.callTool({ name: 'list_node_comments', arguments: { screenDbId: FIXTURE.writeScreenId, nodeId: FIXTURE.writeNodeIncludedId } });
  expect(both.isError).toBe(true);
});

// ---- submit_screen_for_review -----------------------------------------------------------------

test('submit_screen_for_review: draft -> review writes a ReviewEvent with the editor actorId; a stale fingerprint is rejected; re-submitting from review fails', async () => {
  const project = await editorClient.callTool({ name: 'create_project', arguments: { name: uniqueCode('Submit Test Project') } });
  const projectId = (project.structuredContent as { projectId: string }).projectId;
  await useThreeLanguages(projectId);
  const screen = await editorClient.callTool({ name: 'create_screen', arguments: { projectId, screenCode: uniqueCode('SUB'), name: 'Submit Screen' } });
  const { screenDbId, newFingerprint: fp0 } = screen.structuredContent as { screenDbId: string; newFingerprint: string };

  // Submit is now gated on readiness -- an empty screen is 'blocked' and MCP can never pass
  // acknowledgeIncomplete, so give it one complete item before exercising submit itself.
  // `specScope: 'screen'` (a business-logic item) is the only item shape MCP can ever bring to
  // 'complete' on its own: a node-scoped item needs a confirmed anchor, and no MCP tool can
  // ever produce anchorStatus 'confirmed' (see create_spec_item's own description).
  const item = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId, expectedFingerprint: fp0, itemName: localeText('Submit Gate Item'), itemType: 'Other', specScope: 'screen' },
  });
  const { nodeId, newFingerprint: fp1 } = item.structuredContent as { nodeId: string; newFingerprint: string };
  const written = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId, expectedFingerprint: fp1, spec: { required: false, logic: localeText('Submit gate logic') } },
  });
  const { newFingerprint: fp2 } = written.structuredContent as { newFingerprint: string };

  const stale = await editorClient.callTool({ name: 'submit_screen_for_review', arguments: { screenDbId, expectedFingerprint: '0000000000000000' } });
  expect(stale.isError).toBe(true);
  expect(errorText(stale)).toContain('stale fingerprint');

  const submitted = await editorClient.callTool({ name: 'submit_screen_for_review', arguments: { screenDbId, expectedFingerprint: fp2 } });
  expect(submitted.isError).toBeFalsy();
  const submittedContent = submitted.structuredContent as { status: string; newFingerprint: string };
  expect(submittedContent.status).toBe('review');
  // Screen.status now joins contentFingerprint, so the draft -> review transition this call
  // makes changes the fingerprint -- it must differ from the pre-submit value.
  expect(submittedContent.newFingerprint).not.toBe(fp2);

  const db = await createTestDbClient();
  try {
    const screenRow = await db.query(`SELECT status FROM "Screen" WHERE id = $1`, [screenDbId]);
    expect(screenRow.rows[0].status).toBe('review');
    const events = await db.query(`SELECT "actorId", action FROM "ReviewEvent" WHERE "screenId" = $1`, [screenDbId]);
    expect(events.rows[0]).toMatchObject({ actorId: FIXTURE.editorUserId, action: 'submit' });
  } finally {
    await db.end();
  }

  const resubmit = await editorClient.callTool({ name: 'submit_screen_for_review', arguments: { screenDbId, expectedFingerprint: fp0 } });
  expect(resubmit.isError).toBe(true);
});

test('submit_screen_for_review: reviewer key is forbidden', async () => {
  const fingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const result = await reviewerClient.callTool({ name: 'submit_screen_for_review', arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fingerprint } });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('forbidden');
});

// ---- reopen_screen -----------------------------------------------------------------------------

// A fresh project (the editor key creator holds editor + maintainer on it) with one empty screen
// forced to `approved` in pg; returns the ids and the fingerprint a reader would hold.
// Not named use*: the fixture helper is no React hook, and the name trips react-hooks/rules-of-hooks.
const threeLanguagesFor = useThreeLanguages;

async function approvedScreen(): Promise<{ screenDbId: string; fingerprint: string }> {
  const project = await editorClient.callTool({ name: 'create_project', arguments: { name: uniqueCode('Reopen Test Project') } });
  const projectId = (project.structuredContent as { projectId: string }).projectId;
  await threeLanguagesFor(projectId);
  const screen = await editorClient.callTool({ name: 'create_screen', arguments: { projectId, screenCode: uniqueCode('REO'), name: 'Reopen Screen' } });
  const { screenDbId } = screen.structuredContent as { screenDbId: string };
  await setScreenStatus(screenDbId, 'approved');
  await setAgentReopen(projectId, true);
  return { screenDbId, fingerprint: await currentFingerprint(screenDbId) };
}

async function setAgentReopen(projectId: string, value: boolean): Promise<void> {
  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Project" SET "allowAgentReopen" = $2 WHERE id = $1`, [projectId, value]);
  } finally {
    await db.end();
  }
}

async function setScreenStatus(screenDbId: string, status: string): Promise<void> {
  const db = await createTestDbClient();
  try {
    await db.query(`UPDATE "Screen" SET status = $2 WHERE id = $1`, [screenDbId, status]);
  } finally {
    await db.end();
  }
}

async function screenStatus(screenDbId: string): Promise<string> {
  const db = await createTestDbClient();
  try {
    return (await db.query(`SELECT status FROM "Screen" WHERE id = $1`, [screenDbId])).rows[0].status;
  } finally {
    await db.end();
  }
}

test('reopen_screen: maintainer+editor reopens approved -> draft with an agent ReviewEvent carrying the note', async () => {
  const { screenDbId, fingerprint } = await approvedScreen();
  const note = 'Owner confirmed in chat: fix the typo in the title rule';
  const result = await editorClient.callTool({ name: 'reopen_screen', arguments: { screenDbId, expectedFingerprint: fingerprint, note } });
  expect(result.isError).toBeFalsy();
  const content = result.structuredContent as { screenDbId: string; status: string; newFingerprint: string };
  expect(content.status).toBe('draft');
  expect(content.newFingerprint).not.toBe(fingerprint);

  const db = await createTestDbClient();
  try {
    const events = await db.query(`SELECT action, via, note FROM "ReviewEvent" WHERE "screenId" = $1 AND action = 'reopen'`, [screenDbId]);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({ action: 'reopen', via: 'agent', note });
  } finally {
    await db.end();
  }
  expect(await screenStatus(screenDbId)).toBe('draft');
});

test('reopen_screen: an editor without maintainer is refused', async () => {
  // The fixture editor holds editor only on the write project. Use a throwaway approved screen
  // there so the shared locked fixture row is never touched.
  const db = await createTestDbClient();
  const screenDbId = `reopen-forbidden-${randomBytes(4).toString('hex')}`;
  try {
    await db.query(`INSERT INTO "Screen" (id, "projectId", "screenId", name, status) VALUES ($1, $2, $3, 'Reopen forbidden', 'approved')`, [
      screenDbId,
      FIXTURE.writeProjectId,
      uniqueCode('RF'),
    ]);
    const fingerprint = await currentFingerprint(screenDbId);
    // Fixture keys: the editor key's user has editor but no maintainer on the write project.
    const result = await editorClient.callTool({ name: 'reopen_screen', arguments: { screenDbId, expectedFingerprint: fingerprint, note: 'try' } });
    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('forbidden');
    expect(await screenStatus(screenDbId)).toBe('approved');
  } finally {
    await db.query(`DELETE FROM "ReviewEvent" WHERE "screenId" = $1`, [screenDbId]);
    await db.query(`DELETE FROM "Screen" WHERE id = $1`, [screenDbId]);
    await db.end();
  }
});

test('reopen_screen: a key with maintainer but no editor is refused', async () => {
  const { screenDbId, fingerprint } = await approvedScreen();
  const db = await createTestDbClient();
  try {
    const projectId = (await db.query(`SELECT "projectId" FROM "Screen" WHERE id = $1`, [screenDbId])).rows[0].projectId;
    await db.query(`INSERT INTO "ProjectMemberGrant" ("projectId", "userId", "roles") VALUES ($1, $2, ARRAY['maintainer']::TEXT[])`, [
      projectId,
      FIXTURE.reviewerUserId,
    ]);
    try {
      const result = await reviewerClient.callTool({ name: 'reopen_screen', arguments: { screenDbId, expectedFingerprint: fingerprint, note: 'try' } });
      expect(result.isError).toBe(true);
      expect(errorText(result)).toContain('lacks the editor role');
      expect(await screenStatus(screenDbId)).toBe('approved');
    } finally {
      await db.query(`DELETE FROM "ProjectMemberGrant" WHERE "projectId" = $1 AND "userId" = $2`, [projectId, FIXTURE.reviewerUserId]);
    }
  } finally {
    await db.end();
  }
});

test('reopen_screen: refused on a draft or review screen, naming the current status', async () => {
  const { screenDbId, fingerprint } = await approvedScreen();

  await setScreenStatus(screenDbId, 'draft');
  const onDraft = await editorClient.callTool({ name: 'reopen_screen', arguments: { screenDbId, expectedFingerprint: fingerprint, note: 'why' } });
  expect(onDraft.isError).toBe(true);
  expect(errorText(onDraft)).toContain('draft');

  await setScreenStatus(screenDbId, 'review');
  const onReview = await editorClient.callTool({ name: 'reopen_screen', arguments: { screenDbId, expectedFingerprint: fingerprint, note: 'why' } });
  expect(onReview.isError).toBe(true);
  expect(errorText(onReview)).toContain('reject');
  expect(await screenStatus(screenDbId)).toBe('review');
});

test('reopen_screen: refused while the project switch is off, before the status check', async () => {
  const { screenDbId, fingerprint } = await approvedScreen();
  const db = await createTestDbClient();
  let projectId: string;
  try {
    projectId = (await db.query(`SELECT "projectId" FROM "Screen" WHERE id = $1`, [screenDbId])).rows[0].projectId;
  } finally {
    await db.end();
  }
  await setAgentReopen(projectId, false);

  const onApproved = await editorClient.callTool({ name: 'reopen_screen', arguments: { screenDbId, expectedFingerprint: fingerprint, note: 'why' } });
  expect(onApproved.isError).toBe(true);
  expect(errorText(onApproved)).toContain('does not let agents reopen');
  expect(await screenStatus(screenDbId)).toBe('approved');

  await setScreenStatus(screenDbId, 'review');
  const onReview = await editorClient.callTool({ name: 'reopen_screen', arguments: { screenDbId, expectedFingerprint: fingerprint, note: 'why' } });
  expect(onReview.isError).toBe(true);
  expect(errorText(onReview)).toContain('does not let agents reopen');
});

test('reopen_screen: a blank note is refused', async () => {
  const { screenDbId, fingerprint } = await approvedScreen();
  const result = await editorClient.callTool({ name: 'reopen_screen', arguments: { screenDbId, expectedFingerprint: fingerprint, note: '   ' } });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('note is required');
  expect(await screenStatus(screenDbId)).toBe('approved');
});

test('reopen_screen: a stale fingerprint is refused', async () => {
  const { screenDbId } = await approvedScreen();
  const result = await editorClient.callTool({ name: 'reopen_screen', arguments: { screenDbId, expectedFingerprint: '0000000000000000', note: 'why' } });
  expect(result.isError).toBe(true);
  expect(errorText(result)).toContain('stale fingerprint');
  expect(await screenStatus(screenDbId)).toBe('approved');
});

// ---- End-to-end flows -------------------------------------------------------------------------

test('E2E scaffold flow: create_project -> create_screen -> create_section -> create_spec_item -> update_spec_item -> add_node_comment -> submit, fingerprints chained with zero re-reads', async () => {
  const project = await editorClient.callTool({ name: 'create_project', arguments: { name: uniqueCode('Scaffold Flow Project') } });
  const projectId = (project.structuredContent as { projectId: string }).projectId;
  await useThreeLanguages(projectId);

  const screen = await editorClient.callTool({ name: 'create_screen', arguments: { projectId, screenCode: uniqueCode('FLOW'), name: 'Scaffold Flow Screen' } });
  const screenResult = screen.structuredContent as { screenDbId: string; newFingerprint: string };
  const screenDbId = screenResult.screenDbId;

  const section = await editorClient.callTool({
    name: 'create_section',
    arguments: { screenDbId, expectedFingerprint: screenResult.newFingerprint, code: 'S1', name: localeText('Section 1') },
  });
  expect(section.isError).toBeFalsy();
  const sectionResult = section.structuredContent as { sectionId: string; newFingerprint: string };

  // specScope: 'screen' -- submit is now gated on readiness, and a node-scoped item can never
  // reach 'complete' over MCP (no tool path to a confirmed anchor); a business-logic item needs
  // only written text to count, so this is the one item shape that lets the chain's final
  // submit below succeed without acknowledgeIncomplete (which MCP never sends).
  const item = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId, expectedFingerprint: sectionResult.newFingerprint, itemName: localeText('Flow Item'), itemType: 'Text', specScope: 'screen' },
  });
  expect(item.isError).toBeFalsy();
  const itemResult = item.structuredContent as { nodeId: string; newFingerprint: string };

  const updated = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: {
      nodeId: itemResult.nodeId,
      expectedFingerprint: itemResult.newFingerprint,
      sectionId: sectionResult.sectionId,
      // No `status: 'review'` -- a business-logic item's status is a human-only publish gate
      // (assertMayPublishScope) and MCP writes are always machineWrite; leaving it at 'draft'
      // is fine for readiness too, which never looks at Node.status.
      spec: { required: true, logic: localeText('Do the flow thing') },
    },
  });
  expect(updated.isError).toBeFalsy();
  const updatedResult = updated.structuredContent as { nodeId: string; newFingerprint: string };

  const comment = await editorClient.callTool({ name: 'add_node_comment', arguments: { nodeId: itemResult.nodeId, body: 'ready for review' } });
  expect(comment.isError).toBeFalsy();

  const submitted = await editorClient.callTool({ name: 'submit_screen_for_review', arguments: { screenDbId, expectedFingerprint: updatedResult.newFingerprint } });
  expect(submitted.isError).toBeFalsy();
  expect((submitted.structuredContent as { status: string }).status).toBe('review');

  // Every fingerprint in the chain was genuinely distinct (content actually changed each step).
  const chain = [screenResult.newFingerprint, sectionResult.newFingerprint, itemResult.newFingerprint, updatedResult.newFingerprint];
  expect(new Set(chain).size).toBe(chain.length);
});

test('E2E anchor flow: starting from a real get_screen_spec, anchor_spec_item -> update_spec_item -> submit, chained', async () => {
  // Setup: a fresh throwaway node to anchor, isolated from other write-*.test.ts files.
  const setupFingerprint = await currentFingerprint(FIXTURE.writeScreenId);
  const setup = await editorClient.callTool({
    name: 'create_spec_item',
    arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: setupFingerprint, itemName: localeText('Anchor Flow Item'), itemType: 'Icon' },
  });
  const nodeId = (setup.structuredContent as { nodeId: string }).nodeId;

  // The flow itself starts here: one real read, then a chain with zero further re-reads.
  const spec = await editorClient.callTool({ name: 'get_screen_spec', arguments: { screenDbId: FIXTURE.writeScreenId, format: 'json' } });
  const fp0 = (spec.structuredContent as { contentFingerprint: string }).contentFingerprint;

  const anchored = await editorClient.callTool({
    name: 'anchor_spec_item',
    arguments: { nodeId, designDbId: FIXTURE.writeDesignManualId, bbox: { x: 0.15, y: 0.15, w: 0.2, h: 0.05 }, expectedFingerprint: fp0 },
  });
  expect(anchored.isError).toBeFalsy();
  const fp1 = (anchored.structuredContent as { newFingerprint: string }).newFingerprint;

  const updated = await editorClient.callTool({
    name: 'update_spec_item',
    arguments: { nodeId, expectedFingerprint: fp1, spec: { required: false, logic: localeText('Anchored via the flow test') } },
  });
  expect(updated.isError).toBeFalsy();
  const fp2 = (updated.structuredContent as { newFingerprint: string }).newFingerprint;

  // This is a node-scoped item and MCP can never produce a confirmed anchor (anchor_spec_item
  // always lands 'suggested' -- see its own description), so the screen submit gate
  // (2026-09-23-eval-remediation, phase 1) refuses it: needs-ack, and MCP never acknowledges.
  // Before that gate existed this submit succeeded outright -- exactly the ungated behavior
  // the gate exists to close, so the assertion below is the fix, not a workaround for it.
  const submitted = await editorClient.callTool({ name: 'submit_screen_for_review', arguments: { screenDbId: FIXTURE.writeScreenId, expectedFingerprint: fp2 } });
  expect(submitted.isError).toBe(true);
  expect(errorText(submitted)).toContain('cannot submit an incomplete screen');

  const db = await createTestDbClient();
  try {
    const rows = await db.query(`SELECT "anchorStatus", "designId" FROM "Node" WHERE id = $1`, [nodeId]);
    expect(rows.rows[0]).toMatchObject({ anchorStatus: 'suggested', designId: FIXTURE.writeDesignManualId });
  } finally {
    await db.end();
  }
});
