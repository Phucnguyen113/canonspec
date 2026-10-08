import { describe, expect, it } from 'vitest';
import {
  collectAutoRows,
  collectManualRows,
  isFigmaUrl,
  pickAutoRunnable,
  stripMaterializedLines,
  type QueueRow,
} from '../auto-import-queue';

// Real fixtures, not invented ones -- pulled from Design.figmaFileKey / figmaNodeId and
// Screen.designUrl in the project database before writing these cases (see phase-01 risk
// assessment: fixtures must reflect what Figma actually hands out, not a guess at its shape).
const FILE_KEY = 'AbCdEfGhIjKlMnOpQrStUv';
const FRAME_A = `https://www.figma.com/design/${FILE_KEY}/Sample-App?node-id=45617-4179&m=dev`; // Admin - Admin list
const FRAME_A_ALT = `https://www.figma.com/design/${FILE_KEY}/Renamed-Copy?node-id=45617%3A4179&t=xyz-0`; // same frame, different string
const FRAME_B = `https://www.figma.com/design/${FILE_KEY}/Sample-App?node-id=232-243&m=dev`; // Admin - Candidate list

describe('isFigmaUrl', () => {
  it('accepts https on figma.com and its subdomains', () => {
    expect(isFigmaUrl('https://figma.com/design/ABC/x')).toBe(true);
    expect(isFigmaUrl('https://www.figma.com/design/ABC/x')).toBe(true);
  });

  it('rejects a different host, non-https scheme, or unparseable string', () => {
    expect(isFigmaUrl('https://evil.example.com/design/ABC/x?node-id=1-2')).toBe(false);
    expect(isFigmaUrl('http://www.figma.com/design/ABC/x')).toBe(false);
    expect(isFigmaUrl('not a url')).toBe(false);
  });
});

describe('pickAutoRunnable', () => {
  const base: QueueRow = { url: FRAME_A, status: 'idle' };

  it('1: excludes an idle row with a url but no autoOrigin tag (the defaultUrl-prefill shape)', () => {
    expect(pickAutoRunnable([{ ...base }])).toEqual([]);
  });

  it('2: includes an idle, autoOrigin row with a url', () => {
    const row = { ...base, autoOrigin: true };
    expect(pickAutoRunnable([row])).toEqual([row]);
  });

  it('3: excludes an autoOrigin row that is failed', () => {
    expect(pickAutoRunnable([{ ...base, autoOrigin: true, status: 'failed' }])).toEqual([]);
  });

  it('4: excludes an autoOrigin row in skipped, halted, running, or done', () => {
    for (const status of ['skipped', 'halted', 'running', 'done']) {
      expect(pickAutoRunnable([{ ...base, autoOrigin: true, status }])).toEqual([]);
    }
  });

  it('5: excludes an autoOrigin, idle row with an empty url', () => {
    expect(pickAutoRunnable([{ ...base, autoOrigin: true, url: '  ' }])).toEqual([]);
  });

  it('6: a mixed list returns only the rows meeting all three conditions', () => {
    const runnable = { ...base, autoOrigin: true, url: FRAME_A };
    const rows = [
      { ...base }, // no autoOrigin
      runnable,
      { ...base, autoOrigin: true, status: 'done' },
      { ...base, autoOrigin: true, url: '' },
    ];
    expect(pickAutoRunnable(rows)).toEqual([runnable]);
  });
});

describe('collectAutoRows', () => {
  it('7: a node-id with nothing after the dash yet is not a row', () => {
    expect(collectAutoRows(`https://www.figma.com/design/${FILE_KEY}/x?node-id=45617-`, [], new Set())).toEqual([]);
  });

  it('8: a node-id typed one digit in (still parses to a key) is not a row -- real id has 4 digits here', () => {
    expect(collectAutoRows(`https://www.figma.com/design/${FILE_KEY}/x?node-id=45617-4`, [], new Set())).toEqual([]);
  });

  it('9: a figma.com URL missing node-id is not a row', () => {
    expect(collectAutoRows(`https://www.figma.com/design/${FILE_KEY}/x`, [], new Set())).toEqual([]);
  });

  it('10: a non-figma host is not a row even with a well-formed node-id', () => {
    expect(collectAutoRows('https://evil.example.com/design/ABC/x?node-id=1-2', [], new Set())).toEqual([]);
  });

  it('11: http on a figma.com host is not a row', () => {
    expect(collectAutoRows(`http://www.figma.com/design/${FILE_KEY}/x?node-id=45617-4179`, [], new Set())).toEqual([]);
  });

  it('12: two differently-written URLs for the same frame produce only one row', () => {
    expect(collectAutoRows(`${FRAME_A}\n${FRAME_A_ALT}`, [], new Set())).toEqual([{ url: FRAME_A, key: `${FILE_KEY}:45617:4179` }]);
  });

  it('13: a frame that already has a row (done or failed included) is not re-added', () => {
    const rows: QueueRow[] = [{ url: FRAME_A, status: 'done' }];
    expect(collectAutoRows(FRAME_A_ALT, rows, new Set())).toEqual([]);
    expect(collectAutoRows(FRAME_A_ALT, [{ url: FRAME_A, status: 'failed' }], new Set())).toEqual([]);
  });

  it('14: a dismissed key is not re-added', () => {
    const key = `${FILE_KEY}:45617:4179`;
    expect(collectAutoRows(FRAME_A, [], new Set([key]))).toEqual([]);
  });

  it('15: rows come out in the order pasted', () => {
    expect(collectAutoRows(`${FRAME_B}\n${FRAME_A}`, [], new Set())).toEqual([
      { url: FRAME_B, key: `${FILE_KEY}:232:243` },
      { url: FRAME_A, key: `${FILE_KEY}:45617:4179` },
    ]);
  });
});

describe('collectManualRows', () => {
  it('16: a figma.com URL missing node-id still becomes a row (server explains it)', () => {
    const url = `https://www.figma.com/design/${FILE_KEY}/x`;
    expect(collectManualRows(url, [])).toEqual([{ url, key: null }]);
  });

  it('17: a garbage line still becomes a row', () => {
    expect(collectManualRows('not a url at all', [])).toEqual([{ url: 'not a url at all', key: null }]);
  });

  it('18: two differently-written URLs for the same frame collapse to one row', () => {
    expect(collectManualRows(`${FRAME_A}\n${FRAME_A_ALT}`, [])).toEqual([{ url: FRAME_A, key: `${FILE_KEY}:45617:4179` }]);
  });

  it('19: two identical garbage lines collapse to one row', () => {
    expect(collectManualRows('garbage\ngarbage', [])).toEqual([{ url: 'garbage', key: null }]);
  });

  it("20: dismissedKeys is not consulted -- a manual add is not blocked by an earlier auto dismissal", () => {
    // collectManualRows has no dismissedKeys parameter at all; this asserts the frame still
    // comes back as a row when the same key would have been dismissed on the auto path.
    expect(collectManualRows(FRAME_A, [])).toEqual([{ url: FRAME_A, key: `${FILE_KEY}:45617:4179` }]);
  });
});

describe('stripMaterializedLines', () => {
  it('21: drops a line that already has a row, keeps a still-incomplete line', () => {
    const halfTyped = `https://www.figma.com/design/${FILE_KEY}/x?node-id=232-`;
    const rows: QueueRow[] = [{ url: FRAME_A, status: 'idle', autoOrigin: true }];
    expect(stripMaterializedLines(`${FRAME_A}\n${halfTyped}`, rows, new Set())).toBe(halfTyped);
  });

  it('22: drops a line whose key was dismissed', () => {
    const key = `${FILE_KEY}:232:243`;
    expect(stripMaterializedLines(FRAME_B, [], new Set([key]))).toBe('');
  });

  it('23: with no rows and nothing dismissed, the text passes through unchanged', () => {
    const text = `${FRAME_A}\nsome garbage`;
    expect(stripMaterializedLines(text, [], new Set())).toBe(text);
  });
});
