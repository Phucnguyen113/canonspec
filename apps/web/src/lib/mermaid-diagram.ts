// Draws one Mermaid diagram into an element: the one place Mermaid's SVG string becomes DOM, for
// the app's own spec text (components/mermaid-diagram.tsx) and for the viewer (viewer-mount.tsx).
// The library is large, so it loads with the first diagram a page shows.

let library: Promise<(typeof import('mermaid'))['default']> | null = null;
let nextId = 0;

function loadMermaid() {
  library ??= import('mermaid').then(
    (m) => m.default,
    (error) => {
      // A failed download is tried again by the next diagram.
      library = null;
      throw error;
    },
  );
  return library;
}

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)');

// No `data-theme` means the reader follows the system (theme-toggle.tsx).
function isDark(): boolean {
  const theme = document.documentElement.dataset.theme;
  return theme ? theme === 'dark' : systemDark().matches;
}

function onThemeChange(listener: () => void): () => void {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
  const system = systemDark();
  system.addEventListener('change', listener);
  return () => {
    observer.disconnect();
    system.removeEventListener('change', listener);
  };
}

async function drawSvg(source: string): Promise<SVGSVGElement> {
  const mermaid = await loadMermaid();
  // Labels are measured while drawing, so the font has to be there first.
  await document.fonts.ready;
  mermaid.initialize({
    startOnLoad: false,
    // Labels are sanitized and click handlers are off: the source is whatever an author wrote.
    securityLevel: 'strict',
    // A diagram may set its own theme, but not these.
    secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'themeCSS', 'fontFamily'],
    suppressErrorRendering: true,
    theme: isDark() ? 'dark' : 'default',
    fontFamily: getComputedStyle(document.body).fontFamily,
  });
  const { svg } = await mermaid.render(`spec-diagram-${(nextId += 1)}`, source);
  const holder = document.createElement('div');
  holder.innerHTML = svg;
  const drawn = holder.querySelector('svg');
  if (!drawn) throw new Error('no svg');
  // Mermaid shrinks a wide diagram to the space there is. Below this the labels are too small to
  // read, so it scrolls instead.
  drawn.style.minWidth = `${Math.round(drawn.viewBox.baseVal.width * 0.6)}px`;
  return drawn;
}

/** Shows the source, then the diagram in its place; again on a theme change. A source Mermaid
 * cannot draw stays as code under `errorLabel`. Owns what is inside `el` until the returned
 * cleanup is called. */
export function mountDiagram(el: HTMLElement, source: string, errorLabel: string): () => void {
  const pre = document.createElement('pre');
  pre.appendChild(document.createElement('code')).textContent = source;
  el.replaceChildren(pre);

  let current = 0;
  const draw = async () => {
    const mine = (current += 1);
    try {
      const svg = await drawSvg(source);
      if (mine === current) el.replaceChildren(svg);
    } catch (error) {
      if (mine !== current) return;
      const note = document.createElement('p');
      note.className = 'spec-diagram-error';
      const reason = error instanceof Error ? error.message.split('\n')[0] : '';
      note.textContent = reason ? `${errorLabel} (${reason})` : errorLabel;
      el.replaceChildren(note, pre);
    }
  };
  void draw();
  const stop = onThemeChange(() => void draw());
  return () => {
    current += 1;
    stop();
  };
}
