import { describe, expect, it } from 'vitest';
import { parseBearerToken } from '../parse-bearer';

describe('parseBearerToken', () => {
  it('extracts the token from a well-formed header', () => {
    expect(parseBearerToken('Bearer xfs_abc123')).toBe('xfs_abc123');
  });

  it('returns null for a null header', () => {
    expect(parseBearerToken(null)).toBeNull();
  });

  it('returns null for an undefined header', () => {
    expect(parseBearerToken(undefined)).toBeNull();
  });

  it('returns null for an empty string header', () => {
    expect(parseBearerToken('')).toBeNull();
  });

  it('returns null when the "Bearer " prefix is missing', () => {
    expect(parseBearerToken('xfs_abc123')).toBeNull();
  });

  it('returns null for wrong-cased scheme ("bearer")', () => {
    expect(parseBearerToken('bearer xfs_abc123')).toBeNull();
  });

  it('returns null for wrong-cased scheme ("BEARER")', () => {
    expect(parseBearerToken('BEARER xfs_abc123')).toBeNull();
  });

  it('returns null when the token is empty ("Bearer" with trailing space, no token)', () => {
    expect(parseBearerToken('Bearer ')).toBeNull();
  });

  it('returns null for a bare "Bearer" with no space or token', () => {
    expect(parseBearerToken('Bearer')).toBeNull();
  });

  it('returns null when there is extra whitespace between scheme and token', () => {
    expect(parseBearerToken('Bearer  xfs_abc123')).toBeNull();
  });

  it('returns null when the token itself contains whitespace', () => {
    expect(parseBearerToken('Bearer xfs_abc 123')).toBeNull();
  });

  it('returns null for a malformed header using a different scheme', () => {
    expect(parseBearerToken('Basic dXNlcjpwYXNz')).toBeNull();
  });

  it('returns null for a header with leading whitespace before the scheme', () => {
    expect(parseBearerToken(' Bearer xfs_abc123')).toBeNull();
  });

  it('returns null for a header with trailing whitespace after the token', () => {
    expect(parseBearerToken('Bearer xfs_abc123 ')).toBeNull();
  });
});
