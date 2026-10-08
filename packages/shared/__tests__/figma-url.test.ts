import { describe, expect, it } from 'vitest';
import { figmaFileKeyOf, figmaFrameKey, normalizeFigmaNodeId } from '../figma-url';

describe('figmaFileKeyOf', () => {
  it('reads the key from every URL shape Figma hands out', () => {
    expect(figmaFileKeyOf('/design/AbCdEfGhIjKlMnOpQrStUv/Sample-App')).toBe('AbCdEfGhIjKlMnOpQrStUv');
    expect(figmaFileKeyOf('/file/ABC123/Old-Style')).toBe('ABC123');
    expect(figmaFileKeyOf('/proto/ABC123/Prototype')).toBe('ABC123');
  });

  it('returns null when the path carries no file key', () => {
    expect(figmaFileKeyOf('/')).toBeNull();
    expect(figmaFileKeyOf('/files/recents')).toBeNull();
  });
});

describe('normalizeFigmaNodeId', () => {
  it('converts the URL dash form into the API colon form', () => {
    expect(normalizeFigmaNodeId('239-3454')).toBe('239:3454');
    expect(normalizeFigmaNodeId('45617-4179')).toBe('45617:4179');
  });

  it('passes an already-colon-formatted id through, url-encoded included', () => {
    expect(normalizeFigmaNodeId('239:3454')).toBe('239:3454');
    expect(normalizeFigmaNodeId('239%3A3454')).toBe('239:3454');
  });

  it('returns null for a value in neither form', () => {
    expect(normalizeFigmaNodeId('2393454')).toBeNull();
    expect(normalizeFigmaNodeId('')).toBeNull();
  });

  // A node id's own value can contain further dashes; only the FIRST one separates the two
  // halves, so splitting on the last (or on every) dash would address a different node.
  it('splits on the first dash only', () => {
    expect(normalizeFigmaNodeId('12-34-56')).toBe('12:34-56');
  });
});

describe('figmaFrameKey', () => {
  const CANONICAL = 'https://www.figma.com/design/ABC123/My-File?node-id=239-3454';

  it('gives the same key to URLs that address the same frame', () => {
    // Dash vs colon form, extra query params, and a different file-name slug are all the same
    // frame -- importing two of these into one screen must not send two requests.
    expect(figmaFrameKey(CANONICAL)).toBe('ABC123:239:3454');
    expect(figmaFrameKey('https://www.figma.com/design/ABC123/My-File?node-id=239%3A3454')).toBe('ABC123:239:3454');
    expect(figmaFrameKey('https://www.figma.com/design/ABC123/Renamed-File?node-id=239-3454&t=xyz-0')).toBe(
      'ABC123:239:3454',
    );
    expect(figmaFrameKey('https://www.figma.com/file/ABC123/My-File?node-id=239-3454')).toBe('ABC123:239:3454');
  });

  it('gives different keys to different frames and different files', () => {
    expect(figmaFrameKey(CANONICAL)).not.toBe(figmaFrameKey('https://www.figma.com/design/ABC123/My-File?node-id=1-2'));
    expect(figmaFrameKey(CANONICAL)).not.toBe(figmaFrameKey('https://www.figma.com/design/XYZ789/My-File?node-id=239-3454'));
  });

  it('returns null rather than a bogus key when the URL is unusable', () => {
    expect(figmaFrameKey('not a url')).toBeNull();
    expect(figmaFrameKey('https://www.figma.com/design/ABC123/My-File')).toBeNull(); // no node-id
    expect(figmaFrameKey('https://example.com/?node-id=239-3454')).toBeNull(); // no file key
    expect(figmaFrameKey('https://www.figma.com/design/ABC123/My-File?node-id=2393454')).toBeNull(); // bad id form
  });

  // Two unreadable URLs must not collapse into one another: null means "can't compare", and
  // the row list has to send both so the server produces its own error for each.
  it('does not make two unreadable URLs look identical', () => {
    expect(figmaFrameKey('garbage one')).toBeNull();
    expect(figmaFrameKey('garbage two')).toBeNull();
  });
});
