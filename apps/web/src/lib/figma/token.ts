// AES-256-GCM encrypt/decrypt for Figma PATs. Server-only: the plaintext token must
// never be returned to a client component or logged (see lib/actions/figma-token.ts).
import 'server-only';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // 96-bit IV, the size GCM is designed for
const AUTH_TAG_LENGTH = 16;

function getKey(): Buffer {
  const raw = process.env.FIGMA_TOKEN_ENCRYPTION_KEY;
  if (!raw) {
    throw new Error(
      'FIGMA_TOKEN_ENCRYPTION_KEY is not set -- cannot encrypt/decrypt Figma tokens. Generate one with `openssl rand -base64 32` and set it in .env.',
    );
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error(`FIGMA_TOKEN_ENCRYPTION_KEY must decode to 32 bytes (got ${key.length}). Generate one with \`openssl rand -base64 32\`.`);
  }
  return key;
}

/** Encrypt a Figma PAT for storage. Output: base64(iv || authTag || ciphertext). */
export function encryptFigmaToken(plaintext: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

/** Decrypt a value produced by encryptFigmaToken. Only call this server-side, right
 * before using the token against the Figma API -- never pass the result to a client. */
export function decryptFigmaToken(encrypted: string): string {
  const raw = Buffer.from(encrypted, 'base64');
  const iv = raw.subarray(0, IV_LENGTH);
  const authTag = raw.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const ciphertext = raw.subarray(IV_LENGTH + AUTH_TAG_LENGTH);

  const decipher = createDecipheriv(ALGORITHM, getKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
