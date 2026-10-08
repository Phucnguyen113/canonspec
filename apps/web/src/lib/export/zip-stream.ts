import { Zip, ZipDeflate } from 'fflate';

// Turns an async sequence of files into a ZIP delivered as a web ReadableStream, so a
// project-wide export never has to exist in memory all at once.
//
// Pure and DB-free on purpose (see build-project-zip.ts for the half that reads Prisma and
// disk) -- same split as render-html.ts vs build-html.ts, and the reason the archive can be
// tested without a live Postgres instance.

export interface ZipEntry {
  /** Path inside the archive, e.g. 'index.html' or 'screens/Ad_CL_001.html'. */
  name: string;
  content: string;
}

// Screen exports run to megabytes of base64 image data. Deflate here is synchronous (see
// below), so the content is fed in slices with a turn of the event loop between them rather
// than compressed in one blocking call.
const CHUNK_BYTES = 256 * 1024;

// Measured, not guessed: the payload is base64-encoded PNG, which deflate folds back to
// roughly its binary size at low effort. See this phase's implementation log for the numbers
// behind this level.
const DEFLATE_LEVEL = 4;

const encoder = new TextEncoder();

function nextTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export function createZipStream(entries: () => AsyncIterable<ZipEntry>): ReadableStream<Uint8Array> {
  let resumePull: (() => void) | null = null;
  let stopped = false;

  function release() {
    const resume = resumePull;
    resumePull = null;
    resume?.();
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      // ZipDeflate, not AsyncZipDeflate: the async variant compresses in a worker built from a
      // stringified function, which is exactly the kind of construct a bundler rewrites badly
      // -- it would fail in a production build only. Synchronous compression is the trade, and
      // the slicing above is what keeps it from stalling the event loop.
      const zip = new Zip((err, chunk, final) => {
        if (stopped) return;
        if (err) {
          stopped = true;
          controller.error(err);
          release();
          return;
        }
        if (chunk.length > 0) controller.enqueue(chunk);
        if (final) controller.close();
      });

      // Zip pushes; it never consults controller.desiredSize. Holding the producer at entry
      // boundaries is what keeps memory at roughly one screen instead of the whole archive.
      // Checked and assigned in the same synchronous turn, so pull() cannot slip in between and
      // leave this waiting on a callback that already fired.
      function waitForDrain(): Promise<void> {
        if (stopped || controller.desiredSize === null || controller.desiredSize > 0) {
          return Promise.resolve();
        }
        return new Promise((resolve) => {
          resumePull = resolve;
        });
      }

      void (async () => {
        try {
          for await (const entry of entries()) {
            if (stopped) return;
            const bytes = encoder.encode(entry.content);
            const file = new ZipDeflate(entry.name, { level: DEFLATE_LEVEL });
            zip.add(file);

            if (bytes.length === 0) {
              file.push(new Uint8Array(0), true);
            } else {
              for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
                const end = offset + CHUNK_BYTES;
                file.push(bytes.subarray(offset, end), end >= bytes.length);
                await nextTick();
                if (stopped) return;
              }
            }

            await waitForDrain();
          }
          if (!stopped) zip.end();
        } catch (err) {
          // The response headers went out with the first chunk, so a failure here reaches the
          // client as a truncated archive their unzip tool rejects -- the accepted cost of not
          // buffering the whole bundle. Anything foreseeable is caught in the route's
          // pre-flight instead (see build-project-zip.ts).
          if (!stopped) {
            stopped = true;
            controller.error(err);
          }
        }
      })();
    },
    pull() {
      release();
    },
    cancel() {
      // Reader went away (aborted download). Let the producer loop fall out instead of parking
      // forever on a drain that will never be signalled.
      stopped = true;
      release();
    },
  });
}
