// The renderer's download state (written by the packaged CLI launcher) decides what the user is
// told when the renderer cannot be reached.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRendererStatus } from '@/lib/design-ingest/html/config';
import { renderHtmlSections } from '@/lib/design-ingest/html/render';

const UNREACHABLE = 'ws://127.0.0.1:1';
const DEFAULT_MESSAGE = 'The design renderer is not available. Try again later.';

let dir: string;
let saved: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'renderer-status-'));
  saved = process.env.RENDERER_STATUS_FILE;
});
afterEach(() => {
  if (saved === undefined) delete process.env.RENDERER_STATUS_FILE;
  else process.env.RENDERER_STATUS_FILE = saved;
  rmSync(dir, { recursive: true, force: true });
});

function status(word: string): string {
  const file = join(dir, 'renderer-status');
  writeFileSync(file, word);
  process.env.RENDERER_STATUS_FILE = file;
  return file;
}

async function renderError(): Promise<{ code: string; message: string }> {
  try {
    await renderHtmlSections('<p>x</p>', [{ index: null, label: 'A', width: 800 }], { wsUrl: UNREACHABLE });
  } catch (error) {
    return error as { code: string; message: string };
  }
  throw new Error('render did not fail');
}

describe('readRendererStatus', () => {
  it('returns null when the env is unset', () => {
    delete process.env.RENDERER_STATUS_FILE;
    expect(readRendererStatus()).toBeNull();
  });
  it('returns null for a missing file or an unknown word', () => {
    expect(readRendererStatus(join(dir, 'nope'))).toBeNull();
    expect(readRendererStatus(status('bogus'))).toBeNull();
  });
  it('reads the first word', () => {
    expect(readRendererStatus(status('downloading\n'))).toBe('downloading');
    expect(readRendererStatus(status('ready extra'))).toBe('ready');
  });
});

describe('renderer_unavailable message', () => {
  it('says the renderer is still downloading', async () => {
    status('downloading\n');
    const error = await renderError();
    expect(error.code).toBe('renderer_unavailable');
    expect(error.message).toBe('The design renderer is still downloading (first run). Try again in a few minutes.');
  });
  it('points to the logs when the download failed', async () => {
    status('failed\n');
    const error = await renderError();
    expect(error.code).toBe('renderer_unavailable');
    expect(error.message).toBe('The design renderer could not be downloaded. Run "screen-spec logs" to see why; it retries on the next start.');
  });
  it('keeps the current message when ready or when the env is unset', async () => {
    status('ready\n');
    expect((await renderError()).message).toBe(DEFAULT_MESSAGE);
    delete process.env.RENDERER_STATUS_FILE;
    expect((await renderError()).message).toBe(DEFAULT_MESSAGE);
  });
});
