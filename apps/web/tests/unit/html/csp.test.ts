// Layer 2 of the HTML design security model: the Content-Security-Policy injected into the page
// before Chromium sees it. Pure string functions.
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

  it('finds a doctype behind a BOM, whitespace and comments', () => {
    const html = '﻿  <!-- generated --> <!doctype html><html></html>';
    expect(injectCsp(html, csp)).toBe(`﻿  <!-- generated --> <!doctype html>${META}<html></html>`);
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

  it('stays linear on an unclosed comment', () => {
    const html = `<!--${'<!--'.repeat(200_000)}`;
    const started = performance.now();
    expect(injectCsp(html, csp).startsWith(META)).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
