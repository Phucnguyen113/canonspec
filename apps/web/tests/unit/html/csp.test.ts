// Layer 2 of the HTML design security model: the Content-Security-Policy injected into the page
// before Chromium sees it. Pure string functions.
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes as T } from 'parse5';
import { describe, expect, it } from 'vitest';
import { buildCsp, injectCsp } from '@/lib/design-ingest/html/csp';

const META = '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;">';

describe('buildCsp', () => {
  it('builds the spec policy with every allowed host as https://<host>', () => {
    expect(buildCsp(['cdn.tailwindcss.com', 'fonts.gstatic.com'])).toBe(
      "default-src 'none'; " +
        "script-src 'unsafe-inline' https://cdn.tailwindcss.com https://fonts.gstatic.com; " +
        "style-src 'unsafe-inline' https://cdn.tailwindcss.com https://fonts.gstatic.com; " +
        'font-src data: https://cdn.tailwindcss.com https://fonts.gstatic.com; ' +
        'img-src data: https://cdn.tailwindcss.com https://fonts.gstatic.com; ' +
        "connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    );
  });

  it('allows only inline and data: sources when the allowlist is empty', () => {
    expect(buildCsp([])).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:; " +
        "connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    );
  });

  it('refuses a host that would change the policy instead of naming one host', () => {
    for (const host of ['evil.com; script-src *', 'a.com b.com', '*', "'unsafe-eval'", 'https://a.com', '']) {
      expect(() => buildCsp([host]), host).toThrow(/host/);
    }
  });
});

describe('injectCsp', () => {
  const csp = "default-src 'none'";

  it('puts the meta right after the doctype, keeping the doctype first', () => {
    const out = injectCsp('<!DOCTYPE html>\n<html><head><title>T</title></head></html>', csp);
    expect(out).toBe(`<!DOCTYPE html>${META}\n<html><head><title>T</title></head></html>`);
  });

  it('finds a doctype behind whitespace', () => {
    const html = ' \t\n\f\r<!doctype html><html></html>';
    expect(injectCsp(html, csp)).toBe(` \t\n\f\r<!doctype html>${META}<html></html>`);
  });

  it('puts the meta before a U+FEFF: in a decoded string it is text, not whitespace', () => {
    // A second BOM survives decoding; the tree builder treats it as body text (and quirks mode),
    // so a meta placed after it would land in <body> and be ignored.
    const html = '\uFEFF<!doctype html><html></html>';
    expect(injectCsp(html, csp)).toBe(`${META}${html}`);
  });

  it('puts the meta first when anything else, even a comment, precedes the doctype', () => {
    // The tokenizer's comment rules (<!-->, <!--->, --!>) make "skip the comment" unsafe; the cost
    // is quirks mode for a page that starts with a comment.
    const html = '<!-- generated --><!doctype html><html></html>';
    expect(injectCsp(html, csp)).toBe(`${META}${html}`);
  });

  it('puts the meta at the very start when there is no doctype', () => {
    expect(injectCsp('<html><head></head></html>', csp)).toBe(`${META}<html><head></head></html>`);
    expect(injectCsp('<p>doctype later <!doctype html></p>', csp)).toBe(`${META}<p>doctype later <!doctype html></p>`);
  });

  it('keeps a policy the file declares itself (the browser enforces both)', () => {
    const own = '<meta http-equiv="Content-Security-Policy" content="img-src *">';
    expect(injectCsp(`<!doctype html><head>${own}</head>`, csp)).toBe(`<!doctype html>${META}<head>${own}</head>`);
  });

  it('escapes the policy for the attribute', () => {
    expect(injectCsp('', 'a "b" & c')).toBe('<meta http-equiv="Content-Security-Policy" content="a &quot;b&quot; &amp; c">');
  });

  it('stays linear on a long run before the doctype', () => {
    const html = `${' '.repeat(1_000_000)}<!doctype${'x'.repeat(1_000_000)}`;
    const started = performance.now();
    expect(injectCsp(html, csp).startsWith(META)).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

// What the browser makes of the injected page: the policy only covers what the parser meets after
// it, and a CSP <meta> outside <head> (or swallowed as text) is ignored. So the meta must be a
// <head> element that comes before every other element of the page.
describe('injectCsp: the parsed result', () => {
  const policy = buildCsp(['cdn.jsdelivr.net']);

  function elementsInOrder(node: T.ParentNode, out: T.Element[] = []): T.Element[] {
    for (const child of defaultTreeAdapter.getChildNodes(node)) {
      if (!defaultTreeAdapter.isElementNode(child)) continue;
      out.push(child);
      const content = child.nodeName === 'template' ? defaultTreeAdapter.getTemplateContent(child as T.Template) : child;
      elementsInOrder(content, out);
    }
    return out;
  }

  const isCspMeta = (el: T.Element) =>
    el.tagName === 'meta' &&
    el.attrs.some((a) => a.name === 'http-equiv' && a.value === 'Content-Security-Policy') &&
    el.attrs.some((a) => a.name === 'content' && a.value === policy);

  it.each([
    ['a normal doctype page', '<!doctype html>\n<html><head><title>T</title><link rel="stylesheet" href="https://cdn.jsdelivr.net/x.css"></head><body><img src="data:,"><script>go()</script></body></html>'],
    ['a page without a doctype', '<html><head><style>p{}</style></head><body><script>go()</script></body></html>'],
    ['a fragment without html or head', '<script>go()</script><p>hi</p>'],
    ['<!--> closing a comment at once', '<!--><script>evil()</script><!-- --><!doctype html><p>hi'],
    ['<!---> closing a comment at once', '<!---><title><!-- --><!doctype html></title><script>evil()</script>'],
    ['<!--> then <xmp>', '<!--><xmp><!-- --><!doctype html></xmp><script>evil()</script>'],
    ['--!> closing a comment', '<!-- a --!><p>x</p><!-- --><!doctype html><script>evil()</script>'],
    ['a comment before the doctype', '<!-- made by a tool --><!doctype html><script>go()</script>'],
    ['a U+FEFF before the doctype', '\uFEFF<!doctype html><script>evil()</script>'],
    ['a U+FEFF and whitespace before the doctype', '\uFEFF \n<!doctype html><script>evil()</script>'],
    ['whitespace before the doctype', ' \n\t<!doctype html><script>go()</script>'],
  ])('%s: the CSP meta is in <head>, before every other element', (_what, html) => {
    const document = parse(injectCsp(html, policy));
    const elements = elementsInOrder(document).filter((el) => el.tagName !== 'html' && el.tagName !== 'head');
    const meta = elements[0];
    expect(meta && isCspMeta(meta), `first element is <${meta?.tagName}>`).toBe(true);
    expect(meta.parentNode?.nodeName).toBe('head');
    expect(elements.filter(isCspMeta)).toHaveLength(1);
  });
});
