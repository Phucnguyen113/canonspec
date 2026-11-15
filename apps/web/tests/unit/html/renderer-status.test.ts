// The renderer's download state (written by the packaged CLI launcher) decides what the user is
// told when the renderer cannot be reached.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRendererStatus } from '@/lib/design-ingest/html/config';
import { IngestError } from '@/lib/design-ingest/errors';
import { ingestErrorMessage, shownMessage } from '@/lib/design-ingest/html/ingest-messages';
import { ingestRefusal } from '@/lib/mcp/design-tools';
import { errorResponse } from '@/lib/design-ingest/web-route';
import { uploadErrorText } from '@/lib/design-upload-client';
import { renderHtmlSections } from '@/lib/design-ingest/html/render';

const UNREACHABLE = 'ws://127.0.0.1:1';
const DISABLED = 'HTML designs are turned off on this server: it has no isolated renderer (Docker). Ask the person who runs the server to install Docker.';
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
    expect(readRendererStatus(status('disabled\n'))).toBe('disabled');
  });
});

describe('renderer_unavailable message', () => {
  it('says the renderer is still downloading', async () => {
    status('downloading\n');
    const error = await renderError();
    expect(error.code).toBe('renderer_unavailable');
    expect(error.message).toBe('The design renderer is still downloading (first run). Try again in a few minutes.');
  });
  // failed covers a download that failed and a Chromium that would not start or later died.
  it('points to the logs when the renderer could not be downloaded or started', async () => {
    status('failed\n');
    const error = await renderError();
    expect(error.code).toBe('renderer_unavailable');
    expect(error.message).toBe('The design renderer could not be downloaded or started. Run "screen-spec logs" to see why; it retries on the next start.');
  });
  it('says HTML designs are off, without trying to connect', async () => {
    status('disabled\n');
    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      let error: { code: string; message: string } | undefined;
      try {
        await renderHtmlSections('<p>x</p>', [{ index: null, label: 'A', width: 800 }], { wsUrl: `ws://127.0.0.1:${port}` });
      } catch (e) {
        error = e as { code: string; message: string };
      }
      expect(error?.code).toBe('renderer_unavailable');
      expect(error?.message).toBe(DISABLED);
      await new Promise((r) => setTimeout(r, 100));
      expect(connections).toBe(0);
    } finally {
      server.close();
    }
  });
  it('keeps the current message when ready or when the env is unset', async () => {
    status('ready\n');
    expect((await renderError()).message).toBe(DEFAULT_MESSAGE);
    delete process.env.RENDERER_STATUS_FILE;
    expect((await renderError()).message).toBe(DEFAULT_MESSAGE);
  });
});

describe('what callers show for an unreachable renderer', () => {
  async function thrown() {
    try {
      await renderHtmlSections('<p>x</p>', [{ index: null, label: 'A', width: 800 }], { wsUrl: UNREACHABLE });
    } catch (error) {
      return error as IngestError;
    }
    throw new Error('render did not fail');
  }
  const labels = {
    errorLocked: 'locked',
    errorRetry: 'retry',
    errorRendererUnavailable: 'UI-UNAVAILABLE',
    errorRendererBusy: 'UI-BUSY',
    errorRendererDownloading: 'UI-DOWNLOADING',
    errorRendererFailed: 'UI-FAILED',
    errorRendererDisabled: 'UI-DISABLED',
    errorTooLarge: 'large',
    errorGeneric: 'generic',
  };
  const uiText = async () => {
    const res = errorResponse(await thrown())!;
    return uploadErrorText({ status: res.status, body: await res.json() }, labels, (t) => t);
  };

  it('MCP tool and web route text: downloading', async () => {
    status('downloading\n');
    const error = await thrown();
    expect(ingestErrorMessage(error)).toContain('still downloading');
    expect(shownMessage(error)).toContain('still downloading');
    expect(((await errorResponse(error)!.json()) as { message: string }).message).toContain('still downloading');
  });
  it('MCP tool and web route text: failed', async () => {
    status('failed\n');
    const error = await thrown();
    expect(ingestErrorMessage(error)).toContain('screen-spec logs');
    expect(((await errorResponse(error)!.json()) as { message: string }).message).toContain('screen-spec logs');
  });
  it('MCP tool and web route text: disabled', async () => {
    status('disabled\n');
    const error = await thrown();
    expect(ingestErrorMessage(error)).toBe(DISABLED);
    expect(shownMessage(error)).toBe(DISABLED);
    const res = errorResponse(error)!;
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, code: 'renderer_unavailable', message: DISABLED, rendererReason: 'disabled' });
  });
  it('unchanged when the env is unset or ready', async () => {
    delete process.env.RENDERER_STATUS_FILE;
    expect(ingestErrorMessage(await thrown())).toBe('The design renderer is unavailable. Try again later.');
    expect(await uiText()).toBe('UI-UNAVAILABLE');
    status('ready\n');
    expect(ingestErrorMessage(await thrown())).toBe('The design renderer is unavailable. Try again later.');
  });
  it('web UI uses its localized labels', async () => {
    status('downloading\n');
    expect(await uiText()).toBe('UI-DOWNLOADING');
    status('failed\n');
    expect(await uiText()).toBe('UI-FAILED');
    status('disabled\n');
    expect(await uiText()).toBe('UI-DISABLED');
  });
});

describe('MCP tool refusal for a renderer that is downloading', () => {
  const DETAIL = 'browserType.connect: connect ECONNREFUSED 127.0.0.1:39999';
  it('keeps the connect error out of the tool result and the audit reasons', async () => {
    status('downloading\n');
    let error: IngestError | undefined;
    try {
      await renderHtmlSections('<p>x</p>', [{ index: null, label: 'A', width: 800 }], { wsUrl: UNREACHABLE });
    } catch (e) {
      error = e as IngestError;
    }
    const withDetail = new IngestError('renderer_unavailable', error!.message, [DETAIL]);
    const { message, reasons } = await ingestRefusal(withDetail, 'screen-1');
    expect(message).toContain('still downloading');
    expect(message).not.toContain(DETAIL);
    expect(reasons.join('\n')).toContain('still downloading');
    expect(reasons.join('\n')).not.toContain(DETAIL);
  });
});

describe('MCP tool refusal for a server with no renderer', () => {
  it('shows the fixed sentence and drops any details', async () => {
    const DETAIL = 'browserType.connect: connect ECONNREFUSED 127.0.0.1:39999';
    const { message, reasons } = await ingestRefusal(new IngestError('renderer_unavailable', DISABLED, [DETAIL]), 'screen-1');
    expect(message).toContain(DISABLED);
    expect(message).not.toContain(DETAIL);
    expect(reasons.join('\n')).toContain(DISABLED);
    expect(reasons.join('\n')).not.toContain(DETAIL);
  });
});
