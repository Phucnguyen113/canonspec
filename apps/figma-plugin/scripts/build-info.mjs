// Build id for dist/version.json and the running plugin. It is a hash of the built files, so it
// follows every change that reaches the bundle (plugin source, @screen-spec/shared, the server URL)
// whether or not anyone bumps package.json's version. The bundles carry the placeholder while they
// are hashed and get the real id stamped in afterwards -- the id cannot be part of its own input.
import { createHash } from 'node:crypto';

export const BUILD_ID_PLACEHOLDER = '__XFS_PLUGIN_BUILD_ID__';

/** @param {string[]} contents built files, in a fixed order */
export function computeBuildId(contents) {
  const hash = createHash('sha256');
  // Length-prefixed, so ['ab', 'c'] and ['a', 'bc'] hash differently.
  for (const text of contents) hash.update(`${Buffer.byteLength(text)}:`).update(text);
  return hash.digest('hex').slice(0, 8);
}

/** @param {string} text @param {string} buildId */
export function stampBuildId(text, buildId) {
  return text.split(BUILD_ID_PLACEHOLDER).join(buildId);
}
