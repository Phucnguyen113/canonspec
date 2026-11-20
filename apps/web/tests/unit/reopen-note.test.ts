import { describe, expect, it } from 'vitest';
import { REOPEN_NOTE_REQUIRED_ERROR, reopenNoteError } from '@/lib/reopen-note';

const team = { NEXTAUTH_URL: 'https://canonspec.example.com' };
const local = { CANONSPEC_LOCAL: '1', NEXTAUTH_URL: 'http://localhost:3000' };

describe('reopenNoteError', () => {
  it('team + blank note -> error', () => {
    expect(reopenNoteError('reopen', undefined, team)).toBe(REOPEN_NOTE_REQUIRED_ERROR);
    expect(reopenNoteError('reopen', '   ', team)).toBe(REOPEN_NOTE_REQUIRED_ERROR);
  });
  it('team + note -> null', () => {
    expect(reopenNoteError('reopen', 'Pricing changed', team)).toBeNull();
  });
  it('local + blank -> null', () => {
    expect(reopenNoteError('reopen', '', local)).toBeNull();
  });
  it('other actions -> null', () => {
    expect(reopenNoteError('submit', undefined, team)).toBeNull();
    expect(reopenNoteError('reject', '', team)).toBeNull();
  });
  it('local flag on a non-loopback URL still counts as a team server', () => {
    expect(reopenNoteError('reopen', '', { CANONSPEC_LOCAL: '1', NEXTAUTH_URL: 'https://x.example.com' })).toBe(REOPEN_NOTE_REQUIRED_ERROR);
  });
});
