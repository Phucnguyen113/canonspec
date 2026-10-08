import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/hash';

describe('sha256Hex', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('matches node:crypto, including for non-ASCII input, so plugin and server hashes agree', async () => {
    for (const input of ['abc', 'ログイン · Đăng nhập']) {
      expect(await sha256Hex(input)).toBe(createHash('sha256').update(input, 'utf8').digest('hex'));
    }
  });

  // Measured in Figma desktop (2026-10-02): the plugin UI iframe is not a secure context, so
  // `crypto.subtle` is undefined there and every frame stayed on "Checking…".
  it('works where Web Crypto is unavailable, as in the Figma plugin iframe', async () => {
    vi.stubGlobal('crypto', {});

    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  // Hashing also runs on the plugin main thread, whose sandbox cannot be assumed to have
  // TextEncoder; the UTF-8 encoding must be our own and still match node:crypto exactly.
  it('works without TextEncoder, including for astral characters', async () => {
    vi.stubGlobal('TextEncoder', undefined);

    for (const input of ['ログイン · Đăng nhập', 'emoji 😀 and 𠮷', 'lone \ud800 surrogate']) {
      expect(await sha256Hex(input)).toBe(createHash('sha256').update(input, 'utf8').digest('hex'));
    }
  });
});
