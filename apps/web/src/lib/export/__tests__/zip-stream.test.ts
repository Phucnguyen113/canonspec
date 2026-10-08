import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { unzipSync, strFromU8 } from 'fflate';
import { createZipStream, type ZipEntry } from '../zip-stream';

const execFileAsync = promisify(execFile);

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function source(entries: ZipEntry[]): () => AsyncIterable<ZipEntry> {
  return async function* () {
    for (const entry of entries) yield entry;
  };
}

// Every test reads the stream to completion, so a backpressure bug that never resumes shows up
// as a timeout here rather than as a hung request in production.
test.describe.configure({ timeout: 30_000 });

test('round-trips entries, including multi-byte content', async () => {
  const entries: ZipEntry[] = [
    { name: 'screens/Ad_CL_001.html', content: '<p>Login</p>' },
    { name: 'screens/Ad_CL_002.html', content: '<p>Hồ sơ ứng viên — 氏名</p>' },
    { name: 'index.html', content: '<p>Index</p>' },
  ];

  const zipped = unzipSync(await collect(createZipStream(source(entries))));

  expect(Object.keys(zipped).sort()).toEqual(['index.html', 'screens/Ad_CL_001.html', 'screens/Ad_CL_002.html']);
  expect(strFromU8(zipped['screens/Ad_CL_002.html'])).toBe('<p>Hồ sơ ứng viên — 氏名</p>');
  expect(strFromU8(zipped['index.html'])).toBe('<p>Index</p>');
});

test('stays readable when index.html is written last', async () => {
  // Phase 4 yields the index at the end so it can report which screens actually made it. Entry
  // order inside a zip is not the order a reader sees, but that has to be proven, not assumed.
  const entries: ZipEntry[] = [
    { name: 'screens/a.html', content: 'a' },
    { name: 'screens/b.html', content: 'b' },
    { name: 'index.html', content: 'index' },
  ];

  const zipped = unzipSync(await collect(createZipStream(source(entries))));
  expect(strFromU8(zipped['index.html'])).toBe('index');
});

test('produces a valid empty archive when there is nothing to export', async () => {
  const zipped = unzipSync(await collect(createZipStream(source([]))));
  expect(Object.keys(zipped)).toEqual([]);
});

test('fails the stream instead of hanging when the entry source throws', async () => {
  const failing = async function* (): AsyncIterable<ZipEntry> {
    yield { name: 'screens/a.html', content: 'a' };
    throw new Error('screen build blew up');
  };

  await expect(collect(createZipStream(failing))).rejects.toThrow('screen build blew up');
});

test('handles content larger than one internal chunk', async () => {
  // Exercises the slicing path: real screens carry megabytes of base64 image data.
  const big = 'x'.repeat(700_000);
  const zipped = unzipSync(await collect(createZipStream(source([{ name: 'screens/big.html', content: big }]))));
  expect(strFromU8(zipped['screens/big.html'])).toBe(big);
});

test('produces an archive the system unzip accepts', async () => {
  // fflate reading its own output proves little about Finder or Windows Explorer; the platform
  // tool is the closer stand-in for what a recipient will actually use.
  const bytes = await collect(
    createZipStream(source([
      { name: 'index.html', content: '<p>Index</p>' },
      { name: 'screens/Ad_CL_001.html', content: '<p>Login</p>' },
    ])),
  );

  const dir = await mkdtemp(path.join(tmpdir(), 'export-zip-'));
  const zipPath = path.join(dir, 'bundle.zip');
  try {
    await writeFile(zipPath, bytes);
    const { stdout } = await execFileAsync('unzip', ['-t', zipPath]);
    expect(stdout).toContain('No errors detected');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
