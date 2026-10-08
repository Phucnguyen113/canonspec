// SHA-256 for frame-hash.ts, on both sides of the plugin. Pure JS on purpose: the plugin iframe is
// not a secure context, so Web Crypto (`crypto.subtle`) is undefined there (measured in Figma
// desktop, 2026-10-02), and the main-thread sandbox has no Web Crypto at all. UTF-8 encoding is
// done here too rather than through TextEncoder, which the main-thread sandbox cannot be assumed
// to have. Output is byte-identical to the server's node:crypto, which is what makes plugin and
// server hashes comparable.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

function utf8Bytes(input: string): Uint8Array {
  const bytes: number[] = [];
  for (const char of input) {
    let code = char.codePointAt(0)!;
    // A lone surrogate is not encodable; node:crypto writes U+FFFD for it, so must we.
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return Uint8Array.from(bytes);
}

export async function sha256Hex(input: string): Promise<string> {
  return bytesToHex(sha256(utf8Bytes(input)));
}
