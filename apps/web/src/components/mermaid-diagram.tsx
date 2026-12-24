'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { mountDiagram } from '@/lib/mermaid-diagram';

/** A Mermaid diagram. The server sends its source, which mountDiagram replaces with the drawing;
 * the key gives a changed source a new element, so React never updates a child that is gone. */
export function MermaidDiagram({ source }: { source: string }) {
  const label = useTranslations('SpecMarkdown')('diagramError');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => (box.current ? mountDiagram(box.current, source, label) : undefined), [source, label]);
  return (
    <div key={source} ref={box} className="spec-diagram">
      <pre>
        <code>{source}</code>
      </pre>
    </div>
  );
}
