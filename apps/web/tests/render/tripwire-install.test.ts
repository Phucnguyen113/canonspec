// The in-page tripwire must have installed (its install returned TRIPWIRE_INSTALLED in the empty
// page) before a page is collected or captured. Here the script is replaced by one that breaks
// half-way: every render must fail closed, whatever the page itself tries.
import { describe, expect, it, vi } from 'vitest';
import { IngestError } from '@/lib/design-ingest/errors';
import { renderHtmlSections } from '@/lib/design-ingest/html/render';

vi.mock('@/lib/design-ingest/html/tripwire-script', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/design-ingest/html/tripwire-script')>()),
  // Locks one API, then breaks: the state a mangled or half-run script would leave.
  TRIPWIRE_INIT_SOURCE: 'function (binding, secret) { Object.defineProperty(window, "open", { value: null }); throw new Error("broken install"); }',
}));

// Tries every channel a page could use to claim "installed": Playwright's binding controller and
// any underscore-named global function.
const FAKE_READY = `<script>
  const c = window.__playwright__binding__controller__;
  try { c.callBinding('__screenSpecTripwire', 'ready', ''); } catch (e) {}
  for (const key of Object.getOwnPropertyNames(window)) {
    if (!key.startsWith('__') || typeof window[key] !== 'function') continue;
    for (const claim of ['installed', 'ready']) try { window[key](claim); window[key]('x ' + claim); } catch (e) {}
  }
</script>`;

describe('renderHtmlSections without an installed tripwire', () => {
  it.each([
    ['a clean page', '<section data-design="A"><p>fine</p></section>', 'renderer_unavailable'],
    ['a page using an API only the tripwire catches', '<section data-design="A"><p>x</p></section><script>new RTCPeerConnection()</script>', 'renderer_unavailable'],
    ['a page that tries to fake the install', `<section data-design="A"><p>x</p></section>${FAKE_READY}`, 'renderer_unavailable'],
  ])('renders nothing for %s: the page content is never even loaded', async (_what, html, code) => {
    const error = await renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }]).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(IngestError);
    expect((error as IngestError).code).toBe(code);
    expect((error as IngestError).details).toEqual(['the tripwire script did not install']);
  });
});
