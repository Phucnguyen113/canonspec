// collapseToPreview backs two very different surfaces -- MCP's list_shared_specs previews and
// the shared-spec management table -- so what it does to multi-line prose is worth pinning
// once, here, rather than being re-derived at each call site.
import { describe, expect, it } from 'vitest';
import { collapseToPreview } from '../render-agent-spec';

describe('collapseToPreview', () => {
  it('collapses newlines and runs of whitespace into single spaces', () => {
    expect(collapseToPreview('first line\n\nsecond   line\t\tthird', 100)).toEqual({
      text: 'first line second line third',
      truncated: false,
    });
  });

  it('trims leading and trailing whitespace', () => {
    expect(collapseToPreview('  \n padded \n ', 100).text).toBe('padded');
  });

  it('leaves text at exactly the budget untruncated', () => {
    expect(collapseToPreview('abcde', 5)).toEqual({ text: 'abcde', truncated: false });
  });

  it('truncates past the budget and marks it, keeping the ellipsis outside the budget', () => {
    const result = collapseToPreview('abcdef', 5);
    expect(result).toEqual({ text: 'abcde…', truncated: true });
  });

  it('measures the budget AFTER collapsing, not against the raw string', () => {
    // 12 raw characters, 5 once collapsed -- a preview that measured first would truncate text
    // that comfortably fits.
    expect(collapseToPreview('a   b   c', 5)).toEqual({ text: 'a b c', truncated: false });
  });

  it('returns an empty string for whitespace-only input rather than an ellipsis', () => {
    expect(collapseToPreview('   \n  ', 5)).toEqual({ text: '', truncated: false });
  });
});
