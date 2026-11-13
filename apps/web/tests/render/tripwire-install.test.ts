// The tripwire init script must report itself installed before a page is collected or captured.
// Here it is replaced by one that fails before reporting: every render must fail closed.
import { describe, expect, it, vi } from 'vitest';
import { IngestError } from '@/lib/design-ingest/errors';
import { renderHtmlSections } from '@/lib/design-ingest/html/render';

vi.mock('@/lib/design-ingest/html/tripwire-script', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/design-ingest/html/tripwire-script')>()),
  // Locks one API, then breaks: the state a transform-mangled or half-run script would leave.
  TRIPWIRE_INIT_SOURCE: 'function (binding) { Object.defineProperty(window, "open", { value: null }); throw new Error("broken install"); }',
}));

describe('renderHtmlSections without an installed tripwire', () => {
  it.each([
    ['a clean page', '<section data-design="A"><p>fine</p></section>'],
    ['a page using an API only the tripwire catches', '<section data-design="A"><p>x</p></section><script>new RTCPeerConnection()</script>'],
  ])('renders nothing for %s', async (_what, html) => {
    const error = await renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }]).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(IngestError);
    expect((error as IngestError).code).toBe('renderer_unavailable');
    expect((error as IngestError).details?.join('\n')).toMatch(/tripwire/);
  });
});
