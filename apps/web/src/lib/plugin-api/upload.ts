// Multipart body of the plugin's create/sync calls: `meta` (JSON), `tree` (JSON), `image` (PNG).
import 'server-only';
import { createHash } from 'node:crypto';
import { computeFrameHashes, PLUGIN_MAX_IMAGE_BYTES, type FrameHashes, type PluginFrameNode } from '@screen-spec/shared';
import type { PreparedFrame } from '@/lib/design-ingest';
import { PluginApiError } from './http';

const SHAPE = 'Expected a multipart form with meta, tree and image.';
const MB = 1024 * 1024;
// Matches nginx's client_max_body_size 30m for this location; leaves room for the tree beside a 25 MB image.
const MAX_REQUEST_BYTES = 30 * MB;

/** Refuses a declared-oversize body before formData() buffers it. A missing Content-Length falls through. */
export function assertRequestSize(request: Request): void {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
    throw new PluginApiError('image_too_large', `The upload is ${Math.ceil(declared / MB)} MB; the request limit is ${MAX_REQUEST_BYTES / MB} MB.`);
  }
}

export async function readPluginUpload(request: Request): Promise<{ meta: unknown; tree: unknown; image: Buffer }> {
  assertRequestSize(request);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new PluginApiError('invalid_request', SHAPE);
  }
  const meta = form.get('meta');
  const tree = form.get('tree');
  const image = form.get('image');
  if (typeof meta !== 'string' || typeof tree !== 'string' || !(image instanceof Blob)) {
    throw new PluginApiError('invalid_request', SHAPE);
  }
  if (image.size > PLUGIN_MAX_IMAGE_BYTES) {
    throw new PluginApiError('image_too_large', `The frame image is ${Math.ceil(image.size / MB)} MB; the limit is ${PLUGIN_MAX_IMAGE_BYTES / MB} MB.`);
  }
  const bytes = Buffer.from(await image.arrayBuffer());
  try {
    return { meta: JSON.parse(meta), tree: JSON.parse(tree), image: bytes };
  } catch {
    throw new PluginApiError('invalid_request', 'meta and tree must be JSON.');
  }
}

/** Width/height from the IHDR chunk, or null if this is not a PNG. Nothing here decodes pixels. */
export function readPngSize(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24) return null;
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  if (buffer.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** Design.width/height and every bbox% are computed from the tree; an image of another size would
 * misalign every anchor overlay. ±1px: Figma ceils fractional scaled sizes, we round. */
export function assertImageMatchesFrame(image: Buffer, prepared: PreparedFrame): void {
  const size = readPngSize(image);
  if (!size) throw new PluginApiError('invalid_request', 'The image is not a PNG.');
  if (Math.abs(size.width - prepared.width) > 1 || Math.abs(size.height - prepared.height) > 1) {
    throw new PluginApiError(
      'image_size_mismatch',
      `The image is ${size.width}x${size.height}px but the frame needs ${prepared.width}x${prepared.height}px at 2x.`,
    );
  }
}

async function sha256Hex(input: string): Promise<string> {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Hashes are always recomputed here from the received tree -- a client-supplied hash is never stored. */
export function hashTree(tree: PluginFrameNode): Promise<FrameHashes> {
  return computeFrameHashes(tree, sha256Hex);
}
