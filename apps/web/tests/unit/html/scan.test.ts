// Layer 1 of the HTML design security model: the static scan that runs before any HTML reaches
// Chromium, plus [data-design] section discovery. Pure function, no DB.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeHtml, designSectionCount, type HtmlAnalysis, type HtmlViolation } from '@/lib/design-ingest/html/scan';
import { htmlDesignConfig } from '@/lib/design-ingest/html/config';
import { HTML_LABEL_MAX, HTML_MAX_BYTES, HTML_MAX_DEPTH, HTML_MAX_VIOLATIONS, HTML_MAX_WARNINGS } from '@/lib/design-ingest/html/limits';

const ALLOWED = ['cdn.tailwindcss.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net', 'unpkg.com'];
const FIXTURES = path.resolve(__dirname, '../../fixtures/html');

const analyze = (html: string | Buffer) => analyzeHtml(Buffer.isBuffer(html) ? html : Buffer.from(html, 'utf8'), { allowedHosts: ALLOWED });

/** Body content starts on line 4. */
const page = (body: string, head = '') => `<!doctype html>\n<html><head><title>T</title>${head}</head>\n<body>\n${body}\n</body></html>\n`;

function violations(result: HtmlAnalysis): HtmlViolation[] {
  if (result.ok) throw new Error(`expected a rejection, got ok with sections ${JSON.stringify(result.sections)}`);
  return result.violations;
}

function ok(result: HtmlAnalysis) {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.violations)}`);
  return result;
}

/** The single violation of a page whose only problem is on line 4 (a visible <p> keeps it from being empty). */
function only(body: string, head = ''): HtmlViolation {
  const v = violations(analyze(page(`${body}<p>x</p>`, head)));
  expect(v, JSON.stringify(v)).toHaveLength(1);
  return v[0];
}

describe('analyzeHtml: forbidden tags', () => {
  it.each([
    ['iframe', '<iframe></iframe>'],
    ['object', '<object></object>'],
    ['embed', '<embed>'],
    ['applet', '<applet></applet>'],
    ['portal', '<portal></portal>'],
    ['meta refresh', '<meta http-equiv=" Refresh " content="0">'],
    ['form action', '<form action="#"></form>'],
    ['link rel=prefetch', '<link rel="prefetch" href="#x">'],
    ['link rel=import', '<link rel="stylesheet import" href="#x">'],
  ])('%s -> forbidden_tag on its line', (_name, body) => {
    const v = violations(analyze(page(body)));
    expect(v.map((x) => x.rule)).toContain('forbidden_tag');
    expect(v.find((x) => x.rule === 'forbidden_tag')!.line).toBe(4);
  });

  // The parser drops <frameset>/<frame> inside a body, so they only exist instead of one.
  it('frameset and frame -> forbidden_tag', () => {
    const v = violations(analyze(`<!doctype html>\n<html><head></head>\n<frameset>\n<frame src="#">\n</frameset></html>`));
    expect(v.filter((x) => x.rule === 'forbidden_tag').map((x) => x.line)).toEqual([3, 4]);
  });

  it('base in head -> forbidden_tag', () => {
    const v = violations(analyze(`<!doctype html>\n<html><head>\n<base href="#">\n</head><body><p>x</p></body></html>`));
    expect(v).toEqual([expect.objectContaining({ rule: 'forbidden_tag', line: 3 })]);
  });

  it('forbidden tags hidden inside <template> are still found', () => {
    expect(only('<template><div><iframe></iframe></div></template><p>x</p>')).toMatchObject({ rule: 'forbidden_tag', line: 4 });
  });

  it('allows meta charset/viewport, form without action, link stylesheet/preconnect/icon', () => {
    ok(analyze(page('<form><input></form>', '<meta charset="utf-8"><link rel="icon" href="data:,"><link rel="preconnect" href="https://fonts.gstatic.com">')));
  });

  it.each(['shortcut icon', 'apple-touch-icon', 'SHORTCUT ICON'])('allows <link rel="%s"> (fetched like an icon)', (rel) => {
    ok(analyze(page('<p>x</p>', `<link rel="${rel}" href="data:,">`)));
  });

  it('an icon link still has its href checked', () => {
    expect(only('', '<link rel="shortcut icon" href="https://evil.example/f.ico">')).toMatchObject({ rule: 'forbidden_url' });
  });

  it('the detail says what to remove', () => {
    expect(only('<iframe></iframe>').detail).toMatch(/iframe.*remove/i);
  });
});

describe('analyzeHtml: URLs', () => {
  it.each([
    ['img src http', '<img src="http://cdn.tailwindcss.com/a.png">'],
    ['metadata IP', '<img src="https://169.254.169.254/latest">'],
    ['IPv4 written as a number', '<img src="https://2130706433/">'],
    ['IPv6 literal', '<img src="https://[::1]/">'],
    ['localhost', '<img src="https://localhost/">'],
    ['host without a dot', '<img src="https://intranet/">'],
    ['.local', '<img src="https://x.local/">'],
    ['.internal', '<img src="https://db.internal/">'],
    ['host not in the allowlist', '<img src="https://evil.com/a.png">'],
    ['allowlisted host plus a suffix', '<img src="https://cdn.tailwindcss.com.evil.com/a.png">'],
    ['file:', '<img src="file:///etc/passwd">'],
    ['javascript: in href', '<a href="javascript:alert(1)">x</a>'],
    ['javascript: with whitespace and case', '<a href=" JaVa\tScRiPt:alert(1)">x</a>'],
    ['unknown scheme', '<a href="mailto:a@b.co">x</a>'],
    ['protocol-relative', '<img src="//evil.com/a.png">'],
    ['srcset with one bad URL', '<img srcset="data:image/png;base64,AAAA 1x, http://evil.com/b.png 2x">'],
    ['poster', '<video poster="http://evil.com/p.png"></video>'],
    ['background attribute', '<table background="http://evil.com/b.png"></table>'],
    ['formaction', '<button formaction="https://evil.com/">x</button>'],
    ['ping', '<a href="#" ping="https://evil.com/p">x</a>'],
    ['svg xlink:href', '<svg><image xlink:href="https://evil.com/i.png"/></svg>'],
    ['svg use href', '<svg><use href="https://evil.com/s.svg#a"/></svg>'],
    ['style attribute url()', '<div style="background:url(http://evil.com/b.png)">x</div>'],
    ['style attribute url() with CSS escapes', '<div style="background:u\\72l(http://evil.com/b.png)">x</div>'],
    ['svg presentation attribute url()', '<svg><rect mask="url(https://evil.com/m.svg#m)"/></svg>'],
    ['svg <set> pointing an href elsewhere', '<svg><image><set attributeName="href" to="https://evil.com/i.png"/></image></svg>'],
    ['javascript: in an svg animate value', '<svg><a><animate attributeName="href" to="javascript:alert(1)"/></a></svg>'],
  ])('%s -> forbidden_url on its line', (_name, body) => {
    expect(only(body)).toMatchObject({ rule: 'forbidden_url', line: 4 });
  });

  it('@import in <style> -> forbidden_url on the @import line', () => {
    const v = violations(analyze(`<!doctype html>\n<html><head><style>\nbody { color: red; }\n@import url(https://evil.com/x.css);\n</style></head><body><p>x</p></body></html>`));
    expect(v).toEqual([expect.objectContaining({ rule: 'forbidden_url', line: 4 })]);
  });

  it.each([
    ['@import with a bare string', '@import "https://evil.com/x.css";'],
    ['@import after a comment', '@import/**/"https://evil.com/x.css";'],
    ['image-set with bare strings', '.a { background-image: image-set("https://evil.com/a.png" 1x); }'],
    ['font-face src', '@font-face { font-family: X; src: url("https://evil.com/f.woff2"); }'],
  ])('%s in <style> -> forbidden_url', (_name, css) => {
    expect(only('<p>x</p>', `<style>${css}</style>`)).toMatchObject({ rule: 'forbidden_url' });
  });

  // Review round 2: places where a looser tokenizer thought a string ran on and skipped a real url().
  const EVIL = 'url(https://evil.example/a.png)';
  it.each([
    ['a CSS-escaped quote opening an unquoted url', `p{background:url(\\27 x);background:${EVIL}}`],
    ['a non-breaking space before the quote', `p{background:url(\u00a0'x);background:${EVIL}}`],
    ['a form feed ending a string', `p{background:url('x\f);background:${EVIL}}`],
    ['a carriage return ending a string', `p{background:url('x\r);background:${EVIL}}`],
    ['an escaped quote before a string holding a comment opener', `p{a:\\";b:"/*";background:${EVIL};c:"*/"}`],
    ['a CRLF line continuation inside a string', `p{a:'x\\\r\n/*';background:${EVIL};c:'*/'}`],
    ['a CSS-escaped quote after @import', `@import \\27 x;@import "https://evil.example/x.css";`],
  ])('%s still finds the later url()', (_name, css) => {
    const inStyle = violations(analyze(page('<p>x</p>', `<style>${css}</style>`)));
    expect(inStyle.map((v) => v.rule)).toContain('forbidden_url');
    expect(inStyle.some((v) => v.detail.includes('evil.example'))).toBe(true);
    if (!css.includes('"')) {
      const inAttr = violations(analyze(page(`<p style="${css.replace(/^p\{|\}$/g, '')}">x</p>`)));
      expect(inAttr.some((v) => v.detail.includes('evil.example'))).toBe(true);
    }
  });

  it('url(\\27 x) on its own is only a relative-URL warning', () => {
    ok(analyze(page('<p style="background:url(\\27 x)">x</p>')));
  });

  it('allows data:, #fragment, url(#id), and https to allowlisted hosts (case-insensitive)', () => {
    ok(
      analyze(
        page(
          '<a href="#top">x</a><img src="data:image/png;base64,AAAA"><img src="https://CDN.jsdelivr.net/npm/x/a.png">' +
            '<svg><rect fill="url(#g)"/></svg><div style="background:url(\'https://unpkg.com/x/b.png\')">y</div>',
        ),
      ),
    );
  });

  it('a relative URL is a warning, not a violation', () => {
    const result = ok(analyze(page('<img src="logo.png" alt="logo">')));
    expect(result.warnings.some((w) => w.includes('logo.png'))).toBe(true);
  });

  it('relative URL warnings are one per distinct URL and capped', () => {
    expect(ok(analyze(page('<img src="logo.png"><img src="logo.png">'))).warnings).toHaveLength(1);
    const many = Array.from({ length: 200 }, (_, i) => `<img src="img-${i}.png">`).join('');
    expect(ok(analyze(page(many))).warnings).toHaveLength(HTML_MAX_WARNINGS);
  });

  it('the detail names the URL and the fix', () => {
    const v = only('<img src="https://evil.com/a.png">');
    expect(v.detail).toContain('evil.com');
    expect(v.detail).toMatch(/allow/i);
  });
});

describe('analyzeHtml: scripts', () => {
  it('external script outside the allowlist -> forbidden_script_src', () => {
    expect(only('<script src="https://evil.com/a.js"></script>')).toMatchObject({ rule: 'forbidden_script_src', line: 4 });
  });

  it.each([
    ['data: script', '<script src="data:text/javascript,alert(1)"></script>'],
    ['relative script', '<script src="app.js"></script>'],
    ['svg script href', '<svg><script href="https://evil.com/a.js"></script></svg>'],
    ['empty src', '<script src=""></script>'],
  ])('%s -> forbidden_script_src', (_name, body) => {
    expect(violations(analyze(page(body))).map((v) => v.rule)).toContain('forbidden_script_src');
  });

  it('the Tailwind CDN script is allowed', () => {
    ok(analyze(page('<p class="p-4">x</p>', '<script src="https://cdn.tailwindcss.com"></script>')));
  });

  it.each([
    ['fetch(', 'fetch("/x")'],
    ['new WebSocket', 'new WebSocket(url)'],
    ['XMLHttpRequest', 'var x = new XMLHttpRequest()'],
    ['EventSource', 'new EventSource("/s")'],
    ['RTCPeerConnection', 'new webkitRTCPeerConnection({})'],
    ['sendBeacon', 'navigator.sendBeacon("/b")'],
    ['serviceWorker', 'navigator.serviceWorker.register("/sw.js")'],
    ['Worker', 'new SharedWorker("w.js")'],
    ['importScripts', 'importScripts("a.js")'],
    ['import(', 'import("./m.js")'],
    ['eval(', 'eval("1")'],
    ['Function(', 'new Function("return 1")()'],
    ['document.write', 'document.write("<p>")'],
    ['window.open', 'window.open("#")'],
    ['bare open(', 'open("#")'],
    ['location.href=', 'location.href="#x"'],
    ['atob(', 'atob("Zm9v")'],
    ['fromCharCode', 'String.fromCharCode(102)'],
    ['dense \\x escapes', 'var s = "\\x66\\x65\\x74\\x63\\x68"'],
    ['unicode escape inside an identifier', 'f\\u0065tch("/x")'],
    ['string setTimeout', 'setTimeout("go()", 10)'],
    ['constructor access', '[].map.constructor("return 1")()'],
    ['creating an iframe', 'document.createElement("iframe")'],
  ])('inline script with %s -> forbidden_script_api', (_name, js) => {
    expect(only(`<script>${js}</script>`)).toMatchObject({ rule: 'forbidden_script_api', line: 4 });
  });

  it('reports the line of the token inside a multi-line script', () => {
    const v = violations(analyze(page('<script>\nvar a = 1;\nfetch("/x");\n</script><p>x</p>')));
    expect(v).toEqual([expect.objectContaining({ rule: 'forbidden_script_api', line: 6 })]);
  });

  it.each([
    ['onclick fetch', '<button onclick="fetch(\'/x\')">x</button>'],
    ['onerror eval', '<img src="data:," onerror="eval(name)">'],
    ['entity-encoded handler', '<button onclick="&#102;etch(1)">x</button>'],
  ])('%s attribute -> forbidden_script_api', (_name, body) => {
    expect(only(body)).toMatchObject({ rule: 'forbidden_script_api', line: 4 });
  });

  it('SVG/XLink/XHTML/MathML namespace URIs in a script are not URLs', () => {
    ok(
      analyze(
        page(
          '<p id="p">x</p><script>var s = document.createElementNS("http://www.w3.org/2000/svg", "svg");' +
            'document.getElementById("p").insertAdjacentHTML("beforeend", \'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"></svg><math xmlns="http://www.w3.org/1998/Math/MathML"></math><div xmlns="http://www.w3.org/1999/xhtml"></div>\');</script>',
        ),
      ),
    );
  });

  it('a namespace URI does not exempt other w3.org URLs', () => {
    expect(only('<script>var u = "http://www.w3.org/2000/svg/evil";</script>')).toMatchObject({ rule: 'forbidden_url' });
  });

  it('an absolute URL inside a script is checked like any other URL', () => {
    expect(only('<script>var u = "http://169.254.169.254/latest";</script>')).toMatchObject({ rule: 'forbidden_url', line: 4 });
  });

  it('the detail says what was found and how to fix it', () => {
    const v = only('<script>fetch("/x")</script>');
    expect(v.detail).toContain('fetch');
    expect(v.detail).toMatch(/static|remove/i);
  });

  it('plain interaction scripts pass', () => {
    ok(
      analyze(
        page(
          '<button id="b">x</button><script>document.getElementById("b").addEventListener("click", function () { this.classList.toggle("on"); });</script>',
        ),
      ),
    );
  });
});

describe('analyzeHtml: data-spec-id', () => {
  it.each([
    ['a space', 'a b'],
    ['empty', ''],
    ['65 characters', 'a'.repeat(65)],
    ['a dot', 'a.b'],
  ])('%s -> bad_spec_id', (_name, id) => {
    const v = only(`<div data-spec-id="${id}">x</div>`);
    expect(v).toMatchObject({ rule: 'bad_spec_id', line: 4 });
    expect(v.detail).toContain(`"${id}"`);
  });

  it('64 characters, dashes and underscores are valid', () => {
    const id = 'a'.repeat(63) + '_';
    expect(ok(analyze(page(`<div data-spec-id="${id}">x</div><p data-spec-id="a-b">y</p>`))).specIds).toEqual([id, 'a-b']);
  });

  it('same id twice in one data-design -> duplicate_spec_id naming the id and both lines', () => {
    const v = only('<section data-design="A">\n<b data-spec-id="x">1</b>\n<i data-spec-id="x">2</i></section>');
    expect(v).toMatchObject({ rule: 'duplicate_spec_id', line: 6 });
    expect(v.detail).toContain('"x"');
    expect(v.detail).toContain('line 5');
    expect(v.detail).toContain('line 6');
  });

  it('same id in two different sections is fine; specIds is deduplicated in file order', () => {
    const result = ok(
      analyze(page('<div data-design="A"><b data-spec-id="x">1</b><b data-spec-id="y">1</b></div><div data-design="B"><b data-spec-id="x">2</b><b data-spec-id="z">2</b></div>')),
    );
    expect(result.specIds).toEqual(['x', 'y', 'z']);
  });

  it('a section root carries its own id in its own section', () => {
    const result = ok(
      analyze(page('<b data-spec-id="hdr">0</b><div data-design="A" data-spec-id="hdr">1</div><div data-design="B" data-spec-id="hdr">2</div>')),
    );
    expect(result.specIds).toEqual(['hdr']);
  });

  it('whole-page mode is one section', () => {
    expect(only('<b data-spec-id="x">1</b><i data-spec-id="x">2</i>').rule).toBe('duplicate_spec_id');
  });

  it('elements inside <template> are skipped', () => {
    const result = ok(analyze(page('<b data-spec-id="x">1</b><template><i data-spec-id="x">2</i><i data-spec-id="a b">3</i></template><p>y</p>')));
    expect(result.specIds).toEqual(['x']);
  });

  it('a page without data-spec-id has an empty specIds', () => {
    expect(ok(analyze(page('<p>x</p>'))).specIds).toEqual([]);
  });
});

describe('analyzeHtml: structure', () => {
  it('nested data-design -> nested_design naming both sections', () => {
    const v = only('<section data-design="Outer"><div data-design="Inner">x</div></section>');
    expect(v).toMatchObject({ rule: 'nested_design', line: 4 });
    expect(v.detail).toContain('Inner');
    expect(v.detail).toContain('Outer');
  });

  it('20 sections pass, 21 -> too_many_sections', () => {
    const sections = (n: number) => Array.from({ length: n }, (_, i) => `<div data-design="S${i}">x</div>`).join('');
    expect(ok(analyze(page(sections(20)))).sections).toHaveLength(20);
    expect(only(sections(21)).rule).toBe('too_many_sections');
  });

  // html + head + title + body = 4 elements around the spans.
  it('20,000 elements pass, 20,001 -> too_many_elements', () => {
    ok(analyze(page('<span></span>'.repeat(20_000 - 4))));
    expect(only('<span></span>'.repeat(20_001 - 4)).rule).toBe('too_many_elements');
  });

  // html is depth 1, body depth 2.
  it('depth 256 passes, 257 -> too_deep', () => {
    const nest = (n: number) => '<div>'.repeat(n) + 'x' + '</div>'.repeat(n);
    ok(analyze(page(nest(256 - 2))));
    expect(only(nest(257 - 2)).rule).toBe('too_deep');
  });

  // parse5's tree builder is quadratic in nesting depth (50,000 nested divs took ~7s, a full 5MB
  // file would take hours), so the scan has to stop the parser itself, not just check afterwards.
  it('a 5MB file of nested divs is rejected quickly', () => {
    const started = performance.now();
    expect(only('<div>'.repeat(1_000_000)).rule).toBe('too_deep');
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('a 5MB file of sibling elements is rejected quickly', () => {
    const started = performance.now();
    expect(only('<p>'.repeat(1_000_000)).rule).toBe('too_many_elements');
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('an empty body -> empty', () => {
    expect(violations(analyze(page('   '))).map((v) => v.rule)).toEqual(['empty']);
    expect(violations(analyze(page('<script>var a = 1;</script>'))).map((v) => v.rule)).toEqual(['empty']);
    expect(violations(analyze(''))).toEqual([expect.objectContaining({ rule: 'empty' })]);
  });
});

describe('analyzeHtml: encoding and size', () => {
  it('over 5MB -> too_large (only that)', () => {
    const big = Buffer.alloc(HTML_MAX_BYTES + 1, 0x20);
    expect(violations(analyze(big))).toEqual([expect.objectContaining({ rule: 'too_large', line: null })]);
  });

  it('exactly 5MB is not too_large', () => {
    const html = page('<p>x</p>');
    const padded = Buffer.concat([Buffer.from(html), Buffer.alloc(HTML_MAX_BYTES - Buffer.byteLength(html), 0x20)]);
    ok(analyze(padded));
  });

  it('Shift-JIS bytes -> not_utf8', () => {
    // "テスト" in Shift-JIS.
    const sjis = Buffer.concat([Buffer.from('<!doctype html><html><body><p>'), Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]), Buffer.from('</p></body></html>')]);
    expect(violations(analyze(sjis))).toEqual([expect.objectContaining({ rule: 'not_utf8', line: null })]);
  });

  it('UTF-8 with a BOM is fine and the BOM is not part of the returned html', () => {
    const html = page('<p>Xin chào</p>');
    const result = ok(analyze(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(html)])));
    expect(result.html).toBe(html);
  });
});

describe('analyzeHtml: sections', () => {
  it('clean-tailwind.html: three sections with labels and widths', async () => {
    const result = ok(analyze(await readFile(path.join(FIXTURES, 'clean-tailwind.html'))));
    expect(result.wholePage).toBe(false);
    expect(result.title).toBe('Shop mockups');
    expect(result.sections).toEqual([
      { index: 0, label: 'Home', width: null },
      { index: 1, label: 'Product detail', width: null },
      { index: 2, label: 'Mobile cart', width: 390 },
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('clean-no-sections.html: the whole page, labelled by <title>', async () => {
    const result = ok(analyze(await readFile(path.join(FIXTURES, 'clean-no-sections.html'))));
    expect(result.wholePage).toBe(true);
    expect(result.title).toBe('Login page');
    expect(result.sections).toEqual([{ index: 0, label: 'Login page', width: null }]);
  });

  it('whole page without a title -> empty label, title null', () => {
    const result = ok(analyze('<!doctype html><html><body><p>x</p></body></html>'));
    expect(result.title).toBeNull();
    expect(result.sections).toEqual([{ index: 0, label: '', width: null }]);
  });

  it('a blank data-design label falls back to "Design n"', () => {
    const result = ok(analyze(page('<div data-design="A">x</div><div data-design="  ">y</div>')));
    expect(result.sections.map((s) => s.label)).toEqual(['A', 'Design 2']);
  });

  it(`labels are capped at ${HTML_LABEL_MAX} characters; the exact label is kept for the renderer's check`, () => {
    const long = 'L'.repeat(HTML_LABEL_MAX + 50);
    const result = ok(analyze(page(`<div data-design="${long}" data-width="bad">x</div><div data-design="${long}">y</div>`)));
    expect(result.sections.map((s) => s.label)).toEqual(['L'.repeat(HTML_LABEL_MAX), 'L'.repeat(HTML_LABEL_MAX)]);
    expect(result.renderLabels).toEqual([long, long]);
    // Warnings name the capped label too.
    expect(result.warnings.length).toBeGreaterThan(0);
    for (const w of result.warnings) expect(w).not.toContain(long);
  });

  it('a capped label never ends in half a surrogate pair', () => {
    const long = 'a'.repeat(HTML_LABEL_MAX - 1) + '😀😀';
    const [section] = ok(analyze(page(`<div data-design="${long}">x</div>`))).sections;
    expect(section.label).toBe('a'.repeat(HTML_LABEL_MAX - 1));
  });

  it('a long <title> is capped too', () => {
    const title = 'T'.repeat(HTML_LABEL_MAX + 10);
    const result = ok(analyze(`<!doctype html><html><head><title>${title}</title></head><body><p>x</p></body></html>`));
    expect(result.title).toBe('T'.repeat(HTML_LABEL_MAX));
    expect(result.sections[0].label).toBe('T'.repeat(HTML_LABEL_MAX));
  });

  it('duplicate labels are allowed with a warning', () => {
    const result = ok(analyze(page('<div data-design="Main">x</div><div data-design="Main">y</div>')));
    expect(result.sections.map((s) => s.label)).toEqual(['Main', 'Main']);
    expect(result.warnings.some((w) => w.includes('Main'))).toBe(true);
  });

  it.each(['319', '2561', 'wide', '390.5', ''])('data-width="%s" -> warning and the form width (null)', (w) => {
    const result = ok(analyze(page(`<div data-design="A" data-width="${w}">x</div>`)));
    expect(result.sections[0].width).toBeNull();
    expect(result.warnings.some((x) => x.includes('data-width'))).toBe(true);
  });

  it('data-width bounds 320 and 2560 are accepted', () => {
    const result = ok(analyze(page('<div data-design="A" data-width="320">x</div><div data-design="B" data-width="2560">y</div>')));
    expect(result.sections.map((s) => s.width)).toEqual([320, 2560]);
  });
});

describe('analyzeHtml: collects every violation', () => {
  it('a file with three problems reports all three', () => {
    const v = violations(analyze(page('<iframe></iframe>\n<img src="http://evil.com/a.png">\n<script>fetch("/x")</script><p>x</p>')));
    expect(v.map((x) => [x.rule, x.line])).toEqual([
      ['forbidden_tag', 4],
      ['forbidden_url', 5],
      ['forbidden_script_api', 6],
    ]);
  });

  it('caps the number of reported violations', () => {
    const v = violations(analyze(page('<img src="http://evil.com/a.png">'.repeat(500))));
    expect(v).toHaveLength(HTML_MAX_VIOLATIONS);
  });
});

describe('htmlDesignConfig', () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const key of ['HTML_DESIGN_ALLOWED_HOSTS', 'RENDERER_WS_URL', 'HTML_DESIGN_RENDER_TIMEOUT_MS']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('defaults', () => {
    delete process.env.HTML_DESIGN_ALLOWED_HOSTS;
    delete process.env.RENDERER_WS_URL;
    delete process.env.HTML_DESIGN_RENDER_TIMEOUT_MS;
    expect(htmlDesignConfig()).toEqual({ allowedHosts: ALLOWED, rendererWsUrl: 'ws://127.0.0.1:3100', timeoutMs: 20_000 });
  });

  it('reads overrides; hosts are trimmed and lower-cased', () => {
    process.env.HTML_DESIGN_ALLOWED_HOSTS = ' CDN.Example.com , ,fonts.googleapis.com ';
    process.env.RENDERER_WS_URL = 'ws://renderer:3100';
    process.env.HTML_DESIGN_RENDER_TIMEOUT_MS = '15000';
    expect(htmlDesignConfig()).toEqual({ allowedHosts: ['cdn.example.com', 'fonts.googleapis.com'], rendererWsUrl: 'ws://renderer:3100', timeoutMs: 15_000 });
  });

  it('drops invalid host entries (wildcard, scheme, port, path, space), logging each once; buildCsp then never throws', async () => {
    const { buildCsp } = await import('@/lib/design-ingest/html/csp');
    process.env.HTML_DESIGN_ALLOWED_HOSTS = '*.example.com, https://cdn.example.com, cdn.example.com:443, cdn.example.com/x, two words.com, ok.example.com';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const config = htmlDesignConfig();
    expect(config.allowedHosts).toEqual(['ok.example.com']);
    expect(() => buildCsp(config.allowedHosts)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(5);
    for (const bad of ['*.example.com', 'https://cdn.example.com', 'cdn.example.com:443', 'cdn.example.com/x', 'two words.com']) {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"${bad}"`));
    }
    htmlDesignConfig();
    expect(warn).toHaveBeenCalledTimes(5); // once per entry, not on every render
    warn.mockRestore();
  });

  it('a list with only invalid entries allows no host (it does not fall back to the defaults)', () => {
    process.env.HTML_DESIGN_ALLOWED_HOSTS = 'https://only-bad.example.com';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(htmlDesignConfig().allowedHosts).toEqual([]);
    warn.mockRestore();
  });

  it('blank hosts fall back to the default list; a bad timeout falls back to the default', () => {
    process.env.HTML_DESIGN_ALLOWED_HOSTS = '  ';
    process.env.HTML_DESIGN_RENDER_TIMEOUT_MS = 'soon';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const config = htmlDesignConfig();
    expect(config.allowedHosts).toEqual(ALLOWED);
    expect(config.timeoutMs).toBe(20_000);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTML_DESIGN_RENDER_TIMEOUT_MS'));
    warn.mockRestore();
  });
});

// Review round 1: every text scan must stay linear. Each payload fills a whole 5MB file inside a
// <script>, an on* attribute, a <style> and a style attribute; budgets are generous for CI.
describe('analyzeHtml: worst-case inputs stay fast', () => {
  const PAYLOADS: [string, string][] = [
    ['word boundaries (a.)', 'a.'],
    ['createElement("', 'createElement("'],
    ['url(', 'url('],
    ['://', '://'],
    ['@import "', "@import '"],
    ['image-set(', 'image-set('],
    ['escapes', '\\u{'],
    ['url(" (strings)', 'url("'],
    ["url(' + escaped quote", "url(" + '\\' + "27 "],
    ['image-set( nested', 'image-set(('],
    ['escaped quotes outside strings', '\\' + '"'],
  ];
  const fill = (unit: string, room: number) => unit.repeat(Math.floor(room / unit.length));
  const ROOM = HTML_MAX_BYTES - 200;
  const CONTAINERS: [string, (p: string) => string][] = [
    ['<script>', (p) => `<p>x</p><script>${p}</script>`],
    ['onclick', (p) => `<p onclick='${p}'>x</p>`],
    ['<style>', (p) => `<p>x</p><style>${p}</style>`],
    ['style attribute', (p) => `<p style='${p}'>x</p>`],
  ];

  for (const [payloadName, unit] of PAYLOADS) {
    for (const [containerName, wrap] of CONTAINERS) {
      it(`${payloadName} filling a ${containerName}`, () => {
        const html = page(wrap(fill(unit, ROOM)));
        expect(Buffer.byteLength(html)).toBeLessThanOrEqual(HTML_MAX_BYTES);
        const started = performance.now();
        analyze(html);
        expect(performance.now() - started).toBeLessThan(3000);
      });
    }
  }

  it.each([
    ['spaces inside a URL', () => `<img src="a${' '.repeat(ROOM - 10)}a">`],
    ['commas inside a srcset URL', () => `<img srcset="a${','.repeat(ROOM - 10)}b,">`],
  ])('%s', (_name, build) => {
    const started = performance.now();
    analyze(page(build()));
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe('designSectionCount', () => {
  it('counts [data-design] elements as the browser finds them before scripts run', () => {
    expect(designSectionCount('<p>none</p>')).toBe(0);
    // Nested ones count too; template contents do not (querySelectorAll does not see them).
    expect(
      designSectionCount('<div data-design="A"><div data-design>B</div></div><template><div data-design="T"></div></template><svg data-design="C"></svg>'),
    ).toBe(3);
  });

  it('gives up (null) on a file past the parse guard', () => {
    expect(designSectionCount('<div>'.repeat(HTML_MAX_DEPTH * 2 + 10))).toBeNull();
  });
});
