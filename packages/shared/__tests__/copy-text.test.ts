import { describe, expect, it } from 'vitest';
import { copyText } from '../copy-text';

describe('copyText', () => {
  it('reports copied when the clipboard accepts the text', async () => {
    const written: string[] = [];
    const result = await copyText('https://x/view?item=n1', { writeText: async (text) => void written.push(text) });
    expect(result).toBe('copied');
    expect(written).toEqual(['https://x/view?item=n1']);
  });

  // Insecure origin, denied permission: the button must fall back to showing the link.
  it('reports failed when the clipboard rejects', async () => {
    const result = await copyText('l', { writeText: () => Promise.reject(new Error('NotAllowedError')) });
    expect(result).toBe('failed');
  });

  it('reports failed when there is no clipboard at all', async () => {
    expect(await copyText('l', undefined)).toBe('failed');
  });
});
