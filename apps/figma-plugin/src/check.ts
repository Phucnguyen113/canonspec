// The overview's status check, run on the main thread so only two hash strings per frame cross to
// the UI instead of the whole tree (7.4 MB for a 28-frame file, measured 2026-10-02). Same tree,
// same algorithm as the server's recomputation, so the result compares against stored hashes.
import { computeFrameHashes, type FrameHashes } from '@screen-spec/shared/frame-hash';
import { sha256Hex } from './hash';
import { buildFrameTree, type BuildOptions, type SourceNode } from './tree';

export async function hashFrame(node: SourceNode, options: BuildOptions = {}): Promise<FrameHashes> {
  return computeFrameHashes(await buildFrameTree(node, options), sha256Hex);
}
