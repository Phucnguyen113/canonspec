// Generate/hash helpers for per-user API keys (machine clients, Phase 3's MCP route).
// Server-only, same posture as lib/figma/token.ts, but one-way: a key only ever needs to
// be *compared*, never recovered, so SHA-256 (not AES) is the right primitive -- see
// prisma/schema.prisma's ApiKey model comment for why this isn't FigmaCredential's
// pattern. 32 random bytes is high enough entropy that a fast hash is fine here; bcrypt's
// deliberate slowness exists to blunt brute-forcing *low*-entropy human passwords, which
// doesn't apply to a 256-bit random token.
import 'server-only';
import { createHash, randomBytes } from 'node:crypto';

const KEY_PREFIX = 'xfs_';

/** A freshly generated API key. `plaintextKey` must be shown to the user exactly once
 * and never stored -- only `hashApiKey(plaintextKey)` is persisted. */
export interface GeneratedApiKey {
  plaintextKey: string;
}

/** Generates a new API key: `xfs_` + 43 base64url chars of 32 random bytes. */
export function generateApiKey(): GeneratedApiKey {
  const random = randomBytes(32).toString('base64url');
  return { plaintextKey: `${KEY_PREFIX}${random}` };
}

/** Hashes a plaintext API key (hex-encoded SHA-256) for storage/lookup. Deterministic --
 * the same plaintext always hashes to the same value, which is what makes a `findUnique`
 * lookup on `keyHash` possible without ever storing the plaintext. */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}
