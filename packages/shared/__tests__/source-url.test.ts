import { describe, expect, it } from 'vitest';
import { isHttpUrl, sourceFileUrl, sourceLines, sourceUrl } from '../index';

const base = { repoUrl: 'https://github.com/o/r', commit: 'abc1234', path: 'specs-x/sc 01/a.md', lineStart: 5, lineEnd: 7 };

describe('sourceUrl', () => {
  it('links the line range, encoding path segments and keeping slashes', () => {
    expect(sourceUrl(base)).toBe('https://github.com/o/r/blob/abc1234/specs-x/sc%2001/a.md?plain=1#L5-L7');
  });

  it('a single line has one anchor', () => {
    expect(sourceUrl({ ...base, lineEnd: 5 })).toBe('https://github.com/o/r/blob/abc1234/specs-x/sc%2001/a.md?plain=1#L5');
  });

  it('asks GitHub for the raw view of a Markdown file only: the rendered one has no lines to jump to', () => {
    expect(sourceUrl({ ...base, path: 'x/A.MARKDOWN' })).toBe('https://github.com/o/r/blob/abc1234/x/A.MARKDOWN?plain=1#L5-L7');
    expect(sourceUrl({ ...base, path: 'x/a.csv' })).toBe('https://github.com/o/r/blob/abc1234/x/a.csv#L5-L7');
  });

  it('is null without a repository or a commit', () => {
    expect(sourceUrl({ ...base, repoUrl: null })).toBeNull();
    expect(sourceUrl({ ...base, commit: null })).toBeNull();
  });

  it('links only an http(s) repository', () => {
    for (const repoUrl of ['git@github.com:x/y.git', 'javascript:alert(1)', '']) {
      expect(sourceUrl({ ...base, repoUrl })).toBeNull();
    }
    expect(sourceUrl({ ...base, repoUrl: 'https://github.com/x/y', lineStart: 3, lineEnd: 5 })).toBe(
      'https://github.com/x/y/blob/abc1234/specs-x/sc%2001/a.md?plain=1#L3-L5',
    );
  });
});

describe('sourceFileUrl', () => {
  it('links the whole file, rendered, under the same rules', () => {
    expect(sourceFileUrl(base)).toBe('https://github.com/o/r/blob/abc1234/specs-x/sc%2001/a.md');
    expect(sourceFileUrl({ ...base, commit: null })).toBeNull();
    expect(sourceFileUrl({ ...base, repoUrl: 'javascript:alert(1)' })).toBeNull();
  });
});

describe('isHttpUrl', () => {
  it('accepts http(s) only, case-insensitively', () => {
    expect(isHttpUrl('https://figma.example/x')).toBe(true);
    expect(isHttpUrl('HTTP://a.b')).toBe(true);
    for (const url of ['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:alert(1)', 'data:text/html,<b>x</b>', 'mailto:a@b.c', '//a.b', '', null, undefined]) {
      expect(isHttpUrl(url)).toBe(false);
    }
  });
});

describe('sourceLines', () => {
  it('one line has one anchor, a range two', () => {
    expect(sourceLines(99, 99)).toBe('L99');
    expect(sourceLines(3, 5)).toBe('L3-L5');
  });
});
