// The packaged CLI runs the app as a Next standalone build, which has no node_modules copy of the
// viewer IIFE the HTML export inlines; it ships the file in its own dist/ and names it in
// SCREEN_SPEC_VIEWER_IIFE (apps/cli/lib/app-env.mjs). The export must read that file when set.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const MARKER = '/* packaged viewer iife marker */';
// Set before build-html is imported: the module reads the variable when it loads, as the
// standalone server does at start-up.
const dir = mkdtempSync(path.join(os.tmpdir(), 'xfs-viewer-iife-'));
writeFileSync(path.join(dir, 'viewer.iife.js'), `${MARKER}\nvar SpecViewer = {};`);
process.env.SCREEN_SPEC_VIEWER_IIFE = path.join(dir, 'viewer.iife.js');

afterAll(() => {
  delete process.env.SCREEN_SPEC_VIEWER_IIFE;
  rmSync(dir, { recursive: true, force: true });
});

const { buildExportHtml } = await import('@/lib/export/build-html');
const { createTestProject, createTestScreen } = await import('./support/fixtures');
const { resetUnitTestDb } = await import('./support/reset-db');

beforeEach(resetUnitTestDb);

describe('HTML export viewer script', () => {
  it('comes from SCREEN_SPEC_VIEWER_IIFE when that is set', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);

    const { html } = await buildExportHtml(screen.id, 'en');

    expect(html).toContain(MARKER);
  });
});
